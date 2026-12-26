/**
 * Expenses Routes Tests
 *
 * Tests for the DB-backed expenses API endpoints.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

// ── Mocks ──

const sampleExpense = {
  id: 'exp-1',
  userId: 'user-1',
  date: '2026-03-15',
  amount: 42.5,
  currency: 'TRY',
  category: 'food',
  description: 'Coffee',
  paymentMethod: 'card',
  tags: ['morning'],
  source: 'web',
  notes: 'Good coffee',
  createdAt: new Date('2026-03-15'),
  updatedAt: new Date('2026-03-15'),
};

const mockRepo = {
  list: vi.fn(async () => [sampleExpense]),
  count: vi.fn(async () => 1),
  get: vi.fn(async () => sampleExpense),
  create: vi.fn(async (input: Record<string, unknown>) => ({ ...sampleExpense, ...input })),
  update: vi.fn(async (_id: string, input: Record<string, unknown>) => ({
    ...sampleExpense,
    ...input,
  })),
  delete: vi.fn(async () => true),
  getMonths: vi.fn(),
  getSummary: vi.fn(async () => ({
    totalAmount: 150,
    count: 3,
    byCategory: { food: { amount: 100, count: 2 }, transport: { amount: 50, count: 1 } },
    byCurrency: { TRY: 150 },
  })),
};

vi.mock('../db/repositories/expenses.js', () => ({
  ExpensesRepository: vi.fn(function () {
    return mockRepo;
  }),
}));

vi.mock('../ws/server.js', () => ({
  wsGateway: { broadcast: vi.fn() },
}));

const { expensesRoutes } = await import('./expenses.js');

// ── App ──

function createApp() {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('userId', 'user-1');
    await next();
  });
  app.route('/expenses', expensesRoutes);
  return app;
}

// ── Tests ──

beforeEach(() => {
  vi.clearAllMocks();
  mockRepo.list.mockResolvedValue([sampleExpense]);
  mockRepo.count.mockResolvedValue(1);
  mockRepo.get.mockResolvedValue(sampleExpense);
  mockRepo.delete.mockResolvedValue(true);
  // clearAllMocks wipes the original .mockImplementation set at module init,
  // so restore the summary fixture each test or it returns undefined.
  const food = { amount: 100, count: 2 };
  const transport = { amount: 50, count: 1 };
  const summary = {
    count: 4,
    mainCurrency: 'TRY',
    currencies: {
      TRY: { amount: 150, count: 3, byCategory: { food, transport } },
      USD: { amount: 999, count: 1, byCategory: { travel: { amount: 999, count: 1 } } },
    },
  };
  mockRepo.getSummary.mockResolvedValue(summary);
  mockRepo.getMonths.mockResolvedValue(Array.from({ length: 12 }, () => summary));
  mockRepo.create.mockImplementation(async (input: Record<string, unknown>) => ({
    ...sampleExpense,
    ...input,
  }));
  mockRepo.update.mockImplementation(async (_id: string, input: Record<string, unknown>) => ({
    ...sampleExpense,
    ...input,
  }));
});

describe('Expenses Routes', () => {
  describe('GET /expenses', () => {
    it('returns expenses list', async () => {
      const app = createApp();
      const res = await app.request('/expenses');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.expenses).toHaveLength(1);
      expect(json.data.total).toBe(1);
      expect(json.data.categories).toBeDefined();
    });

    it('passes filter params to repo', async () => {
      const app = createApp();
      await app.request(
        '/expenses?startDate=2026-01-01&endDate=2026-12-31&category=food&search=coffee'
      );
      expect(mockRepo.list).toHaveBeenCalledWith(
        expect.objectContaining({
          startDate: '2026-01-01',
          endDate: '2026-12-31',
          category: 'food',
          search: 'coffee',
        })
      );
    });
  });

  describe('filters', () => {
    it('counts what the list was filtered by', async () => {
      await createApp().request('/expenses?search=coffee&category=food');
      expect(mockRepo.count).toHaveBeenCalledWith({ search: 'coffee', category: 'food' });
    });

    it.each([
      '/expenses?category=nothing',
      '/expenses?startDate=2026-1-01',
      '/expenses?dateFrom=2026-01-01',
      '/expenses/summary?period=ever',
    ])('answers 400 to %s instead of ignoring it', async (url) => {
      expect((await createApp().request(url)).status).toBe(400);
    });
  });

  describe('GET /expenses/summary', () => {
    it('returns summary with defaults', async () => {
      const app = createApp();
      const res = await app.request('/expenses/summary');
      expect(res.status).toBe(200);
      const json = await res.json();
      // Route transforms repo's raw summary into nested `summary` object
      expect(json.data.summary.grandTotal).toBe(150);
      expect(json.data.summary.totalExpenses).toBe(4);
      expect(json.data.summary.currency).toBe('TRY');
      expect(json.data.summary.totalByCurrency).toEqual({ TRY: 150, USD: 999 });
      expect(json.data.summary.topCategories[0]).toMatchObject({
        category: 'food',
        percentage: 67,
      });
      expect(json.data.summary.totalByCategory.food).toBe(100);
      expect(json.data.categories.transport).toEqual({ color: '#4ECDC4' });
    });

    it('supports period parameter', async () => {
      const app = createApp();
      const res = await app.request('/expenses/summary?period=this_year');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.period).toBe('this_year');
    });
  });

  describe('GET /expenses/monthly', () => {
    it('answers 400 to a year that is not one', async () => {
      const res = await createApp().request('/expenses/monthly?year=last');
      expect(res.status).toBe(400);
    });

    it('returns 12 months', async () => {
      const app = createApp();
      const res = await app.request('/expenses/monthly?year=2026');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.months).toHaveLength(12);
      expect(json.data.year).toBe(2026);
      expect(json.data.expenseCount).toBe(48);
      expect(json.data.yearTotal).toBe(1800);
      expect(json.data.currency).toBe('TRY');
      expect(json.data.months[0].monthNum).toBe('01');
      expect(json.data.categories.transport).toEqual({ color: '#4ECDC4' });
      expect(json.data.months[0].byCategory.food).toBe(100);
    });
  });

  describe('GET /expenses/:id', () => {
    it('returns single expense', async () => {
      const app = createApp();
      const res = await app.request('/expenses/exp-1');
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.id).toBe('exp-1');
    });

    it('returns 404 for missing', async () => {
      mockRepo.get.mockResolvedValue(null);
      const app = createApp();
      const res = await app.request('/expenses/missing');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /expenses', () => {
    it('creates expense', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 25, description: 'Lunch', category: 'food' }),
      });
      expect(res.status).toBe(201);
      expect(mockRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 25, description: 'Lunch' })
      );
    });

    it('returns 400 without amount', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: 'No amount' }),
      });
      expect(res.status).toBe(400);
    });

    it('returns 400 for a non-numeric amount', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 'abc', description: 'Bad amount' }),
      });
      expect(res.status).toBe(400);
      expect(mockRepo.create).not.toHaveBeenCalled();
    });

    it('returns 400 for a negative amount', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: -5, description: 'Negative' }),
      });
      expect(res.status).toBe(400);
      expect(mockRepo.create).not.toHaveBeenCalled();
    });
  });

  describe('PUT /expenses/:id', () => {
    it('updates expense', async () => {
      const app = createApp();
      const res = await app.request('/expenses/exp-1', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 99 }),
      });
      expect(res.status).toBe(200);
      expect(mockRepo.update).toHaveBeenCalledWith(
        'exp-1',
        expect.objectContaining({ amount: 99 })
      );
    });

    it('returns 400 for a negative amount on update', async () => {
      const app = createApp();
      const res = await app.request('/expenses/exp-1', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: -1 }),
      });
      expect(res.status).toBe(400);
      expect(mockRepo.update).not.toHaveBeenCalled();
    });

    it('returns 404 for missing', async () => {
      mockRepo.update.mockResolvedValue(null);
      const app = createApp();
      const res = await app.request('/expenses/missing', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 1 }),
      });
      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /expenses/:id', () => {
    it('deletes expense', async () => {
      const app = createApp();
      const res = await app.request('/expenses/exp-1', { method: 'DELETE' });
      expect(res.status).toBe(200);
    });

    it('returns 404 for missing', async () => {
      mockRepo.delete.mockResolvedValue(false);
      const app = createApp();
      const res = await app.request('/expenses/missing', { method: 'DELETE' });
      expect(res.status).toBe(404);
    });
  });

  describe('date format validation (round 63)', () => {
    it('rejects a POST with a non-YYYY-MM-DD date', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 10, description: 'X', date: 'garbage' }),
      });
      expect(res.status).toBe(400);
      expect(mockRepo.create).not.toHaveBeenCalled();
    });

    it('rejects a POST with the wrong separator', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 10, description: 'X', date: '2026/03/15' }),
      });
      expect(res.status).toBe(400);
      expect(mockRepo.create).not.toHaveBeenCalled();
    });

    it('rejects a POST with a non-string date', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 10, description: 'X', date: 42 }),
      });
      expect(res.status).toBe(400);
      expect(mockRepo.create).not.toHaveBeenCalled();
    });

    it('rejects a PUT with a malformed date', async () => {
      const app = createApp();
      const res = await app.request('/expenses/exp-1', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: 'not-a-date' }),
      });
      expect(res.status).toBe(400);
      expect(mockRepo.update).not.toHaveBeenCalled();
    });

    it('CONTROL: a valid date is created', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 10, description: 'X', date: '2026-03-15' }),
      });
      expect(res.status).toBe(201);
    });

    it('CONTROL: an absent date still gets the YYYY-MM-DD default', async () => {
      const app = createApp();
      const res = await app.request('/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 10, description: 'X' }),
      });
      expect(res.status).toBe(201);
      const input = mockRepo.create.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(String(input.date)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });
});
