import { EventEmitter } from "events";
import { NotificationController } from "../../../../src/infrastructure/http/controllers/NotificationController";
import { prisma } from "../../../../src/infrastructure/database/prisma";
import { DomainException } from "../../../../src/domain/exceptions/DomainException";
import { Logger } from "../../../../src/infrastructure/logging/logger";

jest.mock("../../../../src/infrastructure/database/prisma", () => ({
  prisma: {
    notificationModel: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn(),
    },
  },
}));

class TestDomainException extends DomainException {}

function makeReply() {
  const reply: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as any,
    raw: { write: jest.fn() },
    status: jest.fn(function (code: number) {
      reply.statusCode = code;
      return reply;
    }),
    send: jest.fn(function (payload: any) {
      reply.body = payload;
      return reply;
    }),
    header: jest.fn(function (k: string, v: string) {
      reply.headers[k] = v;
      return reply;
    }),
  };
  return reply;
}

describe("NotificationController", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("creates notification, broadcasts to SSE subscriber, and cleans up on close", async () => {
    const reqSub: any = { tenantId: "tenant-sse", raw: new EventEmitter() };
    const replySub = makeReply();
    await NotificationController.subscribe(reqSub, replySub);
    expect(replySub.headers["Content-Type"]).toBe("text/event-stream");
    expect(replySub.raw.write).toHaveBeenCalledWith(expect.stringContaining("connected"));

    // Validation error when title/message missing
    const badReply = makeReply();
    await NotificationController.create({ tenantId: "tenant-sse", body: { title: "OnlyTitle" } }, badReply);
    expect(badReply.statusCode).toBe(400);

    // Valid create (also tests DB failure fallback silently swallowed)
    (prisma.notificationModel.create as jest.Mock).mockRejectedValueOnce(new Error("DB offline"));
    const createReply = makeReply();
    await NotificationController.create(
      { tenantId: "tenant-sse", body: { title: "Low Stock", message: "SKU-1 low" } },
      createReply
    );
    expect(createReply.statusCode).toBe(201);
    expect(createReply.body.type).toBe("info");
    expect(replySub.raw.write).toHaveBeenCalledTimes(2);

    // Close removes SSE client
    reqSub.raw.emit("close");
    NotificationController.broadcastToTenant("tenant-sse", { ping: true });
    expect(replySub.raw.write).toHaveBeenCalledTimes(2);
  });

  it("lists notifications from Prisma and falls back to in-memory when Prisma throws", async () => {
    const dbRows = [{ id: "n-db", tenantId: "tenant-list", title: "DB", createdAt: new Date() }];
    (prisma.notificationModel.findMany as jest.Mock).mockResolvedValueOnce(dbRows);
    const r1 = makeReply();
    await NotificationController.list({ tenantId: "tenant-list" }, r1);
    expect(r1.statusCode).toBe(200);
    expect(r1.body).toEqual(dbRows);

    // Seed two in-memory notifications and trigger DB fallback
    (prisma.notificationModel.create as jest.Mock).mockResolvedValue({});
    await NotificationController.create(
      { tenantId: "tenant-mem", body: { title: "A", message: "m1", type: "alert" } },
      makeReply()
    );
    await NotificationController.create(
      { tenantId: "tenant-mem", body: { title: "B", message: "m2", type: "alert" } },
      makeReply()
    );

    (prisma.notificationModel.findMany as jest.Mock).mockRejectedValueOnce(new Error("db down"));
    const r2 = makeReply();
    await NotificationController.list({ tenantId: "tenant-mem" }, r2);
    expect(r2.statusCode).toBe(200);
    expect(r2.body.length).toBeGreaterThanOrEqual(2);
  });

  it("reads single notification from DB, in-memory, or returns 404, and marks all read", async () => {
    // 404 when missing
    (prisma.notificationModel.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const r404 = makeReply();
    await NotificationController.read({ tenantId: "t1", params: { id: "missing" } }, r404);
    expect(r404.statusCode).toBe(404);

    // DB update path
    (prisma.notificationModel.findUnique as jest.Mock).mockResolvedValueOnce({ id: "db-1", tenantId: "t1", isRead: false });
    (prisma.notificationModel.update as jest.Mock).mockResolvedValueOnce({ id: "db-1", tenantId: "t1", isRead: true });
    const rDb = makeReply();
    await NotificationController.read({ tenantId: "t1", params: { id: "db-1" } }, rDb);
    expect(rDb.statusCode).toBe(200);
    expect(rDb.body.isRead).toBe(true);

    // In-memory read + DB throws
    (prisma.notificationModel.create as jest.Mock).mockResolvedValueOnce({});
    const cReply = makeReply();
    await NotificationController.create({ tenantId: "t-read", body: { title: "T", message: "M" } }, cReply);
    (prisma.notificationModel.findUnique as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    const rMem = makeReply();
    await NotificationController.read({ tenantId: "t-read", params: { id: cReply.body.id } }, rMem);
    expect(rMem.statusCode).toBe(200);
    expect(rMem.body.isRead).toBe(true);

    // readAll with DB success and DB failure
    (prisma.notificationModel.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
    const ra1 = makeReply();
    await NotificationController.readAll({ tenantId: "t-read" }, ra1);
    expect(ra1.statusCode).toBe(200);

    (prisma.notificationModel.updateMany as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    const ra2 = makeReply();
    await NotificationController.readAll({ tenantId: "t-read" }, ra2);
    expect(ra2.statusCode).toBe(200);
  });

  it("handles DomainException (400) and generic Error (500) in catch blocks", async () => {
    const domErr = new TestDomainException("bad domain state");

    const rListDom = makeReply();
    rListDom.status.mockImplementationOnce(() => {
      throw domErr;
    });
    (prisma.notificationModel.findMany as jest.Mock).mockResolvedValueOnce([]);
    await NotificationController.list({ tenantId: "t1" }, rListDom);
    expect(rListDom.statusCode).toBe(400);

    const rList500 = makeReply();
    rList500.status.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    (prisma.notificationModel.findMany as jest.Mock).mockResolvedValueOnce([]);
    await NotificationController.list({ tenantId: "t1" }, rList500);
    expect(rList500.statusCode).toBe(500);

    const rReadDom = makeReply();
    await NotificationController.read({ get params() { throw domErr; } }, rReadDom);
    expect(rReadDom.statusCode).toBe(400);

    const rRead500 = makeReply();
    await NotificationController.read({ get params() { throw new Error("boom"); } }, rRead500);
    expect(rRead500.statusCode).toBe(500);

    const rAllDom = makeReply();
    await NotificationController.readAll({ get tenantId() { throw domErr; } }, rAllDom);
    expect(rAllDom.statusCode).toBe(400);

    const rAll500 = makeReply();
    await NotificationController.readAll({ get tenantId() { throw new Error("boom"); } }, rAll500);
    expect(rAll500.statusCode).toBe(500);

    const rCreateDom = makeReply();
    await NotificationController.create({ tenantId: "t1", get body() { throw domErr; } }, rCreateDom);
    expect(rCreateDom.statusCode).toBe(400);

    const rCreate500 = makeReply();
    await NotificationController.create({ tenantId: "t1", get body() { throw new Error("boom"); } }, rCreate500);
    expect(rCreate500.statusCode).toBe(500);
  });
});
