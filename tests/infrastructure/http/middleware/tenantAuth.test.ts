import jwt from "jsonwebtoken";
import fastify, { FastifyInstance } from "fastify";
import request from "supertest";
import { authMiddleware } from "../../../../src/infrastructure/http/middleware/auth";
import { verifyTenantToken } from "../../../../src/infrastructure/http/middleware/tenantToken";
import {
  MissingTenantContextError,
  normalizeTenantId,
  requireTenantId,
  tenantLocalStorage,
} from "../../../../src/infrastructure/database/tenantContext";

const secret = () => process.env.JWT_SECRET as string;
const sign = (claims: object, key = secret()) => jwt.sign(claims, key, { algorithm: "HS256" });

describe("tenant authentication", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = fastify();
    app.addHook("preHandler", authMiddleware as any);
    const echo = async (req: any) => ({ tenantId: req.tenantId, context: tenantLocalStorage.getStore() });
    app.get("/api/whoami", echo);
    app.get("/api/tenants/:tenantId/whoami", echo);
    app.post("/api/whoami", echo);
    await app.ready();
  });

  afterAll(() => app.close());

  it("binds the request to the token's tenant", async () => {
    const res = await request(app.server).get("/api/whoami").set("Authorization", `Bearer ${sign({ tenantId: "tenant-a", actorId: "u1" })}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tenantId: "tenant-a", context: "tenant-a" });
  });

  it.each([
    ["no tenantId claim", { actorId: "u1", role: "admin" }],
    ["an empty tenantId claim", { tenantId: "", actorId: "u1" }],
    ["a blank tenantId claim", { tenantId: "   ", actorId: "u1" }],
    ["a non-string tenantId claim", { tenantId: { value: "tenant-a" }, actorId: "u1" }],
  ])("rejects a validly signed token with %s (401, never tenant-1)", async (_label, claims) => {
    const res = await request(app.server).get("/api/whoami").set("Authorization", `Bearer ${sign(claims)}`);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/tenantId/);
  });

  it("rejects a token signed with another key", async () => {
    const res = await request(app.server).get("/api/whoami").set("Authorization", `Bearer ${sign({ tenantId: "tenant-a" }, "other-key")}`);
    expect(res.status).toBe(401);
  });

  it("rejects a request with no token", async () => {
    const res = await request(app.server).get("/api/whoami");
    expect(res.status).toBe(401);
  });

  it.each([
    ["path parameter", (r: request.Test) => r, "/api/tenants/tenant-b/whoami"],
    ["query parameter", (r: request.Test) => r, "/api/whoami?tenantId=tenant-b"],
    ["X-Tenant-Id header", (r: request.Test) => r.set("X-Tenant-Id", "tenant-b"), "/api/whoami"],
  ])("refuses a %s naming another tenant (403)", async (_label, decorate, path) => {
    const res = await decorate(request(app.server).get(path).set("Authorization", `Bearer ${sign({ tenantId: "tenant-a" })}`));
    expect(res.status).toBe(403);
  });

  it("refuses a body tenantId naming another tenant, and a polluted one", async () => {
    const token = sign({ tenantId: "tenant-a" });
    for (const body of [{ tenantId: "tenant-b" }, { tenant_id: "tenant-b" }, { tenantId: ["tenant-a", "tenant-b"] }]) {
      const res = await request(app.server).post("/api/whoami").set("Authorization", `Bearer ${token}`).send(body);
      expect(res.status).toBe(403);
    }
  });

  it("allows a request that names its own tenant", async () => {
    const token = sign({ tenantId: "tenant-a" });
    const viaPath = await request(app.server).get("/api/tenants/tenant-a/whoami").set("Authorization", `Bearer ${token}`);
    expect(viaPath.status).toBe(200);
    const viaBody = await request(app.server).post("/api/whoami").set("Authorization", `Bearer ${token}`).send({ tenantId: "tenant-a" });
    expect(viaBody.status).toBe(200);
    expect(viaBody.body.tenantId).toBe("tenant-a");
  });
});

describe("tenant context helpers", () => {
  it("verifyTenantToken classifies tokens", () => {
    expect(verifyTenantToken(undefined)).toEqual({ kind: "invalid" });
    expect(verifyTenantToken("not-a-jwt")).toEqual({ kind: "invalid" });
    expect(verifyTenantToken(sign({ actorId: "u1" })).kind).toBe("tenantless");
    expect(verifyTenantToken(sign({ tenantId: " tenant-a " }))).toMatchObject({ kind: "ok", tenantId: "tenant-a" });
  });

  it("verifyTenantToken refuses everything when no secret is configured", () => {
    const token = sign({ tenantId: "tenant-a" });
    const saved = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    try {
      expect(verifyTenantToken(token)).toEqual({ kind: "invalid" });
    } finally {
      process.env.JWT_SECRET = saved;
    }
  });

  it("requireTenantId prefers the request, then the async context, and never defaults", () => {
    expect(requireTenantId({ tenantId: "from-request" })).toBe("from-request");
    expect(tenantLocalStorage.run("from-context", () => requireTenantId())).toBe("from-context");
    expect(tenantLocalStorage.run("from-context", () => requireTenantId({}))).toBe("from-context");
    expect(() => requireTenantId()).toThrow(MissingTenantContextError);
    expect(() => requireTenantId({ tenantId: "" })).toThrow(MissingTenantContextError);
    expect(normalizeTenantId(42)).toBeUndefined();
  });
});
