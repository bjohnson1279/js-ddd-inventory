import { FastifyRequest, FastifyReply, FastifyPluginAsync } from "fastify";
import { tenantLocalStorage, normalizeTenantId } from "../../database/tenantContext";
import { verifyTenantToken } from "./tenantToken";
export { verifyTenantToken } from "./tenantToken";
export type { TenantTokenResult } from "./tenantToken";

const JWT_SECRET = process.env.JWT_SECRET as string;
if (!JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required for security.");
}

export interface AuthenticatedRequest extends FastifyRequest {
  user?: {
    id: string;
    role: string;
    /** Any additional roles the token lists in a `roles` claim. */
    roles?: string[];
    permissions?: string[];
    email?: string;
    tenantId?: string;
  };
  tenantId?: string;
}

/** Every tenant id the client supplied outside the token, raw (not yet validated). */
function claimedTenantIds(request: AuthenticatedRequest): unknown[] {
  const claimed: unknown[] = [];
  const add = (source: any, key: string) => {
    if (source && typeof source === "object" && !Array.isArray(source) && source[key] !== undefined) {
      claimed.push(source[key]);
    }
  };
  add(request.params, "tenantId");
  add(request.query, "tenantId");
  add(request.body, "tenantId");
  add(request.body, "tenant_id");
  const header = request.headers?.["x-tenant-id"];
  if (header !== undefined) claimed.push(header);
  return claimed;
}

export function authMiddleware(request: AuthenticatedRequest, reply: any, next: () => void) {
  if (request.url && (request.url.startsWith("/api/auth") || request.url.startsWith("/api/shopify") || request.url === "/health" || request.url === "/api/health" || request.url.startsWith("/health?") || request.url.startsWith("/api/health?"))) {
    next();
    return;
  }

  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    reply.status(401).send({ error: "Unauthorized: Access token is missing or invalid" });
    return;
  }

  const token = authHeader.split(" ")[1];
  const verified = verifyTenantToken(token);
  if (verified.kind === "invalid") {
    reply.status(401).send({ error: "Unauthorized: Access token is missing or invalid" });
    return;
  }
  // Tenant identity comes only from the signed token. A token without a
  // tenantId claim is rejected rather than mapped to a default tenant.
  if (verified.kind === "tenantless") {
    reply.status(401).send({ error: "Unauthorized: Access token has no tenantId claim" });
    return;
  }
  const { decoded, tenantId } = verified;

  // A request may name its tenant (path :tenantId, ?tenantId=, body tenantId,
  // X-Tenant-Id), but only the token's tenant. Anything else is refused here so
  // no route can be steered into another tenant's data.
  const claimed = claimedTenantIds(request);
  if (claimed.some((value) => normalizeTenantId(value) !== tenantId)) {
    reply.status(403).send({ error: "Forbidden: Tenant ID mismatch" });
    return;
  }

  request.user = {
    id: decoded.actorId || decoded.userId,
    role: decoded.role || "viewer",
    roles: Array.isArray(decoded.roles) ? decoded.roles.filter((r: unknown) => typeof r === "string") : [],
    permissions: decoded.permissions || [],
    email: decoded.email,
    tenantId
  };
  request.tenantId = tenantId;
  tenantLocalStorage.run(tenantId, () => next());
}

export function requireRole(allowedRoles: string[]) {
  return (request: AuthenticatedRequest, reply: any, next: () => void) => {
    if (!request.user || !allowedRoles.includes(request.user.role)) {
      reply.status(403).send({
        error: `Forbidden: You do not have permission to perform this action. Required role: one of [${allowedRoles.join(
          ", "
        )}]. Current role: ${request.user?.role || "none"}`
      });
      return;
    }
    next();
  };
}

export function requirePermission(resource: string, action: string) {
  return (request: AuthenticatedRequest, reply: any, next: () => void) => {
    if (!request.user || !request.user.permissions) {
      reply.status(401).send({ error: "Unauthorized: Invalid permissions" });
      return;
    }
    
    const reqRes = resource.toLowerCase();
    const reqAct = action.toLowerCase();
    const required = `${reqRes}:${reqAct}`;
    
    const permissions = request.user.permissions.map(p => p.toLowerCase());
    
    const hasPermission = 
      permissions.includes(required) || 
      permissions.includes('*:*') || 
      permissions.includes(`${reqRes}:*`);
    
    if (!hasPermission && request.user.role !== "admin") {
      reply.status(403).send({
        error: `Forbidden: You do not have permission to perform this action. Required permission: ${required}.`
      });
      return;
    }
    next();
  };
}
