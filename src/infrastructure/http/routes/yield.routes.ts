import { FastifyPluginAsync } from 'fastify';
import { DynamicPricingEngine, YieldCalculationService } from '../../../domain/yield_management/YieldServices';

export const yieldRouter: FastifyPluginAsync = async (fastify) => {
  const engine = new DynamicPricingEngine(new YieldCalculationService());

  fastify.post('/recommend-markdown', async (request: any, reply: any) => {
    try {
      const body = request.body || {};
      const { metrics, profile } = body;
      if (!metrics || !profile || !metrics.sku || !profile.sku) {
        return reply.status(400).send({ error: 'metrics and profile with sku are required' });
      }

      const recommendation = engine.generateMarkdown(metrics, profile);
      if (!recommendation) {
        return reply.status(200).send({ recommendation: null });
      }

      return reply.status(200).send({
        recommendation: {
          id: recommendation.id.toString(),
          sku: recommendation.sku,
          recommendedPriceCents: recommendation.recommendedPriceCents,
          reasoning: recommendation.reasoning,
          status: recommendation.status,
        },
      });
    } catch (error: any) {
      return reply.status(500).send({ error: error?.message || 'Failed to compute markdown recommendation' });
    }
  });
};
