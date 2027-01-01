process.env.ENCRYPTION_KEY = "test_encryption_key";
process.env.JWT_SECRET = "dummy_test_secret";
process.env.SHOPIFY_API_SECRET = "dummy_test_secret";

import { AuthController } from "../../../src/infrastructure/http/controllers/AuthController";
import { pool, prisma } from "../../../src/infrastructure/database/prisma";

// Deletes every organization, so it runs only in CI, where the database is temporary.
const inCi = process.env.CI === "true" && /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");

(inCi ? describe : describe.skip)("organization setup on PostgreSQL", () => {
  const originalEnv = process.env.NODE_ENV;
  beforeAll(async () => {
    process.env.NODE_ENV = "development";
    await prisma.tenantModel.deleteMany();
  });
  afterAll(async () => {
    await prisma.tenantModel.deleteMany();
    process.env.NODE_ENV = originalEnv;
    await pool.end();
  });

  const setup = async (name: string) => {
    let status = 0;
    const reply = {
      status: (code: number) => {
        status = code;
        return reply;
      },
      send: () => reply,
    };
    const body = { orgName: name, tenantId: `tenant-${name}`, adminName: name, adminEmail: `${name}@example.com`, adminPassword: "Password123!" };
    await AuthController.setup({ body }, reply);
    return status;
  };

  it("creates exactly one organization from simultaneous requests, and none afterwards", async () => {
    // The first round also creates the shared roles and permissions, so let it finish alone.
    expect(await setup("first")).toBe(200);
    expect(await setup("later")).toBe(409);

    await prisma.tenantModel.deleteMany();
    const statuses = await Promise.all(["a", "b", "c", "d"].map(setup));
    expect(statuses.sort()).toEqual([200, 409, 409, 409]);
    expect(await prisma.tenantModel.count()).toBe(1);

    const admins = await prisma.userModel.findMany({ include: { userRoles: true } });
    expect(admins).toHaveLength(1);
    expect(admins[0].userRoles.map((r) => r.roleId)).toEqual(["admin"]);
  });
});
