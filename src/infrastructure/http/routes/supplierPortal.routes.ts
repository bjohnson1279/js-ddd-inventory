import crypto from 'crypto';
import { FastifyPluginAsync } from 'fastify';
import { prisma } from '../../database/prisma';

export const supplierPortalRouter: FastifyPluginAsync = async (fastify) => {
  fastify.post('/asn', async (request: any, reply: any) => {
    try {
      const body = request.body || {};
      const supplierId = body.supplierId;
      if (!supplierId || typeof supplierId !== 'string') {
        return reply.status(400).send({ error: 'supplierId is required' });
      }

      const asnNumber =
        typeof body.asnNumber === 'string' && body.asnNumber.trim()
          ? body.asnNumber.trim()
          : `ASN-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

      const expectedRaw = body.expectedDelivery || body.expectedArrivalDate;
      const expectedDelivery = expectedRaw ? new Date(expectedRaw) : new Date(Date.now() + 7 * 86400 * 1000);
      if (Number.isNaN(expectedDelivery.getTime())) {
        return reply.status(400).send({ error: 'Invalid expectedDelivery date' });
      }

      const created = await (prisma as any).supplierASN.create({
        data: {
          asnNumber,
          supplierId,
          expectedDelivery,
          status: 'SUBMITTED',
        },
      });

      return reply.status(201).send(created);
    } catch (error: any) {
      return reply.status(500).send({ error: error?.message || 'Failed to submit ASN' });
    }
  });

  fastify.get('/asn', async (request: any, reply: any) => {
    try {
      const supplierId =
        request.query && typeof request.query.supplierId === 'string'
          ? request.query.supplierId
          : undefined;

      const rows = await (prisma as any).supplierASN.findMany({
        where: supplierId ? { supplierId } : undefined,
        orderBy: { createdAt: 'desc' },
      });

      return reply.status(200).send(rows);
    } catch (error: any) {
      return reply.status(500).send({ error: error?.message || 'Failed to list ASNs' });
    }
  });

  fastify.post('/asn/:id/deliver', async (request: any, reply: any) => {
    try {
      const { id } = request.params as any;
      const updated = await (prisma as any).supplierASN.update({
        where: { id },
        data: {
          status: 'DELIVERED',
          actualDelivery: new Date(),
        },
      });
      return reply.status(200).send(updated);
    } catch (error: any) {
      return reply.status(500).send({ error: error?.message || 'Failed to mark ASN delivered' });
    }
  });
};
