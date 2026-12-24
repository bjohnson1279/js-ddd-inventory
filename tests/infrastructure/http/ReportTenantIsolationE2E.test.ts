process.env.JWT_SECRET = process.env.JWT_SECRET || "dummy_jwt_secret";

import rateLimit from "@fastify/rate-limit";
import crypto from "crypto";
import fs from "fs";
import Fastify, { FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import request from "supertest";
import accountingRoutes from "../../../src/infrastructure/http/routes/accounting.routes";
import reportRoutes from "../../../src/infrastructure/http/routes/report.routes";
import { authMiddleware } from "../../../src/infrastructure/http/middleware/auth";
import { prisma } from "../../../src/infrastructure/database/prisma";
import { FileStorageService } from "../../../src/infrastructure/services/FileStorageService";
import { ReportGeneratorService } from "../../../src/infrastructure/services/ReportGeneratorService";

// pdfkit pulls in an ESM-only dependency that Jest cannot require; these tests export CSV.
jest.mock("pdfkit", () => jest.fn());

/** Two tenants with stock in the same database; neither may see or drive the other's reports. */
describe("Report tenant isolation (PostgreSQL)", () => {
  const run = crypto.randomUUID().slice(0, 8);
  const tenants = [`acme-${run}`, `globex-${run}`];
  const [acme, globex] = tenants;
  const location = `loc-${run}`;
  const skuOf = (tenant: string) => `SKU-${tenant}`;
  const token = (tenantId: string) =>
    jwt.sign({ actorId: `user-${tenantId}`, role: "admin", tenantId }, process.env.JWT_SECRET as string);
  const files: string[] = [];
  let app: FastifyInstance;
  let acmeReport: string;

  const post = (tenant: string, url: string, body: object) =>
    request(app.server).post(url).set("Authorization", `Bearer ${token(tenant)}`).send(body);

  beforeAll(async () => {
    app = Fastify();
    await app.register(rateLimit, { max: 1000, timeWindow: "1 minute" });
    app.addHook("preHandler", authMiddleware as any);
    await app.register(reportRoutes, { prefix: "/api/reports" });
    await app.register(accountingRoutes, { prefix: "/api/accounting" });
    await app.ready();

    for (const tenant of tenants) {
      const id = `v-${tenant}`;
      await prisma.productModel.create({
        data: { id: `p-${tenant}`, name: tenant, variants: { create: { id, sku: skuOf(tenant), attributes: "[]" } } },
      });
      await prisma.inventoryModel.create({ data: { id: `i-${tenant}`, sku: skuOf(tenant), locationId: location, quantity: 7 } });
      await prisma.inventoryCostLayerModel.create({
        data: {
          id: `l-${tenant}`, variantId: id, locationId: location, tenantId: tenant, originalQuantity: 10,
          remainingQuantity: 7, unitCostCents: 250, receivedAt: new Date(), purchaseOrderId: "PO",
        },
      });
    }
    const created = await post(acme, "/api/reports", { name: "Stock", type: "INVENTORY_VALUATION" });
    expect(created.status).toBe(201);
    acmeReport = created.body.report.id;
  });

  afterAll(async () => {
    files.forEach((f) => fs.rmSync(f, { force: true }));
    await prisma.reportDefinitionModel.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.inventoryCostLayerModel.deleteMany({ where: { tenantId: { in: tenants } } });
    await prisma.inventoryModel.deleteMany({ where: { locationId: location } });
    await prisma.productModel.deleteMany({ where: { id: { in: tenants.map((t) => `p-${t}`) } } });
    await app.close();
  });

  it("exports only the owning tenant's stock", async () => {
    const executionId = `exec-${run}`;
    await new ReportGeneratorService().generateReport(acmeReport, executionId, "csv");
    const file = new FileStorageService().getFilePath(`inventory_valuation_${executionId}.csv`);
    files.push(file);

    expect(fs.readFileSync(file, "utf8").trim().split("\n")).toEqual([
      "sku,quantity,location",
      `${skuOf(acme)},7,${location}`,
    ]);
  });

  it.each([
    ["execute", { format: "csv" }],
    ["schedule", { cronExpression: "0 9 * * *" }],
  ])("answers 404 when another tenant tries to %s the report, and writes nothing", async (action, body) => {
    const denied = await post(globex, `/api/reports/${acmeReport}/${action}`, body);
    expect(denied.status).toBe(404);
    expect(await prisma.reportExecutionModel.count({ where: { reportDefinitionId: acmeReport } })).toBe(0);
    expect(await prisma.reportScheduleModel.count({ where: { reportDefinitionId: acmeReport } })).toBe(0);
  });

  it("values only the caller's stock in the valuation report", async () => {
    for (const tenant of tenants) {
      const res = await request(app.server)
        .get(`/api/accounting/valuation-report?locationId=${location}`)
        .set("Authorization", `Bearer ${token(tenant)}`);
      expect(res.status).toBe(200);
      expect(res.body.map((r: any) => [r.sku, r.totalValueCents])).toEqual([[skuOf(tenant), 1750]]);
    }
  });

  it("lets the owner execute the report", async () => {
    const res = await post(acme, `/api/reports/${acmeReport}/execute`, { format: "csv" });
    expect(res.status).toBe(202);
    await prisma.outboxEventModel.deleteMany({ where: { payload: { contains: res.body.executionId } } });
  });
});
