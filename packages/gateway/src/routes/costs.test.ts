/**
 * Cost Tracking Routes Tests
 *
 * Integration tests for the costs API endpoints.
 * Mocks UsageTracker and BudgetManager from core.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { requestId } from '../middleware/request-id.js';
import { errorHandler } from '../middleware/error-handler.js';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockSummary = {
  totalRequests: 100,
  successfulRequests: 95,
  failedRequests: 5,
  totalInputTokens: 50000,
  totalOutputTokens: 25000,
  totalCost: 1.25,
  averageLatencyMs: 450,
  periodStart: '2026-01-01',
  periodEnd: '2026-01-31',
  byProvider: {
    openai: {
      requests: 60,
      inputTokens: 30000,
      outputTokens: 15000,
      cost: 0.75,
      averageLatencyMs: 400,
    },
    anthropic: {
      requests: 40,
      inputTokens: 20000,
      outputTokens: 10000,
      cost: 0.5,
      averageLatencyMs: 500,
    },
  },
  byModel: {
    'gpt-4': {
      provider: 'openai',
      requests: 60,
      inputTokens: 30000,
      outputTokens: 15000,
      cost: 0.75,
      averageLatencyMs: 400,
    },
  },
  daily: [{ date: '2026-01-15', requests: 10, cost: 0.15, inputTokens: 5000, outputTokens: 2500 }],
};

const mockBudgetStatus = {
  daily: { limit: 10, used: 1.25, remaining: 8.75, percentage: 12.5 },
  weekly: { limit: 50, used: 5.0, remaining: 45.0, percentage: 10 },
  monthly: { limit: 200, used: 20.0, remaining: 180.0, percentage: 10 },
  alerts: [],
};

const mockUsageTracker = {
  initialize: vi.fn(),
  getSummary: vi.fn(async () => mockSummary),
  getUsage: vi.fn(async () => []),
  getMostExpensiveRequests: vi.fn(async () => []),
  record: vi.fn(async () => ({ id: 'rec-1', cost: 0.05 })),
  exportUsage: vi.fn(async () => '[]'),
};

const mockBudgetManager = {
  getStatus: vi.fn(async () => mockBudgetStatus),
  configure: vi.fn(),
  setSpendSource: vi.fn(),
  getConfig: vi.fn(() => ({ monthlyLimit: 100 })),
  // BUDGET-002: usage-tracking.ts calls budgetManager.on('alert', ...) on
  // module load. The real BudgetManager extends EventEmitter; the mock just
  // needs an on() that swallows the registration.
  on: vi.fn(),
  emit: vi.fn(),
};

const mockSettingsSet = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('../db/repositories/settings/index.js', () => ({
  settingsRepo: { initialize: vi.fn(), get: vi.fn(() => null), set: mockSettingsSet },
}));

// Default: DB unavailable (the route falls back to the in-memory tracker).
const mockUsageRepo = {
  getSummary: vi.fn(async (): Promise<unknown> => {
    throw new Error('db unavailable');
  }),
};

vi.mock('../db/repositories/costs/usage.js', () => ({
  getUsageRepository: () => mockUsageRepo,
}));

vi.mock('@ownpilot/core/agent', () => {
  const provider = (id: string) => ({
    id,
    models: [
      {
        id: `${id}-model`,
        name: 'Model',
        inputPrice: 1,
        outputPrice: 2,
        contextWindow: 1000,
        maxOutput: 100,
        capabilities: ['vision'],
      },
    ],
  });
  return {
    getAllProviderConfigs: () => [provider('openai'), provider('anthropic')],
    loadProviderConfig: (id: string) => (id === 'openai' ? provider(id) : null),
  };
});

vi.mock('@ownpilot/core/costs', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    UsageTracker: vi.fn(function () {
      return mockUsageTracker;
    }),
    BudgetManager: vi.fn(function () {
      return mockBudgetManager;
    }),
    formatCost: vi.fn((cost: number) => `$${cost.toFixed(2)}`),
    formatTokens: vi.fn((tokens: number) => `${tokens}`),
    estimateCost: vi.fn(
      (_provider: string, _model: string, _text: string, _outputTokens: number) => ({
        provider: 'openai',
        model: 'gpt-4',
        estimatedInputTokens: 100,
        estimatedOutputTokens: 500,
        estimatedCost: 0.02,
      })
    ),
  };
});

// Import after mocks
const { costRoutes } = await import('./costs.js');

// ---------------------------------------------------------------------------
// App setup
// ---------------------------------------------------------------------------

function createApp() {
  const app = new Hono();
  app.use('*', requestId);
  app.route('/costs', costRoutes);
  app.onError(errorHandler);
  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Cost Routes', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    app = createApp();
  });

  // ========================================================================
  // GET /costs
  // ========================================================================

  describe('GET /costs', () => {
    it('returns cost summary with budget status', async () => {
      const res = await app.request('/costs');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.summary.totalRequests).toBe(100);
      expect(json.data.summary.totalCostFormatted).toBe('$1.25');
      expect(json.data.budget).toBeDefined();
    });

    it('accepts period=week', async () => {
      const res = await app.request('/costs?period=week');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.period).toBe('week');
    });

    it('accepts period=day', async () => {
      const res = await app.request('/costs?period=day');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.period).toBe('day');
    });

    it('accepts period=year', async () => {
      const res = await app.request('/costs?period=year');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.period).toBe('year');
    });
  });

  // ========================================================================
  // GET /costs/usage
  // ========================================================================

  describe('GET /costs/usage', () => {
    it('returns daily and monthly usage stats', async () => {
      const res = await app.request('/costs/usage');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.daily).toBeDefined();
      expect(json.data.monthly).toBeDefined();
      expect(json.data.daily.totalCostFormatted).toBeDefined();
    });
  });

  // ========================================================================
  // GET /costs/breakdown
  // ========================================================================

  describe('GET /costs/breakdown', () => {
    it('returns cost breakdown by provider and model', async () => {
      const res = await app.request('/costs/breakdown');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.byProvider).toBeDefined();
      expect(json.data.byModel).toBeDefined();
      expect(json.data.daily).toBeDefined();
      expect(json.data.byProvider[0].percentOfTotal).toBeDefined();
    });

    it('uses the DB summary alone when it is available (no double count)', async () => {
      // Regression: every tracker record is also persisted to usage_records, and
      // the route added the DB summary on top of the in-memory one — each
      // request of the current process counted twice, rows summed to 2x total.
      mockUsageRepo.getSummary.mockResolvedValueOnce({
        totalRecords: 60,
        totalInputTokens: 30000,
        totalOutputTokens: 15000,
        totalCost: 0.75,
        byProvider: {
          openai: {
            requests: 60,
            inputTokens: 30000,
            outputTokens: 15000,
            cost: 0.75,
            averageLatencyMs: 400,
          },
        },
        byModel: {},
        byDay: {
          '2026-01-15': { requests: 60, cost: 0.75, inputTokens: 30000, outputTokens: 15000 },
        },
      });

      const json = await (await app.request('/costs/breakdown')).json();

      expect(json.data.totalCost).toBe(0.75);
      expect(json.data.byProvider).toHaveLength(1);
      expect(json.data.byProvider[0]).toMatchObject({
        provider: 'openai',
        requests: 60,
        averageLatencyMs: 400,
        percentOfTotal: 100,
      });
      expect(json.data.daily).toEqual([expect.objectContaining({ requests: 60 })]);
    });

    it('falls back to in-memory and does not divide the average latency again', async () => {
      // Regression: averageLatencyMs (already an average) was divided by requests.
      const json = await (await app.request('/costs/breakdown')).json();

      const openai = json.data.byProvider.find(
        (p: { provider: string }) => p.provider === 'openai'
      );
      expect(openai).toMatchObject({ requests: 60, averageLatencyMs: 400 });
    });
  });

  // ========================================================================
  // GET /costs/models
  // ========================================================================

  describe('GET /costs/models', () => {
    it('returns model pricing information', async () => {
      const res = await app.request('/costs/models');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.models).toHaveLength(2);
      expect(json.data.providers).toContain('openai');
    });

    it('filters by provider', async () => {
      const res = await app.request('/costs/models?provider=openai');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.models).toHaveLength(1);
      expect(json.data.models[0]).toEqual({
        provider: 'openai',
        modelId: 'openai-model',
        displayName: 'Model',
        inputPrice: 1,
        outputPrice: 2,
        contextWindow: 1000,
        maxOutput: 100,
        supportsVision: true,
        supportsFunctions: false,
      });

      const none = await (await app.request('/costs/models?provider=nobody')).json();
      expect(none.data).toEqual({ models: [], providers: [] });
    });
  });

  // ========================================================================
  // POST /costs/estimate
  // ========================================================================

  describe('POST /costs/estimate', () => {
    it('estimates cost for a request', async () => {
      const res = await app.request('/costs/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'openai', model: 'gpt-4', text: 'Hello world' }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.estimatedCost).toBeDefined();
      expect(json.data.estimatedCostFormatted).toBeDefined();
    });

    it('returns 400 when provider or model is missing', async () => {
      const res = await app.request('/costs/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'openai' }),
      });

      expect(res.status).toBe(400);
    });

    it('returns 400 when the body is not JSON', async () => {
      const res = await app.request('/costs/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'not-json',
      });
      expect(res.status).toBe(400);
    });

    it('returns 500 when estimateCost throws', async () => {
      const { estimateCost } = await import('@ownpilot/core');
      vi.mocked(estimateCost).mockImplementationOnce(() => {
        throw new Error('rate limited');
      });

      const res = await app.request('/costs/estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'openai', model: 'gpt-4' }),
      });

      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.message).toContain('rate limited');
    });
  });

  // ========================================================================
  // GET /costs/budget
  // ========================================================================

  describe('GET /costs/budget', () => {
    it('returns budget configuration and status', async () => {
      const res = await app.request('/costs/budget');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.status.daily).toBeDefined();
      expect(json.data.status.monthly).toBeDefined();
    });
  });

  // ========================================================================
  // POST /costs/budget
  // ========================================================================

  describe('POST /costs/budget', () => {
    it('configures budget limits', async () => {
      const res = await app.request('/costs/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyLimit: 5, monthlyLimit: 100 }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.message).toContain('configured');
      expect(mockBudgetManager.configure).toHaveBeenCalled();
    });

    it('saves the budget and removes a limit sent as null', async () => {
      const res = await app.request('/costs/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyLimit: null, monthlyLimit: 100, limitAction: 'block' }),
      });

      expect(res.status).toBe(200);
      expect(mockBudgetManager.configure).toHaveBeenLastCalledWith({
        dailyLimit: undefined,
        monthlyLimit: 100,
        limitAction: 'block',
      });
      expect(mockSettingsSet).toHaveBeenLastCalledWith('costs.budget', { monthlyLimit: 100 });
    });

    it('returns 400 when the body is not JSON', async () => {
      const res = await app.request('/costs/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'not-json',
      });
      expect(res.status).toBe(400);
    });

    it('returns 500 when configure throws', async () => {
      mockBudgetManager.configure.mockImplementationOnce(() => {
        throw new Error('budget error');
      });
      const res = await app.request('/costs/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyLimit: 5 }),
      });
      expect(res.status).toBe(500);
    });
  });

  // ========================================================================
  // GET /costs/history
  // ========================================================================

  describe('GET /costs/history', () => {
    it('returns usage history records', async () => {
      mockUsageTracker.getUsage.mockResolvedValue([
        {
          id: 'r1',
          provider: 'openai',
          model: 'gpt-4',
          cost: 0.05,
          timestamp: '2026-01-15T10:00:00Z',
        },
      ]);

      const res = await app.request('/costs/history?limit=10&days=7');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.records).toHaveLength(1);
      expect(json.data.limit).toBe(10);
      expect(json.data.days).toBe(7);
    });
  });

  // ========================================================================
  // GET /costs/expensive
  // ========================================================================

  describe('GET /costs/expensive', () => {
    it('returns most expensive requests', async () => {
      mockUsageTracker.getMostExpensiveRequests.mockResolvedValue([
        { id: 'r1', cost: 0.5, provider: 'openai', model: 'gpt-4' },
      ]);

      const res = await app.request('/costs/expensive');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.records).toHaveLength(1);
    });
  });

  // ========================================================================
  // POST /costs/record
  // ========================================================================

  describe('POST /costs/record', () => {
    it('records a usage entry', async () => {
      const res = await app.request('/costs/record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: 'user-1',
          provider: 'openai',
          model: 'gpt-4',
          inputTokens: 1000,
          outputTokens: 500,
          latencyMs: 350,
        }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.recordId).toBe('rec-1');
      expect(json.data.costFormatted).toBeDefined();
      expect(json.data.budgetStatus).toBeDefined();
    });

    it('returns 400 when required fields are missing', async () => {
      const res = await app.request('/costs/record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'openai' }),
      });

      expect(res.status).toBe(400);
    });

    it('returns 400 when the body is not JSON', async () => {
      const res = await app.request('/costs/record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'not-json',
      });
      expect(res.status).toBe(400);
    });

    it('returns 500 when record throws', async () => {
      mockUsageTracker.record.mockRejectedValueOnce(new Error('DB write error'));
      const res = await app.request('/costs/record', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai',
          model: 'gpt-4',
          inputTokens: 100,
          outputTokens: 50,
          latencyMs: 200,
        }),
      });
      expect(res.status).toBe(500);
    });
  });

  // ========================================================================
  // GET /costs/export
  // ========================================================================

  describe('GET /costs/export', () => {
    it('returns JSON export by default', async () => {
      mockUsageTracker.exportUsage.mockResolvedValue('[]');

      const res = await app.request('/costs/export');

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
    });

    it('returns CSV export when format=csv', async () => {
      mockUsageTracker.exportUsage.mockResolvedValue('provider,model,cost\nopenai,gpt-4,0.05');

      const res = await app.request('/costs/export?format=csv');

      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('text/csv');
    });

    it('returns 500 when export data is not valid JSON', async () => {
      mockUsageTracker.exportUsage.mockResolvedValue('not valid json {{{{');

      const res = await app.request('/costs/export');

      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.message).toContain('export data');
    });
  });
});
