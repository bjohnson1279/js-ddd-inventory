import { IReorderPolicyRepository } from "../../repositories/IReorderPolicyRepository";
import { IPurchaseOrderRepository } from "../../repositories/IPurchaseOrderRepository";
import { CreatePurchaseOrder } from "../../../application/useCases/CreatePurchaseOrder";
import { DomainEventDispatcher } from "../../events/DomainEventDispatcher";
import { ReorderPointReachedEvent } from "../../events/ReorderPointReachedEvent";
import { SKU } from "../../valueObjects/SKU";
import { Logger } from "../../../infrastructure/logging/logger";
import { normalizeTenantId, tenantLocalStorage } from "../../../infrastructure/database/tenantContext";
import { batchSave } from "../../../utils/batchSave";
import { ReorderPolicy } from "../aggregates/ReorderPolicy";

export class ReorderPolicyService {
  constructor(
    private readonly reorderPolicyRepository: IReorderPolicyRepository,
    private readonly poRepository: IPurchaseOrderRepository
  ) {}

  public async evaluatePolicies(
    tenantId: string,
    forecaster: any,
    inventoryRepo: any,
    windowDays: number = 30,
    locationId?: string
  ): Promise<{ sku: string; locationId: string; reorderPoint: number; triggered: boolean; reason?: string }[]> {
    // ⚡ Bolt: Push filtering logic down to the database using findAllByLocation instead of fetching everything in memory
    const policies = locationId && this.reorderPolicyRepository.findAllByLocation
      ? await this.reorderPolicyRepository.findAllByLocation(locationId)
      : await this.reorderPolicyRepository.findAll();
    const results: any[] = [];

    // Optimization: Bulk pre-fetch inventory to avoid N+1 queries.
    const skus = Array.from(new Set(policies.map(p => p.sku)));
    const allInventoryItems = [];
    if (inventoryRepo.findBySkus && skus.length > 0) {
      const uniqueLocations = Array.from(new Set(policies.map(p => p.locationId)));
      for (const locId of uniqueLocations) {
         const itemsForLoc = await inventoryRepo.findBySkus(skus, locId);
         allInventoryItems.push(...itemsForLoc);
      }
    } else {
      for (const policy of policies) {
          const inventoryItem = await inventoryRepo.findBySku(policy.sku, policy.locationId);
          if (inventoryItem) allInventoryItems.push(inventoryItem);
      }
    }
    const inventoryMap = new Map();
    for (const item of allInventoryItems) {
      if (item && item.sku) {
        inventoryMap.set(`${item.sku.getValue()}-${item.locationId}`, item);
      }
    }

    const policiesToSave: ReorderPolicy[] = [];

    for (const policy of policies) {
      let rop = policy.reorderPoint;
      if (policy.dynamicRopEnabled) {
        try {
          const newRop = await forecaster.forecastReorderPoint(
            policy.sku.getValue(),
            policy.locationId,
            5, // default leadTimeDays = 5
            policy.safetyStock,
            windowDays,
            tenantId
          );
          policy.updateReorderPoint(newRop);
          policiesToSave.push(policy);
          rop = newRop;
        } catch (error) {
          Logger.error({ context: "ReorderPolicyService", message: `Error forecasting ROP for SKU ${policy.sku.getValue()}:`, error: error });
        }
      }

      const skuStr = policy.sku.getValue();
      const inventoryItem = inventoryMap.get(`${skuStr}-${policy.locationId}`);
      const currentQty = inventoryItem ? inventoryItem.quantity.getValue() : 0;

      let triggered = false;
      let reason = "";

      if (policy.shouldReorder(currentQty)) {
        // Optimization: Push O(N) memory filtering down to the database for pending POs
        const pendingPos = await this.poRepository.findPendingByTenantAndLocationAndVariant(tenantId, policy.locationId, skuStr);
        const alreadyOrdered = pendingPos.some((po) =>
          po.items.some(
            (item) => item.variantId === skuStr && item.receivedQuantity < item.quantity
          )
        );

        if (!alreadyOrdered) {
          const createPoUseCase = new CreatePurchaseOrder(this.poRepository);
          const poNumber = `AUTO-REORDER-${skuStr}-${Date.now().toString(36).toUpperCase()}`;
          await createPoUseCase.execute({
            purchaseOrderNumber: poNumber,
            vendorId: "AUTO-SYSTEM-VENDOR",
            tenantId,
            locationId: policy.locationId,
            items: [
              {
                variantId: skuStr,
                quantity: policy.reorderQuantity,
                unitCostCents: 0,
              },
            ],
          });
          triggered = true;
        } else {
          reason = "Open purchase order already exists to prevent duplicate ordering";
        }
      }

      results.push({
        sku: skuStr,
        locationId: policy.locationId,
        reorderPoint: rop,
        triggered,
        reason
      });
    }

    if (policiesToSave.length > 0) {
      await batchSave(this.reorderPolicyRepository, policiesToSave);
    }

    return results;
  }

  public async checkPolicy(
    skuStr: string,
    locationId: string,
    currentQuantity: number,
    tenantId?: string
  ): Promise<void> {
    const sku = SKU.create(skuStr);
    const policy = await this.reorderPolicyRepository.findBySkuAndLocation(sku, locationId);
    if (!policy) return;

    if (policy.shouldReorder(currentQuantity)) {
      // 1. Emit Domain Event
      const event = new ReorderPointReachedEvent(
        skuStr,
        locationId,
        currentQuantity,
        policy.reorderPoint,
        policy.reorderQuantity
      );
      await DomainEventDispatcher.dispatch([event]);

      // Draft POs are tenant data: never write one without a known tenant.
      const resolvedTenantId = normalizeTenantId(tenantId) ?? normalizeTenantId(tenantLocalStorage.getStore());
      if (!resolvedTenantId) {
        Logger.warn({
          context: "ReorderPolicyService",
          message: `Skipping auto-reorder draft PO for ${skuStr} at ${locationId}: no tenant context`,
        });
        return;
      }

      // 2. Check if a draft/approved/sent purchase order already exists for this vendor/location and includes this sku
      // Optimization: Push O(N) memory filtering down to the database for pending POs
      const pendingPos = await this.poRepository.findPendingByTenantAndLocationAndVariant(resolvedTenantId, locationId, skuStr);
      const alreadyOrdered = pendingPos.some((po) =>
        po.items.some(
          (item) => item.variantId === skuStr && item.receivedQuantity < item.quantity
        )
      );

      if (!alreadyOrdered) {
        // Automatically create a draft purchase order!
        const createPoUseCase = new CreatePurchaseOrder(this.poRepository);
        const poNumber = `AUTO-REORDER-${skuStr}-${Date.now().toString(36).toUpperCase()}`;
        await createPoUseCase.execute({
          purchaseOrderNumber: poNumber,
          vendorId: "AUTO-SYSTEM-VENDOR",
          tenantId: resolvedTenantId,
          locationId,
          items: [
            {
              variantId: skuStr,
              quantity: policy.reorderQuantity,
              unitCostCents: 0, // In a real system, we'd look up the vendor agreement cost
            },
          ],
        });
      }
    }
  }
}
