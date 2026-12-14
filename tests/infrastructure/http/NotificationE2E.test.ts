import request from 'supertest';
import jwt from 'jsonwebtoken';
import { authMiddleware } from '../../../src/infrastructure/http/middleware/auth';

const tenantToken = jwt.sign({ actorId: 'user-1', role: 'admin', tenantId: 'tenant-1' }, process.env.JWT_SECRET as string);
import fastify from "fastify";
import { notificationRouter } from '../../../src/infrastructure/http/routes/notification.routes';
import { randomUUID } from "crypto";

const notificationStore = new Map<string, any>();
const preferenceStore = new Map<string, any>();

jest.mock('../../../src/infrastructure/database/prisma', () => ({
  prisma: {
    notificationModel: {
      findMany: jest.fn(async (args: any) => {
        return Array.from(notificationStore.values()).filter(
          n => n.tenantId === args.where.tenantId && n.isRead === args.where.isRead
        );
      }),
      update: jest.fn(async (args: any) => {
        const item = notificationStore.get(args.where.id) || {};
        const updated = { ...item, ...args.data };
        notificationStore.set(args.where.id, updated);
        return updated;
      }),
    },
    notificationPreferenceModel: {
      upsert: jest.fn(async (args: any) => {
        const key = `${args.create.userId}_${args.create.channel}_${args.create.eventType}`;
        const item = { id: randomUUID(), createdAt: new Date(), ...args.create, ...args.update };
        preferenceStore.set(key, item);
        return item;
      }),
    },
    $disconnect: jest.fn(),
  },
}));

const app = fastify();
// Real auth middleware: the tenant comes from the signed token, as in production.
app.addHook('preHandler', authMiddleware as any);
app.register(notificationRouter, { prefix: '/api/notifications' });

describe('Notification E2E', () => {
  beforeAll(async () => {
    await app.ready();
  });

  beforeEach(() => {
    notificationStore.clear();
    preferenceStore.clear();
    jest.clearAllMocks();
  });

  it('should fetch unread notifications', async () => {
    notificationStore.set('n1', { id: 'n1', tenantId: 'tenant-1', title: 'Alert', message: 'Low stock', isRead: false });

    const res = await request((app as any).server)
      .get('/api/notifications/tenant-1')
      .set('Authorization', `Bearer ${tenantToken}`);
    
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBe(1);
  });

  it('should mark notification as read', async () => {
    notificationStore.set('n1', { id: 'n1', tenantId: 'tenant-1', title: 'Alert', message: 'Low stock', isRead: false });

    const res = await request((app as any).server)
      .patch('/api/notifications/n1/read')
      .set('Authorization', `Bearer ${tenantToken}`);
    
    expect(res.status).toBe(200);
    expect(notificationStore.get('n1').isRead).toBe(true);
  });

  it('should save preferences', async () => {
    const res = await request((app as any).server)
      .post('/api/notifications/preferences')
      .set('Authorization', `Bearer ${tenantToken}`)
      .send({
        userId: 'user-1',
        tenantId: 'tenant-1',
        channel: 'EMAIL',
        eventType: 'LOW_STOCK',
        isEnabled: true
      });
    
    expect(res.status).toBe(201);
  });
});
