import { ReportController } from "../../../../src/infrastructure/http/controllers/ReportController";
import { prisma } from "../../../../src/infrastructure/database/prisma";

jest.mock("../../../../src/infrastructure/database/prisma", () => ({
  prisma: {
    reportDefinitionModel: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    reportScheduleModel: {
      create: jest.fn(),
    },
    reportExecutionModel: {
      create: jest.fn(),
    },
    outboxEventModel: {
      create: jest.fn(),
    },
    sharedReportLinkModel: {
      findUnique: jest.fn(),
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

describe("ReportController", () => {
  beforeEach(() => jest.clearAllMocks());

  it("createReport and listReports handle success and 500", async () => {
    (prisma.reportDefinitionModel.create as jest.Mock).mockResolvedValueOnce({ id: "rep-1" });
    const r1 = makeReply();
    await ReportController.createReport(
      { tenantId: "t1", user: { id: "u1", tenantId: "t1" }, body: { name: "Stock", description: "Desc", type: "STOCK" } } as any,
      r1
    );
    expect(r1.statusCode).toBe(201);

    (prisma.reportDefinitionModel.create as jest.Mock).mockRejectedValueOnce(new Error("fail"));
    const r1Err = makeReply();
    await ReportController.createReport({ body: {} } as any, r1Err);
    expect(r1Err.statusCode).toBe(500);

    (prisma.reportDefinitionModel.findMany as jest.Mock).mockResolvedValueOnce([{ id: "rep-1" }]);
    const r2 = makeReply();
    await ReportController.listReports({ tenantId: "t1" } as any, r2);
    expect(r2.statusCode).toBe(200);

    (prisma.reportDefinitionModel.findMany as jest.Mock).mockRejectedValueOnce(new Error("fail"));
    const r2Err = makeReply();
    await ReportController.listReports({} as any, r2Err);
    expect(r2Err.statusCode).toBe(500);
  });

  it("scheduleReport and executeReport handle success and 500", async () => {
    (prisma.reportDefinitionModel.findFirst as jest.Mock).mockResolvedValue({ id: "rep-1" });
    (prisma.reportScheduleModel.create as jest.Mock).mockResolvedValueOnce({ id: "sched-1" });
    const rSched = makeReply();
    await ReportController.scheduleReport({ tenantId: "t1", params: { id: "rep-1" }, body: { cronExpression: "0 * * * *" } } as any, rSched);
    expect(rSched.statusCode).toBe(201);

    (prisma.reportScheduleModel.create as jest.Mock).mockRejectedValueOnce(new Error("fail"));
    const rSchedErr = makeReply();
    await ReportController.scheduleReport({ tenantId: "t1", params: { id: "rep-1" }, body: {} } as any, rSchedErr);
    expect(rSchedErr.statusCode).toBe(500);

    (prisma.reportExecutionModel.create as jest.Mock).mockResolvedValueOnce({ id: "exec-1" });
    (prisma.outboxEventModel.create as jest.Mock).mockResolvedValueOnce({});
    const rExec = makeReply();
    await ReportController.executeReport({ tenantId: "t1", params: { id: "rep-1" }, body: {} } as any, rExec);
    expect(rExec.statusCode).toBe(202);
    expect(rExec.body.executionId).toBe("exec-1");

    (prisma.reportExecutionModel.create as jest.Mock).mockRejectedValueOnce(new Error("fail"));
    const rExecErr = makeReply();
    await ReportController.executeReport({ tenantId: "t1", params: { id: "rep-1" }, body: { format: "pdf" } } as any, rExecErr);
    expect(rExecErr.statusCode).toBe(500);
  });

  it("scheduleReport and executeReport return 404 and write nothing for a report the tenant does not own", async () => {
    (prisma.reportDefinitionModel.findFirst as jest.Mock).mockResolvedValue(null);
    for (const action of [ReportController.scheduleReport, ReportController.executeReport]) {
      const reply = makeReply();
      await action({ tenantId: "t2", params: { id: "rep-1" }, body: { cronExpression: "0 9 * * *" } } as any, reply);
      expect(reply.statusCode).toBe(404);
      expect(prisma.reportDefinitionModel.findFirst).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: { id: "rep-1", tenantId: "t2" } })
      );
    }
    expect(prisma.reportScheduleModel.create).not.toHaveBeenCalled();
    expect(prisma.reportExecutionModel.create).not.toHaveBeenCalled();
    expect(prisma.outboxEventModel.create).not.toHaveBeenCalled();
  });

  it("getSharedLink handles 404, 403 expired, 200 valid, and 500", async () => {
    (prisma.sharedReportLinkModel.findUnique as jest.Mock).mockResolvedValueOnce(null);
    const r404 = makeReply();
    await ReportController.getSharedLink({ params: { token: "missing" } } as any, r404);
    expect(r404.statusCode).toBe(404);

    (prisma.sharedReportLinkModel.findUnique as jest.Mock).mockResolvedValueOnce({
      expiresAt: new Date(Date.now() - 10000),
      reportExecution: { fileUrl: "https://files/old.csv" },
    });
    const r403 = makeReply();
    await ReportController.getSharedLink({ params: { token: "old" } } as any, r403);
    expect(r403.statusCode).toBe(403);

    (prisma.sharedReportLinkModel.findUnique as jest.Mock).mockResolvedValueOnce({
      expiresAt: new Date(Date.now() + 60000),
      reportExecution: { fileUrl: "https://files/ok.csv" },
    });
    const r200 = makeReply();
    await ReportController.getSharedLink({ params: { token: "ok" } } as any, r200);
    expect(r200.statusCode).toBe(200);
    expect(r200.body.fileUrl).toBe("https://files/ok.csv");

    (prisma.sharedReportLinkModel.findUnique as jest.Mock).mockRejectedValueOnce(new Error("boom"));
    const r500 = makeReply();
    await ReportController.getSharedLink({ params: { token: "err" } } as any, r500);
    expect(r500.statusCode).toBe(500);
  });
});
