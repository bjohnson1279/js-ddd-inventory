import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  InsufficientStockError,
  OptimisticConcurrencyError,
} from '../../canonical/CanonicalCatalogStockRepository';
import { JournalBalanceError } from '../../canonical/CanonicalJournalsOutboxRepository';
import {
  CanonicalStorageRuntime,
  getCanonicalRuntime,
  loadCanonicalStorageConfig,
} from '../../canonical/CanonicalStorageRuntime';

function requireCanonicalContext(
  request: FastifyRequest,
  reply: FastifyReply
): { tenantId: string; runtime: CanonicalStorageRuntime } | null {
  const user = (request as any).user;
  const tenantId = typeof user?.tenantId === 'string' ? user.tenantId.trim() : '';
  if (!tenantId) {
    reply.code(401).send({ error: 'Invalid or missing authenticated tenant context' });
    return null;
  }
  const headerTenant = request.headers['x-tenant-id'];
  if (typeof headerTenant === 'string' && headerTenant !== tenantId) {
    reply.code(403).send({ error: 'Tenant ID mismatch' });
    return null;
  }
  const runtime = getCanonicalRuntime();
  if (!runtime) {
    reply.code(503).send({ error: 'Canonical storage mode is not enabled (STORAGE_MODE!=canonical)' });
    return null;
  }
  return { tenantId, runtime };
}

export default async function canonicalRoutes(fastify: FastifyInstance) {
  fastify.get('/status', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const cfg = loadCanonicalStorageConfig();
    return { storageMode: cfg.storageMode, canonicalSchema: cfg.schema };
  });

  fastify.post('/tenants', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    const tenant = await ctx.runtime.identity.upsertTenant(
      ctx.tenantId,
      body.name,
      body.sourceMetadata
    );
    if (body.locationId) {
      await ctx.runtime.catalogStock.ensureTenantAndLocation(
        ctx.tenantId,
        body.name,
        body.locationId,
        body.locationName || body.locationId
      );
    }
    return tenant;
  });

  fastify.post('/catalog/variants', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    const variant = await ctx.runtime.catalogStock.upsertProductAndVariant({
      tenantId: ctx.tenantId,
      productId: body.productId,
      productName: body.productName,
      variantId: body.variantId,
      sku: body.sku,
      variantName: body.variantName || body.productName,
      priceCents: Number(body.priceCents ?? 0),
      currency: body.currency || 'USD',
      baseUnit: body.baseUnit || 'each',
    });
    if (body.primaryBarcode) {
      await ctx.runtime.catalogStock.assignBarcode(
        ctx.tenantId,
        body.variantId,
        String(body.primaryBarcode),
        true
      );
    }
    return variant;
  });

  fastify.get('/stock/sku/:sku/:locationId', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const { sku, locationId } = request.params as { sku: string; locationId: string };
    const stock = await ctx.runtime.catalogStock.getStockBySku(ctx.tenantId, sku, locationId);
    if (!stock) {
      return reply.code(404).send({ error: 'Stock record not found' });
    }
    return stock;
  });

  fastify.post('/stock/receive', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    try {
      return await ctx.runtime.catalogStock.receiveStock({
        tenantId: ctx.tenantId,
        variantId: body.variantId,
        locationId: body.locationId,
        quantity: body.quantity,
        mutationId: body.mutationId,
        reason: body.reason || 'receive',
        expectedVersion: body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
      });
    } catch (err: any) {
      if (err instanceof OptimisticConcurrencyError) {
        return reply.code(409).send({ error: err.message });
      }
      throw err;
    }
  });

  fastify.post('/stock/dispatch', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    try {
      return await ctx.runtime.catalogStock.dispatchStock({
        tenantId: ctx.tenantId,
        variantId: body.variantId,
        locationId: body.locationId,
        quantity: body.quantity,
        mutationId: body.mutationId,
        reason: body.reason || 'dispatch',
        expectedVersion: body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
      });
    } catch (err: any) {
      if (err instanceof OptimisticConcurrencyError || err instanceof InsufficientStockError) {
        return reply.code(409).send({ error: err.message });
      }
      throw err;
    }
  });

  fastify.post('/journals', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    try {
      return await ctx.runtime.journalsOutbox.postJournal({
        tenantId: ctx.tenantId,
        journalId: body.journalId,
        entryDate: body.entryDate,
        description: body.description,
        accountingMethod: body.accountingMethod || 'ACCRUAL',
        currency: body.currency || 'USD',
        actorId: body.actorId || 'system',
        kind: body.kind || 'MANUAL',
        sourceId: body.sourceId,
        referenceId: body.referenceId,
        lines: body.lines || [],
      });
    } catch (err: any) {
      if (err instanceof JournalBalanceError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  fastify.get('/journals/:journalId', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const { journalId } = request.params as { journalId: string };
    const journal = await ctx.runtime.journalsOutbox.getJournal(ctx.tenantId, journalId);
    if (!journal) {
      return reply.code(404).send({ error: 'Journal not found' });
    }
    return journal;
  });

  fastify.post('/outbox', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    return ctx.runtime.journalsOutbox.appendOutboxEvent({
      tenantId: ctx.tenantId,
      streamId: body.streamId,
      aggregateType: body.aggregateType,
      aggregateId: body.aggregateId,
      eventType: body.eventType,
      payload: body.payload,
      eventId: body.eventId,
    });
  });

  fastify.post('/identity/permissions', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    return ctx.runtime.identity.upsertPermission(ctx.tenantId, body.id, body.sourceMetadata);
  });

  fastify.post('/identity/roles', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    const role = await ctx.runtime.identity.upsertRole(
      ctx.tenantId,
      body.id,
      body.name,
      body.sourceMetadata
    );
    for (const permId of body.permissions || []) {
      await ctx.runtime.identity.upsertPermission(ctx.tenantId, permId);
      await ctx.runtime.identity.grantPermissionToRole(ctx.tenantId, body.id, permId);
    }
    return role;
  });

  fastify.post('/identity/users', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const body = (request.body || {}) as any;
    const user = await ctx.runtime.identity.createUser(ctx.tenantId, {
      id: body.id,
      email: body.email,
      passwordHash: body.passwordHash,
      active: body.active,
      displayName: body.displayName,
      sourceMetadata: body.sourceMetadata,
    });
    let projectedRole = user.role;
    for (const roleId of body.roleIds || []) {
      projectedRole = await ctx.runtime.identity.assignRoleToUser(ctx.tenantId, body.id, roleId);
    }
    return { ...user, role: projectedRole };
  });

  fastify.get('/identity/users/:userId/permissions/:permissionId', async (request, reply) => {
    const ctx = requireCanonicalContext(request, reply);
    if (!ctx) return;
    const { userId, permissionId } = request.params as { userId: string; permissionId: string };
    const allowed = await ctx.runtime.identity.hasPermission(ctx.tenantId, userId, permissionId);
    return { tenantId: ctx.tenantId, userId, permissionId, allowed };
  });
}
