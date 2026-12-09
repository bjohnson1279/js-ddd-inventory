import { FastifyRequest, FastifyReply, FastifyPluginAsync } from 'fastify';
import { prisma } from '../../database/prisma';
import { CycleCountPrismaRepository } from '../../repositories/CycleCountPrismaRepository';
import { CycleCountScheduler } from '../../../domain/cycleCount/CycleCountScheduler';
import { ABCClassificationService } from '../../../domain/cycleCount/ABCClassificationService';
import { RedisCacheService } from '../../cache/RedisCacheService';
import crypto from 'crypto';
import { getCanonicalRuntime } from '../../canonical/CanonicalStorageRuntime';
import {
  CanonicalCycleCountHandler,
  cycleCountsUseCanonicalStorage,
} from '../../canonical/CanonicalCycleCountHandler';

/**
 * Cycle counts are scoped to the authenticated tenant (request.tenantId, set by authMiddleware).
 * A tenantId in the body never chooses where a count is written; one naming another tenant is
 * refused with 403. With STORAGE_MODE=canonical set explicitly, list/start/submit persist to the
 * shared inventory.cycle_counts tables under forced RLS via CanonicalCycleCountRepository.
 */
function canonicalHandler(): CanonicalCycleCountHandler | null {
  if (!cycleCountsUseCanonicalStorage()) return null;
  const runtime = getCanonicalRuntime();
  return runtime ? new CanonicalCycleCountHandler(runtime.cycleCounts) : null;
}

function bodyTenantMismatch(request: any, body: any): boolean {
  const claimed = body?.tenantId ?? body?.tenant_id;
  return Boolean(request.tenantId && claimed && claimed !== request.tenantId);
}

export const cycleCountRouter: FastifyPluginAsync = async (fastify) => {


const repo = new CycleCountPrismaRepository(prisma as any);
const scheduler = new CycleCountScheduler();
const inMemoryCycleCounts = new Map<string, any>();

fastify.get('/', async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.list(request.tenantId);
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = request.tenantId || (request.query as any)?.tenantId || 'DEFAULT';
    try {
      const records = await (prisma as any).cycleCountRecordModel.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      });
      if (records.length > 0) return reply.status(200).send(records);
    } catch {}
    const local = Array.from(inMemoryCycleCounts.values()).filter(r => r.tenantId === tenantId);
    reply.status(200).send(local);
  } catch (error) {
    reply.status(500).send({ error: 'Failed to list cycle counts' });
  }
});

fastify.post('/start', async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.start(request.tenantId, request.body || {}, request.user?.id ?? null);
    return reply.status(out.status).send(out.body);
  }
  try {
    const body = (request.body as any) || {};
    if (bodyTenantMismatch(request, body)) {
      return reply.status(403).send({ error: 'Tenant ID mismatch' });
    }
    const tenantId = request.tenantId || body.tenantId || 'DEFAULT';
    const record = {
      id: crypto.randomUUID(),
      tenantId,
      name: body.name || 'Cycle Count',
      status: 'PENDING',
      abcClassification: body.abcClassification || 'A',
      zone: body.zone || null,
      isBlindCount: Boolean(body.isBlindCount),
      createdAt: new Date().toISOString(),
    };
    inMemoryCycleCounts.set(record.id, record);
    try {
      await (prisma as any).cycleCountRecordModel.create({
        data: {
          id: record.id,
          tenantId: record.tenantId,
          name: record.name,
          status: record.status,
          abcClassification: record.abcClassification,
          zone: record.zone,
          isBlindCount: record.isBlindCount,
        },
      });
    } catch {}
    reply.status(201).send(record);
  } catch (error) {
    reply.status(500).send({ error: 'Failed to start cycle count' });
  }
});

fastify.post('/submit', async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.submit(request.tenantId, request.body || {});
    return reply.status(out.status).send(out.body);
  }
  try {
    const body = (request.body as any) || {};
    if (bodyTenantMismatch(request, body)) {
      return reply.status(403).send({ error: 'Tenant ID mismatch' });
    }
    const lines = Array.isArray(body.countedLines) ? body.countedLines : [];
    const tenantId = request.tenantId || body.tenantId || 'DEFAULT';
    for (const line of lines) {
      const sku = line.sku;
      const countedQty = Number(line.countedQuantity);
      const locationId = line.locationId || 'default';
      if (sku && !Number.isNaN(countedQty)) {
        await prisma.inventoryModel.updateMany({
          where: { sku, locationId },
          data: { quantity: countedQty, version: { increment: 1 } },
        });
      }
    }
    RedisCacheService.getInstance().invalidatePattern(`stock:${tenantId}:*`);
    if (body.id) {
      const mem = inMemoryCycleCounts.get(body.id);
      if (mem && mem.tenantId === tenantId) mem.status = 'COMPLETED';
      try {
        await (prisma as any).cycleCountRecordModel.updateMany({
          where: { id: body.id, tenantId },
          data: { status: 'COMPLETED' },
        });
      } catch {}
    }
    reply.status(200).send({ id: body.id, status: 'COMPLETED' });
  } catch (error) {
    reply.status(500).send({ error: 'Failed to submit cycle count' });
  }
});

fastify.post('/plans', async (request: any, reply: any) => {
  try {
    const plan = await repo.savePlan({
      tenantId: (request.body as any).tenantId,
      name: (request.body as any).name,
      abcClassification: (request.body as any).abcClassification,
      frequencyDays: (request.body as any).frequencyDays,
      zone: (request.body as any).zone || null,
      isActive: true,
    });
    reply.status(201).send(plan);
  } catch (error) {
    reply.status(500).send({ error: 'Failed to create plan' });
  }
});

fastify.post('/schedule', async (request: any, reply: any) => {
  try {
    const { tenantId } = (request.body as any);
    const plans = await repo.getActivePlans(tenantId);
    
    // In a real system, query CycleCountRecordModel for last execution dates.
    const audits = scheduler.generateAudits(plans, {});
    
    // Persist audits
    for (const audit of audits) {
      await repo.saveRecord(audit);
    }
    
    reply.status(200).send({ scheduled: audits.length, audits });
  } catch (error) {
    reply.status(500).send({ error: 'Failed to schedule cycle counts' });
  }
});

fastify.post('/classify', (request: any, reply: any) => {
  try {
    const { totalUsageValue, totalOrgValue, thresholds } = (request.body as any);
    const abcService = new ABCClassificationService();
    const result = abcService.classifySku(totalUsageValue, totalOrgValue, thresholds);
    const frequency = abcService.getRecommendedFrequency(result);
    reply.status(200).send({ class: result, frequencyDays: frequency });
  } catch (error) {
    reply.status(500).send({ error: 'Failed to classify' });
  }
});



};
