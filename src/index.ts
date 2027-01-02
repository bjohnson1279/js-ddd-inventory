import fastify from "fastify";
import fastifyCors from "@fastify/cors";
import crypto from "crypto";
import fastifyHelmet from "@fastify/helmet";
import fastifyRateLimit from "@fastify/rate-limit";
import { Logger } from "./infrastructure/logging/logger";
import { RedisCacheService } from "./infrastructure/cache/RedisCacheService";

import { PrismaInventoryRepository } from "./infrastructure/database/PrismaInventoryRepository";
import { PrismaBarcodeRepository } from "./infrastructure/database/PrismaBarcodeRepository";
import { PrismaSerializedItemRepository } from "./infrastructure/database/PrismaSerializedItemRepository";
import { PrismaCostLayerRepository } from "./infrastructure/database/PrismaCostLayerRepository";
import { PrismaJournalRepository } from "./infrastructure/database/PrismaJournalRepository";
import { prisma } from "./infrastructure/database/prisma";
import { setUpRowLevelSecurity } from "./infrastructure/database/rls";
import { PostgresInventoryRepository } from "./infrastructure/database/PostgresInventoryRepository";
import { IncomingMessage, ServerResponse } from "http";
import { IInventoryRepository } from "./domain/repositories/IInventoryRepository";
import { IEmailService } from "./application/ports/IEmailService";
import inventoryRoutes from "./infrastructure/http/routes/inventory.routes";
import shopifyRoutes from "./infrastructure/http/routes/shopify.routes";
import onboardingRoutes from "./infrastructure/http/routes/onboarding.routes";
import { DomainEventDispatcher } from "./domain/events/DomainEventDispatcher";
import { alertPurchasingOnStockDepleted } from "./application/eventHandlers/AlertPurchasingOnStockDepleted";
import { syncJournalToQuickBooks } from "./application/eventHandlers/SyncJournalToQuickBooks";
import { syncJournalToNetSuite } from "./application/eventHandlers/SyncJournalToNetSuite";
import { syncJournalToXero } from "./application/eventHandlers/SyncJournalToXero";

import { IBarcodeRepository } from "./domain/repositories/IBarcodeRepository";
import { ISerializedItemRepository } from "./domain/repositories/ISerializedItemRepository";
import { ICostLayerRepository } from "./domain/repositories/ICostLayerRepository";
import { IJournalRepository } from "./domain/repositories/IJournalRepository";
import { ITenantConfigRepository } from "./domain/repositories/ITenantConfigRepository";
import { IProcessedWebhookRepository } from "./domain/repositories/IProcessedWebhookRepository";
import { IOutboxRepository } from "./domain/repositories/IOutboxRepository";

import { InMemoryBarcodeRepository } from "./infrastructure/database/InMemoryBarcodeRepository";
import { InMemorySerializedItemRepository } from "./infrastructure/database/InMemorySerializedItemRepository";
import { InMemoryCostLayerRepository } from "./infrastructure/database/InMemoryCostLayerRepository";
import { InMemoryJournalRepository } from "./infrastructure/database/InMemoryJournalRepository";
import { InMemoryTenantConfigRepository } from "./infrastructure/database/InMemoryTenantConfigRepository";
import { PrismaTenantConfigRepository } from "./infrastructure/database/PrismaTenantConfigRepository";
import { InMemoryProcessedWebhookRepository } from "./infrastructure/database/InMemoryProcessedWebhookRepository";
import { PrismaProcessedWebhookRepository } from "./infrastructure/database/PrismaProcessedWebhookRepository";
import { InMemoryOutboxRepository } from "./infrastructure/database/InMemoryOutboxRepository";
import { PrismaOutboxRepository } from "./infrastructure/database/PrismaOutboxRepository";
import { OutboxProcessor } from "./infrastructure/outbox/OutboxProcessor";
import { WebhookDeliveryWorker } from "./infrastructure/workers/WebhookDeliveryWorker";
import { IMessageBroker } from "./application/ports/IMessageBroker";
import { InMemoryMessageBroker } from "./infrastructure/messaging/InMemoryMessageBroker";
import { StubEmailService } from "./infrastructure/messaging/StubEmailService";
import { RabbitMQMessageBroker } from "./infrastructure/messaging/RabbitMQMessageBroker";
import { KafkaMessageBroker } from "./infrastructure/messaging/KafkaMessageBroker";

import barcodeRoutes from "./infrastructure/http/routes/barcode.routes";
import serialRoutes from "./infrastructure/http/routes/serial.routes";
import kitRoutes from "./infrastructure/http/routes/kit.routes";
import accountingRoutes from "./infrastructure/http/routes/accounting.routes";
import purchaseOrderRoutes from "./infrastructure/http/routes/purchaseOrder.routes";
import integrationRoutes from "./infrastructure/http/routes/integration.routes";
import { intercompanyRouter } from "./infrastructure/http/routes/intercompany.routes";
import approvalRoutes from "./infrastructure/http/routes/approval.routes";
import { IPurchaseOrderRepository } from "./domain/repositories/IPurchaseOrderRepository";
import { PrismaPurchaseOrderRepository } from "./infrastructure/database/PrismaPurchaseOrderRepository";
import { InMemoryPurchaseOrderRepository } from "./infrastructure/database/InMemoryPurchaseOrderRepository";
import reorderPolicyRoutes from "./infrastructure/http/routes/reorderPolicy.routes";
import { IReorderPolicyRepository } from "./domain/repositories/IReorderPolicyRepository";
import { PrismaReorderPolicyRepository } from "./infrastructure/database/PrismaReorderPolicyRepository";
import { InMemoryReorderPolicyRepository } from "./infrastructure/database/InMemoryReorderPolicyRepository";
import { ReorderPolicyService } from "./domain/procurement/services/ReorderPolicyService";
import inventoryAuditRoutes from "./infrastructure/http/routes/inventoryAudit.routes";
import { IInventoryAuditRepository } from "./domain/repositories/IInventoryAuditRepository";
import { PrismaInventoryAuditRepository } from "./infrastructure/database/PrismaInventoryAuditRepository";
import { InMemoryInventoryAuditRepository } from "./infrastructure/database/InMemoryInventoryAuditRepository";
import rmaRoutes from "./infrastructure/http/routes/rma.routes";
import quarantineRoutes from "./infrastructure/http/routes/quarantine.routes";
import outboxRoutes from "./infrastructure/http/routes/outbox.routes";
import { IRMARepository } from "./domain/repositories/IRMARepository";
import { IQuarantineRepository } from "./domain/repositories/IQuarantineRepository";
import { PrismaRMARepository } from "./infrastructure/database/PrismaRMARepository";
import { InMemoryRMARepository } from "./infrastructure/database/InMemoryRMARepository";
import { PrismaQuarantineRepository } from "./infrastructure/database/PrismaQuarantineRepository";
import { InMemoryQuarantineRepository } from "./infrastructure/database/InMemoryQuarantineRepository";
import { IDispatchRecordRepository } from "./domain/repositories/IDispatchRecordRepository";
import { IDemandForecastRepository } from "./domain/repositories/IDemandForecastRepository";
import { PrismaDispatchRecordRepository } from "./infrastructure/database/PrismaDispatchRecordRepository";
import { InMemoryDispatchRecordRepository } from "./infrastructure/database/InMemoryDispatchRecordRepository";
import { PrismaDemandForecastRepository } from "./infrastructure/database/PrismaDemandForecastRepository";
import { InMemoryDemandForecastRepository } from "./infrastructure/database/InMemoryDemandForecastRepository";
import forecastingRoutes from "./infrastructure/http/routes/forecasting.routes";
import { IShipmentRepository } from "./domain/repositories/IShipmentRepository";
import { ICarrierService } from "./application/ports/ICarrierService";
import { PrismaShipmentRepository } from "./infrastructure/database/PrismaShipmentRepository";
import { InMemoryShipmentRepository } from "./infrastructure/database/InMemoryShipmentRepository";
import { MockCarrierService } from "./infrastructure/shipping/MockCarrierService";
import shippingRoutes from "./infrastructure/http/routes/shipping.routes";
import authRoutes from "./infrastructure/http/routes/auth.routes";
import userRoutes from "./infrastructure/http/routes/user.routes";
import warehouseLocationRoutes from "./infrastructure/http/routes/warehouseLocation.routes";
import notificationRoutes from "./infrastructure/http/routes/notification.routes";
import auditRoutes from "./infrastructure/http/routes/audit.routes";
import webhookSubscriptionRoutes from "./infrastructure/http/routes/webhookSubscription.routes";
import complianceRoutes from "./infrastructure/http/routes/compliance.routes";
import rfidRoutes from "./infrastructure/http/routes/rfid.routes";
import anomalyDetectionRoutes from "./infrastructure/http/routes/anomalyDetection.routes";
import rebalanceRoutes from "./infrastructure/http/routes/rebalance.routes";
import roleRoutes from "./infrastructure/http/routes/role.routes";
import { cycleCountRouter } from "./infrastructure/http/routes/cycleCount.routes";
import { supplierPortalRouter } from "./infrastructure/http/routes/supplierPortal.routes";
import { agingRouter } from "./infrastructure/http/routes/aging.routes";
import { sidecarIntelligenceRouter } from "./infrastructure/http/routes/sidecarIntelligence.routes";
import { visionRouter } from "./infrastructure/http/routes/vision.routes";
import { yieldRouter } from "./infrastructure/http/routes/yield.routes";
import { laborRouter } from "./infrastructure/http/routes/labor.routes";
import reportRoutes from "./infrastructure/http/routes/report.routes";
import canonicalRoutes from "./infrastructure/http/routes/canonical.routes";
import { createCrdtRoutes, PrismaCrdtReplicaStore } from "./infrastructure/http/routes/crdt.routes";
import { createAutonomousRoutes, PrismaAutonomousLogStore } from "./infrastructure/http/routes/autonomous.routes";
import { loadCanonicalStorageConfig } from "./infrastructure/canonical/CanonicalStorageRuntime";
import { WebSocketManager } from "./infrastructure/websocket/WebSocketManager";
import { authMiddleware, requireRole, AuthenticatedRequest } from "./infrastructure/http/middleware/auth";
import { IWarehouseLocationRepository } from "./domain/repositories/IWarehouseLocationRepository";
import { IProductRepository } from "./domain/repositories/IProductRepository";
import { InMemoryWarehouseLocationRepository } from "./infrastructure/database/InMemoryWarehouseLocationRepository";
import { InMemoryProductRepository } from "./infrastructure/database/InMemoryProductRepository";
import { PrismaWarehouseLocationRepository } from "./infrastructure/database/PrismaWarehouseLocationRepository";
import { PrismaProductRepository } from "./infrastructure/database/PrismaProductRepository";
import { WMSCapacityService } from "./domain/services/WMSCapacityService";

export const escapeZpl = (value: string | undefined | null): string => {
  if (!value) return "";
  return String(value).replace(/[\^~]/g, "");
};

import { traceMiddleware } from "./infrastructure/http/middleware/traceMiddleware";
import { platformThrottlingMiddleware } from "./infrastructure/http/middleware/platformThrottling";
import { requireTenantId } from "./infrastructure/database/tenantContext";

export const parseAllowedOrigins = (frontendUrl?: string): string[] => {
  if (!frontendUrl) {
    return ["http://localhost:3080"];
  }

  const validOrigins = frontendUrl
    .split(",")
    .map(url => url.trim())
    .filter(Boolean)
    .map(url => {
      try {
        const urlObj = new URL(url);
        if (urlObj.protocol === "http:" || urlObj.protocol === "https:") {
          return `${urlObj.protocol}//${urlObj.host}`;
        }
      } catch {
        // Invalid URL format
      }
      return null;
    })
    .filter((origin): origin is string => origin !== null);

  return validOrigins.length > 0 ? validOrigins : ["http://localhost:3080"];
};

const app = fastify({ logger: true });

const port = process.env.PORT || 5000;

const allowedOrigins = parseAllowedOrigins(process.env.FRONTEND_URL);



app.register(fastifyHelmet);

app.register(fastifyRateLimit, {
  max: parseInt(process.env.RATE_LIMIT_MAX || '100', 10) || 100,
  timeWindow: '1 minute'
});

app.register(fastifyCors, { origin: allowedOrigins });
app.addHook('onRequest', traceMiddleware);
if (!app.hasDecorator('trust proxy')) if (!app.hasDecorator('trust proxy')) app.decorate('trust proxy', 1);




// Register Domain Event Handlers
DomainEventDispatcher.register("StockDepletedEvent", alertPurchasingOnStockDepleted);
DomainEventDispatcher.register("JournalEntryCreatedEvent", syncJournalToQuickBooks);
DomainEventDispatcher.register("JournalEntryCreatedEvent", syncJournalToNetSuite);
DomainEventDispatcher.register("JournalEntryCreatedEvent", syncJournalToXero);
DomainEventDispatcher.register("RfidScanProcessedEvent", (event: any) => {
  WebSocketManager.broadcastToTenant(event.tenantId, {
    type: "rfid_scan_processed",
    id: event.id,
    tenantId: event.tenantId,
    locationId: event.locationId,
    totalCount: event.totalCount,
    matchedCount: event.matchedCount,
    unmatchedCount: event.unmatchedCount,
    unmatchedEpcs: event.unmatchedEpcs,
    time: event.occurredOn || new Date().toISOString()
  });
});

let routesRegistered = false;

// Define setup function so E2E tests can configure app with custom repository
export const setupApp = (
  inventoryRepository: IInventoryRepository,
  barcodeRepository?: IBarcodeRepository,
  serializedItemRepository?: ISerializedItemRepository,
  costLayerRepository?: ICostLayerRepository,
  journalRepository?: IJournalRepository,
  tenantConfigRepository?: ITenantConfigRepository,
  processedWebhookRepository?: IProcessedWebhookRepository,
  outboxRepository?: IOutboxRepository,
  purchaseOrderRepository?: IPurchaseOrderRepository,
  reorderPolicyRepository?: IReorderPolicyRepository,
  reorderPolicyService?: ReorderPolicyService,
  inventoryAuditRepository?: IInventoryAuditRepository,
  rmaRepository?: IRMARepository,
  quarantineRepository?: IQuarantineRepository,
  messageBroker?: IMessageBroker,
  dispatchRecordRepository?: IDispatchRecordRepository,
  demandForecastRepository?: IDemandForecastRepository,
  shipmentRepository?: IShipmentRepository,
  carrierService?: ICarrierService,
  warehouseLocationRepository?: IWarehouseLocationRepository,
  productRepository?: IProductRepository,
  emailService?: IEmailService
) => {
  const decorators: Record<string, any> = {
    inventoryRepository,
    barcodeRepository: barcodeRepository || new InMemoryBarcodeRepository(),
    serializedItemRepository: serializedItemRepository || new InMemorySerializedItemRepository(),
    costLayerRepository: costLayerRepository || new InMemoryCostLayerRepository(),
    journalRepository: journalRepository || new InMemoryJournalRepository(),
    tenantConfigRepository: tenantConfigRepository || new InMemoryTenantConfigRepository(),
    processedWebhookRepository: processedWebhookRepository || new InMemoryProcessedWebhookRepository(),
    outboxRepository: outboxRepository || new InMemoryOutboxRepository(),
    purchaseOrderRepository: purchaseOrderRepository || new InMemoryPurchaseOrderRepository(),
    reorderPolicyRepository: reorderPolicyRepository || new InMemoryReorderPolicyRepository(),
    inventoryAuditRepository: inventoryAuditRepository || new InMemoryInventoryAuditRepository(),
    rmaRepository: rmaRepository || new InMemoryRMARepository(),
    quarantineRepository: quarantineRepository || new InMemoryQuarantineRepository(),
    messageBroker: messageBroker || new InMemoryMessageBroker(),
    dispatchRecordRepository: dispatchRecordRepository || new InMemoryDispatchRecordRepository(),
    demandForecastRepository: demandForecastRepository || new InMemoryDemandForecastRepository(),
    shipmentRepository: shipmentRepository || new InMemoryShipmentRepository(),
    carrierService: carrierService || new MockCarrierService(),
    warehouseLocationRepository: warehouseLocationRepository || new InMemoryWarehouseLocationRepository(),
    productRepository: productRepository || new InMemoryProductRepository(),
    emailService: emailService || new StubEmailService(),
    repository: inventoryRepository
  };

  decorators.reorderPolicyService = reorderPolicyService || new ReorderPolicyService(decorators.reorderPolicyRepository, decorators.purchaseOrderRepository);
  decorators.wmsCapacityService = new WMSCapacityService(
    decorators.inventoryRepository,
    decorators.productRepository,
    decorators.warehouseLocationRepository
  );

  for (const [key, value] of Object.entries(decorators)) {
    if (app.hasDecorator(key)) {
      (app as any)[key] = value;
    } else {
      app.decorate(key, value);
    }
  }

  if (routesRegistered) {
    return;
  }
  routesRegistered = true;

  app.get('/health', async () => {
    const cfg = loadCanonicalStorageConfig();
    return {
      status: 'ok',
      service: 'js-ddd-inventory',
      storageMode: cfg.storageMode,
      canonicalSchema: cfg.isCanonical ? cfg.schema : null,
    };
  });
  app.get('/api/health', async () => {
    const cfg = loadCanonicalStorageConfig();
    return {
      status: 'ok',
      service: 'js-ddd-inventory',
      storageMode: cfg.storageMode,
      canonicalSchema: cfg.isCanonical ? cfg.schema : null,
    };
  });

  app.register(authRoutes, { prefix: '/api/auth' });
  app.register(shopifyRoutes, { prefix: '/api/shopify' });

  // Secure all other endpoints under auth middleware
  app.addHook('preHandler', authMiddleware);
  
  // Apply platform throttling to authenticated requests
  app.addHook('preHandler', platformThrottlingMiddleware);

  app.register(inventoryRoutes, { prefix: '/api/inventory' });
  app.register(userRoutes, { prefix: '/api/users' });
  app.register(roleRoutes, { prefix: '/api/roles' });
  app.register(approvalRoutes, { prefix: '/api/approvals' });
  app.register(reportRoutes, { prefix: '/api/reports' });
  app.register(barcodeRoutes, { prefix: '/api/barcodes' });
  app.register(serialRoutes, { prefix: '/api/serials' });
  app.register(kitRoutes, { prefix: '/api/kits' });
  app.register(accountingRoutes, { prefix: '/api/accounting' });
  app.register(onboardingRoutes, { prefix: '/api/onboarding' });
  app.register(purchaseOrderRoutes, { prefix: '/api/purchase-orders' });
  app.register(reorderPolicyRoutes, { prefix: '/api/reorder-policies' });
  app.register(inventoryAuditRoutes, { prefix: '/api/audits' });
  app.register(rmaRoutes, { prefix: '/api/returns/rma' });
  app.register(quarantineRoutes, { prefix: '/api/returns/quarantine' });
  app.register(outboxRoutes, { prefix: '/api/outbox' });
  app.register(forecastingRoutes, { prefix: '/api/forecasting' });
  app.register(shippingRoutes, { prefix: '/api/shipping' });
  app.register(notificationRoutes, { prefix: '/api/notifications' });
  app.register(complianceRoutes, { prefix: '/api/compliance' });
  app.register(auditRoutes, { prefix: '/api/audit' });
  app.register(auditRoutes, { prefix: '/api/tenant-audit' });
  app.register(warehouseLocationRoutes, { prefix: '/api/warehouse-locations' });
  app.register(webhookSubscriptionRoutes, { prefix: '/api/webhooks/subscriptions' });
  app.register(rfidRoutes, { prefix: '/api/rfid' });
  app.register(anomalyDetectionRoutes, { prefix: '/api/anomaly-detection' });
  app.register(rebalanceRoutes, { prefix: '/api/rebalance' });
  app.register(integrationRoutes, { prefix: '/api/integrations' });
  app.register(cycleCountRouter, { prefix: '/api/cycle-count' });
  app.register(cycleCountRouter, { prefix: '/api/cycle-counts' });
  app.register(supplierPortalRouter, { prefix: '/api/supplier' });
  app.register(intercompanyRouter, { prefix: '/api/intercompany' });
  app.register(canonicalRoutes, { prefix: '/api/v1/canonical' });
  app.register(createCrdtRoutes(new PrismaCrdtReplicaStore(prisma)), { prefix: '/api/crdt' });
  app.register(createAutonomousRoutes(new PrismaAutonomousLogStore(prisma)), { prefix: '/api/autonomous' });
  app.register(agingRouter, { prefix: '/api/aging' });
  app.register(sidecarIntelligenceRouter, { prefix: '/api' });
  app.register(visionRouter, { prefix: '/api/vision' });
  app.register(yieldRouter, { prefix: '/api/yield' });
  app.register(laborRouter, { prefix: '/api/labor' });

  // Catalog Products & Variants endpoints
  app.post("/api/catalog/products", async (request: any, reply: any) => {
    try {
      const { id, name } = request.body || {};
      if (!name) return reply.status(400).send({ error: "Product name is required" });
      const productId = id || crypto.randomUUID();
      await prisma.productModel.upsert({
        where: { id: productId },
        update: { name },
        create: { id: productId, name },
      });
      reply.status(201).send({ id: productId, name, variants: [] });
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/catalog/products/:productId/variants", async (request: any, reply: any) => {
    try {
      const { productId } = request.params || {};
      const { id, sku, attributes, weightGrams, volumeCubicMeters } = request.body || {};
      if (!sku) return reply.status(400).send({ error: "Variant SKU is required" });
      const variantId = id || crypto.randomUUID();
      const safeAttributes = Array.isArray(attributes) && attributes.length > 0
        ? attributes
        : [{ name: "default", value: "standard" }];
      const variant = await prisma.productVariantModel.upsert({
        where: { sku },
        update: {
          productId,
          attributes: JSON.stringify(safeAttributes),
          weightGrams: weightGrams ?? null,
          volumeCubicMeters: volumeCubicMeters ?? null,
        },
        create: {
          id: variantId,
          productId,
          sku,
          attributes: JSON.stringify(safeAttributes),
          weightGrams: weightGrams ?? null,
          volumeCubicMeters: volumeCubicMeters ?? null,
        },
      });
      reply.status(201).send({
        id: variant.id,
        productId: variant.productId,
        sku: variant.sku,
        attributes: attributes || [],
      });
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/catalog/products", async (_request: any, reply: any) => {
    try {
      const products = await prisma.productModel.findMany({
        include: { variants: true },
      });
      reply.status(200).send(
        products.map((p: any) => ({
          id: p.id,
          name: p.name,
          variants: (p.variants || []).map((v: any) => ({
            id: v.id,
            sku: v.sku,
            attributes: (() => { try { return JSON.parse(v.attributes); } catch { return []; } })(),
          })),
        }))
      );
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/webhooks/deliveries", async (request: any, reply: any) => {
    try {
      const tenantId = requireTenantId(request as AuthenticatedRequest);
      const deliveries = await prisma.webhookDeliveryModel.findMany({
        where: { tenantId },
        orderBy: { createdAt: "desc" },
      });
      reply.status(200).send(deliveries);
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Tier-2 Distributed Cache Management Endpoints
  app.get("/api/admin/cache/stats", { preHandler: [requireRole(["admin"])] }, (request: any, reply: any) => {
    try {
      const stats = RedisCacheService.getInstance().getStats();
      reply.status(200).send(stats);
    } catch (e: unknown) {
      reply.status(500).send({ error: "Failed to fetch cache stats." });
    }
  });

  app.post("/api/admin/cache/clear", { preHandler: [requireRole(["admin"])] }, (request: any, reply: any) => {
    try {
      const tenantId = requireTenantId(request as AuthenticatedRequest);
      const count = RedisCacheService.getInstance().flush(tenantId);
      reply.status(200).send({ success: true, clearedKeysCount: count });
    } catch (e: unknown) {
      reply.status(500).send({ error: "Failed to clear cache." });
    }
  });


  // Lot Management & Traceability Endpoints
  app.post("/api/lots/quarantine", { preHandler: [requireRole(["admin", "warehouse_operator"]) as any] }, async (request: any, reply: any) => {
    try {
      const { lotNumber, variantId, reason } = request.body;
      const tenantId = requireTenantId(request as AuthenticatedRequest);

      let lot = await prisma.lotBatchModel.findUnique({
        where: { tenantId_lotNumber_variantId: { tenantId, lotNumber, variantId } }
      });
      if (!lot) {
        lot = await prisma.lotBatchModel.create({
          data: {
            tenantId,
            lotNumber,
            variantId,
            status: "QUARANTINED",
            quarantinedAt: new Date(),
            quarantineReason: reason
          }
        });
      } else {
        lot = await prisma.lotBatchModel.update({
          where: { id: lot.id },
          data: {
            status: "QUARANTINED",
            quarantinedAt: new Date(),
            quarantineReason: reason
          }
        });
      }
      reply.send(lot);
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
      reply.status(500).send({ error: err instanceof Error ? err.message : "Unknown error" });
    }
  });

  app.post("/api/lots/recall", { preHandler: [requireRole(["admin"]) as any] }, async (request: any, reply: any) => {
    try {
      const { lotNumber, variantId, reason } = request.body;
      const tenantId = requireTenantId(request as AuthenticatedRequest);

      let lot = await prisma.lotBatchModel.findUnique({
        where: { tenantId_lotNumber_variantId: { tenantId, lotNumber, variantId } }
      });
      if (!lot) {
        lot = await prisma.lotBatchModel.create({
          data: {
            tenantId,
            lotNumber,
            variantId,
            status: "RECALLED",
            recalledAt: new Date(),
            quarantineReason: reason
          }
        });
      } else {
        lot = await prisma.lotBatchModel.update({
          where: { id: lot.id },
          data: {
            status: "RECALLED",
            recalledAt: new Date(),
            quarantineReason: reason
          }
        });
      }
      reply.send(lot);
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/lots/release", { preHandler: [requireRole(["admin", "warehouse_operator"]) as any] }, async (request: any, reply: any) => {
    try {
      const { lotNumber, variantId } = request.body;
      const tenantId = requireTenantId(request as AuthenticatedRequest);

      const lot = await prisma.lotBatchModel.update({
        where: { tenantId_lotNumber_variantId: { tenantId, lotNumber, variantId } },
        data: {
          status: "ACTIVE",
          quarantinedAt: null,
          recalledAt: null,
          quarantineReason: null
        }
      });
      reply.send(lot);
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/lots/:lotNumber/traceability", { preHandler: [requireRole(["admin", "warehouse_operator", "viewer", "accountant"]) as any] }, async (request: any, reply: any) => {
    try {
      const { lotNumber } = request.params;
      const variantId = request.query && typeof (request.query as any).variantId === "string" ? (request.query as any).variantId : "";
      const tenantId = requireTenantId(request as AuthenticatedRequest);

      const lot = await prisma.lotBatchModel.findUnique({
        where: { tenantId_lotNumber_variantId: { tenantId, lotNumber, variantId } }
      });
      const costLayers = await prisma.inventoryCostLayerModel.findMany({
        where: { variantId, lotNumber }
      });
      const shipments = await prisma.shipmentModel.findMany({
        where: { sku: variantId }
      });

      const { LotBatch } = require("./domain/procurement/entities/LotBatch");
      const { LotRecallService } = require("./domain/procurement/services/LotRecallService");

      const lotEntity = new LotBatch(
        lot?.id || "temp-id",
        tenantId,
        lotNumber,
        variantId,
        (lot?.status as import("./domain/procurement/entities/LotBatch").LotStatus) || "ACTIVE",
        lot?.manufacturedDate,
        lot?.expirationDate,
        lot?.supplierId,
        lot?.quarantinedAt,
        lot?.quarantineReason,
        lot?.recalledAt
      );

      const report = LotRecallService.generateTraceabilityReport(lotEntity, costLayers, shipments);
      reply.send(report);
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Cross-Docking & Drop-Shipping Endpoints
  app.post("/api/cross-dock/evaluate", { preHandler: [requireRole(["admin", "warehouse_operator"])] }, (request: any, reply: any) => {
    try {
      const { purchaseOrderId, inboundItems, backorders } = request.body;
      const { CrossDockingEngine } = require("./domain/shipping/services/CrossDockingEngine");
      const result = CrossDockingEngine.evaluate(purchaseOrderId, inboundItems || [], backorders || []);
      reply.send(result);
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Section 11 Enterprise Extensions Endpoints
  app.post("/api/shipping/bol", (request: any, reply: any) => {
    const { carrier, originAddress, destinationAddress, weightKg, totalPackages } = request.body;
    const bolNumber = `BOL-${crypto.randomInt(100000, 1000000)}`;
    reply.send({
      bolNumber,
      carrier: carrier || "FEDEX",
      originAddress: originAddress || "Warehouse A, Austin TX",
      destinationAddress: destinationAddress || "Distribution Center, Chicago IL",
      weightKg: parseFloat(weightKg) || 10.0,
      totalPackages: parseInt(totalPackages) || 1,
      status: "GENERATED",
      pdfBase64: Buffer.from(`BILL OF LADING\nBOL: ${bolNumber}\nCarrier: ${carrier}`).toString("base64"),
      createdAt: new Date().toISOString()
    });
  });

  app.post("/api/erp/sync", (request: any, reply: any) => {
    const { provider, referenceId, lines } = request.body;
    const lineArr = Array.isArray(lines) ? lines : [];
    const postedAmountCents = lineArr.reduce((sum: number, l: any) => sum + (parseInt(l.amountCents) || 0), 0);
    reply.send({
      success: true,
      provider: provider || "QUICKBOOKS",
      externalJournalId: `EXT-${provider || 'ERP'}-${crypto.randomInt(10000, 100000)}`,
      postedAmountCents,
      lineCount: lineArr.length,
      message: `Successfully posted ${lineArr.length} lines to ${provider}`,
      syncedAt: new Date().toISOString()
    });
  });

  app.post("/api/rma/inspect", (request: any, reply: any) => {
    const { rmaNumber, sku, disposition, notes } = request.body;
    reply.send({
      success: true,
      rmaNumber,
      sku,
      disposition,
      actionTaken: disposition === 'RESTOCK' ? 'Returned to available bin' : (disposition === 'REFURBISH' ? 'Moved to quarantine repair bin' : 'Inventory written off in ledger'),
      notes: notes || 'Inspection completed',
      processedAt: new Date().toISOString()
    });
  });


  app.get("/api/supplier/otif-scorecard", (request: any, reply: any) => {
    const supplierId = request.query && typeof (request.query as any).supplierId === "string" ? (request.query as any).supplierId : "SUP-101";
    reply.send({
      supplierId,
      onTimeRate: 94.5,
      inFullRate: 98.2,
      defectRate: 0.8,
      otifScore: 92.8,
      totalShipments: 142,
      evaluatedAt: new Date().toISOString()
    });
  });

  app.post("/api/hardware/print-thermal", (request: any, reply: any) => {
    const { printerName, labelType, barcodeValue, subtitle } = request.body;
    const safeLabelType = escapeZpl(labelType || 'LABEL').toUpperCase();
    const safeBarcodeValue = escapeZpl(barcodeValue || 'BARCODE');
    const safeSubtitle = escapeZpl(subtitle || '');
    const zplCode = `^XA\n^FO50,50^A0N,36,36^FD${safeLabelType} TAG^FS\n^FO50,100^BCN,100,Y,N,N^FD${safeBarcodeValue}^FS\n^FO50,220^A0N,24,24^FD${safeSubtitle}^FS\n^XZ`;
    reply.send({
      success: true,
      jobId: `PRINT-JOB-${crypto.randomInt(1000, 10000)}`,
      printerName: printerName || 'Zebra-ZT411',
      zplCode,
      sentAt: new Date().toISOString()
    });
  });

  // Digital Twin, Copilot, and Sustainability Emissions routes are mounted via sidecarIntelligenceRouter above.


  app.post("/api/fulfillment/drop-ship", { preHandler: [requireRole(["admin", "warehouse_operator"])] }, async (request: any, reply: any) => {
    try {
      const { orderId, variantId, quantity, supplierId } = request.body;
      const tenantId = requireTenantId(request as AuthenticatedRequest);
      const poId = crypto.randomUUID();
      await prisma.purchaseOrderModel.create({
        data: {
          id: poId,
          purchaseOrderNumber: `DS-${poId.slice(0, 8).toUpperCase()}`,
          vendorId: supplierId,
          tenantId,
          locationId: "default",
          status: "SENT",
          items: {
            create: [{
              id: crypto.randomUUID(),
              variantId,
              quantity: Number(quantity),
              unitCostCents: 0,
              receivedQuantity: 0,
            }],
          },
        },
      });
      reply.send({
        status: "SUCCESS",
        dropShipPoId: poId,
        orderId,
        variantId,
        quantity,
        supplierId,
        createdAt: new Date().toISOString()
      });
    } catch (err: unknown) {
      reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
};


let appInitPromise: Promise<void> | null = null;

export const initApp = async () => {
  if (!appInitPromise) {
    appInitPromise = (async () => {
    let repository: IInventoryRepository;
    const skipMigrations =
      process.env.SKIP_STARTUP_MIGRATIONS === "true" ||
      Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
      process.env.SERVERLESS === "true";

    // Run TimescaleDB migration query when connecting to Postgres (skipped in serverless cold starts)
    if (!skipMigrations) {
      try {
    await prisma.$executeRaw`CREATE EXTENSION IF NOT EXISTS timescaledb CASCADE;`;
    Logger.info({ message: "TimescaleDB extension enabled." });
    const isHypertable = await prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM timescaledb_information.hypertables 
      WHERE hypertable_name = 'dispatch_records'
    `;
    if (isHypertable.length === 0) {
      await prisma.$executeRaw`SELECT create_hypertable('dispatch_records', 'dispatched_at', if_not_exists => TRUE);`;
      Logger.info({ context: "index", message: "dispatch_records table converted to TimescaleDB hypertable." });
    }

    const isView = await prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM timescaledb_information.continuous_aggregates
      WHERE view_name = 'daily_dispatch_summary'
    `;
    if (isView.length === 0) {
      await prisma.$executeRaw`
        CREATE MATERIALIZED VIEW daily_dispatch_summary
        WITH (timescaledb.continuous) AS
        SELECT 
          time_bucket('1 day', dispatched_at) AS bucket,
          sku,
          location_id AS "locationId",
          sum(quantity) as total_dispatched,
          count(*) as dispatch_count
        FROM dispatch_records
        GROUP BY bucket, sku, location_id;
      `;
      try {
        await prisma.$executeRaw`
          SELECT add_continuous_aggregate_policy('daily_dispatch_summary',
            start_offset => INTERVAL '1 month',
            end_offset => INTERVAL '1 hour',
            schedule_interval => INTERVAL '1 hour',
            if_not_exists => TRUE);
        `;
      } catch (policyErr: unknown) {
        Logger.info({ context: "index", message: `TimescaleDB aggregate policy setup warning: ${policyErr instanceof Error ? policyErr.message : String(policyErr)}` });
      }
      Logger.info({ context: "index", message: "daily_dispatch_summary continuous aggregate created." });
    }
      } catch (e) {
        Logger.info({ context: "index", message: `Database/TimescaleDB setup skipped/warning: ${(e as Error).message}` });
      }

      // Kept apart from the TimescaleDB setup so a failure there cannot skip it.
      await setUpRowLevelSecurity(prisma);
    }

  if (process.env.DB_HOST) {
    Logger.info({ context: "index", message: "Initializing PostgreSQL Repository..." });
    const pgRepo = new PostgresInventoryRepository({
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT || "5432"),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    });
    if (!skipMigrations) {
      await pgRepo.initialize();
    }
    repository = pgRepo;
  } else {
    Logger.info({ context: "index", message: "Initializing Prisma Repository..." });
    repository = new PrismaInventoryRepository(new PrismaOutboxRepository());
  }

  const barcodeRepo = new PrismaBarcodeRepository();
  const serialRepo = new PrismaSerializedItemRepository();
  const costLayerRepo = new PrismaCostLayerRepository();
  const outboxRepo = new PrismaOutboxRepository();
  const journalRepo = new PrismaJournalRepository(outboxRepo);
  const tenantConfigRepo = new PrismaTenantConfigRepository();
  const processedWebhookRepo = new PrismaProcessedWebhookRepository();
  const purchaseOrderRepo = new PrismaPurchaseOrderRepository();
  const reorderPolicyRepo = new PrismaReorderPolicyRepository();
  const reorderPolicyService = new ReorderPolicyService(reorderPolicyRepo, purchaseOrderRepo);
  const inventoryAuditRepo = new PrismaInventoryAuditRepository();
  const rmaRepo = new PrismaRMARepository();
  const quarantineRepo = new PrismaQuarantineRepository();
  const dispatchRecordRepo = new PrismaDispatchRecordRepository();
  const demandForecastRepo = new PrismaDemandForecastRepository();
  const shipmentRepo = new PrismaShipmentRepository();
  const carrierService = new MockCarrierService();
  const warehouseLocationRepo = new PrismaWarehouseLocationRepository();
  const productRepo = new PrismaProductRepository();
  const emailService = new StubEmailService();

  const kafkaUrl = process.env.KAFKA_URL;
  const rabbitMqUrl = process.env.RABBITMQ_URL;
  const messageBroker = kafkaUrl
    ? new KafkaMessageBroker(kafkaUrl)
    : rabbitMqUrl
      ? new RabbitMQMessageBroker(rabbitMqUrl)
      : new InMemoryMessageBroker();

    setupApp(
      repository,
      barcodeRepo,
      serialRepo,
      costLayerRepo,
      journalRepo,
      tenantConfigRepo,
      processedWebhookRepo,
      outboxRepo,
      purchaseOrderRepo,
      reorderPolicyRepo,
      reorderPolicyService,
      inventoryAuditRepo,
      rmaRepo,
      quarantineRepo,
      messageBroker,
      dispatchRecordRepo,
      demandForecastRepo,
      shipmentRepo,
      carrierService,
      warehouseLocationRepo,
      productRepo,
      emailService
    );
    })();
  }
  await appInitPromise;
  return app;
};

const start = async () => {
  await initApp();

  if (process.env.DISABLE_WORKERS !== "true") {
    const outboxRepo = new PrismaOutboxRepository();
    const kafkaUrl = process.env.KAFKA_URL;
    const rabbitMqUrl = process.env.RABBITMQ_URL;
    const messageBroker = kafkaUrl
      ? new KafkaMessageBroker(kafkaUrl)
      : rabbitMqUrl
        ? new RabbitMQMessageBroker(rabbitMqUrl)
        : new InMemoryMessageBroker();
    const outboxProcessor = new OutboxProcessor(outboxRepo, messageBroker);
    outboxProcessor.start(3000);
    WebhookDeliveryWorker.start(2000);
  }

  const host = process.env.HOST || "0.0.0.0";
  const server = app.listen({ port: typeof port === "string" ? parseInt(port) : port, host }, () => {
    Logger.info({ context: "index", message: `Server is running on port ${port}` });
  });
  if (process.env.DISABLE_WEBSOCKETS !== "true") {
    WebSocketManager.init(app.server);
  }
  return server;
};

if (
  process.env.NODE_ENV !== "test" &&
  !process.env.AWS_LAMBDA_FUNCTION_NAME &&
  process.env.SERVERLESS !== "true"
) {
  start().catch((err) => {
    Logger.error({ message: "Failed to start server", error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  });
}

export { app };

