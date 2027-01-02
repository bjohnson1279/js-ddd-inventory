import { PrismaClient } from "@prisma/client";
import { Logger } from "../logging/logger";
import format from "pg-format";

export const rlsTables = [
  { table: "inventory_items", column: "tenant_id" },
  { table: "barcodes", column: "tenant_id" },
  { table: "serialized_items", column: "tenant_id" },
  { table: "inventory_cost_layers", column: "tenant_id" },
  { table: "journal_entries", column: "tenant_id" },
  { table: "tenant_configs", column: "tenant_id" },
  { table: "purchase_orders", column: "tenant_id" },
  { table: "inventory_audits", column: "tenant_id" },
  { table: "rmas", column: "tenant_id" },
  { table: "quarantine_items", column: "tenant_id" },
  { table: "users", column: "tenant_id" },
  { table: "api_tokens", column: "tenant_id" },
  { table: "notifications", column: "tenant_id" },
  { table: "audit_discrepancies", column: "tenant_id" },
];

export async function enableRowLevelSecurity(prisma: PrismaClient): Promise<void> {
  Logger.info({ context: "RLS", message: "Setting up PostgreSQL Row-Level Security (RLS) policies..." });

  const identifierRegex = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

  for (const { table, column } of rlsTables) {
    if (!identifierRegex.test(table) || !identifierRegex.test(column)) {
      Logger.warn({ context: "RLS", message: `[RLS Setup Warning] Invalid table or column identifier. Skipping RLS setup.`, table, column });
      continue;
    }

    try {
      // All or nothing: a table with RLS forced but no policy would hide every row.
      await prisma.$transaction([
        prisma.$executeRawUnsafe(format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', table)),
        // Table owners skip RLS unless it is forced.
        prisma.$executeRawUnsafe(format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', table)),
        prisma.$executeRawUnsafe(format('DROP POLICY IF EXISTS tenant_isolation ON %I;', table)),
        prisma.$executeRawUnsafe(format(`
          CREATE POLICY tenant_isolation ON %I
          USING (%I = current_setting('app.current_tenant_id', true));
        `, table, column)),
      ]);
      Logger.info({ context: "RLS", message: `Successfully enabled RLS on table "${table}" (column: "${column}").`, table, column });
    } catch (err: any) {
      Logger.warn({ context: "RLS", message: `[RLS Setup Warning] Could not enable RLS on table "${table}"`, table, error: err.message });
    }
  }
}

/**
 * Applies the policies only when ENABLE_ROW_LEVEL_SECURITY=true.
 *
 * Off by default because the app is not ready for them: prisma.ts sets the tenant on
 * one pooled connection while the query may run on another, and login looks users up
 * before any tenant is set. A normal database role would see missing rows.
 */
export async function setUpRowLevelSecurity(prisma: PrismaClient): Promise<void> {
  if (process.env.ENABLE_ROW_LEVEL_SECURITY !== "true") {
    Logger.warn({ context: "RLS", message: "Row-level security is off. Tenant separation relies on the application's own queries." });
    return;
  }

  try {
    const [role] = await prisma.$queryRaw<{ bypasses: boolean }[]>`
      SELECT (rolsuper OR rolbypassrls) AS bypasses FROM pg_roles WHERE rolname = current_user
    `;
    if (role?.bypasses) {
      Logger.warn({ context: "RLS", message: "The database user bypasses row-level security, so the policies will not protect its queries. Connect as a role without SUPERUSER or BYPASSRLS." });
    }
  } catch (err: any) {
    Logger.warn({ context: "RLS", message: "Could not check whether the database user bypasses row-level security.", error: err.message });
  }

  await enableRowLevelSecurity(prisma);
}
