import { createTenantAdminRoutes } from "../../../../src/infrastructure/http/routes/tenantAdmin.routes";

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

describe("tenantAdmin.routes", () => {
  const registry: any = {
    listTenants: jest.fn(),
    lookupTenant: jest.fn(),
  };
  const pool: any = {
    getStats: jest.fn(),
    evict: jest.fn(),
  };
  const provisioner: any = {
    provisionTenant: jest.fn(),
    deprovisionTenant: jest.fn(),
  };

  const routes: Record<string, (req: any, reply: any) => Promise<any>> = {};

  beforeEach(async () => {
    jest.clearAllMocks();
    const fakeFastify: any = {
      post: (path: string, handler: any) => { routes[`POST ${path}`] = handler; },
      get: (path: string, handler: any) => { routes[`GET ${path}`] = handler; },
      delete: (path: string, handler: any) => { routes[`DELETE ${path}`] = handler; },
    };
    const plugin = createTenantAdminRoutes(registry, pool, provisioner);
    await plugin(fakeFastify, {});
  });

  it("POST / validates, provisions (201), and handles 409", async () => {
    const r400 = makeReply();
    await routes["POST /"]({ body: {} }, r400);
    expect(r400.statusCode).toBe(400);

    provisioner.provisionTenant.mockResolvedValueOnce("tenant_acme");
    const r201 = makeReply();
    await routes["POST /"]({ body: { tenantId: "acme" } }, r201);
    expect(r201.statusCode).toBe(201);
    expect(r201.body.schemaName).toBe("tenant_acme");

    provisioner.provisionTenant.mockRejectedValueOnce(new Error("already exists"));
    const r409 = makeReply();
    await routes["POST /"]({ body: { tenantId: "acme" } }, r409);
    expect(r409.statusCode).toBe(409);
  });

  it("GET /, /pool, /:id, and DELETE /:id cover all branches", async () => {
    registry.listTenants.mockResolvedValueOnce([{ id: "acme" }]);
    const rList = makeReply();
    await routes["GET /"]({ query: { status: "ACTIVE" } }, rList);
    expect(rList.statusCode).toBe(200);
    expect(rList.body.tenants).toHaveLength(1);

    registry.listTenants.mockRejectedValueOnce(new Error("db"));
    const rListErr = makeReply();
    await routes["GET /"]({ query: {} }, rListErr);
    expect(rListErr.statusCode).toBe(500);

    pool.getStats.mockReturnValueOnce({ active: 1 });
    const rPool = makeReply();
    await routes["GET /pool"]({}, rPool);
    expect(rPool.statusCode).toBe(200);

    pool.getStats.mockImplementationOnce(() => {
      throw new Error("pool err");
    });
    const rPoolErr = makeReply();
    await routes["GET /pool"]({}, rPoolErr);
    expect(rPoolErr.statusCode).toBe(500);

    registry.lookupTenant.mockResolvedValueOnce(null);
    const r404 = makeReply();
    await routes["GET /:id"]({ params: { id: "missing" } }, r404);
    expect(r404.statusCode).toBe(404);

    registry.lookupTenant.mockResolvedValueOnce({ id: "acme", status: "ACTIVE" });
    const rOne = makeReply();
    await routes["GET /:id"]({ params: { id: "acme" } }, rOne);
    expect(rOne.statusCode).toBe(200);

    registry.lookupTenant.mockRejectedValueOnce(new Error("db"));
    const rOneErr = makeReply();
    await routes["GET /:id"]({ params: { id: "acme" } }, rOneErr);
    expect(rOneErr.statusCode).toBe(500);

    pool.evict.mockResolvedValueOnce(undefined);
    provisioner.deprovisionTenant.mockResolvedValueOnce(undefined);
    const rDel = makeReply();
    await routes["DELETE /:id"]({ params: { id: "acme" } }, rDel);
    expect(rDel.statusCode).toBe(200);

    pool.evict.mockRejectedValueOnce(new Error("not found"));
    const rDelErr = makeReply();
    await routes["DELETE /:id"]({ params: { id: "acme" } }, rDelErr);
    expect(rDelErr.statusCode).toBe(404);
  });
});
