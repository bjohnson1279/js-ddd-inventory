import { WarehouseLocationController } from "../../../../src/infrastructure/http/controllers/WarehouseLocationController";
import { WarehouseLocation } from "../../../../src/domain/product/entities/WarehouseLocation";
import { LocationId } from "../../../../src/domain/valueObjects/LocationId";
import { PutawaySuggester } from "../../../../src/domain/services/PutawaySuggester";
import { PickingRouteOptimizer } from "../../../../src/domain/services/PickingRouteOptimizer";
import { SlottingOptimizer } from "../../../../src/domain/services/SlottingOptimizer";
import { prisma } from "../../../../src/infrastructure/database/prisma";
import { Logger } from "../../../../src/infrastructure/logging/logger";

jest.mock("../../../../src/infrastructure/database/prisma", () => ({
  prisma: {
    warehouseLocationModel: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    inventoryModel: {
      findMany: jest.fn(),
    },
  },
}));

function makeReply() {
  const reply: any = {
    statusCode: 200,
    body: undefined as any,
    status: jest.fn(function (code: number) {
      reply.statusCode = code;
      return reply;
    }),
    send: jest.fn(function (payload: any) {
      reply.body = payload;
      return reply;
    }),
  };
  return reply;
}

describe("WarehouseLocationController coverage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("save, list, and delete cover path/explicit creation and error branches", async () => {
    const repo = {
      save: jest.fn().mockResolvedValue(undefined),
      findAll: jest.fn().mockResolvedValue([
        new WarehouseLocation(new LocationId("WH1-Z1-A01-R01-S01-B01"), "WH1", "Z1", "A01", "R01", "S01", "B01", 10000, 5, 1, 2, 1, 1),
      ]),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const server: any = { warehouseLocationRepository: repo };

    const rPath = makeReply();
    await WarehouseLocationController.save(
      { server, body: { path: "WH1-Z1-A01-R01-S01-B01", maxWeightGrams: 10000, maxVolumeCubicMeters: 5, gridX: 2, gridY: 3, width: 2, height: 2 } },
      rPath
    );
    expect(rPath.statusCode).toBe(200);

    const rExplicit = makeReply();
    await WarehouseLocationController.save(
      { server, body: { warehouseId: "WH1", zone: "Z1", aisle: "A02", rack: "R01", shelf: "S01", bin: "B01", maxWeightGrams: 8000, maxVolumeCubicMeters: 4 } },
      rExplicit
    );
    expect(rExplicit.statusCode).toBe(200);

    repo.save.mockRejectedValueOnce(new Error("bad"));
    const rSaveErr = makeReply();
    await WarehouseLocationController.save(
      { server, body: { path: "WH1-Z1-A01-R01-S01-B01", maxWeightGrams: 10000, maxVolumeCubicMeters: 5 } },
      rSaveErr
    );
    expect(rSaveErr.statusCode).toBe(400);

    const rList = makeReply();
    await WarehouseLocationController.list({ server }, rList);
    expect(rList.statusCode).toBe(200);
    expect(rList.body).toHaveLength(1);

    repo.findAll.mockRejectedValueOnce(new Error("db"));
    const rListErr = makeReply();
    await WarehouseLocationController.list({ server }, rListErr);
    expect(rListErr.statusCode).toBe(500);

    const rDel = makeReply();
    await WarehouseLocationController.delete({ server, params: { id: "WH1-Z1-A01-R01-S01-B01" } }, rDel);
    expect(rDel.statusCode).toBe(200);

    repo.delete.mockRejectedValueOnce(new Error("fail"));
    const rDelErr = makeReply();
    await WarehouseLocationController.delete({ server, params: { id: "WH1-Z1-A01-R01-S01-B01" } }, rDelErr);
    expect(rDelErr.statusCode).toBe(400);
  });

  it("suggestPutaway, optimizePickRoute, and suggestSlotting cover primary and fallback paths", async () => {
    const server: any = { inventoryRepository: {}, productRepository: {}, warehouseLocationRepository: {} };

    const rPut400 = makeReply();
    await WarehouseLocationController.suggestPutaway({ server, body: { sku: "SKU-1" } }, rPut400);
    expect(rPut400.statusCode).toBe(400);

    // Putaway returns suggestions and appends newest bin
    jest.spyOn(PutawaySuggester.prototype, "suggestPutaway").mockResolvedValueOnce([{ locationId: "LOC-1", quantity: 5 }] as any);
    (prisma.warehouseLocationModel.findFirst as jest.Mock).mockResolvedValueOnce({
      id: "LOC-NEW",
      maxWeightGrams: 5000,
      maxVolumeCubicMeters: 2,
    });
    const rPutOk = makeReply();
    await WarehouseLocationController.suggestPutaway({ server, body: { sku: "SKU-1", quantity: 5 } }, rPutOk);
    expect(rPutOk.statusCode).toBe(200);
    expect(rPutOk.body).toHaveLength(2);

    // Putaway returns empty array
    jest.spyOn(PutawaySuggester.prototype, "suggestPutaway").mockResolvedValueOnce([] as any);
    const rPutEmpty = makeReply();
    await WarehouseLocationController.suggestPutaway({ server, body: { sku: "SKU-1", quantity: 5 } }, rPutEmpty);
    expect(rPutEmpty.statusCode).toBe(200);
    expect(rPutEmpty.body).toEqual([]);

    // Putaway throws -> fallback to newest bin
    jest.spyOn(PutawaySuggester.prototype, "suggestPutaway").mockRejectedValueOnce(new Error("no variant"));
    (prisma.warehouseLocationModel.findFirst as jest.Mock).mockResolvedValueOnce({
      id: "LOC-FALLBACK",
      maxWeightGrams: 5000,
      maxVolumeCubicMeters: 2,
    });
    const rPutFb = makeReply();
    await WarehouseLocationController.suggestPutaway({ server, body: { sku: "SKU-1", quantity: 3 } }, rPutFb);
    expect(rPutFb.statusCode).toBe(200);
    expect(rPutFb.body[0].locationId).toBe("LOC-FALLBACK");

    // Putaway throws and no newest bin -> 400
    jest.spyOn(PutawaySuggester.prototype, "suggestPutaway").mockRejectedValueOnce(new Error("no variant"));
    (prisma.warehouseLocationModel.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const rPutFail = makeReply();
    await WarehouseLocationController.suggestPutaway({ server, body: { sku: "SKU-1", quantity: 3 } }, rPutFail);
    expect(rPutFail.statusCode).toBe(400);

    // optimizePickRoute with skus (found + missing fallback) and invalid body
    (prisma.inventoryModel.findMany as jest.Mock).mockResolvedValueOnce([{ sku: "SKU-1", locationId: "LOC-1" }]);
    (prisma.warehouseLocationModel.findFirst as jest.Mock).mockResolvedValueOnce({ id: "LOC-FIRST" });
    jest.spyOn(PickingRouteOptimizer.prototype, "optimizeRoute").mockResolvedValueOnce([{ sku: "SKU-1" }] as any);
    const rPick = makeReply();
    await WarehouseLocationController.optimizePickRoute({ server, body: { skus: ["SKU-1", "SKU-2"] } }, rPick);
    expect(rPick.statusCode).toBe(200);

    const rPick400 = makeReply();
    await WarehouseLocationController.optimizePickRoute({ server, body: {} }, rPick400);
    expect(rPick400.statusCode).toBe(400);

    jest.spyOn(PickingRouteOptimizer.prototype, "optimizeRoute").mockRejectedValueOnce(new Error("opt err"));
    const rPickErr = makeReply();
    await WarehouseLocationController.optimizePickRoute({ server, body: { items: [] } }, rPickErr);
    expect(rPickErr.statusCode).toBe(400);

    // suggestSlotting: primary non-empty, fallback aisle heuristic, and error
    jest.spyOn(SlottingOptimizer.prototype, "generateSuggestions").mockResolvedValueOnce([{ sku: "SKU-1" }] as any);
    const rSlot1 = makeReply();
    await WarehouseLocationController.suggestSlotting({}, rSlot1);
    expect(rSlot1.statusCode).toBe(200);

    jest.spyOn(SlottingOptimizer.prototype, "generateSuggestions").mockResolvedValueOnce([] as any);
    (prisma.warehouseLocationModel.findMany as jest.Mock).mockResolvedValueOnce([
      { id: "LOC-A01", warehouseId: "WH1", aisle: "A01" },
      { id: "LOC-A10", warehouseId: "WH1", aisle: "A10" },
    ]);
    (prisma.inventoryModel.findMany as jest.Mock).mockResolvedValueOnce([
      { sku: "SKU-FAR", locationId: "LOC-A10", quantity: 10 },
      { sku: "SKU-ORPHAN", locationId: "LOC-UNKNOWN", quantity: 5 },
    ]);
    const rSlotFb = makeReply();
    await WarehouseLocationController.suggestSlotting({}, rSlotFb);
    expect(rSlotFb.statusCode).toBe(200);
    expect(rSlotFb.body[0].recommendedLocationId).toBe("LOC-A01");

    jest.spyOn(SlottingOptimizer.prototype, "generateSuggestions").mockRejectedValueOnce(new Error("boom"));
    const rSlotErr = makeReply();
    await WarehouseLocationController.suggestSlotting({}, rSlotErr);
    expect(rSlotErr.statusCode).toBe(400);
  });
});
