const keys = new Map<string, any>();
const inventory = new Map<string, any>();
const invKey = (sku: string, loc: string) => `${sku}@${loc}`;

jest.mock('../../../src/infrastructure/database/prisma', () => ({
  prisma: {
    productVariantModel: { findUnique: jest.fn(async ({ where }: any) => ({ id: where.id, sku: `SKU-${where.id}` })) },
    inventoryModel: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = inventory.get(invKey(where.sku, where.locationId));
        if (!row || (where.quantity?.gte !== undefined && row.quantity < where.quantity.gte)) return { count: 0 };
        if (data.quantity.decrement) row.quantity -= data.quantity.decrement;
        if (data.quantity.increment) row.quantity += data.quantity.increment;
        row.version += 1;
        return { count: 1 };
      }),
      create: jest.fn(async ({ data }: any) => {
        inventory.set(invKey(data.sku, data.locationId), { ...data, version: 1 });
        return data;
      }),
    },
    stockMutationKeyModel: {
      create: jest.fn(async ({ data }: any) => {
        const k = `${data.tenantId}|${data.mutationId}`;
        if (keys.has(k)) throw Object.assign(new Error('dup'), { code: 'P2002' });
        keys.set(k, { ...data });
      }),
      findUnique: jest.fn(async ({ where }: any) => keys.get(`${where.tenantId_mutationId.tenantId}|${where.tenantId_mutationId.mutationId}`) ?? null),
      update: jest.fn(async ({ where, data }: any) => Object.assign(keys.get(`${where.tenantId_mutationId.tenantId}|${where.tenantId_mutationId.mutationId}`), data)),
      delete: jest.fn(async ({ where }: any) => keys.delete(`${where.tenantId_mutationId.tenantId}|${where.tenantId_mutationId.mutationId}`)),
    },
  },
}));
jest.mock('../../../src/infrastructure/websocket/WebSocketManager', () => ({ WebSocketManager: { broadcastToTenant: jest.fn() } }));
jest.mock('../../../src/infrastructure/cache/RedisCacheService', () => ({
  RedisCacheService: { getInstance: () => ({ invalidatePattern: jest.fn() }) },
}));

import { BarcodeController, normalizeLegacyScanBody } from '../../../src/infrastructure/http/controllers/BarcodeController';
import { WebSocketManager } from '../../../src/infrastructure/websocket/WebSocketManager';

const barcodeRepository = {
  findVariantByBarcodeValue: jest.fn(async (value: string) => (value === 'UNKNOWN' ? null : `V-${value}`)),
};

const makeReply = () => {
  const reply: any = { statusCode: 200, headers: {} as Record<string, string> };
  reply.status = (c: number) => { reply.statusCode = c; return reply; };
  reply.code = reply.status;
  reply.header = (k: string, v: string) => { reply.headers[k] = v; return reply; };
  reply.send = (b: any) => { reply.payload = b; return reply; };
  return reply;
};

const scan = async (body: any, headers: Record<string, string> = {}) => {
  const reply = makeReply();
  await BarcodeController.scan({ body, headers, tenantId: 'tenant-1', server: { barcodeRepository } }, reply);
  return reply;
};

describe('legacy barcode scan (STORAGE_MODE unset)', () => {
  const OLD_ENV = process.env.STORAGE_MODE;
  beforeAll(() => { delete process.env.STORAGE_MODE; });
  afterAll(() => { if (OLD_ENV !== undefined) process.env.STORAGE_MODE = OLD_ENV; });
  beforeEach(() => {
    keys.clear();
    inventory.clear();
    jest.clearAllMocks();
  });

  it("maps the client's body onto the legacy shape", () => {
    expect(normalizeLegacyScanBody({ barcodeValue: 'B', context: 'pos', scannedAmount: 2, locationId: 'L' }))
      .toEqual({ rawScan: 'B', context: 'pos', payload: { amount: 2, locationId: 'L' } });
    expect(normalizeLegacyScanBody({ rawScan: 'R', context: 'pos', payload: { amount: 1 } }))
      .toEqual({ rawScan: 'R', context: 'pos', payload: { amount: 1 } });
    expect(normalizeLegacyScanBody({ rawScan: 'R', context: 'cycle_count' }))
      .toEqual({ rawScan: 'R', context: 'cycle_count', payload: undefined });
    expect(normalizeLegacyScanBody(undefined)).toEqual({ rawScan: undefined, context: undefined, payload: undefined });
  });

  it('receives on a client-shaped receiving scan and replays a same-key retry without moving stock again', async () => {
    const body = { barcodeValue: '111', context: 'receiving', scannedAmount: 5, locationId: 'dock', mutationId: 'scan-1' };

    const first = await scan(body);
    expect(first.statusCode).toBe(200);
    expect(first.payload).toMatchObject({ variantId: 'V-111', dispatched: true });
    expect(inventory.get('SKU-V-111@dock').quantity).toBe(5);

    const retry = await scan(body, { 'idempotency-key': 'scan-1' });
    expect(retry.statusCode).toBe(200);
    expect(retry.headers['Idempotent-Replayed']).toBe('true');
    expect(retry.payload).toEqual(first.payload);
    expect(inventory.get('SKU-V-111@dock').quantity).toBe(5);
    expect(WebSocketManager.broadcastToTenant).toHaveBeenCalledTimes(1);
  });

  it('dispatches on a POS scan, refuses to go negative (409) and lets the key be reused after the fix', async () => {
    inventory.set('SKU-V-222@default', { sku: 'SKU-V-222', locationId: 'default', quantity: 1, version: 1 });
    const body = { barcodeValue: '222', context: 'pos', scannedAmount: 3, mutationId: 'pos-1' };

    const short = await scan(body);
    expect(short.statusCode).toBe(409);
    expect(inventory.get('SKU-V-222@default').quantity).toBe(1);

    inventory.get('SKU-V-222@default').quantity = 10;
    const ok = await scan(body);
    expect(ok.statusCode).toBe(200);
    expect(inventory.get('SKU-V-222@default').quantity).toBe(7);

    const reused = await scan({ ...body, scannedAmount: 4 });
    expect(reused.statusCode).toBe(422);
    expect(inventory.get('SKU-V-222@default').quantity).toBe(7);
  });

  it('keeps the old rawScan/payload body working and needs no key', async () => {
    inventory.set('SKU-V-333@default', { sku: 'SKU-V-333', locationId: 'default', quantity: 4, version: 1 });
    const res = await scan({ rawScan: '333', context: 'pos', payload: { amount: 1 } });
    expect(res.statusCode).toBe(200);
    expect(inventory.get('SKU-V-333@default').quantity).toBe(3);
    expect(keys.size).toBe(0);
  });

  it('returns 400 for a missing barcode and for a header/body key mismatch', async () => {
    expect((await scan({ context: 'pos' })).statusCode).toBe(400);
    expect((await scan({ barcodeValue: '1', context: 'pos', mutationId: 'a' }, { 'idempotency-key': 'b' })).statusCode).toBe(400);
  });
});
