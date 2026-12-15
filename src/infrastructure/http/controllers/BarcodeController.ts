import crypto from "crypto";
import { FastifyRequest, FastifyReply, FastifyPluginAsync } from "fastify";
import { prisma } from "../../database/prisma";
import { IBarcodeRepository } from "../../../domain/repositories/IBarcodeRepository";
import { BarcodeRegistry } from "../../../domain/barcode/services/BarcodeRegistry";
import { InternalBarcodeGenerator } from "../../../domain/barcode/services/InternalBarcodeGenerator";
import {
  BarcodeScanDispatcher,
  ScanContext,
} from "../../../domain/barcode/services/BarcodeScanDispatcher";
import { Barcode } from "../../../domain/barcode/valueObjects/Barcode";
import { BarcodeSymbology } from "../../../domain/barcode/enums/BarcodeSymbology";
import { BarcodeSource } from "../../../domain/barcode/enums/BarcodeSource";
import { DomainException } from "../../../domain/exceptions/DomainException";
import { WebSocketManager } from "../../websocket/WebSocketManager";
import { Logger } from "../../../infrastructure/logging/logger";
import { RedisCacheService } from "../../cache/RedisCacheService";
import { requireTenantId } from "../../database/tenantContext";
import { getCanonicalRuntime } from "../../canonical/CanonicalStorageRuntime";
import {
  CanonicalStockMutationHandler,
  IDEMPOTENCY_KEY_HEADER,
  stockMutationsUseCanonicalStorage,
} from "../../canonical/CanonicalStockMutationHandler";
import {
  idempotentLegacyHandler,
  LegacyStockMutationGuard,
} from "../../idempotency/LegacyStockMutationGuard";


export class BarcodeController {
  static async assign(request: any, reply: any) {
    try {
      const barcodeRepo = (request.server as any).barcodeRepository as IBarcodeRepository;
      const { variantId, sku, symbology, barcodeValue, source, isPrimary, makePrimary } =
        (request.body as any);

      const targetId = sku || variantId;
      if (!targetId || !symbology || !barcodeValue || !source) {
        return reply
          .status(400)
          .send({ error: "Missing required assignment fields." });
      }

      const symbologyMap: Record<string, BarcodeSymbology> = {
        code128: BarcodeSymbology.CODE_128,
        code_128: BarcodeSymbology.CODE_128,
        ean13: BarcodeSymbology.EAN_13,
        ean_13: BarcodeSymbology.EAN_13,
        upca: BarcodeSymbology.UPC_A,
        upc_a: BarcodeSymbology.UPC_A,
        qr: BarcodeSymbology.QR,
      };
      const normalizedSymbology = symbologyMap[String(symbology).toLowerCase()] || (symbology as BarcodeSymbology);
      const sourceMap: Record<string, BarcodeSource> = {
        manual: BarcodeSource.Internal,
        internal: BarcodeSource.Internal,
        supplier: BarcodeSource.Supplier,
        gs1: BarcodeSource.GS1,
      };
      const normalizedSource = sourceMap[String(source).toLowerCase()] || (source as BarcodeSource);

      const set = await barcodeRepo.findSetForVariant(targetId);
      const barcode = new Barcode(normalizedSymbology, barcodeValue);

      set.assign(barcode, normalizedSource, Boolean(isPrimary ?? makePrimary ?? false));
      await barcodeRepo.saveSet(set);

      reply
        .status(200)
        .send({
          message: "Barcode assigned successfully.",
          variantId,
          barcodeValue,
        });
    } catch (error: any) {
      if (error instanceof DomainException) {
        Logger.error({ context: "BarcodeController", message: "An error occurred", error: error.message });
        reply.status(400).send({ error: "A domain error occurred while processing the request.", type: error.name });
      } else {
        Logger.error({ context: "BarcodeController", message: "An error occurred", error: error });
        reply.status(500).send({ error: "Internal server error" });
      }
    }
  }

  static async generate(request: any, reply: any) {
    try {
      const barcodeRepo = (request.server as any).barcodeRepository as IBarcodeRepository;
      const { variantId } = (request.body as any)
      // Tenant comes from the token; a body tenantId naming another tenant is refused by authMiddleware.
      const tenantId = requireTenantId(request);

      if (!variantId) {
        return reply.status(400).send({ error: "Missing variantId parameter." });
      }

      const registry = new BarcodeRegistry(barcodeRepo);
      const generator = new InternalBarcodeGenerator(registry);
      const barcode = await generator.generate(
        variantId,
        tenantId,
      );

      reply.status(200).send({ barcodeValue: barcode.value });
    } catch (error: any) {
      Logger.error({ context: "BarcodeController", message: "An error occurred", error: error });
      reply.status(500).send({ error: "Internal server error" });
    }
  }

  static async scan(request: any, reply: any) {
    if (stockMutationsUseCanonicalStorage()) {
      return BarcodeController.canonicalScan(request, reply);
    }
    return idempotentLegacyScan(request, reply);
  }

  /**
   * Legacy (Prisma) scan. Accepts the client's body ({ barcodeValue, context, scannedAmount,
   * locationId }) as well as the older { rawScan, context, payload: { amount, locationId } }.
   * A receiving scan adds stock and a POS scan removes it; with an idempotency key the scan is
   * applied once (see idempotentLegacyScan).
   */
  static async legacyScan(request: any, reply: any) {
    try {
      const barcodeRepo = (request.server as any).barcodeRepository as IBarcodeRepository;
      const { rawScan, context, payload } = normalizeLegacyScanBody(request.body);

      if (!rawScan || !context) {
        return reply
          .status(400)
          .send({ error: "Missing rawScan or scan context." });
      }

      const registry = new BarcodeRegistry(barcodeRepo);

      // If we just want to resolve the variantId
      const variantId = await registry.resolve(rawScan);

      // We also attempt to run dispatcher routing
      // The dispatcher is intentionally instantiated and dispatched here
      // to route scans to appropriate workflow handlers if registered.
      const dispatcher = new BarcodeScanDispatcher(registry);

      let handled = false;
      try {
        await dispatcher.dispatch(rawScan, context as ScanContext, payload || {});
        handled = true;
      } catch (err: any) {
        // If no explicit handler is registered for this context, that's okay, we swallow the error
        // to maintain backward compatibility with the previously mock-registered "handled" flow.
        if (typeof err.message !== "string" || !err.message.includes("No handler registered")) {
          throw err;
        }
      }

      // A POS scan removes stock and a receiving scan adds it, for the resolved SKU/variant.
      const tenantId = requireTenantId(request as any);
      const scanContext = String(context).toLowerCase();
      if ((scanContext === "pos" || scanContext === "receiving") && payload && Number(payload.amount) > 0) {
        const loc = payload.locationId || "default";
        const amount = Number(payload.amount);
        let resolvedSku = variantId;
        try {
          const variant = await prisma.productVariantModel.findUnique({ where: { id: variantId } });
          if (variant?.sku) resolvedSku = variant.sku;
        } catch {}
        if (scanContext === "pos") {
          // Never drive stock negative: only a row holding enough stock is decremented.
          const updated = await prisma.inventoryModel.updateMany({
            where: { sku: resolvedSku, locationId: loc, quantity: { gte: amount } },
            data: { quantity: { decrement: amount }, version: { increment: 1 } },
          });
          if (updated.count === 0) {
            return reply.status(409).send({ error: `Insufficient stock for ${resolvedSku} at ${loc}` });
          }
        } else {
          const updated = await prisma.inventoryModel.updateMany({
            where: { sku: resolvedSku, locationId: loc },
            data: { quantity: { increment: amount }, version: { increment: 1 } },
          });
          if (updated.count === 0) {
            await prisma.inventoryModel.create({
              data: { id: crypto.randomUUID(), sku: resolvedSku, locationId: loc, quantity: amount },
            });
          }
        }
        RedisCacheService.getInstance().invalidatePattern(`stock:${tenantId}:*`);
        handled = true;
      }

      // Broadcast via WebSocket to the tenant
      WebSocketManager.broadcastToTenant(tenantId, {
        type: "barcode_scanned",
        rawScan,
        scanValue: rawScan,
        context,
        variantId,
        status: "success",
        payload: payload || {},
        time: new Date().toISOString()
      });

      reply.status(200).send({
        message: "Scan processed.",
        variantId,
        context,
        dispatched: handled,
      });
    } catch (error: any) {
      if (
        error instanceof DomainException ||
        (typeof error?.message === "string" && error.message.includes("not registered"))
      ) {
        Logger.error({ context: "BarcodeController", message: error instanceof DomainException ? error.message : error });
        reply.status(404).send({ error: "Not registered" });
      } else {
        Logger.error({ context: "BarcodeController", message: "An error occurred", error: error });
        reply.status(500).send({ error: "Internal server error" });
      }
    }
  }

  /**
   * STORAGE_MODE=canonical: the scan moves stock in the shared schema under the request's
   * idempotency key, so a replayed offline scan is applied once.
   */
  private static async canonicalScan(request: any, reply: any) {
    const runtime = getCanonicalRuntime();
    if (!runtime) {
      return reply.status(503).send({ error: "Canonical storage mode is not enabled (STORAGE_MODE!=canonical)" });
    }
    const tenantId = typeof request.user?.tenantId === "string" ? request.user.tenantId.trim() : "";
    const result = await new CanonicalStockMutationHandler(runtime.catalogStock).scan(
      tenantId,
      request.headers?.[IDEMPOTENCY_KEY_HEADER],
      request.body || {}
    );
    if (result.status === 200 && !result.body.replayed) {
      WebSocketManager.broadcastToTenant(tenantId, {
        type: "barcode_scanned",
        rawScan: result.body.barcodeValue,
        scanValue: result.body.barcodeValue,
        context: result.body.context,
        variantId: result.body.variantId,
        status: "success",
        payload: { quantityChange: result.body.quantityChange, locationId: result.body.locationId },
        time: new Date().toISOString(),
      });
    }
    if (result.headers) reply.headers(result.headers);
    return reply.status(result.status).send(result.body);
  }

  static async list(request: any, reply: any) {
    try {
      const records = await prisma.barcodeAssignmentModel.findMany();
      reply.status(200).send(records);
    } catch (error: any) {
      Logger.error({ context: "BarcodeController", message: "An error occurred", error: error });
      reply.status(500).send({ error: "Internal server error" });
    }
  }
}

/** Maps the client's scan body onto the legacy { rawScan, context, payload } shape. */
export function normalizeLegacyScanBody(body: any): { rawScan: any; context: any; payload: any } {
  const b = body || {};
  const payload = { ...(b.payload || {}) };
  if (payload.amount === undefined && b.scannedAmount !== undefined) payload.amount = b.scannedAmount;
  if (payload.locationId === undefined && b.locationId !== undefined) payload.locationId = b.locationId;
  const hasPayload = b.payload !== undefined || Object.keys(payload).length > 0;
  return {
    rawScan: b.rawScan ?? b.barcodeValue,
    context: b.context,
    payload: hasPayload ? payload : undefined,
  };
}

const idempotentLegacyScan = idempotentLegacyHandler(
  (request, reply) => BarcodeController.legacyScan(request, reply),
  (request) => {
    const { rawScan, context, payload } = normalizeLegacyScanBody(request.body);
    return {
      op: "scan",
      barcode: rawScan,
      context: String(context ?? "").toLowerCase(),
      amount: payload?.amount === undefined ? null : Number(payload.amount),
      locationId: payload?.locationId || "default",
    };
  },
  {
    guard: () => new LegacyStockMutationGuard((prisma as any).stockMutationKeyModel),
    tenantOf: (request) => requireTenantId(request),
  },
);
