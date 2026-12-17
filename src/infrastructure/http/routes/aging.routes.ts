import { FastifyPluginAsync } from 'fastify';
import { prisma } from '../../database/prisma';
import { InventoryAgingService } from '../../../domain/aging/AgingServices';
import { AgingBucket } from '../../../domain/aging/AgingEntities';

const BUCKET_ORDER: AgingBucket[] = [
  AgingBucket.DAYS_0_30,
  AgingBucket.DAYS_31_60,
  AgingBucket.DAYS_61_90,
  AgingBucket.DAYS_91_180,
  AgingBucket.OVER_180_DAYS,
];

export class AgingAnalysisService {
  private readonly domainAgingService = new InventoryAgingService();

  generateAgingReport(
    layers: Array<{
      variantId: string;
      remainingQuantity: number;
      unitCostCents: number;
      receivedAt: Date | string;
    }>,
    tenantId: string = 'default',
    now: Date = new Date()
  ) {
    const bucketMap = new Map<
      AgingBucket,
      { bucket: AgingBucket; quantity: number; valueCents: number; skus: Set<string> }
    >();
    for (const b of BUCKET_ORDER) {
      bucketMap.set(b, { bucket: b, quantity: 0, valueCents: 0, skus: new Set() });
    }

    let totalValueCents = 0;
    let totalQuantity = 0;

    for (const layer of layers) {
      const qty = Number(layer.remainingQuantity || 0);
      if (qty <= 0) continue;
      const unitCost = Number(layer.unitCostCents || 0);
      const layerValue = qty * unitCost;
      const { bucket } = this.domainAgingService.calculateAgingBuckets(
        layer.variantId,
        'default',
        tenantId,
        now,
        [{ quantity: qty, occurredAt: layer.receivedAt }]
      );
      const agg = bucketMap.get(bucket)!;
      agg.quantity += qty;
      agg.valueCents += layerValue;
      agg.skus.add(layer.variantId);
      totalValueCents += layerValue;
      totalQuantity += qty;
    }

    const buckets = BUCKET_ORDER.map((b) => {
      const agg = bucketMap.get(b)!;
      return {
        bucket: agg.bucket,
        quantity: agg.quantity,
        valueCents: agg.valueCents,
        skuCount: agg.skus.size,
      };
    });

    return {
      tenantId,
      generatedAt: now.toISOString(),
      totalQuantity,
      totalValueCents,
      buckets,
    };
  }
}

export class DeadStockDetector {
  identifyDeadStock(skus: string[], dispatches: Array<{ sku: string }>): string[] {
    const activeSkus = new Set(dispatches.map((d) => d.sku));
    return skus.filter((sku) => !activeSkus.has(sku));
  }
}

export const agingRouter: FastifyPluginAsync = async (fastify) => {
  const agingService = new AgingAnalysisService();
  const deadStockDetector = new DeadStockDetector();

  fastify.get('/report/:tenantId', async (request: any, reply: any) => {
    try {
      const { tenantId } = request.params as any;
      const layers = await prisma.inventoryCostLayerModel.findMany({
        where: {
          tenantId,
          remainingQuantity: { gt: 0 },
        },
        select: {
          variantId: true,
          remainingQuantity: true,
          unitCostCents: true,
          receivedAt: true,
        },
      });

      const report = agingService.generateAgingReport(layers, tenantId);
      reply.status(200).send(report);
    } catch (error) {
      reply.status(500).send({ error: 'Failed to generate aging report' });
    }
  });

  fastify.get('/dead-stock/:tenantId', async (request: any, reply: any) => {
    try {
      const { tenantId } = request.params as any;
      if (
        request.query &&
        (request.query as any).days !== undefined &&
        typeof (request.query as any).days !== 'string'
      ) {
        return reply.status(400).send({ error: 'Invalid days parameter' });
      }
      const days =
        typeof (request.query as any)?.days === 'string'
          ? parseInt((request.query as any).days as string, 10)
          : 180;
      if (Number.isNaN(days) || days <= 0) {
        return reply.status(400).send({ error: 'Invalid days parameter' });
      }

      const sinceDate = new Date();
      sinceDate.setDate(sinceDate.getDate() - days);

      const inventory = await prisma.inventoryCostLayerModel.groupBy({
        by: ['variantId'],
        where: { tenantId, remainingQuantity: { gt: 0 } },
      });

      const inventorySkus = inventory.map((i: any) => i.variantId);

      const dispatches =
        inventorySkus.length > 0
          ? await prisma.dispatchRecordModel.findMany({
              where: {
                sku: { in: inventorySkus },
                dispatchedAt: { gte: sinceDate },
              },
              select: { sku: true },
            })
          : [];

      const deadStockSkus = deadStockDetector.identifyDeadStock(inventorySkus, dispatches);
      reply.status(200).send({ periodDays: days, deadStockSkus });
    } catch (error) {
      reply.status(500).send({ error: 'Failed to detect dead stock' });
    }
  });
};
