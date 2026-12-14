import { SerialController } from "../../../../src/infrastructure/http/controllers/SerialController";
import { SerializedInventoryService } from "../../../../src/domain/serial/services/SerializedInventoryService";
import { DomainException } from "../../../../src/domain/exceptions/DomainException";
import { prisma } from "../../../../src/infrastructure/database/prisma";
import { Logger } from "../../../../src/infrastructure/logging/logger";

jest.mock("../../../../src/infrastructure/database/prisma", () => ({
  prisma: {
    serializedItemModel: {
      findMany: jest.fn(),
    },
  },
}));

class TestDomainException extends DomainException {}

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

describe("SerialController coverage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("register, receive, sell, acceptReturn, and restock cover validation, success, and error paths", async () => {
    const server: any = { serializedItemRepository: {}, inventoryRepository: {} };

    // register
    const reg400 = makeReply();
    await SerialController.register({ tenantId: "t1", server, body: { serialNumber: "SN-1" } }, reg400);
    expect(reg400.statusCode).toBe(400);

    jest.spyOn(SerializedInventoryService.prototype, "register").mockResolvedValueOnce({
      id: "si-1",
      serialNumber: { value: "SN-1" },
    } as any);
    const reg201 = makeReply();
    await SerialController.register(
      { tenantId: "t1", server, body: { serialNumber: "SN-1", variantId: "V1", locationId: "LOC-1", actorId: "u1" } },
      reg201
    );
    expect(reg201.statusCode).toBe(201);

    jest.spyOn(SerializedInventoryService.prototype, "register").mockRejectedValueOnce(new TestDomainException("dup"));
    const regDom = makeReply();
    await SerialController.register(
      { tenantId: "t1", server, body: { serialNumber: "SN-1", variantId: "V1", locationId: "LOC-1", actorId: "u1" } },
      regDom
    );
    expect(regDom.statusCode).toBe(400);

    jest.spyOn(SerializedInventoryService.prototype, "register").mockRejectedValueOnce(new Error("db"));
    const reg500 = makeReply();
    await SerialController.register(
      { tenantId: "t1", server, body: { serialNumber: "SN-1", variantId: "V1", locationId: "LOC-1", actorId: "u1" } },
      reg500
    );
    expect(reg500.statusCode).toBe(500);

    // receive
    const rec400 = makeReply();
    await SerialController.receive({ tenantId: "t1", server, body: { serialNumber: "SN-1" } }, rec400);
    expect(rec400.statusCode).toBe(400);

    jest.spyOn(SerializedInventoryService.prototype, "receive").mockResolvedValueOnce(undefined as any);
    const rec200 = makeReply();
    await SerialController.receive(
      { tenantId: "t1", server, body: { serialNumber: "SN-1", locationId: "LOC-1", purchaseOrderId: "PO-1", actorId: "u1" } },
      rec200
    );
    expect(rec200.statusCode).toBe(200);

    jest.spyOn(SerializedInventoryService.prototype, "receive").mockRejectedValueOnce(new Error("serial not found"));
    const recNotFound = makeReply();
    await SerialController.receive(
      { tenantId: "t1", server, body: { serialNumber: "SN-1", locationId: "LOC-1", purchaseOrderId: "PO-1", actorId: "u1" } },
      recNotFound
    );
    expect(recNotFound.statusCode).toBe(400);

    jest.spyOn(SerializedInventoryService.prototype, "receive").mockRejectedValueOnce(new Error("boom"));
    const rec500 = makeReply();
    await SerialController.receive(
      { tenantId: "t1", server, body: { serialNumber: "SN-1", locationId: "LOC-1", purchaseOrderId: "PO-1", actorId: "u1" } },
      rec500
    );
    expect(rec500.statusCode).toBe(500);

    // sell
    const sell400 = makeReply();
    await SerialController.sell({ tenantId: "t1", server, body: {} }, sell400);
    expect(sell400.statusCode).toBe(400);

    jest.spyOn(SerializedInventoryService.prototype, "sell").mockResolvedValueOnce(undefined as any);
    const sell200 = makeReply();
    await SerialController.sell({ tenantId: "t1", server, body: { serialNumber: "SN-1", saleId: "S-1", actorId: "u1" } }, sell200);
    expect(sell200.statusCode).toBe(200);

    jest.spyOn(SerializedInventoryService.prototype, "sell").mockRejectedValueOnce(new TestDomainException("invalid"));
    const sellDom = makeReply();
    await SerialController.sell({ tenantId: "t1", server, body: { serialNumber: "SN-1", saleId: "S-1", actorId: "u1" } }, sellDom);
    expect(sellDom.statusCode).toBe(400);

    jest.spyOn(SerializedInventoryService.prototype, "sell").mockRejectedValueOnce(new Error("boom"));
    const sell500 = makeReply();
    await SerialController.sell({ tenantId: "t1", server, body: { serialNumber: "SN-1", saleId: "S-1", actorId: "u1" } }, sell500);
    expect(sell500.statusCode).toBe(500);

    // acceptReturn
    const ret400 = makeReply();
    await SerialController.acceptReturn({ tenantId: "t1", server, body: {} }, ret400);
    expect(ret400.statusCode).toBe(400);

    jest.spyOn(SerializedInventoryService.prototype, "acceptReturn").mockResolvedValueOnce(undefined as any);
    const ret200 = makeReply();
    await SerialController.acceptReturn({ tenantId: "t1", server, body: { serialNumber: "SN-1", referenceId: "R-1", actorId: "u1" } }, ret200);
    expect(ret200.statusCode).toBe(200);

    jest.spyOn(SerializedInventoryService.prototype, "acceptReturn").mockRejectedValueOnce(new Error("boom"));
    const ret500 = makeReply();
    await SerialController.acceptReturn({ tenantId: "t1", server, body: { serialNumber: "SN-1", returnId: "R-1", actorId: "u1" } }, ret500);
    expect(ret500.statusCode).toBe(500);

    // restock
    const rst400 = makeReply();
    await SerialController.restock({ tenantId: "t1", server, body: {} }, rst400);
    expect(rst400.statusCode).toBe(400);

    jest.spyOn(SerializedInventoryService.prototype, "restock").mockResolvedValueOnce(undefined as any);
    const rst200 = makeReply();
    await SerialController.restock({ tenantId: "t1", server, body: { serialNumber: "SN-1", returnId: "R-1", actorId: "u1" } }, rst200);
    expect(rst200.statusCode).toBe(200);

    jest.spyOn(SerializedInventoryService.prototype, "restock").mockRejectedValueOnce(new Error("boom"));
    const rst500 = makeReply();
    await SerialController.restock({ tenantId: "t1", server, body: { serialNumber: "SN-1", referenceId: "R-1", actorId: "u1" } }, rst500);
    expect(rst500.statusCode).toBe(500);
  });

  it("getHistory and list cover all branches", async () => {
    const findBySerial = jest.fn();
    const server: any = { serializedItemRepository: { findBySerial } };

    // A tenantId query parameter never chooses the tenant: the authenticated one is used.
    findBySerial.mockResolvedValueOnce(null);
    const hOtherTenant = makeReply();
    await SerialController.getHistory({ tenantId: "t1", server, params: { serialNumber: "SN-1" }, query: { tenantId: "other" } }, hOtherTenant);
    expect(findBySerial).toHaveBeenLastCalledWith(expect.anything(), "t1");
    expect(hOtherTenant.statusCode).toBe(404);

    const hMissingParam = makeReply();
    await SerialController.getHistory({ tenantId: "t1", server, params: {} }, hMissingParam);
    expect(hMissingParam.statusCode).toBe(400);

    findBySerial.mockResolvedValueOnce(null);
    const h404 = makeReply();
    await SerialController.getHistory({ tenantId: "t1", server, params: { serialNumber: "SN-404" }, query: { tenantId: "t1" } }, h404);
    expect(h404.statusCode).toBe(404);

    findBySerial.mockResolvedValueOnce({
      id: "si-1",
      serialNumber: { value: "SN-1" },
      variantId: "V1",
      status: "IN_STOCK",
      locationId: "LOC-1",
      history: [{ from: "PENDING", to: "IN_STOCK", reason: "rcvd", actor: "u1", referenceId: "PO-1", occurredAt: new Date() }],
    });
    const h200 = makeReply();
    await SerialController.getHistory({ tenantId: "t1", server, params: { serialNumber: "SN-1" } }, h200);
    expect(h200.statusCode).toBe(200);
    expect(h200.body.history).toHaveLength(1);

    findBySerial.mockRejectedValueOnce(new Error("fail"));
    const h500 = makeReply();
    await SerialController.getHistory({ tenantId: "t1", server, params: { serialNumber: "SN-1" } }, h500);
    expect(h500.statusCode).toBe(500);

    // list
    (prisma.serializedItemModel.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: "si-1",
        serialNumber: "SN-1",
        sku: "SKU-1",
        status: "IN_STOCK",
        locationId: "LOC-1",
        tenantId: "t1",
        registeredAt: new Date(),
        transitions: [{ fromStatus: "PENDING", toStatus: "IN_STOCK", reason: "r", actorId: "u1", referenceId: null, transitionedAt: new Date() }],
      },
    ]);
    const l200 = makeReply();
    await SerialController.list({}, l200);
    expect(l200.statusCode).toBe(200);
    expect(l200.body[0].history).toHaveLength(1);

    (prisma.serializedItemModel.findMany as jest.Mock).mockRejectedValueOnce(new Error("db"));
    const l500 = makeReply();
    await SerialController.list({}, l500);
    expect(l500.statusCode).toBe(500);
  });
});
