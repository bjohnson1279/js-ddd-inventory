import {
  LegacyStockMutationGuard,
  IdempotencyConflictError,
  StockMutationKeyStore,
  idempotentLegacyHandler,
  legacyIdempotencyKey,
  mutationFingerprint,
} from '../LegacyStockMutationGuard';

/** In-memory stand-in for prisma.stockMutationKeyModel with the same unique-key behaviour. */
function memoryStore() {
  const rows = new Map<string, any>();
  const id = (w: any) => `${w.tenantId_mutationId.tenantId}|${w.tenantId_mutationId.mutationId}`;
  const store: StockMutationKeyStore & { rows: Map<string, any> } = {
    rows,
    async create({ data }: any) {
      const k = `${data.tenantId}|${data.mutationId}`;
      if (rows.has(k)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      rows.set(k, { ...data });
      return data;
    },
    async findUnique({ where }: any) {
      return rows.get(id(where)) ?? null;
    },
    async update({ where, data }: any) {
      const row = rows.get(id(where));
      if (!row) throw Object.assign(new Error('not found'), { code: 'P2025' });
      Object.assign(row, data);
      return row;
    },
    async delete({ where }: any) {
      if (!rows.delete(id(where))) throw Object.assign(new Error('not found'), { code: 'P2025' });
    },
  };
  return store;
}

describe('LegacyStockMutationGuard', () => {
  it('runs a mutation once and replays its response for the same key and request', async () => {
    const store = memoryStore();
    const guard = new LegacyStockMutationGuard(store);
    const mutate = jest.fn().mockResolvedValue({ status: 200, body: { quantity: 7 } });

    const first = await guard.run('t-1', 'k-1', 'fp', mutate);
    const second = await guard.run('t-1', 'k-1', 'fp', mutate);

    expect(first).toEqual({ status: 200, body: { quantity: 7 }, replayed: false });
    expect(second).toEqual({ status: 200, body: { quantity: 7 }, replayed: true });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(store.rows.get('t-1|k-1')).toMatchObject({ status: 'COMPLETED', responseStatus: 200 });
  });

  it('refuses a reused key with a different request (422)', async () => {
    const guard = new LegacyStockMutationGuard(memoryStore());
    await guard.run('t-1', 'k-1', 'fp-a', async () => ({ status: 200, body: {} }));
    await expect(guard.run('t-1', 'k-1', 'fp-b', async () => ({ status: 200, body: {} })))
      .rejects.toMatchObject({ status: 422 });
  });

  it('answers 409 while the first attempt is still running, and never runs the mutation twice', async () => {
    const guard = new LegacyStockMutationGuard(memoryStore());
    let finish!: () => void;
    const slow = jest.fn(() => new Promise<any>((resolve) => { finish = () => resolve({ status: 200, body: { ok: true } }); }));

    const first = guard.run('t-1', 'k-1', 'fp', slow);
    await new Promise((r) => setImmediate(r));
    await expect(guard.run('t-1', 'k-1', 'fp', slow)).rejects.toBeInstanceOf(IdempotencyConflictError);
    finish();
    await expect(first).resolves.toMatchObject({ replayed: false });
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('releases the key after a failed response or a thrown error, so a fixed retry runs', async () => {
    const store = memoryStore();
    const guard = new LegacyStockMutationGuard(store);

    await expect(guard.run('t-1', 'k-1', 'fp', async () => ({ status: 409, body: { error: 'short' } })))
      .resolves.toEqual({ status: 409, body: { error: 'short' }, replayed: false });
    expect(store.rows.size).toBe(0);

    await expect(guard.run('t-1', 'k-1', 'fp', async () => { throw new Error('db down'); })).rejects.toThrow('db down');
    expect(store.rows.size).toBe(0);

    await expect(guard.run('t-1', 'k-1', 'fp', async () => ({ status: 200, body: 'ok' })))
      .resolves.toMatchObject({ status: 200, replayed: false });
  });

  it('scopes keys per tenant', async () => {
    const guard = new LegacyStockMutationGuard(memoryStore());
    const mutate = jest.fn().mockResolvedValue({ status: 200, body: {} });
    await guard.run('t-1', 'k-1', 'fp', mutate);
    await guard.run('t-2', 'k-1', 'fp-other', mutate);
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it('answers 409 when the holder released the key between insert and read', async () => {
    const store = memoryStore();
    store.create = async () => { throw Object.assign(new Error('dup'), { code: '23505' }); };
    const guard = new LegacyStockMutationGuard(store);
    await expect(guard.run('t-1', 'k', 'fp', jest.fn())).rejects.toMatchObject({ status: 409 });
  });

  it('rethrows store errors that are not unique violations', async () => {
    const store = memoryStore();
    store.create = async () => { throw new Error('connection lost'); };
    await expect(new LegacyStockMutationGuard(store).run('t', 'k', 'fp', jest.fn())).rejects.toThrow('connection lost');
  });
});

describe('legacyIdempotencyKey', () => {
  it('reads the header or body mutationId, and is optional', () => {
    expect(legacyIdempotencyKey({ 'idempotency-key': ' k-1 ' }, {})).toBe('k-1');
    expect(legacyIdempotencyKey({ 'idempotency-key': ['k-2'] }, undefined)).toBe('k-2');
    expect(legacyIdempotencyKey({}, { mutationId: 'k-3' })).toBe('k-3');
    expect(legacyIdempotencyKey({}, {})).toBeNull();
    expect(legacyIdempotencyKey(undefined, null)).toBeNull();
  });

  it('rejects a mismatch, a blank key, or an overlong key', () => {
    expect(() => legacyIdempotencyKey({ 'idempotency-key': 'a' }, { mutationId: 'b' })).toThrow(/differ/);
    expect(() => legacyIdempotencyKey({ 'idempotency-key': '  ' }, {})).toThrow();
    expect(() => legacyIdempotencyKey({}, { mutationId: 'x'.repeat(101) })).toThrow();
  });
});

describe('mutationFingerprint', () => {
  it('ignores key order and treats undefined as null', () => {
    expect(mutationFingerprint({ a: 1, b: undefined })).toBe(mutationFingerprint({ b: null, a: 1 }));
    expect(mutationFingerprint({ a: 1 })).not.toBe(mutationFingerprint({ a: 2 }));
  });
});

describe('idempotentLegacyHandler', () => {
  const makeReply = () => {
    const reply: any = { statusCode: 200, headers: {} as Record<string, string> };
    reply.status = (c: number) => { reply.statusCode = c; return reply; };
    reply.header = (k: string, v: string) => { reply.headers[k] = v; return reply; };
    reply.send = (b: any) => { reply.payload = b; return reply; };
    return reply;
  };

  const setup = () => {
    const store = memoryStore();
    const handler = jest.fn(async (_req: any, reply: any) => reply.status(200).send({ moved: true }));
    const wrapped = idempotentLegacyHandler(handler, (req) => ({ sku: req.body.sku }), {
      guard: () => new LegacyStockMutationGuard(store),
      tenantOf: (req) => {
        if (!req.tenantId) throw new Error('no tenant');
        return req.tenantId;
      },
    });
    return { handler, wrapped };
  };

  it('passes through untouched without a key', async () => {
    const { handler, wrapped } = setup();
    const reply = makeReply();
    await wrapped({ headers: {}, body: { sku: 'A' } }, reply);
    await wrapped({ headers: {}, body: { sku: 'A' } }, makeReply());
    expect(handler).toHaveBeenCalledTimes(2);
    expect(reply.headers).toEqual({});
  });

  it('runs once per key and marks the replay', async () => {
    const { handler, wrapped } = setup();
    const req = { tenantId: 't-1', headers: { 'idempotency-key': 'k' }, body: { sku: 'A' } };
    const first = makeReply();
    const second = makeReply();
    await wrapped(req, first);
    await wrapped(req, second);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(first.payload).toEqual({ moved: true });
    expect(second.payload).toEqual({ moved: true });
    expect(second.headers['Idempotent-Replayed']).toBe('true');

    const reused = makeReply();
    await wrapped({ ...req, body: { sku: 'B' } }, reused);
    expect(reused.statusCode).toBe(422);
  });

  it('maps a bad key to 400 and a missing tenant to 401', async () => {
    const { handler, wrapped } = setup();
    const bad = makeReply();
    await wrapped({ tenantId: 't', headers: { 'idempotency-key': 'a' }, body: { mutationId: 'b' } }, bad);
    expect(bad.statusCode).toBe(400);
    const noTenant = makeReply();
    await wrapped({ headers: { 'idempotency-key': 'a' }, body: {} }, noTenant);
    expect(noTenant.statusCode).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });
});
