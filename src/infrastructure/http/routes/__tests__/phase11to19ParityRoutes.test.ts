import { prisma } from '../../../database/prisma';
import { sidecarIntelligenceRouter } from '../sidecarIntelligence.routes';
import { visionRouter } from '../vision.routes';
import { yieldRouter } from '../yield.routes';
import { laborRouter } from '../labor.routes';

type Handler = (req: any, reply: any) => any;

async function registerRoutes(plugin: any): Promise<Record<string, Handler>> {
  const routes: Record<string, Handler> = {};
  const fakeFastify = {
    get: (path: string, handler: Handler) => {
      routes[`GET ${path}`] = handler;
    },
    post: (path: string, handler: Handler) => {
      routes[`POST ${path}`] = handler;
    },
  };
  await plugin(fakeFastify, {});
  return routes;
}

function makeReply() {
  const res = { statusCode: 200, body: undefined as any };
  const reply: any = {
    status: jest.fn((code: number): any => {
      res.statusCode = code;
      return reply;
    }),
    send: jest.fn((payload: any): any => {
      res.body = payload;
      return reply;
    }),
  };
  return { reply, res };
}

describe('Express Phase 11 & 17-19 Parity Routes', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.INVENTORY_API_KEY;
    jest.restoreAllMocks();
  });

  describe('sidecarIntelligenceRouter', () => {
    it('proxies digital-twin, copilot, and emissions-report to sidecar when available', async () => {
      process.env.INVENTORY_API_KEY = 'secret-key';
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({ scenarioId: 'SIM-SIDECAR', throughputPerHour: 200 }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ intent: 'SIDECAR_INTENT', insights: 'ok' }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ tenantId: 't1', totalEmissionsCo2eKg: 999 }) });
      global.fetch = fetchMock as any;

      const routes = await registerRoutes(sidecarIntelligenceRouter);

      const sim = makeReply();
      await routes['POST /digital-twin/simulate']({ tenantId: 't1', body: { warehouseId: 'WH-9', orderWaveCount: 8, activePickersCount: 6 } }, sim.reply);
      expect(sim.res.statusCode).toBe(200);
      expect(sim.res.body.scenarioId).toBe('SIM-SIDECAR');
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/simulate-warehouse'),
        expect.objectContaining({ headers: expect.objectContaining({ 'X-API-Key': 'secret-key' }) })
      );

      const cop = makeReply();
      await routes['POST /copilot/query']({ tenantId: 't1', body: { query: 'reorder alerts' } }, cop.reply);
      expect(cop.res.body.intent).toBe('SIDECAR_INTENT');

      const esg = makeReply();
      await routes['GET /sustainability/emissions-report']({ tenantId: 't1', query: {} }, esg.reply);
      expect(esg.res.body.totalEmissionsCo2eKg).toBe(999);
    });

    it('falls back to DB records for ESG and deterministic local calculation when sidecar fails', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as any;
      const routes = await registerRoutes(sidecarIntelligenceRouter);

      const sim = makeReply();
      await routes['POST /digital-twin/simulate']({ tenantId: 't1', body: { orderWaveCount: 4, activePickersCount: 10 } }, sim.reply);
      expect(sim.res.body.totalOrdersProcessed).toBe(100);
      expect(sim.res.body.source).toBe('local_fallback');

      const cop = makeReply();
      await routes['POST /copilot/query']({ tenantId: 't1', body: {} }, cop.reply);
      expect(cop.res.body.source).toBe('local_fallback');

      (prisma as any).esgEmissionsRecord = {
        findMany: jest.fn().mockResolvedValueOnce([
          { transportMode: 'air', co2eKg: 100 },
          { transportMode: 'ground', co2eKg: 50 },
        ]),
      };
      const esgDb = makeReply();
      await routes['GET /sustainability/emissions-report']({ tenantId: 't-db', query: {} }, esgDb.reply);
      expect(esgDb.res.body.totalEmissionsCo2eKg).toBe(150);
      expect(esgDb.res.body.source).toBe('database');

      (prisma as any).esgEmissionsRecord = {
        findMany: jest.fn().mockResolvedValueOnce([]),
      };
      const esgFallback = makeReply();
      await routes['GET /sustainability/emissions-report']({ tenantId: 't1', query: {} }, esgFallback.reply);
      expect(esgFallback.res.body.source).toBe('local_fallback');
    });
  });

  describe('visionRouter (17.1)', () => {
    it('passes clean packages, flags damaged packages, and validates missing imageUrl', async () => {
      const routes = await registerRoutes(visionRouter);

      const bad = makeReply();
      await routes['POST /inspect']({ tenantId: 't1', body: {} }, bad.reply);
      expect(bad.res.statusCode).toBe(400);

      const ok = makeReply();
      await routes['POST /inspect']({ tenantId: 't1', body: { dockStationId: 'DOCK-A', imageUrl: 'https://img/box-ok.jpg' } }, ok.reply);
      expect(ok.res.statusCode).toBe(200);
      expect(ok.res.body.status).toBe('PASSED');

      const dmg = makeReply();
      await routes['POST /inspect']({ tenantId: 't1', body: { imageUrl: 'https://img/damaged-box.jpg' } }, dmg.reply);
      expect(dmg.res.statusCode).toBe(200);
      expect(dmg.res.body.status).toBe('FLAGGED');
      expect(dmg.res.body.result.anomaliesDetected).toContain('CRUSHED_CORNER');
    });
  });

  describe('yieldRouter (18.1)', () => {
    it('recommends markdown, returns null when unnecessary, and validates payload', async () => {
      const routes = await registerRoutes(yieldRouter);

      const bad = makeReply();
      await routes['POST /recommend-markdown']({ tenantId: 't1', body: {} }, bad.reply);
      expect(bad.res.statusCode).toBe(400);

      const md = makeReply();
      await routes['POST /recommend-markdown'](
        {
          body: {
            metrics: { sku: 'SKU-Y1', daysInInventory: 30, daysUntilExpiration: 5, historicalDailyDemand: 2, currentStockQuantity: 50 },
            profile: { sku: 'SKU-Y1', basePriceCents: 5000, holdingCostPerDayCents: 50, minFloorPriceCents: 2000 },
          },
        },
        md.reply
      );
      expect(md.res.statusCode).toBe(200);
      expect(md.res.body.recommendation.recommendedPriceCents).toBe(2000);

      const none = makeReply();
      await routes['POST /recommend-markdown'](
        {
          body: {
            metrics: { sku: 'SKU-Y2', daysInInventory: 0, daysUntilExpiration: null, historicalDailyDemand: 5, currentStockQuantity: 10 },
            profile: { sku: 'SKU-Y2', basePriceCents: 5000, holdingCostPerDayCents: 0, minFloorPriceCents: 2000 },
          },
        },
        none.reply
      );
      expect(none.res.statusCode).toBe(200);
      expect(none.res.body.recommendation).toBeNull();
    });
  });

  describe('laborRouter (19.1)', () => {
    it('computes operator KPI, predicts staffing, lists shifts, and validates inputs', async () => {
      const routes = await registerRoutes(laborRouter);

      const badKpi = makeReply();
      await routes['POST /kpi']({ tenantId: 't1', body: {} }, badKpi.reply);
      expect(badKpi.res.statusCode).toBe(400);

      const badDate = makeReply();
      await routes['POST /kpi']({ tenantId: 't1', body: { operatorId: 'op-1', targetDate: 'invalid' } }, badDate.reply);
      expect(badDate.res.statusCode).toBe(400);

      const kpi = makeReply();
      await routes['POST /kpi'](
        { body: { operatorId: 'op-1', targetDate: '2026-12-01T00:00:00Z', totalPicks: 400, hoursWorked: 8, accurateCounts: 19, totalCounts: 20, distanceMeters: 1200 } },
        kpi.reply
      );
      expect(kpi.res.statusCode).toBe(200);
      expect(kpi.res.body.actualPicksPerHour).toBe(50);
      expect(kpi.res.body.cycleCountAccuracyPercent).toBe(95);

      const badStaff = makeReply();
      await routes['POST /predict-staffing']({ tenantId: 't1', body: { targetDate: 'invalid' } }, badStaff.reply);
      expect(badStaff.res.statusCode).toBe(400);

      const staff = makeReply();
      await routes['POST /predict-staffing'](
        { body: { targetDate: '2026-12-01T00:00:00Z', projectedInboundVolume: 400, projectedOutboundVolume: 600, averageOperatorTargetPicks: 50 } },
        staff.reply
      );
      expect(staff.res.statusCode).toBe(200);
      expect(staff.res.body.recommendedHeadcount).toBe(3);

      const findMany = jest.fn().mockResolvedValueOnce([{ id: 'sh-1', tenantId: 't1', status: 'SCHEDULED' }]);
      (prisma as any).laborShift = { findMany };
      const shifts = makeReply();
      await routes['GET /shifts']({ tenantId: 't1', query: {} }, shifts.reply);
      expect(shifts.res.statusCode).toBe(200);
      expect(shifts.res.body).toHaveLength(1);

      findMany.mockRejectedValueOnce(new Error('db err'));
      const shiftsErr = makeReply();
      await routes['GET /shifts']({ tenantId: 't1', query: {} }, shiftsErr.reply);
      expect(shiftsErr.res.statusCode).toBe(500);
    });
  });
});
