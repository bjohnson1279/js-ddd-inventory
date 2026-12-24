import { FastifyPluginAsync } from "fastify";
import { ReportController } from "../controllers/ReportController";
import { authMiddleware, requirePermission } from "../middleware/auth";
import { getCanonicalRuntime } from "../../canonical/CanonicalStorageRuntime";
import { CanonicalReportHandler, ReportHandlerResult, reportsUseCanonicalStorage } from "../../canonical/CanonicalReportHandler";

/**
 * With STORAGE_MODE=canonical set explicitly, reports run on the shared inventory.report_* tables
 * (migration 0008) under forced RLS. Tenant and actor come only from the verified token.
 */
function canonicalHandler(): CanonicalReportHandler | null {
  if (!reportsUseCanonicalStorage()) return null;
  const runtime = getCanonicalRuntime();
  return runtime ? new CanonicalReportHandler(runtime.reports) : null;
}

type Operation = (handler: CanonicalReportHandler, request: any) => Promise<ReportHandlerResult>;
type Legacy = (request: any, reply: any) => Promise<any>;

const needsCanonical: Legacy = async (_request, reply) =>
  reply.status(501).send({ error: "Report exports need STORAGE_MODE=canonical" });

const route = (operation: Operation, legacy: Legacy = needsCanonical) => async (request: any, reply: any) => {
  const handler = canonicalHandler();
  if (!handler) return legacy(request, reply);
  const { status, body } = await operation(handler, request);
  return reply.status(status).send(body);
};

const download = async (request: any, reply: any) => {
  const handler = canonicalHandler();
  if (!handler) return needsCanonical(request, reply);
  const { status, body } = await handler.content(request.tenantId, request.params.id);
  if (status !== 200) return reply.status(status).send(body);
  return reply
    .header("Content-Type", body.contentType)
    .header("Content-Disposition", `attachment; filename="${body.filename}"`)
    .header("Cache-Control", "private, no-store")
    // A Buffer, so that Fastify does not serialize an application/json file a second time.
    .send(Buffer.from(body.content, "utf8"));
};

const router: FastifyPluginAsync = async (fastify) => {
  const read = { preHandler: [authMiddleware, requirePermission("reports", "read")] } as any;
  const write = { preHandler: [authMiddleware, requirePermission("reports", "write")] } as any;

  fastify.post("/", write, route((h, r) => h.create(r.tenantId, r.user?.id, r.body), ReportController.createReport));
  fastify.get("/", read, route((h, r) => h.list(r.tenantId), ReportController.listReports));
  fastify.get("/executions", read, route((h, r) => h.executions(r.tenantId)));
  fastify.get("/executions/:id", read, route((h, r) => h.execution(r.tenantId, r.params.id)));
  fastify.get("/executions/:id/content", read, download);
  fastify.get("/schedules", read, route((h, r) => h.schedules(r.tenantId)));
  fastify.post("/schedules/:id/active", write, route((h, r) => h.setScheduleActive(r.tenantId, r.params.id, r.body)));
  fastify.post("/scheduler/tick", write, route((h, r) => h.runDue(r.tenantId)));
  fastify.post("/:id/execute", read, route((h, r) => h.execute(r.tenantId, r.user?.id, r.params.id, r.body), ReportController.executeReport));
  fastify.post("/:id/schedule", write, route((h, r) => h.schedule(r.tenantId, r.user?.id, r.params.id, r.body), ReportController.scheduleReport));
  fastify.get("/shared/:token", ReportController.getSharedLink);
};
export default router;
