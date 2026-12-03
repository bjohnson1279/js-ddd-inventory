import { FastifyPluginAsync } from 'fastify';
import { prisma } from '../../database/prisma';
import {
  OperatorPerformanceService,
  PredictiveSchedulingEngine,
} from '../../../domain/labor/LaborServices';

export const laborRouter: FastifyPluginAsync = async (fastify) => {
  const performanceService = new OperatorPerformanceService();
  const schedulingEngine = new PredictiveSchedulingEngine();

  fastify.post('/kpi', async (request: any, reply: any) => {
    try {
      const body = request.body || {};
      const {
        operatorId,
        targetDate,
        totalPicks = 0,
        hoursWorked = 0,
        accurateCounts = 0,
        totalCounts = 0,
        distanceMeters = 0,
      } = body;

      if (!operatorId || typeof operatorId !== 'string') {
        return reply.status(400).send({ error: 'operatorId is required' });
      }

      const date = targetDate ? new Date(targetDate) : new Date();
      if (Number.isNaN(date.getTime())) {
        return reply.status(400).send({ error: 'Invalid targetDate' });
      }

      const kpi = performanceService.calculateDailyKpi(
        operatorId,
        date,
        Number(totalPicks),
        Number(hoursWorked),
        Number(accurateCounts),
        Number(totalCounts),
        Number(distanceMeters)
      );

      return reply.status(200).send({
        ...kpi,
        targetDate: kpi.targetDate.toISOString(),
      });
    } catch (error: any) {
      return reply.status(500).send({ error: error?.message || 'Failed to calculate operator KPI' });
    }
  });

  fastify.post('/predict-staffing', async (request: any, reply: any) => {
    try {
      const body = request.body || {};
      const {
        targetDate,
        projectedInboundVolume = 0,
        projectedOutboundVolume = 0,
        averageOperatorTargetPicks = 50,
        shiftDurationHours = 8.0,
      } = body;

      const date = targetDate ? new Date(targetDate) : new Date();
      if (Number.isNaN(date.getTime())) {
        return reply.status(400).send({ error: 'Invalid targetDate' });
      }

      const schedule = schedulingEngine.generateStaffingRecommendation(
        date,
        Number(projectedInboundVolume),
        Number(projectedOutboundVolume),
        Number(averageOperatorTargetPicks),
        Number(shiftDurationHours)
      );

      return reply.status(200).send({
        scheduleId: schedule.scheduleId.toString(),
        targetDate: schedule.targetDate.toISOString(),
        projectedInboundVolume: schedule.projectedInboundVolume,
        projectedOutboundVolume: schedule.projectedOutboundVolume,
        recommendedHeadcount: schedule.recommendedHeadcount,
        status: schedule.status,
      });
    } catch (error: any) {
      return reply.status(500).send({ error: error?.message || 'Failed to predict staffing' });
    }
  });

  fastify.get('/shifts', async (request: any, reply: any) => {
    try {
      const tenantId =
        (request.query && typeof request.query.tenantId === 'string' && request.query.tenantId) ||
        request.tenantId ||
        'tenant-1';
      const shifts = await (prisma as any).laborShift.findMany({
        where: { tenantId },
        orderBy: { startTime: 'desc' },
      });
      return reply.status(200).send(shifts);
    } catch (error: any) {
      return reply.status(500).send({ error: error?.message || 'Failed to list labor shifts' });
    }
  });
};
