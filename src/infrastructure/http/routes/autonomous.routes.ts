import { FastifyPluginAsync } from 'fastify';
import { AutonomousInventoryEngine } from '../../../application/autonomous/AutonomousInventoryEngine';

export interface AutonomousExecutionLog {
  id: string;
  tenantId: string;
  sku: string;
  action: string;
  quantity: number;
  mode: 'HUMAN_IN_THE_LOOP' | 'FULLY_AUTONOMOUS';
  status: 'PENDING_APPROVAL' | 'EXECUTED' | 'REJECTED';
  triggerSource: 'MANUAL' | 'SCHEDULED_WORKER';
  createdAt: string;
  decidedAt: string | null;
}

export interface AutonomousLogStore {
  save(log: AutonomousExecutionLog): Promise<AutonomousExecutionLog>;
  list(tenantId: string, status?: string): Promise<AutonomousExecutionLog[]>;
  get(tenantId: string, id: string): Promise<AutonomousExecutionLog | null>;
}

const VALID_MODES = new Set(['HUMAN_IN_THE_LOOP', 'FULLY_AUTONOMOUS']);
const VALID_STATUSES = new Set(['PENDING_APPROVAL', 'EXECUTED', 'REJECTED']);

export class InMemoryAutonomousLogStore implements AutonomousLogStore {
  private readonly items = new Map<string, AutonomousExecutionLog>();

  async save(log: AutonomousExecutionLog): Promise<AutonomousExecutionLog> {
    this.items.set(`${log.tenantId}::${log.id}`, log);
    return log;
  }

  async list(tenantId: string, status?: string): Promise<AutonomousExecutionLog[]> {
    return Array.from(this.items.values()).filter(
      (r) => r.tenantId === tenantId && (!status || r.status === status)
    );
  }

  async get(tenantId: string, id: string): Promise<AutonomousExecutionLog | null> {
    return this.items.get(`${tenantId}::${id}`) ?? null;
  }
}

export class PrismaAutonomousLogStore implements AutonomousLogStore {
  private initialized = false;

  constructor(private readonly prisma: any) {}

  private async ensureTable(): Promise<void> {
    if (this.initialized) return;
    await this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS autonomous_execution_logs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        sku TEXT NOT NULL,
        action TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        mode TEXT NOT NULL DEFAULT 'HUMAN_IN_THE_LOOP',
        status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
        trigger_source TEXT NOT NULL DEFAULT 'MANUAL',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        decided_at TIMESTAMPTZ NULL
      )
    `);
    this.initialized = true;
  }

  private mapRow(row: any): AutonomousExecutionLog {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      sku: row.sku,
      action: row.action,
      quantity: Number(row.quantity),
      mode: row.mode,
      status: row.status,
      triggerSource: row.trigger_source,
      createdAt: new Date(row.created_at).toISOString(),
      decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
    };
  }

  async save(log: AutonomousExecutionLog): Promise<AutonomousExecutionLog> {
    await this.ensureTable();
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO autonomous_execution_logs (id, tenant_id, sku, action, quantity, mode, status, trigger_source, created_at, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, decided_at = EXCLUDED.decided_at`,
      log.id,
      log.tenantId,
      log.sku,
      log.action,
      log.quantity,
      log.mode,
      log.status,
      log.triggerSource,
      log.createdAt,
      log.decidedAt
    );
    return log;
  }

  async list(tenantId: string, status?: string): Promise<AutonomousExecutionLog[]> {
    await this.ensureTable();
    const rows = status
      ? await this.prisma.$queryRawUnsafe(
          `SELECT * FROM autonomous_execution_logs WHERE tenant_id = $1 AND status = $2 ORDER BY created_at DESC`,
          tenantId,
          status
        )
      : await this.prisma.$queryRawUnsafe(
          `SELECT * FROM autonomous_execution_logs WHERE tenant_id = $1 ORDER BY created_at DESC`,
          tenantId
        );
    return rows.map((r: any) => this.mapRow(r));
  }

  async get(tenantId: string, id: string): Promise<AutonomousExecutionLog | null> {
    await this.ensureTable();
    const rows = await this.prisma.$queryRawUnsafe(
      `SELECT * FROM autonomous_execution_logs WHERE tenant_id = $1 AND id = $2`,
      tenantId,
      id
    );
    return rows.length > 0 ? this.mapRow(rows[0]) : null;
  }
}

export class AutonomousSchedulerWorker {
  private timer: NodeJS.Timeout | null = null;
  private readonly engine = new AutonomousInventoryEngine();

  constructor(private readonly store: AutonomousLogStore) {}

  get isRunning(): boolean {
    return this.timer !== null;
  }

  async runCycle(
    tenantId: string,
    items: Array<{ sku: string; stock: number; minStock: number }>,
    mode: string = 'HUMAN_IN_THE_LOOP',
    triggerSource: 'MANUAL' | 'SCHEDULED_WORKER' = 'MANUAL'
  ): Promise<AutonomousExecutionLog[]> {
    const normalizedMode = mode.trim().toUpperCase();
    if (!VALID_MODES.has(normalizedMode)) {
      throw new Error(`Unsupported autonomous mode: ${mode}`);
    }
    const tasks = this.engine.runRebalanceRoutine(items);
    const created: AutonomousExecutionLog[] = [];
    for (const task of tasks) {
      const status = normalizedMode === 'FULLY_AUTONOMOUS' ? 'EXECUTED' : 'PENDING_APPROVAL';
      const now = new Date().toISOString();
      const log = await this.store.save({
        id: task.id,
        tenantId,
        sku: task.sku,
        action: task.action,
        quantity: task.quantity,
        mode: normalizedMode as 'HUMAN_IN_THE_LOOP' | 'FULLY_AUTONOMOUS',
        status,
        triggerSource,
        createdAt: now,
        decidedAt: status === 'EXECUTED' ? now : null,
      });
      created.push(log);
    }
    return created;
  }

  start(intervalMs: number, tickFn: () => Promise<void>): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void tickFn().catch(() => {});
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

function resolveTenantId(request: any): string | null {
  return request.user?.tenantId || request.headers?.['x-tenant-id'] || null;
}

export function createAutonomousRoutes(
  store: AutonomousLogStore = new InMemoryAutonomousLogStore()
): FastifyPluginAsync {
  const worker = new AutonomousSchedulerWorker(store);

  return async (fastify) => {
    fastify.post('/run', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const { items = [], mode = 'HUMAN_IN_THE_LOOP' } = request.body || {};
      if (!Array.isArray(items)) {
        return reply.code(400).send({ error: 'items must be an array' });
      }
      try {
        const logs = await worker.runCycle(tenantId, items, mode, 'MANUAL');
        return reply.code(200).send({ runCount: logs.length, logs });
      } catch (err: any) {
        return reply.code(400).send({ error: err.message });
      }
    });

    fastify.get('/logs', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const status = request.query?.status ? String(request.query.status).trim().toUpperCase() : undefined;
      if (status && !VALID_STATUSES.has(status)) {
        return reply.code(400).send({ error: `Unsupported status: ${status}` });
      }
      const logs = await store.list(tenantId, status);
      return reply.code(200).send({ logs });
    });

    fastify.post('/logs/:id/approve', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const existing = await store.get(tenantId, request.params?.id);
      if (!existing) return reply.code(404).send({ error: 'Autonomous execution log not found' });
      if (existing.status !== 'PENDING_APPROVAL') {
        return reply.code(409).send({ error: `Log is already ${existing.status}` });
      }
      const updated = await store.save({
        ...existing,
        status: 'EXECUTED',
        decidedAt: new Date().toISOString(),
      });
      return reply.code(200).send(updated);
    });

    fastify.post('/logs/:id/reject', async (request: any, reply: any) => {
      const tenantId = resolveTenantId(request);
      if (!tenantId) return reply.code(401).send({ error: 'Authentication required' });
      const existing = await store.get(tenantId, request.params?.id);
      if (!existing) return reply.code(404).send({ error: 'Autonomous execution log not found' });
      if (existing.status !== 'PENDING_APPROVAL') {
        return reply.code(409).send({ error: `Log is already ${existing.status}` });
      }
      const updated = await store.save({
        ...existing,
        status: 'REJECTED',
        decidedAt: new Date().toISOString(),
      });
      return reply.code(200).send(updated);
    });
  };
}

export default createAutonomousRoutes();
