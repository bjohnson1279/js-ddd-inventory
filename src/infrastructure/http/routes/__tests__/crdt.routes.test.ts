import {
  createCrdtRoutes,
  InMemoryCrdtReplicaStore,
  PrismaCrdtReplicaStore,
} from '../crdt.routes';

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

describe('CRDT Multi-Region Replication Routes (6.5)', () => {
  test('enforces auth, validates payloads, and converges increment/decrement/merge', async () => {
    const store = new InMemoryCrdtReplicaStore();
    const { instance, routes } = createMockFastify();
    await createCrdtRoutes(store)(instance, {});

    // Unauthenticated -> 401
    for (const key of ['POST /increment', 'POST /decrement', 'POST /merge', 'GET /states', 'GET /state/:sku/:locationId']) {
      const r = createMockReply();
      await routes[key]({ headers: {} }, r.reply);
      expect(r.state.statusCode).toBe(401);
    }

    const auth = { user: { tenantId: 'tenant-alpha' }, headers: {} };

    // Missing state -> 404
    const r404 = createMockReply();
    await routes['GET /state/:sku/:locationId']({ ...auth, params: { sku: 'SKU-1', locationId: 'loc-1' } }, r404.reply);
    expect(r404.state.statusCode).toBe(404);

    // Invalid payloads -> 400
    const rBadInc = createMockReply();
    await routes['POST /increment']({ ...auth, body: { sku: 'SKU-1', amount: -5 } }, rBadInc.reply);
    expect(rBadInc.state.statusCode).toBe(400);

    const rBadDec = createMockReply();
    await routes['POST /decrement']({ ...auth, body: { sku: 'SKU-1', amount: 0 } }, rBadDec.reply);
    expect(rBadDec.state.statusCode).toBe(400);

    const rBadMergeMissing = createMockReply();
    await routes['POST /merge']({ ...auth, body: {} }, rBadMergeMissing.reply);
    expect(rBadMergeMissing.state.statusCode).toBe(400);

    const rBadMergeNeg = createMockReply();
    await routes['POST /merge'](
      { ...auth, body: { sku: 'SKU-1', locationId: 'loc-1', increments: { 'ap-1': -1 } } },
      rBadMergeNeg.reply
    );
    expect(rBadMergeNeg.state.statusCode).toBe(400);

    // Increment +20 in us-east
    const rInc = createMockReply();
    await routes['POST /increment'](
      { ...auth, body: { sku: 'SKU-1', locationId: 'loc-1', regionId: 'us-east', amount: 20 } },
      rInc.reply
    );
    expect(rInc.state.statusCode).toBe(200);
    expect(rInc.state.payload.value).toBe(20);

    // Decrement -5 in us-east -> 15
    const rDec = createMockReply();
    await routes['POST /decrement'](
      { ...auth, body: { sku: 'SKU-1', locationId: 'loc-1', regionId: 'us-east', amount: 5 } },
      rDec.reply
    );
    expect(rDec.state.statusCode).toBe(200);
    expect(rDec.state.payload.value).toBe(15);

    // Merge remote eu-west (+12, -2) + stale us-east (+10) -> 25
    const rMerge = createMockReply();
    await routes['POST /merge'](
      {
        ...auth,
        body: {
          sku: 'SKU-1',
          locationId: 'loc-1',
          increments: { 'us-east': 10, 'eu-west': 12 },
          decrements: { 'eu-west': 2 },
        },
      },
      rMerge.reply
    );
    expect(rMerge.state.statusCode).toBe(200);
    expect(rMerge.state.payload.value).toBe(25);
    expect(rMerge.state.payload.increments).toEqual({ 'us-east': 20, 'eu-west': 12 });

    // Readback & list
    const rGet = createMockReply();
    await routes['GET /state/:sku/:locationId']({ ...auth, params: { sku: 'SKU-1', locationId: 'loc-1' } }, rGet.reply);
    expect(rGet.state.statusCode).toBe(200);
    expect(rGet.state.payload.value).toBe(25);

    const rList = createMockReply();
    await routes['GET /states'](auth, rList.reply);
    expect(rList.state.payload.states).toHaveLength(1);
  });

  test('PrismaCrdtReplicaStore creates table, upserts, reads, and lists rows', async () => {
    const prismaMock = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(1),
      $queryRawUnsafe: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            tenant_id: 'tenant-alpha',
            sku: 'SKU-2',
            location_id: 'loc-1',
            increments: { 'us-east': 10 },
            decrements: { 'us-east': 3 },
            version: 2,
            updated_at: '2026-12-08T00:00:00.000Z',
          },
        ])
        .mockResolvedValueOnce([
          {
            tenant_id: 'tenant-alpha',
            sku: 'SKU-2',
            location_id: 'loc-1',
            increments: JSON.stringify({ 'us-east': 10 }),
            decrements: JSON.stringify({ 'us-east': 3 }),
            version: 2,
            updated_at: '2026-12-08T00:00:00.000Z',
          },
        ]),
    };

    const store = new PrismaCrdtReplicaStore(prismaMock);
    expect(await store.get('tenant-alpha', 'SKU-2', 'loc-1')).toBeNull();
    await store.save({
      tenantId: 'tenant-alpha',
      sku: 'SKU-2',
      locationId: 'loc-1',
      increments: { 'us-east': 10 },
      decrements: { 'us-east': 3 },
      value: 7,
      version: 2,
      updatedAt: '2026-12-08T00:00:00.000Z',
    });
    const one = await store.get('tenant-alpha', 'SKU-2', 'loc-1');
    expect(one?.value).toBe(7);
    const all = await store.list('tenant-alpha');
    expect(all).toHaveLength(1);
    expect(all[0].value).toBe(7);
  });
});
