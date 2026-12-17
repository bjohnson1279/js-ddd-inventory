import request from 'supertest';
import jwt from 'jsonwebtoken';
import { authMiddleware } from '../../../src/infrastructure/http/middleware/auth';

const tenantToken = jwt.sign({ actorId: 'user-1', role: 'admin', tenantId: 'tenant-1' }, process.env.JWT_SECRET as string);
import fastify from "fastify";
import { cycleCountRouter } from '../../../src/infrastructure/http/routes/cycleCount.routes';
import { randomUUID } from "crypto";

const planStore = new Map<string, any>();
const auditStore = new Map<string, any>();

jest.mock('../../../src/infrastructure/database/prisma', () => ({
  prisma: {
    cycleCountPlanModel: {
      create: jest.fn(async (args: any) => {
        const item = { id: randomUUID(), createdAt: new Date(), ...args.data };
        planStore.set(item.id, item);
        return item;
      }),
      findMany: jest.fn(async (args: any) => {
        return Array.from(planStore.values()).filter(p => p.tenantId === args?.where?.tenantId && p.isActive === args?.where?.isActive);
      }),
    },
    inventoryAuditModel: {
      create: jest.fn(async (args: any) => {
        const item = { id: randomUUID(), createdAt: new Date(), ...args.data };
        auditStore.set(item.id, item);
        return item;
      }),
    },
    inventoryAuditItemModel: {
      createMany: jest.fn(async () => {}),
    },
    $disconnect: jest.fn(),
  },
}));

const app = fastify();
// Real auth middleware: the tenant comes from the signed token, as in production.
app.addHook('preHandler', authMiddleware as any);
app.register(cycleCountRouter, { prefix: '/api/cycle-counts' });

describe('CycleCount E2E', () => {
  beforeAll(async () => {
    await app.ready();
  });

  beforeEach(() => {
    planStore.clear();
    auditStore.clear();
    jest.clearAllMocks();
  });

  it('should create a cycle count plan', async () => {
    const res = await request((app as any).server)
      .post('/api/cycle-counts/plans')
      .set('Authorization', `Bearer ${tenantToken}`)
      .send({
        tenantId: 'tenant-1',
        name: 'Daily A-Items',
        abcClassification: 'A',
        frequencyDays: 30
      });
    
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Daily A-Items');
  });

  it('refuses a plan whose body names another tenant', async () => {
    const res = await request((app as any).server)
      .post('/api/cycle-counts/plans')
      .set('Authorization', `Bearer ${tenantToken}`)
      .send({ tenantId: 'tenant-2', name: 'Cross-tenant', abcClassification: 'A', frequencyDays: 30 });

    expect(res.status).toBe(403);
    expect(planStore.size).toBe(0);
  });

  it('rejects a token without a tenantId claim', async () => {
    const tenantless = jwt.sign({ actorId: 'user-1', role: 'admin' }, process.env.JWT_SECRET as string);
    const res = await request((app as any).server)
      .post('/api/cycle-counts/plans')
      .set('Authorization', `Bearer ${tenantless}`)
      .send({ name: 'No tenant', abcClassification: 'A', frequencyDays: 30 });

    expect(res.status).toBe(401);
    expect(planStore.size).toBe(0);
  });

  it('should schedule cycle counts based on active plans', async () => {
    planStore.set('p1', { id: 'p1', tenantId: 'tenant-1', name: 'Daily A-Items', abcClassification: 'A', frequencyDays: 30, zone: 'ZONE-1', isActive: true });

    const res = await request((app as any).server)
      .post('/api/cycle-counts/schedule')
      .set('Authorization', `Bearer ${tenantToken}`)
      .send({ tenantId: 'tenant-1' });
    
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('scheduled');
    expect(res.body).toHaveProperty('audits');
  });
});
