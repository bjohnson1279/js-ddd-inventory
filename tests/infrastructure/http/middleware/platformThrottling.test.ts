const mockIncrementUsage = jest.fn().mockResolvedValue(undefined);

jest.mock('../../../../src/infrastructure/database/ApiUsageMetricRepository', () => ({
  ApiUsageMetricRepository: jest.fn().mockImplementation(() => ({
    incrementUsage: (...args: unknown[]) => mockIncrementUsage(...args),
  })),
}));

import { platformThrottlingMiddleware } from '../../../../src/infrastructure/http/middleware/platformThrottling';

describe('platformThrottlingMiddleware usage tracking', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    mockIncrementUsage.mockClear();
    process.env.NODE_ENV = 'production';
  });

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it('records the route pattern of a matched request', async () => {
    await platformThrottlingMiddleware(
      { tenantId: 'tenant-1', url: '/api/users/42', routeOptions: { url: '/api/users/:id' } },
      {},
    );
    expect(mockIncrementUsage).toHaveBeenCalledWith('tenant-1', '/api/users/:id');
  });

  it('records a request that matches no route as unmatched', async () => {
    await platformThrottlingMiddleware(
      { tenantId: 'tenant-1', url: '/api/nope?x=1', routeOptions: { url: undefined } },
      {},
    );
    expect(mockIncrementUsage).toHaveBeenCalledWith('tenant-1', 'unmatched');
  });
});
