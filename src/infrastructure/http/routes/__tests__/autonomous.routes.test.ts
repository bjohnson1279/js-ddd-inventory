import {
  AutonomousSchedulerWorker,
  createAutonomousRoutes,
  InMemoryAutonomousLogStore,
  PrismaAutonomousLogStore,
} from '../autonomous.routes';

function createMockFastify() {
  const routes: Record<string, (req: any, reply: any) => Promise<any>> = {};
  const instance: any = {
    get: (path: string, handler: any) => {
      routes[`GET ${path}`] = handler;
    },
    post: (path: string, handler: any) => {
      routes[`POST ${path}`] = handler;
    },
  };
  return { instance, routes };
}

function createMockReply() {
  const state = { statusCode: 200, payload: undefined as any };
  const reply: any = {
    code(c: number) {
      state.statusCode = c;
      return reply;
    },
    send(body: any) {
      state.payload = body;
      return reply;
    },
  };
  return { reply, state };
}

describe('Autonomous Inventory Worker & Routes (6.6)', () => {
  test('AutonomousSchedulerWorker starts, ticks, and stops cleanly', async () => {
    const store = new InMemoryAutonomousLogStore();
    const worker = new AutonomousSchedulerWorker(store);
    let ticks = 0;
    expect(worker.isRunning).toBe(false);
    worker.start(10, async () => {
      ticks += 1;
      if (ticks === 1) throw new Error('transient');
    });
    worker.start(10, async () => {}); // idempotent
    expect(worker.isRunning).toBe(true);
    await new Promise((r) => setTimeout(r, 45));
    worker.stop();
    expect(worker.isRunning).toBe(false);
    expect(ticks).toBeGreaterThanOrEqual(1);
  });

  test('routes enforce auth, run cycles, list/filter logs, and approve/reject', async () => {
    const store = new InMemoryAutonomousLogStore();
    const { instance, routes } = createMockFastify();
    await createAutonomousRoutes(store)(instance, {});

    for (const key of ['POST /run', 'GET /logs', 'POST /logs/:id/approve', 'POST /logs/:id/reject']) {
      const r = createMockReply();
      await routes[key]({ headers: {} }, r.reply);
      expect(r.state.statusCode).toBe(401);
    }

    const auth = { user: { tenantId: 'tenant-alpha' }, headers: {} };

    // Bad items / bad mode / bad status -> 400
    const rBadItems = createMockReply();
    await routes['POST /run']({ ...auth, body: { items: 'nope' } }, rBadItems.reply);
    expect(rBadItems.state.statusCode).toBe(400);

    const rBadMode = createMockReply();
    await routes['POST /run']({ ...auth, body: { mode: 'BOGUS', items: [] } }, rBadMode.reply);
    expect(rBadMode.state.statusCode).toBe(400);

    const rBadStatus = createMockReply();
    await routes['GET /logs']({ ...auth, query: { status: 'BOGUS' } }, rBadStatus.reply);
    expect(rBadStatus.state.statusCode).toBe(400);

    // Run HUMAN_IN_THE_LOOP
    const rRun = createMockReply();
    await routes['POST /run'](
      {
        ...auth,
        body: {
          mode: 'HUMAN_IN_THE_LOOP',
          items: [
            { sku: 'SKU-LOW', stock: 2, minStock: 10 },
            { sku: 'SKU-OK', stock: 30, minStock: 10 },
          ],
        },
      },
      rRun.reply
    );
    expect(rRun.state.statusCode).toBe(200);
    expect(rRun.state.payload.runCount).toBe(1);
    const pendingId = rRun.state.payload.logs[0].id;

    // Run FULLY_AUTONOMOUS
    const rAuto = createMockReply();
    await routes['POST /run'](
      { ...auth, body: { mode: 'FULLY_AUTONOMOUS', items: [{ sku: 'SKU-AUTO', stock: 1, minStock: 5 }] } },
      rAuto.reply
    );
    expect(rAuto.state.payload.logs[0].status).toBe('EXECUTED');

    // List all & filtered
    const rList = createMockReply();
    await routes['GET /logs']({ ...auth, query: {} }, rList.reply);
    expect(rList.state.payload.logs).toHaveLength(2);

    const rFiltered = createMockReply();
    await routes['GET /logs']({ ...auth, query: { status: 'PENDING_APPROVAL' } }, rFiltered.reply);
    expect(rFiltered.state.payload.logs).toHaveLength(1);

    // Approve pending -> 200, second approve -> 409, missing -> 404
    const rApp = createMockReply();
    await routes['POST /logs/:id/approve']({ ...auth, params: { id: pendingId } }, rApp.reply);
    expect(rApp.state.statusCode).toBe(200);
    expect(rApp.state.payload.status).toBe('EXECUTED');

    const rAppAgain = createMockReply();
    await routes['POST /logs/:id/approve']({ ...auth, params: { id: pendingId } }, rAppAgain.reply);
    expect(rAppAgain.state.statusCode).toBe(409);

    const rAppMissing = createMockReply();
    await routes['POST /logs/:id/approve']({ ...auth, params: { id: 'missing' } }, rAppMissing.reply);
    expect(rAppMissing.state.statusCode).toBe(404);

    // Reject a new pending log -> 200, second reject -> 409, missing -> 404
    const rRun2 = createMockReply();
    await routes['POST /run'](
      { ...auth, body: { mode: 'HUMAN_IN_THE_LOOP', items: [{ sku: 'SKU-REJ', stock: 0, minStock: 4 }] } },
      rRun2.reply
    );
    const rejId = rRun2.state.payload.logs[0].id;

    const rRej = createMockReply();
    await routes['POST /logs/:id/reject']({ ...auth, params: { id: rejId } }, rRej.reply);
    expect(rRej.state.statusCode).toBe(200);
    expect(rRej.state.payload.status).toBe('REJECTED');

    const rRejAgain = createMockReply();
    await routes['POST /logs/:id/reject']({ ...auth, params: { id: rejId } }, rRejAgain.reply);
    expect(rRejAgain.state.statusCode).toBe(409);

    const rRejMissing = createMockReply();
    await routes['POST /logs/:id/reject']({ ...auth, params: { id: 'missing' } }, rRejMissing.reply);
    expect(rRejMissing.state.statusCode).toBe(404);
  });

  test('PrismaAutonomousLogStore persists, reads, and lists rows', async () => {
    const row = {
      id: 'auto-1',
      tenant_id: 'tenant-alpha',
      sku: 'SKU-1',
      action: 'AUTO_REORDER',
      quantity: 18,
      mode: 'HUMAN_IN_THE_LOOP',
      status: 'PENDING_APPROVAL',
      trigger_source: 'MANUAL',
      created_at: '2026-12-08T00:00:00.000Z',
      decided_at: null,
    };
    const prismaMock = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(1),
      $queryRawUnsafe: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce([row])
        .mockResolvedValueOnce([row]),
    };

    const store = new PrismaAutonomousLogStore(prismaMock);
    expect(await store.get('tenant-alpha', 'auto-1')).toBeNull();
    await store.save({
      id: 'auto-1',
      tenantId: 'tenant-alpha',
      sku: 'SKU-1',
      action: 'AUTO_REORDER',
      quantity: 18,
      mode: 'HUMAN_IN_THE_LOOP',
      status: 'PENDING_APPROVAL',
      triggerSource: 'MANUAL',
      createdAt: '2026-12-08T00:00:00.000Z',
      decidedAt: null,
    });
    expect((await store.get('tenant-alpha', 'auto-1'))?.id).toBe('auto-1');
    expect(await store.list('tenant-alpha')).toHaveLength(1);
    expect(await store.list('tenant-alpha', 'PENDING_APPROVAL')).toHaveLength(1);
  });
});
