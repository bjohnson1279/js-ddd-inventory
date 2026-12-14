import jwt from "jsonwebtoken";
import { normalizeTenantId } from "../../database/tenantContext";

export type TenantTokenResult =
  | { kind: "ok"; tenantId: string; decoded: any }
  | { kind: "tenantless"; decoded: any }
  | { kind: "invalid" };

/**
 * Verifies an HS256 access token and extracts its tenant. Used by the HTTP
 * auth middleware and the WebSocket server so both apply the same rule:
 * a valid signature without a tenantId claim is not an authenticated tenant.
 */
export function verifyTenantToken(token: string | undefined | null): TenantTokenResult {
  if (!token) return { kind: "invalid" };
  let decoded: any;
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) return { kind: "invalid" };
    decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch {
    return { kind: "invalid" };
  }
  const tenantId = normalizeTenantId(decoded?.tenantId);
  return tenantId ? { kind: "ok", tenantId, decoded } : { kind: "tenantless", decoded };
}
