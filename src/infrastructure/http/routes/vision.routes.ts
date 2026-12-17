import { FastifyPluginAsync } from 'fastify';
import { VisionInspection } from '../../../domain/vision/VisionEntities';
import { InspectionId } from '../../../domain/vision/valueObjects/InspectionId';
import { ComputerVisionService, QaGatewayService } from '../../../domain/vision/VisionServices';
import { requireTenantId } from '../../database/tenantContext';

export const visionRouter: FastifyPluginAsync = async (fastify) => {
  const visionService = new ComputerVisionService();
  const qaGateway = new QaGatewayService();

  fastify.post('/inspect', async (request: any, reply: any) => {
    try {
      const body = request.body || {};
      const { dockStationId, imageUrl, damageThreshold } = body;
      // Tenant comes from the authenticated token; a tenantId in the body is ignored.
      const tenantId = requireTenantId(request);
      if (!imageUrl || typeof imageUrl !== 'string') {
        return reply.status(400).send({ error: 'imageUrl is required' });
      }

      const inspectionId = InspectionId.create();
      const inspection = new VisionInspection(
        inspectionId,
        tenantId,
        dockStationId || 'DOCK-1',
        new Date(),
        imageUrl
      );

      const result = visionService.analyzeImage(imageUrl, inspectionId);
      const threshold = typeof damageThreshold === 'number' ? damageThreshold : 0.7;
      qaGateway.processInspection(inspection, result, threshold);

      return reply.status(200).send({
        inspectionId: inspection.inspectionId.toString(),
        tenantId: inspection.tenantId,
        dockStationId: inspection.dockStationId,
        imageUrl: inspection.imageUrl,
        status: inspection.status,
        capturedAt: inspection.capturedAt.toISOString(),
        result: {
          ...result,
          inspectionId: result.inspectionId.toString(),
        },
      });
    } catch (error: any) {
      return reply.status(500).send({ error: error?.message || 'Vision inspection failed' });
    }
  });
};
