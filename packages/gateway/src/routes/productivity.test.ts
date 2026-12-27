/**
 * Productivity Routes Tests
 *
 * Integration tests for Habits and Captures API endpoints.
 * Mocks HabitsRepository, CapturesRepository classes.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { requestId } from '../middleware/request-id.js';
import { errorHandler } from '../middleware/error-handler.js';

// ---------------------------------------------------------------------------
// Mock instances
// ---------------------------------------------------------------------------

const sampleHabit = {
  id: 'hab_001',
  userId: 'default',
  name: 'Exercise',
  category: 'health',
  frequency: 'daily',
  isArchived: false,
  currentStreak: 5,
  longestStreak: 10,
  createdAt: '2026-01-01T00:00:00Z',
};

const mockHabitsMethods = {
  list: vi.fn(async () => [sampleHabit]),
  create: vi.fn(async (input: Record<string, unknown>) => ({
    ...sampleHabit,
    ...input,
    id: 'hab_new',
  })),
  getTodayProgress: vi.fn(async () => ({
    habits: [{ ...sampleHabit, completedToday: true }],
    completedCount: 1,
    totalCount: 1,
  })),
  getCategories: vi.fn(async () => ['health', 'productivity', 'learning']),
  getHabitStats: vi.fn(async (id: string) =>
    id === 'hab_001' ? { ...sampleHabit, totalCompletions: 50 } : null
  ),
  get: vi.fn(async (id: string) => (id === 'hab_001' ? sampleHabit : null)),
  update: vi.fn(async (id: string, input: Record<string, unknown>) =>
    id === 'hab_001' ? { ...sampleHabit, ...input } : null
  ),
  delete: vi.fn(async (id: string) => id === 'hab_001'),
  archive: vi.fn(async (id: string) =>
    id === 'hab_001' ? { ...sampleHabit, isArchived: true } : null
  ),
  logHabit: vi.fn(async (id: string) =>
    id === 'hab_001' ? { id: 'log_001', habitId: id, date: '2026-01-31', count: 1 } : null
  ),
  getLogs: vi.fn(async () => [{ id: 'log_001', habitId: 'hab_001', date: '2026-01-31', count: 1 }]),
};

const sampleCapture = {
  id: 'cap_001',
  userId: 'default',
  content: 'Remember to buy groceries',
  type: 'thought' as const,
  tags: ['shopping'],
  processed: false,
  createdAt: '2026-01-31T10:00:00Z',
};

const mockCapturesMethods = {
  list: vi.fn(async () => [sampleCapture]),
  create: vi.fn(async (input: Record<string, unknown>) => ({
    ...sampleCapture,
    ...input,
    id: 'cap_new',
  })),
  getInbox: vi.fn(async () => [sampleCapture]),
  getInboxCount: vi.fn(async () => 3),
  getStats: vi.fn(async () => ({ total: 10, processed: 7, unprocessed: 3 })),
  get: vi.fn(async (id: string) => (id === 'cap_001' ? sampleCapture : null)),
  process: vi.fn(async (id: string) =>
    id === 'cap_001' ? { ...sampleCapture, processed: true } : null
  ),
  delete: vi.fn(async (id: string) => id === 'cap_001'),
};

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../db/repositories/habits.js', () => ({
  HabitsRepository: vi.fn().mockImplementation(function () {
    return mockHabitsMethods;
  }),
}));

vi.mock('../db/repositories/captures.js', () => ({
  CapturesRepository: vi.fn().mockImplementation(function () {
    return mockCapturesMethods;
  }),
}));

// Import after mocks
const { productivityRoutes } = await import('./productivity.js');

// ---------------------------------------------------------------------------
// App setup
// ---------------------------------------------------------------------------

function createApp() {
  const app = new Hono();
  app.use('*', requestId);
  app.route('/productivity', productivityRoutes);
  app.onError(errorHandler);
  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Productivity Routes', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    // Restore default implementations
    mockHabitsMethods.getHabitStats.mockImplementation(async (id: string) =>
      id === 'hab_001' ? { ...sampleHabit, totalCompletions: 50 } : null
    );
    mockHabitsMethods.update.mockImplementation(
      async (id: string, input: Record<string, unknown>) =>
        id === 'hab_001' ? { ...sampleHabit, ...input } : null
    );
    mockHabitsMethods.delete.mockImplementation(async (id: string) => id === 'hab_001');
    mockHabitsMethods.archive.mockImplementation(async (id: string) =>
      id === 'hab_001' ? { ...sampleHabit, isArchived: true } : null
    );
    mockHabitsMethods.logHabit.mockImplementation(async (id: string) =>
      id === 'hab_001' ? { id: 'log_001', habitId: id, date: '2026-01-31', count: 1 } : null
    );
    mockHabitsMethods.get.mockImplementation(async (id: string) =>
      id === 'hab_001' ? sampleHabit : null
    );
    mockCapturesMethods.get.mockImplementation(async (id: string) =>
      id === 'cap_001' ? sampleCapture : null
    );
    mockCapturesMethods.process.mockImplementation(async (id: string) =>
      id === 'cap_001' ? { ...sampleCapture, processed: true } : null
    );
    mockCapturesMethods.delete.mockImplementation(async (id: string) => id === 'cap_001');
    mockCapturesMethods.getInboxCount.mockResolvedValue(3);
    app = createApp();
  });

  // ========================================================================
  // HABITS
  // ========================================================================

  describe('Habits', () => {
    describe('GET /productivity/habits', () => {
      it('returns list of habits', async () => {
        const res = await app.request('/productivity/habits');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.habits).toHaveLength(1);
        expect(json.data.count).toBe(1);
      });
    });

    describe('POST /productivity/habits', () => {
      it('creates a habit', async () => {
        const res = await app.request('/productivity/habits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Read', category: 'learning', frequency: 'daily' }),
        });

        expect(res.status).toBe(201);
        const json = await res.json();
        expect(json.data.habit.id).toBe('hab_new');
      });

      it('returns 400 when name missing', async () => {
        const res = await app.request('/productivity/habits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category: 'learning' }),
        });

        expect(res.status).toBe(400);
      });
    });

    describe('GET /productivity/habits/today', () => {
      it('returns today progress', async () => {
        const res = await app.request('/productivity/habits/today');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.completedCount).toBe(1);
      });
    });

    describe('GET /productivity/habits/categories', () => {
      it('returns habit categories', async () => {
        const res = await app.request('/productivity/habits/categories');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.categories).toContain('health');
      });
    });

    describe('GET /productivity/habits/:id', () => {
      it('returns habit stats', async () => {
        const res = await app.request('/productivity/habits/hab_001');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.name).toBe('Exercise');
        expect(json.data.totalCompletions).toBe(50);
      });

      it('returns 404 for unknown habit', async () => {
        const res = await app.request('/productivity/habits/hab_nonexistent');

        expect(res.status).toBe(404);
      });
    });

    describe('PATCH /productivity/habits/:id', () => {
      it('updates a habit', async () => {
        const res = await app.request('/productivity/habits/hab_001', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Morning Exercise' }),
        });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.name).toBe('Morning Exercise');
      });

      it('returns 404 for unknown habit', async () => {
        const res = await app.request('/productivity/habits/hab_nonexistent', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'x' }),
        });

        expect(res.status).toBe(404);
      });

      it('rejects bodies POST /habits would reject with 400 (F623)', async () => {
        for (const body of [
          { frequency: 'hourly' },
          { targetCount: 1.5 },
          { targetCount: 0 },
          { targetDays: [7] },
          { name: '' },
          { isArchived: 'yes' },
          null,
        ]) {
          const res = await app.request('/productivity/habits/hab_001', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          expect(res.status).toBe(400);
          const json = await res.json();
          expect(json.error.code).toBe('VALIDATION_ERROR');
        }
        expect(mockHabitsMethods.update).not.toHaveBeenCalled();
      });

      it('passes the HabitsPage edit / unarchive shapes through (F623)', async () => {
        const edit = {
          name: 'Read',
          frequency: 'weekdays',
          targetCount: 2,
          unit: 'pages',
          category: 'growth',
        };
        for (const body of [edit, { isArchived: false }]) {
          const res = await app.request('/productivity/habits/hab_001', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          expect(res.status).toBe(200);
          expect(mockHabitsMethods.update).toHaveBeenLastCalledWith('hab_001', body);
        }
      });
    });

    describe('DELETE /productivity/habits/:id', () => {
      it('deletes a habit', async () => {
        const res = await app.request('/productivity/habits/hab_001', { method: 'DELETE' });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.message).toContain('deleted');
      });

      it('returns 404 for unknown habit', async () => {
        const res = await app.request('/productivity/habits/hab_nonexistent', { method: 'DELETE' });

        expect(res.status).toBe(404);
      });
    });

    describe('POST /productivity/habits/:id/archive', () => {
      it('archives a habit', async () => {
        const res = await app.request('/productivity/habits/hab_001/archive', { method: 'POST' });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.habit.isArchived).toBe(true);
      });

      it('returns 404 for unknown habit', async () => {
        const res = await app.request('/productivity/habits/hab_nonexistent/archive', {
          method: 'POST',
        });

        expect(res.status).toBe(404);
      });
    });

    describe('POST /productivity/habits/:id/log', () => {
      it('logs habit completion', async () => {
        const res = await app.request('/productivity/habits/hab_001/log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ count: 1 }),
        });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.log.habitId).toBe('hab_001');
        expect(json.data.habit).toBeDefined();
      });

      it('rejects malformed log bodies with 400 before touching the repo (F485)', async () => {
        // count went straight into habit_logs.count: 1.5 was a Postgres 500, "2"
        // was string-concatenated onto the day's count; a bad date was stored.
        for (const body of [
          { count: '2' },
          { count: 1.5 },
          { count: -50 },
          { count: 0 },
          { date: 'yesterday' },
          { date: '2026-02-30' },
        ]) {
          const res = await app.request('/productivity/habits/hab_001/log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          expect(res.status, JSON.stringify(body)).toBe(400);
        }
        expect(mockHabitsMethods.logHabit).not.toHaveBeenCalled();
      });

      it('forwards a valid date/count/notes to the repo (F485)', async () => {
        const res = await app.request('/productivity/habits/hab_001/log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date: '2024-02-29', count: 2, notes: 'n' }),
        });

        expect(res.status).toBe(200);
        expect(mockHabitsMethods.logHabit).toHaveBeenCalledWith('hab_001', {
          date: '2024-02-29',
          count: 2,
          notes: 'n',
        });
      });

      it('returns 404 for unknown habit', async () => {
        const res = await app.request('/productivity/habits/hab_nonexistent/log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });

        expect(res.status).toBe(404);
      });
    });

    describe('GET /productivity/habits/:id/logs', () => {
      it('returns habit logs', async () => {
        const res = await app.request('/productivity/habits/hab_001/logs');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.logs).toHaveLength(1);
        expect(json.data.count).toBe(1);
      });
    });
  });

  // ========================================================================
  // CAPTURES
  // ========================================================================

  describe('Captures', () => {
    describe('GET /productivity/captures', () => {
      it('returns list of captures', async () => {
        const res = await app.request('/productivity/captures');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.captures).toHaveLength(1);
        expect(json.data.count).toBe(1);
      });
    });

    describe('POST /productivity/captures', () => {
      it('creates a capture', async () => {
        const res = await app.request('/productivity/captures', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'New idea', type: 'thought' }),
        });

        expect(res.status).toBe(201);
        const json = await res.json();
        expect(json.data.capture.id).toBe('cap_new');
        expect(json.data.inboxCount).toBe(3);
      });

      it('returns 400 when content missing', async () => {
        const res = await app.request('/productivity/captures', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'thought' }),
        });

        expect(res.status).toBe(400);
      });
    });

    describe('GET /productivity/captures/inbox', () => {
      it('returns unprocessed captures', async () => {
        const res = await app.request('/productivity/captures/inbox');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.inbox).toHaveLength(1);
        expect(json.data.totalUnprocessed).toBe(3);
        expect(json.data.byType).toBeDefined();
      });
    });

    describe('GET /productivity/captures/stats', () => {
      it('returns capture statistics', async () => {
        const res = await app.request('/productivity/captures/stats');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.total).toBe(10);
        expect(json.data.processed).toBe(7);
        expect(json.data.unprocessed).toBe(3);
      });
    });

    describe('GET /productivity/captures/:id', () => {
      it('returns a capture', async () => {
        const res = await app.request('/productivity/captures/cap_001');

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.id).toBe('cap_001');
        expect(json.data.content).toBe('Remember to buy groceries');
      });

      it('returns 404 for unknown capture', async () => {
        const res = await app.request('/productivity/captures/cap_nonexistent');

        expect(res.status).toBe(404);
      });
    });

    describe('POST /productivity/captures/:id/process', () => {
      it('processes a capture', async () => {
        const res = await app.request('/productivity/captures/cap_001/process', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ processedAsType: 'task' }),
        });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.capture.processed).toBe(true);
      });

      it('returns 400 when processedAsType missing', async () => {
        const res = await app.request('/productivity/captures/cap_001/process', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });

        expect(res.status).toBe(400);
      });

      it('returns 404 for unknown capture', async () => {
        const res = await app.request('/productivity/captures/cap_nonexistent/process', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ processedAsType: 'task' }),
        });

        expect(res.status).toBe(404);
      });
    });

    describe('DELETE /productivity/captures/:id', () => {
      it('deletes a capture', async () => {
        const res = await app.request('/productivity/captures/cap_001', { method: 'DELETE' });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.data.message).toContain('deleted');
      });

      it('returns 404 for unknown capture', async () => {
        const res = await app.request('/productivity/captures/cap_nonexistent', {
          method: 'DELETE',
        });

        expect(res.status).toBe(404);
      });
    });
  });
});
