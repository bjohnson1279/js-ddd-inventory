import { AsyncLocalStorage } from "async_hooks";

export const tenantLocalStorage = new AsyncLocalStorage<string>();

/**
 * Raised when code that needs a tenant runs without one. Tenant identity must
 * come from the authenticated request (JWT `tenantId` claim) or from persisted
 * data; there is no default tenant.
 */
export class MissingTenantContextError extends Error {
  readonly statusCode = 401;
  constructor(message = "Unauthorized: tenant context is missing") {
    super(message);
    this.name = "MissingTenantContextError";
  }
}

/** Returns the claim as a trimmed tenant id, or undefined when it is not a usable string. */
export function normalizeTenantId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolves the tenant for the current unit of work: the request's
 * authenticated tenant when a request is given, otherwise the tenant bound to
 * the async context by the auth middleware. Throws instead of defaulting.
 */
export function requireTenantId(request?: { tenantId?: unknown } | null): string {
  const tenantId = normalizeTenantId(request?.tenantId) ?? normalizeTenantId(tenantLocalStorage.getStore());
  if (!tenantId) {
    throw new MissingTenantContextError();
  }
  return tenantId;
}
