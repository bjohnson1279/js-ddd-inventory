process.env.ENCRYPTION_KEY = "test_encryption_key";
process.env.JWT_SECRET = "dummy_test_secret";
process.env.SHOPIFY_API_SECRET = "dummy_test_secret";

// Outside test mode, setup uses the database. This one holds just enough of it.
const tenants = new Map<string, any>();
const mockPrisma: any = {
  tenantModel: {
    findUnique: jest.fn(async ({ where }: any) => tenants.get(where.id) ?? null),
    create: jest.fn(async ({ data }: any) => {
      if (tenants.has(data.id)) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      tenants.set(data.id, data);
      return data;
    }),
  },
  userModel: { findFirst: jest.fn(async () => null), create: jest.fn(async () => ({})) },
  userRoleModel: { create: jest.fn(async () => ({})) },
  permissionModel: { createMany: jest.fn(async () => ({})) },
  roleModel: { findMany: jest.fn(async () => []), createMany: jest.fn(async () => ({})) },
  rolePermissionModel: { findUnique: jest.fn(async () => ({})), create: jest.fn(async () => ({})) },
};
jest.mock("../../../src/infrastructure/database/prisma", () => ({ prisma: mockPrisma }));

import { AuthController } from "../../../src/infrastructure/http/controllers/AuthController";

type Handler = (request: any, reply: any) => Promise<unknown>;
const call = async (handler: Handler, body: object) => {
  const sent: { status?: number; body?: any } = {};
  const reply = {
    status(code: number) {
      sent.status = code;
      return reply;
    },
    send(payload: unknown) {
      sent.body = payload;
      return reply;
    },
  };
  await handler({ body }, reply);
  return sent;
};
const alice = { orgName: "Acme", tenantId: "tenant-acme", adminName: "Alice", adminEmail: "alice@acme.com", adminPassword: "Password123!" };
const mallory = { ...alice, adminName: "Mallory", adminEmail: "mallory@evil.com", adminPassword: "Hacked123!" };
const setup = (body: object) => call(AuthController.setup, body);
const login = (email: string, password: string) => call(AuthController.login, { tenantId: "tenant-acme", email, password });

describe("organization setup against a database", () => {
  const originalEnv = process.env.NODE_ENV;
  beforeAll(() => {
    process.env.NODE_ENV = "development";
  });
  afterAll(() => {
    process.env.NODE_ENV = originalEnv;
  });
  beforeEach(() => {
    jest.clearAllMocks();
    tenants.clear();
  });

  // The organization is only in the database, as it is after a restart.
  it.each([
    ["a new admin", mallory],
    ["an existing admin's email", { ...mallory, adminEmail: alice.adminEmail }],
  ])("refuses an existing organization for %s", async (_name, body) => {
    tenants.set("tenant-acme", { id: "tenant-acme" });
    expect((await setup(body)).status).toBe(409);
    expect((await login(body.adminEmail, body.adminPassword)).status).toBe(401);
    expect(mockPrisma.userModel.create).not.toHaveBeenCalled();
    expect(mockPrisma.tenantModel.create).not.toHaveBeenCalled();
  });

  it("creates nothing usable when the database fails", async () => {
    mockPrisma.tenantModel.findUnique.mockRejectedValueOnce(new Error("connection refused"));
    expect((await setup(mallory)).status).toBe(500);
    expect((await login(mallory.adminEmail, mallory.adminPassword)).status).toBe(401);
  });

  it("lets only the first of two simultaneous requests through", async () => {
    mockPrisma.tenantModel.findUnique.mockResolvedValue(null);
    const results = await Promise.all([setup(alice), setup(mallory)]);
    mockPrisma.tenantModel.findUnique.mockImplementation(async ({ where }: any) => tenants.get(where.id) ?? null);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("creates a new organization together with its admin", async () => {
    tenants.clear();
    const fresh = { ...alice, tenantId: "tenant-new" };
    expect((await setup(fresh)).status).toBe(200);
    expect(tenants.get("tenant-new")).toMatchObject({
      name: "Acme",
      users: { create: { email: "alice@acme.com", active: true, userRoles: { create: { roleId: "admin" } } } },
    });
  });
});
