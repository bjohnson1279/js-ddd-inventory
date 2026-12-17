import { ReorderPolicyService } from "../../../src/domain/procurement/services/ReorderPolicyService";
import { InMemoryReorderPolicyRepository } from "../../../src/infrastructure/database/InMemoryReorderPolicyRepository";
import { InMemoryPurchaseOrderRepository } from "../../../src/infrastructure/database/InMemoryPurchaseOrderRepository";
import { ReorderPolicy } from "../../../src/domain/procurement/aggregates/ReorderPolicy";
import { SKU } from "../../../src/domain/valueObjects/SKU";
import { DomainEventDispatcher } from "../../../src/domain/events/DomainEventDispatcher";
import { PurchaseOrderStatus } from "../../../src/domain/procurement/enums/PurchaseOrderStatus";
import { tenantLocalStorage } from "../../../src/infrastructure/database/tenantContext";

describe("ReorderPolicyService", () => {
  let reorderPolicyRepo: InMemoryReorderPolicyRepository;
  let poRepo: InMemoryPurchaseOrderRepository;
  let service: ReorderPolicyService;
  let dispatchSpy: jest.SpyInstance;

  beforeEach(() => {
    reorderPolicyRepo = new InMemoryReorderPolicyRepository();
    poRepo = new InMemoryPurchaseOrderRepository();
    service = new ReorderPolicyService(reorderPolicyRepo, poRepo);
    dispatchSpy = jest.spyOn(DomainEventDispatcher, "dispatch").mockResolvedValue();
  });

  afterEach(() => {
    dispatchSpy.mockRestore();
  });

  it("should do nothing if inventory quantity is above reorder point", async () => {
    const policy = new ReorderPolicy("p-1", SKU.create("SKU-1"), "warehouse-1", 5, 20, 2);
    await reorderPolicyRepo.save(policy);

    await service.checkPolicy("SKU-1", "warehouse-1", 10, "tenant-1");

    expect(dispatchSpy).not.toHaveBeenCalled();
    const pos = await poRepo.findAll();
    expect(pos.length).toBe(0);
  });

  it("should trigger event and create a draft purchase order if inventory falls below reorder point and no pending PO exists", async () => {
    const policy = new ReorderPolicy("p-1", SKU.create("SKU-1"), "warehouse-1", 5, 20, 2);
    await reorderPolicyRepo.save(policy);

    await service.checkPolicy("SKU-1", "warehouse-1", 4, "tenant-1");

    // Verify event is dispatched
    expect(dispatchSpy).toHaveBeenCalled();
    const dispatchedEvents = dispatchSpy.mock.calls[0][0];
    expect(dispatchedEvents.length).toBe(1);
    expect(dispatchedEvents[0].eventName).toBe("ReorderPointReachedEvent");
    expect(dispatchedEvents[0].sku).toBe("SKU-1");

    // Verify draft PO is created
    const pos = await poRepo.findAll();
    expect(pos.length).toBe(1);
    expect(pos[0].purchaseOrderNumber).toContain("AUTO-REORDER-SKU-1");
    expect(pos[0].status).toBe(PurchaseOrderStatus.Draft);
    expect(pos[0].items.length).toBe(1);
    expect(pos[0].items[0].variantId).toBe("SKU-1");
    expect(pos[0].items[0].quantity).toBe(20);
  });

  it("writes the auto-reorder draft PO to the request's tenant when the caller passes none", async () => {
    await reorderPolicyRepo.save(new ReorderPolicy("p-1", SKU.create("SKU-1"), "warehouse-1", 5, 20, 2));

    await tenantLocalStorage.run("tenant-ctx", () => service.checkPolicy("SKU-1", "warehouse-1", 4));

    const pos = await poRepo.findAll();
    expect(pos.length).toBe(1);
    expect(pos[0].tenantId).toBe("tenant-ctx");
  });

  it("emits the reorder event but writes no draft PO when no tenant is known", async () => {
    await reorderPolicyRepo.save(new ReorderPolicy("p-1", SKU.create("SKU-1"), "warehouse-1", 5, 20, 2));

    await service.checkPolicy("SKU-1", "warehouse-1", 4);

    expect(dispatchSpy).toHaveBeenCalled();
    expect(await poRepo.findAll()).toHaveLength(0);
  });

  it("should trigger event but NOT create duplicate PO if a pending PO already exists for the SKU and location", async () => {
    const policy = new ReorderPolicy("p-1", SKU.create("SKU-1"), "warehouse-1", 5, 20, 2);
    await reorderPolicyRepo.save(policy);

    // Seed existing sent PO
    const poUseCase = new (require("../../../src/application/useCases/CreatePurchaseOrder").CreatePurchaseOrder)(poRepo);
    const po = await poUseCase.execute({
      purchaseOrderNumber: "PO-EXISTING",
      vendorId: "vendor-1",
      tenantId: "tenant-1",
      locationId: "warehouse-1",
      items: [{ variantId: "SKU-1", quantity: 50, unitCostCents: 1000 }]
    });
    po.approve();
    po.send();
    await poRepo.save(po);

    await service.checkPolicy("SKU-1", "warehouse-1", 4, "tenant-1");

    // Verify event is dispatched
    expect(dispatchSpy).toHaveBeenCalled();

    // Verify no new PO is created (still only 1 PO)
    const pos = await poRepo.findAll();
    expect(pos.length).toBe(1);
  });

  it("should dynamically calculate ROP and trigger replenishment during evaluation", async () => {
    const policy = new ReorderPolicy("p-1", SKU.create("SKU-1"), "warehouse-1", 5, 20, 2, true);
    await reorderPolicyRepo.save(policy);

    // Mock forecaster
    const mockForecaster = {
      forecastReorderPoint: jest.fn().mockResolvedValue(15)
    };

    // Mock inventory repo
    const mockInventoryRepo = {
      findBySku: jest.fn().mockResolvedValue({
        quantity: { getValue: () => 10 } // 10 < 15, should trigger reorder
      })
    };

    const results = await service.evaluatePolicies("tenant-1", mockForecaster, mockInventoryRepo);

    // Verify ROP was updated
    const updatedPolicy = await reorderPolicyRepo.findBySkuAndLocation(SKU.create("SKU-1"), "warehouse-1");
    expect(updatedPolicy?.reorderPoint).toBe(15);

    // Verify PO draft was created
    const pos = await poRepo.findAll();
    expect(pos.length).toBe(1);
    expect(results[0].triggered).toBe(true);
    expect(results[0].reorderPoint).toBe(15);
  });

  it("should batch save updated policies using saveMany when available", async () => {
    const policy1 = new ReorderPolicy("p-1", SKU.create("SKU-1"), "warehouse-1", 5, 20, 2, true);
    const policy2 = new ReorderPolicy("p-2", SKU.create("SKU-2"), "warehouse-1", 5, 20, 2, true);
    await reorderPolicyRepo.save(policy1);
    await reorderPolicyRepo.save(policy2);

    const saveManySpy = jest.spyOn(reorderPolicyRepo, "saveMany");
    const saveSpy = jest.spyOn(reorderPolicyRepo, "save");

    const mockForecaster = {
      forecastReorderPoint: jest.fn().mockResolvedValue(25)
    };
    const mockInventoryRepo = {
      findBySku: jest.fn().mockResolvedValue(null)
    };

    await service.evaluatePolicies("tenant-1", mockForecaster, mockInventoryRepo);

    expect(saveManySpy).toHaveBeenCalledTimes(1);
    expect(saveManySpy).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ reorderPoint: 25 }),
      expect.objectContaining({ reorderPoint: 25 })
    ]));
    // save should not have been called inside the loop during evaluation
    expect(saveSpy).not.toHaveBeenCalled();

    const updated1 = await reorderPolicyRepo.findBySkuAndLocation(SKU.create("SKU-1"), "warehouse-1");
    const updated2 = await reorderPolicyRepo.findBySkuAndLocation(SKU.create("SKU-2"), "warehouse-1");
    expect(updated1?.reorderPoint).toBe(25);
    expect(updated2?.reorderPoint).toBe(25);
  });

  it("should fall back to sequential save if saveMany is not supported by repository", async () => {
    const policy1 = new ReorderPolicy("p-1", SKU.create("SKU-1"), "warehouse-1", 5, 20, 2, true);
    await reorderPolicyRepo.save(policy1);

    // Override saveMany to undefined to simulate a repository without saveMany
    (reorderPolicyRepo as any).saveMany = undefined;
    const saveSpy = jest.spyOn(reorderPolicyRepo, "save");

    const mockForecaster = {
      forecastReorderPoint: jest.fn().mockResolvedValue(30)
    };
    const mockInventoryRepo = {
      findBySku: jest.fn().mockResolvedValue(null)
    };

    await service.evaluatePolicies("tenant-1", mockForecaster, mockInventoryRepo);

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const updated = await reorderPolicyRepo.findBySkuAndLocation(SKU.create("SKU-1"), "warehouse-1");
    expect(updated?.reorderPoint).toBe(30);
  });
});
