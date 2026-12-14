import { FastifyPluginAsync } from "fastify";
import { requirePermission } from "../middleware/auth";
import { ManageApprovalWorkflowsUseCase } from "../../../application/useCases/ManageApprovalWorkflowsUseCase";
import { ApprovalWorkflowService } from "../../../domain/approval/ApprovalWorkflowService";
import { prisma } from "../../database/prisma";
import { requireTenantId } from "../../database/tenantContext";
import { getCanonicalRuntime } from "../../canonical/CanonicalStorageRuntime";
import {
  CanonicalApprovalHandler,
  approvalsUseCanonicalStorage,
} from "../../canonical/CanonicalApprovalHandler";

/**
 * Approvals are scoped to the authenticated tenant (request.tenantId, set by authMiddleware), and
 * the requester or decider is the token's subject (request.user.id), never a body field. With
 * STORAGE_MODE=canonical set explicitly, workflows, requests and decisions persist to the shared
 * inventory.approval_* tables (migration 0006) under forced RLS, so pending approvals survive a
 * restart and are visible to every backend.
 */
function canonicalHandler(): CanonicalApprovalHandler | null {
  if (!approvalsUseCanonicalStorage()) return null;
  const runtime = getCanonicalRuntime();
  return runtime ? new CanonicalApprovalHandler(runtime.approvals) : null;
}

const actorOf = (request: any): string | null => request.user?.id ?? null;

/** The token's role plus any `roles` claim; a decider must hold one of the current step's approverRoles. */
const rolesOf = (request: any): string[] => {
  const user = request.user ?? {};
  return [user.role, ...(Array.isArray(user.roles) ? user.roles : [])].filter((r) => typeof r === 'string' && r !== '');
};

const router: FastifyPluginAsync = async (fastify) => {

const workflowService = new ApprovalWorkflowService(prisma as any);
const useCase = new ManageApprovalWorkflowsUseCase(workflowService);

// Workflow management (admin only) - routes
fastify.get("/workflows", { preHandler: [requirePermission('approval', 'view')] }, async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.listWorkflows(request.tenantId);
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = requireTenantId(request as any);
    const result = await useCase.listWorkflows(tenantId);
    reply.send(result);
  } catch (error: any) {
    reply.status(500).send({ error: error.message });
  }
});

fastify.post("/workflows", { preHandler: [requirePermission('approval', 'manage')] }, async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.createWorkflow(request.tenantId, actorOf(request), request.body || {});
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = requireTenantId(request as any);
    const result = await useCase.createWorkflow(tenantId, (request.body as any));
    reply.status(201).send(result);
  } catch (error: any) {
    reply.status(400).send({ error: error.message });
  }
});

fastify.put("/workflows/:id", { preHandler: [requirePermission('approval', 'manage')] }, async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.updateWorkflow(request.tenantId, request.params.id, request.body || {});
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = requireTenantId(request as any);
    const result = await useCase.updateWorkflow(tenantId, (request.params as any).id, (request.body as any).config);
    reply.send(result);
  } catch (error: any) {
    reply.status(400).send({ error: error.message });
  }
});

fastify.post("/workflows/:id/toggle", { preHandler: [requirePermission('approval', 'manage')] }, async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const current = await canonical.listWorkflows(request.tenantId);
    if (current.status !== 200) return reply.status(current.status).send(current.body);
    const workflow = (current.body as any[]).find((w) => w.id === request.params.id);
    if (!workflow) return reply.status(404).send({ error: 'Workflow not found' });
    const out = await canonical.setWorkflowActive(request.tenantId, workflow.id, !workflow.isActive);
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = requireTenantId(request as any);
    const result = await useCase.toggleWorkflow(tenantId, (request.params as any).id);
    reply.send(result);
  } catch (error: any) {
    reply.status(400).send({ error: error.message });
  }
});

// Opens an approval request for a domain action when the trigger's active workflow applies.
// 201 with the request when intercepted; 200 {intercepted: false} when no approval is needed.
fastify.post("/requests", { preHandler: [requirePermission('approval', 'view')] }, async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.openRequest(request.tenantId, actorOf(request), request.body || {});
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = requireTenantId(request as any);
    const body = (request.body as any) || {};
    const requesterId = actorOf(request);
    if (!requesterId) return reply.status(401).send({ error: 'Token has no subject' });
    const result = await workflowService.evaluateAndIntercept(
      tenantId, body.triggerEvent, body.referenceType, String(body.referenceId ?? ''), requesterId, body.payload || {}
    );
    reply.status(result.intercepted ? 201 : 200).send(result.intercepted ? { id: result.requestId, ...result } : result);
  } catch (error: any) {
    reply.status(400).send({ error: error.message });
  }
});

// Approval request management
fastify.get("/pending", { preHandler: [requirePermission('approval', 'view')] }, async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.listPending(request.tenantId);
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = requireTenantId(request as any);
    const result = await useCase.listPendingRequests(tenantId);
    reply.send(result);
  } catch (error: any) {
    reply.status(500).send({ error: error.message });
  }
});

// Retrieve an approval request by ID
fastify.get("/:id", { preHandler: [requirePermission('approval', 'view')] }, async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.getRequest(request.tenantId, request.params.id);
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = requireTenantId(request as any);
    const result = await useCase.getApprovalRequest(tenantId, (request.params as any).id);
    if (!result) {
      return reply.status(404).send({ error: "Not found" });
    }
    reply.send(result);
  } catch (error: any) {
    reply.status(500).send({ error: error.message });
  }
});

fastify.post("/:id/decide", { preHandler: [requirePermission('approval', 'manage')] }, async (request: any, reply: any) => {
  const canonical = canonicalHandler();
  if (canonical) {
    const out = await canonical.decide(request.tenantId, actorOf(request), rolesOf(request), request.params.id, request.body || {});
    return reply.status(out.status).send(out.body);
  }
  try {
    const tenantId = requireTenantId(request as any);
    const deciderId = actorOf(request);
    if (!deciderId) return reply.status(401).send({ error: 'Token has no subject' });
    const { decision, notes } = (request.body as any);
    const result = await useCase.submitDecision(tenantId, (request.params as any).id, deciderId, decision, notes);
    reply.send(result);
  } catch (error: any) {
    reply.status(400).send({ error: error.message });
  }
});

};
export default router;
