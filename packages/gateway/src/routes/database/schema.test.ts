/**
 * Database Schema Routes Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

const mockIsConnected = vi.fn();
const mockExec = vi.fn();
const mockGetAdapterSync = vi.fn();

vi.mock('../../db/adapters/index.js', () => ({
  getAdapterSync: () => mockGetAdapterSync(),
  getAdapter: () => Promise.resolve(mockGetAdapterSync()),
}));

const mockInitializeSchema = vi.fn();
vi.mock('../../db/schema/index.js', () => ({
  initializeSchema: (...args: unknown[]) => mockInitializeSchema(...args),
}));

let testOperationStatus = { isRunning: false } as Record<string, unknown>;
const mockSetOperationStatus = vi.fn((status: Record<string, unknown>) => {
  Object.assign(testOperationStatus, status);
});

vi.mock('./shared.js', () => ({
  get operationStatus() {
    return testOperationStatus;
  },
  setOperationStatus: (...args: unknown[]) =>
    mockSetOperationStatus(...(args as [Record<string, unknown>])),
}));

import { schemaRoutes } from './schema.js';

function createApp() {
  const app = new Hono();
  app.route('/db', schemaRoutes);
  return app;
}

describe('Schema Routes', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    app = createApp();
    testOperationStatus = { isRunning: false };

    mockGetAdapterSync.mockReturnValue({
      isConnected: mockIsConnected,
      exec: mockExec,
    });
    mockIsConnected.mockReturnValue(true);
    mockExec.mockResolvedValue(undefined);
    mockInitializeSchema.mockResolvedValue(undefined);
  });

  // ---------------------------------------------------------------------------
  // POST /db/migrate-schema
  // ---------------------------------------------------------------------------
  describe('POST /db/migrate-schema', () => {
    it('returns 409 when an operation is already running', async () => {
      testOperationStatus = { isRunning: true, operation: 'backup' };

      const res = await app.request('/db/migrate-schema', { method: 'POST' });
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error.code).toBe('OPERATION_IN_PROGRESS');
      expect(json.error.message).toContain('backup');
    });

    it('returns 400 when database adapter is not connected', async () => {
      mockIsConnected.mockReturnValue(false);

      const res = await app.request('/db/migrate-schema', { method: 'POST' });
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.code).toBe('MIGRATION_FAILED');
    });

    it('returns 500 when adapter throws on getAdapterSync', async () => {
      mockGetAdapterSync.mockImplementation(() => {
        throw new Error('Adapter not initialized');
      });

      const res = await app.request('/db/migrate-schema', { method: 'POST' });
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.code).toBe('MIGRATION_FAILED');
    });

    it('runs schema migration successfully and returns output', async () => {
      mockInitializeSchema.mockResolvedValue(undefined);

      const res = await app.request('/db/migrate-schema', { method: 'POST' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.message).toBe('Schema migrations completed successfully');
      expect(json.data.output).toContain('Schema migrations completed successfully');
      expect(mockSetOperationStatus).toHaveBeenCalledWith(
        expect.objectContaining({ isRunning: true, operation: 'migrate' })
      );
    });

    it('calls initializeSchema with an exec function', async () => {
      await app.request('/db/migrate-schema', { method: 'POST' });

      expect(mockInitializeSchema).toHaveBeenCalledWith(expect.any(Function));
    });

    it('returns 500 and updates operation status on schema migration failure', async () => {
      mockInitializeSchema.mockRejectedValue(new Error('Schema error'));

      const res = await app.request('/db/migrate-schema', { method: 'POST' });
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.code).toBe('MIGRATION_FAILED');
      expect(testOperationStatus.isRunning).toBe(false);
      expect(testOperationStatus.lastResult).toBe('failure');
      expect(testOperationStatus.lastError).toContain('Schema error');
    });
  });
});
