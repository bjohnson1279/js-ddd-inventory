import { FastifyRequest, FastifyReply, FastifyPluginAsync } from "fastify";
import { prisma } from "../../database/prisma";
import { ComplianceLedgerService } from "../../../domain/services/ComplianceLedgerService";
import { Logger } from "../../../infrastructure/logging/logger";
import { requireTenantId } from "../../database/tenantContext";

export class ComplianceController {
  public static async list(request: any, reply: any) {
    try {
      const tenantId = requireTenantId(request);
      let ledger: any[] = [];
      try {
        ledger = await prisma.complianceLedgerModel.findMany({
          where: { tenantId },
          orderBy: { sequenceNumber: "desc" }
        });
      } catch (e) {
        ledger = ComplianceLedgerService.getInMemoryLedger(tenantId);
      }

      reply.status(200).send(ledger);
    } catch (error: any) {
      Logger.error({ context: "ComplianceController", message: "Error listing ledger:", error: error });
      reply.status(500).send({ error: "Failed to load compliance ledger." });
    }
  }

  public static async verify(request: any, reply: any) {
    try {
      const tenantId = requireTenantId(request);
      const result = await ComplianceLedgerService.validateLedger(tenantId);
      
      reply.status(200).send(result);
    } catch (error: any) {
      Logger.error({ context: "ComplianceController", message: "Error verifying ledger:", error: error });
      reply.status(500).send({ error: "Failed to run cryptographic validation on compliance ledger." });
    }
  }

  public static async reconstruct(request: any, reply: any) {
    try {
      const tenantId = requireTenantId(request);
      const timestamp = request.query && typeof (request.query as any).timestamp === "string" ? (request.query as any).timestamp : undefined;
      const result = await ComplianceLedgerService.reconstructState(tenantId, timestamp);
      reply.status(200).send(result);
    } catch (error: any) {
      Logger.error({ context: "ComplianceController", message: "Error reconstructing state:", error: error });
      reply.status(500).send({ error: "Failed to reconstruct state." });
    }
  }

  public static async replay(request: any, reply: any) {
    try {
      const tenantId = requireTenantId(request);
      const timestamp = request.query && typeof (request.query as any).timestamp === "string" ? (request.query as any).timestamp : undefined;
      const result = await ComplianceLedgerService.replayAudit(tenantId, timestamp);
      reply.status(200).send(result);
    } catch (error: any) {
      Logger.error({ context: "ComplianceController", message: "Error replaying audit log:", error: error });
      reply.status(500).send({ error: "Failed to replay audit log." });
    }
  }
}

