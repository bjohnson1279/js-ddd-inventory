import { ShippingController } from "../../../../src/infrastructure/http/controllers/ShippingController";
import { DomainException } from "../../../../src/domain/exceptions/DomainException";
import { Logger } from "../../../../src/infrastructure/logging/logger";
import { CalculateShippingRates } from "../../../../src/application/useCases/CalculateShippingRates";
import { PurchaseShippingLabel } from "../../../../src/application/useCases/PurchaseShippingLabel";
import { UpdateShipmentStatus } from "../../../../src/application/useCases/UpdateShipmentStatus";
import { RouteOrder } from "../../../../src/application/useCases/RouteOrder";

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

describe("ShippingController coverage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("getRates validates query params, returns 200, and handles DomainException/Error", async () => {
    const server: any = { carrierService: {} };

    const rBadType = makeReply();
    await ShippingController.getRates({ server, query: { sku: 123, address: "NY" } }, rBadType);
    expect(rBadType.statusCode).toBe(400);

    const rMissing = makeReply();
    await ShippingController.getRates({ server, query: { sku: "SKU-1" } }, rMissing);
    expect(rMissing.statusCode).toBe(400);

    const rBadQty = makeReply();
    await ShippingController.getRates({ server, query: { sku: "SKU-1", address: "NY", quantity: "0" } }, rBadQty);
    expect(rBadQty.statusCode).toBe(400);

    jest.spyOn(CalculateShippingRates.prototype, "execute").mockResolvedValueOnce([{ carrier: "UPS", rateCents: 1200 }] as any);
    const rOk = makeReply();
    await ShippingController.getRates({ server, query: { sku: "SKU-1", address: "123 Main", quantity: "2" } }, rOk);
    expect(rOk.statusCode).toBe(200);

    jest.spyOn(CalculateShippingRates.prototype, "execute").mockRejectedValueOnce(new TestDomainException("bad addr"));
    const rDom = makeReply();
    await ShippingController.getRates({ server, query: { sku: "SKU-1", address: "bad" } }, rDom);
    expect(rDom.statusCode).toBe(400);

    jest.spyOn(CalculateShippingRates.prototype, "execute").mockRejectedValueOnce(new Error("carrier down"));
    const r500 = makeReply();
    await ShippingController.getRates({ server, query: { sku: "SKU-1", address: "123 Main" } }, r500);
    expect(r500.statusCode).toBe(500);
  });

  it("purchaseLabel, getShipments, trackShipment, and routeOrder handle 200/201/400/500", async () => {
    const shipmentRepo = {
      findAll: jest.fn().mockResolvedValue([
        {
          id: "s1",
          sku: "SKU-1",
          quantity: 1,
          destinationAddress: "NY",
          carrier: "UPS",
          trackingNumber: "1Z123",
          labelUrl: "https://l",
          shippingRateCents: 999,
          status: "CREATED",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    };
    const server: any = {
      shipmentRepository: shipmentRepo,
      carrierService: {},
      inventoryRepository: {},
      dispatchRecordRepository: {},
      tenantConfigRepository: {},
      journalRepository: {},
      outboxRepository: {},
    };

    jest.spyOn(PurchaseShippingLabel.prototype, "execute").mockResolvedValueOnce({ shipmentId: "s1" } as any);
    const rBuy = makeReply();
    await ShippingController.purchaseLabel(
      { tenantId: "t1", server, body: { sku: "SKU-1", quantity: "2", destinationAddress: "NY", carrier: "UPS" } },
      rBuy
    );
    expect(rBuy.statusCode).toBe(201);

    jest.spyOn(PurchaseShippingLabel.prototype, "execute").mockRejectedValueOnce(new TestDomainException("no stock"));
    const rBuyDom = makeReply();
    await ShippingController.purchaseLabel({ tenantId: "t1", server, body: { sku: "SKU-1", quantity: "2" } }, rBuyDom);
    expect(rBuyDom.statusCode).toBe(400);

    jest.spyOn(PurchaseShippingLabel.prototype, "execute").mockRejectedValueOnce(new Error("fail"));
    const rBuy500 = makeReply();
    await ShippingController.purchaseLabel({ tenantId: "t1", server, body: { sku: "SKU-1", quantity: "2" } }, rBuy500);
    expect(rBuy500.statusCode).toBe(500);

    // getShipments
    const rList = makeReply();
    await ShippingController.getShipments({ server }, rList);
    expect(rList.statusCode).toBe(200);
    expect(rList.body).toHaveLength(1);

    shipmentRepo.findAll.mockRejectedValueOnce(new TestDomainException("dom"));
    const rListDom = makeReply();
    await ShippingController.getShipments({ server }, rListDom);
    expect(rListDom.statusCode).toBe(400);

    shipmentRepo.findAll.mockRejectedValueOnce(new Error("db"));
    const rList500 = makeReply();
    await ShippingController.getShipments({ server }, rList500);
    expect(rList500.statusCode).toBe(500);

    // trackShipment
    jest.spyOn(UpdateShipmentStatus.prototype, "execute").mockResolvedValueOnce(undefined as any);
    const rTrack = makeReply();
    await ShippingController.trackShipment({ server, params: { id: "s1" }, body: { status: "IN_TRANSIT" } }, rTrack);
    expect(rTrack.statusCode).toBe(200);

    jest.spyOn(UpdateShipmentStatus.prototype, "execute").mockRejectedValueOnce(new TestDomainException("invalid"));
    const rTrackDom = makeReply();
    await ShippingController.trackShipment({ server, params: { id: "s1" }, body: { status: "BAD" } }, rTrackDom);
    expect(rTrackDom.statusCode).toBe(400);

    jest.spyOn(UpdateShipmentStatus.prototype, "execute").mockRejectedValueOnce(new Error("err"));
    const rTrack500 = makeReply();
    await ShippingController.trackShipment({ server, params: { id: "s1" }, body: { status: "DELIVERED" } }, rTrack500);
    expect(rTrack500.statusCode).toBe(500);

    // routeOrder
    const rRoute400 = makeReply();
    await ShippingController.routeOrder({ tenantId: "t1", server, body: { sku: "SKU-1" } }, rRoute400);
    expect(rRoute400.statusCode).toBe(400);

    jest.spyOn(RouteOrder.prototype, "execute").mockResolvedValueOnce({ splits: [] } as any);
    const rRouteOk = makeReply();
    await ShippingController.routeOrder(
      { tenantId: "t1", server, body: { sku: "SKU-1", quantity: "3", destinationAddress: "CA", strategyName: "CHEAPEST" } },
      rRouteOk
    );
    expect(rRouteOk.statusCode).toBe(200);

    jest.spyOn(RouteOrder.prototype, "execute").mockRejectedValueOnce(new TestDomainException("unroutable"));
    const rRouteDom = makeReply();
    await ShippingController.routeOrder(
      { tenantId: "t1", server, body: { sku: "SKU-1", quantity: "3", destinationAddress: "CA" } },
      rRouteDom
    );
    expect(rRouteDom.statusCode).toBe(400);

    jest.spyOn(RouteOrder.prototype, "execute").mockRejectedValueOnce(new Error("boom"));
    const rRoute500 = makeReply();
    await ShippingController.routeOrder(
      { tenantId: "t1", server, body: { sku: "SKU-1", quantity: "3", destinationAddress: "CA" } },
      rRoute500
    );
    expect(rRoute500.statusCode).toBe(500);
  });

  it("calculateCarrierRates and generateShippingLabel cover all carriers, formats, and error paths", async () => {
    const rRate400 = makeReply();
    await ShippingController.calculateCarrierRates({ body: { carrier: "FEDEX" } }, rRate400);
    expect(rRate400.statusCode).toBe(400);

    for (const carrier of ["FEDEX", "UPS", "DHL", "GENERIC_LTL", "OTHER"]) {
      const r = makeReply();
      await ShippingController.calculateCarrierRates(
        { body: { carrier, originPostalCode: "10001", destinationPostalCode: "90210", weightKg: "2.5" } },
        r
      );
      expect(r.statusCode).toBe(200);
      expect(r.body.carrier).toBe(carrier);
    }

    const rRate500 = makeReply();
    await ShippingController.calculateCarrierRates({ get body() { throw new Error("fail"); } }, rRate500);
    expect(rRate500.statusCode).toBe(500);

    const rLbl400 = makeReply();
    await ShippingController.generateShippingLabel({ body: { carrier: "FEDEX" } }, rLbl400);
    expect(rLbl400.statusCode).toBe(400);

    for (const [carrier, format] of [
      ["FEDEX", "ZPL"],
      ["UPS", "PDF"],
      ["DHL", "BOTH"],
      ["GENERIC_LTL", undefined],
    ] as const) {
      const r = makeReply();
      await ShippingController.generateShippingLabel(
        { body: { carrier, recipientName: "Alice^~", shippingAddress: "123 St", format } },
        r
      );
      expect(r.statusCode).toBe(200);
      if (carrier === "GENERIC_LTL") {
        expect(r.body.bolUrl).toContain(".pdf");
      }
    }

    const rLbl500 = makeReply();
    await ShippingController.generateShippingLabel({ get body() { throw new Error("fail"); } }, rLbl500);
    expect(rLbl500.statusCode).toBe(500);
  });
});
