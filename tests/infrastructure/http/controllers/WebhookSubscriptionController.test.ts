import { WebhookSubscriptionController } from "../../../../src/infrastructure/http/controllers/WebhookSubscriptionController";
import { prisma } from "../../../../src/infrastructure/database/prisma";
import { Logger } from "../../../../src/infrastructure/logging/logger";

jest.mock("../../../../src/infrastructure/utils/encryption", () => ({
  encrypt: jest.fn((v: string) => `enc:${v}`),
  decrypt: jest.fn((v: string) => v.replace(/^enc:/, "")),
}));

jest.mock("../../../../src/infrastructure/database/prisma", () => ({
  prisma: {
    webhookSubscriptionModel: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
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
    send: jest.fn(function (payload?: any) {
      reply.body = payload;
      return reply;
    }),
  };
  return reply;
}

describe("WebhookSubscriptionController", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("create handles 400 validation, 201 success, and 500", async () => {
    const r400 = makeReply();
    await WebhookSubscriptionController.create({ body: { targetUrl: "https://a.test" } } as any, r400);
    expect(r400.statusCode).toBe(400);

    (prisma.webhookSubscriptionModel.create as jest.Mock).mockResolvedValueOnce({ id: "sub-1", targetUrl: "https://a.test" });
    const r201 = makeReply();
    await WebhookSubscriptionController.create(
      { tenantId: "t1", body: { targetUrl: "https://a.test", secret: "shh", eventTypes: ["StockUpdated"] } } as any,
      r201
    );
    expect(r201.statusCode).toBe(201);

    (prisma.webhookSubscriptionModel.create as jest.Mock).mockRejectedValueOnce(new Error("db down"));
    const r500 = makeReply();
    await WebhookSubscriptionController.create(
      { body: { targetUrl: "https://a.test", secret: "shh", eventTypes: ["StockUpdated"] } } as any,
      r500
    );
    expect(r500.statusCode).toBe(500);
  });

  it("list handles 200 and 500", async () => {
    (prisma.webhookSubscriptionModel.findMany as jest.Mock).mockResolvedValueOnce([{ id: "s1" }]);
    const r200 = makeReply();
    await WebhookSubscriptionController.list({ tenantId: "t1" } as any, r200);
    expect(r200.statusCode).toBe(200);

    (prisma.webhookSubscriptionModel.findMany as jest.Mock).mockRejectedValueOnce(new Error("fail"));
    const r500 = makeReply();
    await WebhookSubscriptionController.list({} as any, r500);
    expect(r500.statusCode).toBe(500);
  });

  it("update handles 404, wrong tenant, 200 partial/full, and 500", async () => {
    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const r404 = makeReply();
    await WebhookSubscriptionController.update({ tenantId: "t1", params: { id: "s1" }, body: {} } as any, r404);
    expect(r404.statusCode).toBe(404);

    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "s1", tenantId: "other" });
    const rWrong = makeReply();
    await WebhookSubscriptionController.update({ tenantId: "t1", params: { id: "s1" }, body: {} } as any, rWrong);
    expect(rWrong.statusCode).toBe(404);

    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "s1", tenantId: "t1" });
    (prisma.webhookSubscriptionModel.update as jest.Mock).mockResolvedValueOnce({ id: "s1", isActive: false });
    const r200 = makeReply();
    await WebhookSubscriptionController.update(
      { tenantId: "t1", params: { id: "s1" }, body: { targetUrl: "https://b.test", secret: "new", eventTypes: ["A"], isActive: false } } as any,
      r200
    );
    expect(r200.statusCode).toBe(200);

    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "s1", tenantId: "tenant-1" });
    (prisma.webhookSubscriptionModel.update as jest.Mock).mockResolvedValueOnce({ id: "s1" });
    const rPartial = makeReply();
    await WebhookSubscriptionController.update({ tenantId: "tenant-1", params: { id: "s1" }, body: {} } as any, rPartial);
    expect(rPartial.statusCode).toBe(200);

    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockRejectedValueOnce(new Error("boom"));
    const r500 = makeReply();
    await WebhookSubscriptionController.update({ tenantId: "t1", params: { id: "s1" }, body: {} } as any, r500);
    expect(r500.statusCode).toBe(500);

    // No authenticated tenant: refuse before touching any subscription.
    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockClear();
    const rNoTenant = makeReply();
    await WebhookSubscriptionController.update({ params: { id: "s1" }, body: {} } as any, rNoTenant);
    expect(rNoTenant.statusCode).toBe(500);
    expect(prisma.webhookSubscriptionModel.findUnique).not.toHaveBeenCalled();
  });

  it("delete handles 404, 204, and 500", async () => {
    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const r404 = makeReply();
    await WebhookSubscriptionController.delete({ tenantId: "t1", params: { id: "s1" } } as any, r404);
    expect(r404.statusCode).toBe(404);

    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "s1", tenantId: "t1" });
    (prisma.webhookSubscriptionModel.delete as jest.Mock).mockResolvedValueOnce({});
    const r204 = makeReply();
    await WebhookSubscriptionController.delete({ tenantId: "t1", params: { id: "s1" } } as any, r204);
    expect(r204.statusCode).toBe(204);

    (prisma.webhookSubscriptionModel.findUnique as jest.Mock).mockRejectedValueOnce(new Error("boom"));
    const r500 = makeReply();
    await WebhookSubscriptionController.delete({ tenantId: "t1", params: { id: "s1" } } as any, r500);
    expect(r500.statusCode).toBe(500);
  });
});
