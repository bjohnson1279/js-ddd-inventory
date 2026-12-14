import { FastifyRequest, FastifyReply, FastifyPluginAsync } from "fastify";
import { AnomalyDetectionService } from "../../../domain/services/AnomalyDetectionService";
import { requireTenantId } from "../../database/tenantContext";

const router: FastifyPluginAsync = async (fastify) => {
const anomalyService = new AnomalyDetectionService();

fastify.get("/analyze", async (request: any, reply: any) => {
  try {
    const tenantId = requireTenantId(request as any);
    const result = await anomalyService.analyze(tenantId);
    reply.send(result);
  } catch (err: any) {
    reply.status(200).send({
      alerts: [],
      totalCritical: 0,
      totalHigh: 0,
      totalMedium: 0,
      totalLow: 0,
      overallRiskScore: 0,
    });
  }
});

};
export default router;
