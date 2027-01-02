import { pool, prisma } from "../../../src/infrastructure/database/prisma";
import { enableRowLevelSecurity, rlsTables } from "../../../src/infrastructure/database/rls";

// Changes table security and creates a role, so it runs only in CI, where the database is temporary.
const inCi = process.env.CI === "true" && /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");

(inCi ? describe : describe.skip)("row-level security on PostgreSQL", () => {
  const ROLE = "rls_test_reader";

  afterAll(async () => {
    for (const { table } of rlsTables) {
      await pool.query(`DROP POLICY IF EXISTS tenant_isolation ON ${table}`).catch(() => {});
      await pool.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`).catch(() => {});
      await pool.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`).catch(() => {});
    }
    await pool.query("DELETE FROM notifications WHERE id LIKE 'rls-test-%'");
    await pool.query(`DROP OWNED BY ${ROLE}`);
    await pool.query(`DROP ROLE ${ROLE}`);
    await pool.end();
  });

  it("shows a normal role only its own tenant's rows, and never locks a table without a policy", async () => {
    await pool.query(`CREATE ROLE ${ROLE} NOSUPERUSER NOBYPASSRLS`);
    await pool.query(`GRANT SELECT ON notifications TO ${ROLE}`);
    await pool.query(
      "INSERT INTO notifications (id, tenant_id, title, message) VALUES ('rls-test-a', 'tenant-a', 't', 'm'), ('rls-test-b', 'tenant-b', 't', 'm')",
    );

    await enableRowLevelSecurity(prisma);

    const visibleTo = async (tenant: string) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`SET LOCAL ROLE ${ROLE}`);
        await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenant]);
        const { rows } = await client.query("SELECT id FROM notifications WHERE id LIKE 'rls-test-%' ORDER BY id");
        return rows.map((row) => row.id);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    expect(await visibleTo("tenant-a")).toEqual(["rls-test-a"]);
    expect(await visibleTo("tenant-b")).toEqual(["rls-test-b"]);
    expect(await visibleTo("")).toEqual([]);

    const { rows } = await pool.query(`
      SELECT c.relname AS name, c.relrowsecurity AS locked,
             EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid) AS has_policy
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY($1)
    `, [rlsTables.map(({ table }) => table)]);
    expect(rows.filter((row) => row.locked !== row.has_policy)).toEqual([]);
    expect(rows.find((row) => row.name === "users")).toMatchObject({ locked: true, has_policy: true });
  });
});
