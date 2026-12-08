import { FastifyPluginAsync } from 'fastify';
import { CRDTStockResolver, PNCounterState } from '../../../domain/crdt/CRDTStockResolver';

export interface PersistedCrdtReplica {
  tenantId: string;
  sku: string;
  locationId: string;
  increments: Record<string, number>;
  decrements: Record<string, number>;
  value: number;
  version: number;
  updatedAt: string;
}

export interface CrdtReplicaStore {
  get(tenantId: string, sku: string, locationId: string): Promise<PersistedCrdtReplica | null>;
  list(tenantId: string): Promise<PersistedCrdtReplica[]>;
  save(record: PersistedCrdtReplica): Promise<PersistedCrdtReplica>;
}

export class InMemoryCrdtReplicaStore implements CrdtReplicaStore {
  private readonly items = new Map<string, PersistedCrdtReplica>();

  private key(tenantId: string, sku: string, locationId: string): string {
    return `${tenantId}::${sku}::${locationId}`;
  }

  async get(tenantId: string, sku: string, locationId: string): Promise<PersistedCrdtReplica | null> {
    return this.items.get(this.key(tenantId, sku, locationId)) ?? null;
  }

  async list(tenantId: string): Promise<PersistedCrdtReplica[]> {
    return Array.from(this.items.values()).filter((r) => r.tenantId === tenantId);
  }

  async save(record: PersistedCrdtReplica): Promise<PersistedCrdtReplica> {
    this.items.set(this.key(record.tenantId, record.sku, record.locationId), record);
    return record;
  }
}

export class PrismaCrdtReplicaStore implements CrdtReplicaStore {
  private initialized = false;

  constructor(private readonly prisma: any) {}

  private async ensureTable(): Promise<void> {
    if (this.initialized) return;
    await this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS crdt_replica_states (
        tenant_id TEXT NOT NULL,
        sku TEXT NOT NULL,
        location_id TEXT NOT NULL,
        increments JSONB NOT NULL DEFAULT '{}'::jsonb,
        decrements JSONB NOT NULL DEFAULT '{}'::jsonb,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, sku, location_id)
      )
    `);
    this.initialized = true;
  }

  private mapRow(row: any): PersistedCrdtReplica {
    const increments = typeof row.increments === 'string' ? JSON.parse(row.increments) : (row.increments || {});
    const decrements = typeof row.decrements === 'string' ? JSON.parse(row.decrements) : (row.decrements || {});
    return {
      tenantId: row.tenant_id,
      sku: row.sku,
      locationId: row.location_id,
      increments,
      decrements,
      value: CRDTStockResolver.getValue({ sku: row.sku, increments, decrements }),
      version: Number(row.version),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async get(tenantId: string, sku: string, locationId: string): Promise<PersistedCrdtReplica | null> {
    await this.ensureTable();
    const rows = await this.prisma.$queryRawUnsafe(
      `SELECT tenant_id, sku, location_id, increments, decrements, version, updated_at
       FROM crdt_replica_states WHERE tenant_id = $1 AND sku = $2 AND location_id = $3`,
      tenantId,
      sku,
      locationId
    );
    return rows.length > 0 ? this.mapRow(rows[0]) : null;
  }

  async list(tenantId: string): Promise<PersistedCrdtReplica[]> {
    await this.ensureTable();
    const rows = await this.prisma.$queryRawUnsafe(
      `SELECT tenant_id, sku, location_id, increments, decrements, version, updated_at
       FROM crdt_replica_states WHERE tenant_id = $1 ORDER BY sku ASC, location_id ASC`,
      tenantId
    );
    return rows.map((r: any) => this.mapRow(r));
  }

  async save(record: PersistedCrdtReplica): Promise<PersistedCrdtReplica> {
    await this.ensureTable();
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO crdt_replica_states (tenant_id, sku, location_id, increments, decrements, version, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7::timestamptz)
       ON CONFLICT (tenant_id, sku, location_id) DO UPDATE SET
         increments = EXCLUDED.increments,
         decrements = EXCLUDED.decrements,
         version = EXCLUDED.version,
         updated_at = EXCLUDED.updated_at`,
      record.tenantId,
      record.sku,
      record.locationId,
      JSON.stringify(record.increments),
      JSON.stringify(record.decrements),
      record.version,
      record.updatedAt
    );
    return record;
  }
}

function resolveTenantId(request: any): string | null {
  return request.user?.tenantId || request.headers?.['x-tenant-id'] || null;
}

export function createCrdtRoutes(store: CrdtReplicaStore = new InMemoryCrdtReplicaStore()): FastifyPluginAsync {
  return async (fastify) => {
    fastify.post('/increment', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const { sku, locationId, regionId, amount } = request.body || {};
      if (!sku || !locationId || !regionId || typeof amount !== 'number' || amount <= 0) {
        return reply.code(400).send({ error: 'sku, locationId, regionId, and positive amount are required' });
      }
      const existing = await store.get(tenantId, sku, locationId);
      const base: PNCounterState = existing
        ? { sku, increments: existing.increments, decrements: existing.decrements }
        : CRDTStockResolver.createStockCounter(sku);
      const next = CRDTStockResolver.increment(base, regionId, amount);
      const saved = await store.save({
        tenantId,
        sku,
        locationId,
        increments: next.increments,
        decrements: next.decrements,
        value: CRDTStockResolver.getValue(next),
        version: (existing?.version || 0) + 1,
        updatedAt: new Date().toISOString(),
      });
      return reply.code(200).send(saved);
    });

    fastify.post('/decrement', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const { sku, locationId, regionId, amount } = request.body || {};
      if (!sku || !locationId || !regionId || typeof amount !== 'number' || amount <= 0) {
        return reply.code(400).send({ error: 'sku, locationId, regionId, and positive amount are required' });
      }
      const existing = await store.get(tenantId, sku, locationId);
      const base: PNCounterState = existing
        ? { sku, increments: existing.increments, decrements: existing.decrements }
        : CRDTStockResolver.createStockCounter(sku);
      const next = CRDTStockResolver.decrement(base, regionId, amount);
      const saved = await store.save({
        tenantId,
        sku,
        locationId,
        increments: next.increments,
        decrements: next.decrements,
        value: CRDTStockResolver.getValue(next),
        version: (existing?.version || 0) + 1,
        updatedAt: new Date().toISOString(),
      });
      return reply.code(200).send(saved);
    });

    fastify.post('/merge', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const { sku, locationId, increments = {}, decrements = {} } = request.body || {};
      if (!sku || !locationId) {
        return reply.code(400).send({ error: 'sku and locationId are required' });
      }
      for (const map of [increments, decrements]) {
        for (const [region, val] of Object.entries(map)) {
          if (typeof val !== 'number' || val < 0) {
            return reply.code(400).send({ error: `Invalid counter value for region ${region}` });
          }
        }
      }
      const existing = await store.get(tenantId, sku, locationId);
      const base: PNCounterState = existing
        ? { sku, increments: existing.increments, decrements: existing.decrements }
        : CRDTStockResolver.createStockCounter(sku);
      const merged = CRDTStockResolver.merge(base, { sku, increments, decrements });
      const saved = await store.save({
        tenantId,
        sku,
        locationId,
        increments: merged.increments,
        decrements: merged.decrements,
        value: CRDTStockResolver.getValue(merged),
        version: (existing?.version || 0) + 1,
        updatedAt: new Date().toISOString(),
      });
      return reply.code(200).send(saved);
    });

    fastify.get('/states', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const states = await store.list(tenantId);
      return reply.code(200).send({ states });
    });

    fastify.get('/state/:sku/:locationId', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const { sku, locationId } = request.params || {};
      const state = await store.get(tenantId, sku, locationId);
      if (!state) return reply.code(404).send({ error: 'CRDT replica state not found' });
      return reply.code(200).send(state);
    });
  };
}

export default createCrdtRoutes();
