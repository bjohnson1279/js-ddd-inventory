import { EventEmitter } from "events";
import * as mqtt from "mqtt";
import { RfidController } from "../../../../src/infrastructure/http/controllers/RfidController";
import { prisma } from "../../../../src/infrastructure/database/prisma";
import { Logger } from "../../../../src/infrastructure/logging/logger";

jest.mock("../../../../src/infrastructure/database/prisma", () => ({
  prisma: {
    rfidTagModel: {
      findMany: jest.fn(),
      create: jest.fn(),
    },
  },
}));

jest.mock("mqtt", () => ({
  connect: jest.fn(),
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

describe("RfidController", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("list returns tags and handles 500", async () => {
    (prisma.rfidTagModel.findMany as jest.Mock).mockResolvedValueOnce([{ epc: "E2000017221101441890ABCD" }]);
    const r200 = makeReply();
    await RfidController.list({}, r200);
    expect(r200.statusCode).toBe(200);
    expect(r200.body.tags).toHaveLength(1);

    (prisma.rfidTagModel.findMany as jest.Mock).mockRejectedValueOnce(new Error("db fail"));
    const r500 = makeReply();
    await RfidController.list({}, r500);
    expect(r500.statusCode).toBe(500);
  });

  it("assign validates fields & EPC hex format, creates tag, and handles 500", async () => {
    const rMissing = makeReply();
    await RfidController.assign({ body: { epc: "123" } }, rMissing);
    expect(rMissing.statusCode).toBe(400);

    const rBadEpc = makeReply();
    await RfidController.assign({ body: { epc: "NOT-HEX", sku: "SKU-1", serialNumber: "SN-1" } }, rBadEpc);
    expect(rBadEpc.statusCode).toBe(400);

    const validEpc = "E2000017221101441890ABCD";
    (prisma.rfidTagModel.create as jest.Mock).mockResolvedValueOnce({ epc: validEpc, status: "ACTIVE" });
    const r201 = makeReply();
    await RfidController.assign({ body: { epc: validEpc, sku: "SKU-1", serialNumber: "SN-1" } }, r201);
    expect(r201.statusCode).toBe(201);

    (prisma.rfidTagModel.create as jest.Mock).mockRejectedValueOnce(new Error("dup"));
    const r500 = makeReply();
    await RfidController.assign({ body: { epc: validEpc, sku: "SKU-1", serialNumber: "SN-1" } }, r500);
    expect(r500.statusCode).toBe(500);
  });

  it("simulateScan handles validation, MQTT publish ok/error, client error, and sync throw", async () => {
    const r400 = makeReply();
    await RfidController.simulateScan({ tenantId: "t1", body: { locationId: "LOC-1" } }, r400);
    expect(r400.statusCode).toBe(400);

    // Success publish
    const fakeClient1: any = new EventEmitter();
    fakeClient1.publish = jest.fn((_topic, _msg, _opts, cb) => cb(null));
    fakeClient1.end = jest.fn();
    (mqtt.connect as jest.Mock).mockReturnValueOnce(fakeClient1);
    const rOk = makeReply();
    await RfidController.simulateScan({ tenantId: "t1", body: { locationId: "LOC-1", tags: ["E2000017221101441890ABCD"] } }, rOk);
    fakeClient1.emit("connect");
    expect(rOk.statusCode).toBe(200);

    // Publish callback error
    const fakeClient2: any = new EventEmitter();
    fakeClient2.publish = jest.fn((_topic, _msg, _opts, cb) => cb(new Error("pub err")));
    fakeClient2.end = jest.fn();
    (mqtt.connect as jest.Mock).mockReturnValueOnce(fakeClient2);
    const rPubErr = makeReply();
    await RfidController.simulateScan({ tenantId: "t1", body: { locationId: "LOC-1", tags: [] } }, rPubErr);
    fakeClient2.emit("connect");
    expect(rPubErr.statusCode).toBe(500);

    // Client error event
    const fakeClient3: any = new EventEmitter();
    fakeClient3.end = jest.fn();
    (mqtt.connect as jest.Mock).mockReturnValueOnce(fakeClient3);
    const rConnErr = makeReply();
    await RfidController.simulateScan({ tenantId: "t1", body: { locationId: "LOC-1", tags: [] } }, rConnErr);
    fakeClient3.emit("error", new Error("conn refused"));
    expect(rConnErr.statusCode).toBe(500);

    // Sync throw
    (mqtt.connect as jest.Mock).mockImplementationOnce(() => {
      throw new Error("sync fail");
    });
    const rSync = makeReply();
    await RfidController.simulateScan({ tenantId: "t1", body: { locationId: "LOC-1", tags: [] } }, rSync);
    expect(rSync.statusCode).toBe(500);
  });
});
