import canonicalRoutes from '../../http/routes/canonical.routes';
import {
  loadCanonicalStorageConfig,
  setCanonicalRuntime,
} from '../CanonicalStorageRuntime';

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

describe('CanonicalStorageRuntime and canonicalRoutes', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    setCanonicalRuntime(null);
  });

  test('loadCanonicalStorageConfig defaults to canonical with PostgreSQL DSN and validates fail-closed', () => {
    delete process.env.STORAGE_MODE;
    delete process.env.CANONICAL_SCHEMA;
    delete process.env.CANONICAL_DATABASE_URL;
    delete process.env.DATABASE_URL;
    const def = loadCanonicalStorageConfig();
    expect(def.storageMode).toBe('legacy');
    expect(def.isCanonical).toBe(false);
    expect(def.schema).toBe('inventory');

    process.env.DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
    const defPg = loadCanonicalStorageConfig();
    expect(defPg.storageMode).toBe('canonical');
    expect(defPg.isCanonical).toBe(true);

    process.env.STORAGE_MODE = 'legacy';
    expect(loadCanonicalStorageConfig().storageMode).toBe('legacy');

    process.env.STORAGE_MODE = 'bogus';
    expect(() => loadCanonicalStorageConfig()).toThrow(/Unsupported STORAGE_MODE/);

    process.env.STORAGE_MODE = 'canonical';
    delete process.env.DATABASE_URL;
    expect(() => loadCanonicalStorageConfig()).toThrow(/CANONICAL_DATABASE_URL/);

    process.env.CANONICAL_DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
    process.env.CANONICAL_SCHEMA = 'public';
    expect(() => loadCanonicalStorageConfig()).toThrow(/Invalid CANONICAL_SCHEMA/);

    process.env.CANONICAL_SCHEMA = 'inventory';
    const valid = loadCanonicalStorageConfig();
    expect(valid.isCanonical).toBe(true);
    expect(valid.schema).toBe('inventory');
  });

  test('canonicalRoutes enforces auth, tenant header match, and STORAGE_MODE=canonical', async () => {
    const { instance, routes } = createMockFastify();
    await canonicalRoutes(instance);

    // Missing auth -> 401
    const r401 = createMockReply();
    await routes['GET /status']({ headers: {} }, r401.reply);
    expect(r401.state.statusCode).toBe(401);

    // Tenant header mismatch -> 403
    const r403 = createMockReply();
    await routes['GET /status'](
      { user: { tenantId: 'tenant-alpha' }, headers: { 'x-tenant-id': 'tenant-beta' } },
      r403.reply
    );
    expect(r403.state.statusCode).toBe(403);

    // Legacy mode -> 503
    process.env.STORAGE_MODE = 'legacy';
    const r503 = createMockReply();
    await routes['GET /status'](
      { user: { tenantId: 'tenant-alpha' }, headers: {} },
      r503.reply
    );
    expect(r503.state.statusCode).toBe(503);

    // Canonical mode with injected runtime -> 200
    process.env.STORAGE_MODE = 'canonical';
    process.env.CANONICAL_DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
    process.env.CANONICAL_SCHEMA = 'inventory';
    setCanonicalRuntime({
      schema: 'inventory',
      identity: {
        hasPermission: jest.fn(async () => true),
      },
      catalogStock: {
        getStockBySku: jest.fn(async () => ({ sku: 'SKU-1', quantity: '10' })),
      },
      journalsOutbox: {},
    } as any);

    const rStatus = createMockReply();
    const statusBody = await routes['GET /status'](
      { user: { tenantId: 'tenant-alpha' }, headers: {} },
      rStatus.reply
    );
    expect(rStatus.state.statusCode).toBe(200);
    expect(statusBody).toEqual({ storageMode: 'canonical', canonicalSchema: 'inventory' });

    const rPerm = createMockReply();
    const permBody = await routes['GET /identity/users/:userId/permissions/:permissionId'](
      {
        user: { tenantId: 'tenant-alpha' },
        headers: {},
        params: { userId: 'u-1', permissionId: 'inventory:write' },
      },
      rPerm.reply
    );
    expect(permBody.allowed).toBe(true);
  });
});
