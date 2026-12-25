/**
 * Audit Index Tests
 *
 * Tests for gateway audit logger: singleton creation, event logging functions,
 * and the private sanitizeForAudit logic (exercised through logToolExecution).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks — must be available when vi.mock factory functions run
// ---------------------------------------------------------------------------

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: { log: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('@ownpilot/core/audit', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createAuditLogger: vi.fn(() => mockLogger),
}));

vi.mock('../paths/index.js', () => ({
  getDataPaths: vi.fn(() => ({ logs: '/test/logs' })),
}));

vi.mock('node:path', () => ({
  join: (...args: string[]) => args.join('/'),
}));

// ---------------------------------------------------------------------------
// Helper: get a fresh module to reset singleton state
// ---------------------------------------------------------------------------

async function freshModule() {
  vi.resetModules();
  return import('./index.js');
}

// ---------------------------------------------------------------------------
// Import after mocks are in place (used for non-singleton tests)
// ---------------------------------------------------------------------------

import { createAuditLogger } from '@ownpilot/core/audit';
import { getDataPaths } from '../paths/index.js';
import { logChatEvent } from './index.js';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('audit/index', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLogger.log.mockResolvedValue(undefined);
  });

  // =========================================================================
  // getAuditLogger()
  // =========================================================================

  describe('getAuditLogger()', () => {
    it('returns an AuditLogger instance', async () => {
      const { getAuditLogger: fresh } = await freshModule();
      const logger = fresh();
      expect(logger).toBe(mockLogger);
    });

    it('calls createAuditLogger with correct path derived from getDataPaths', async () => {
      const { getAuditLogger: fresh } = await freshModule();
      fresh();
      expect(createAuditLogger).toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/test/logs/gateway-audit.jsonl',
        })
      );
    });

    it('sets minSeverity to "debug"', async () => {
      const { getAuditLogger: fresh } = await freshModule();
      fresh();
      expect(createAuditLogger).toHaveBeenCalledWith(
        expect.objectContaining({ minSeverity: 'debug' })
      );
    });

    it('enables console logging when NODE_ENV is "development"', async () => {
      const original = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';
      try {
        const { getAuditLogger: fresh } = await freshModule();
        fresh();
        expect(createAuditLogger).toHaveBeenCalledWith(expect.objectContaining({ console: true }));
      } finally {
        process.env.NODE_ENV = original;
      }
    });

    it('disables console logging when NODE_ENV is "production"', async () => {
      const original = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const { getAuditLogger: fresh } = await freshModule();
        fresh();
        expect(createAuditLogger).toHaveBeenCalledWith(expect.objectContaining({ console: false }));
      } finally {
        process.env.NODE_ENV = original;
      }
    });

    it('disables console logging when NODE_ENV is "test"', async () => {
      const original = process.env.NODE_ENV;
      process.env.NODE_ENV = 'test';
      try {
        const { getAuditLogger: fresh } = await freshModule();
        fresh();
        expect(createAuditLogger).toHaveBeenCalledWith(expect.objectContaining({ console: false }));
      } finally {
        process.env.NODE_ENV = original;
      }
    });

    it('returns the same instance on subsequent calls (singleton)', async () => {
      const { getAuditLogger: fresh } = await freshModule();
      const first = fresh();
      const second = fresh();
      expect(first).toBe(second);
    });

    it('only calls createAuditLogger once across multiple calls (singleton)', async () => {
      const { getAuditLogger: fresh } = await freshModule();
      fresh();
      fresh();
      fresh();
      expect(createAuditLogger).toHaveBeenCalledTimes(1);
    });

    it('does not call createAuditLogger before first call (lazy creation)', async () => {
      await freshModule(); // import without calling getAuditLogger
      expect(createAuditLogger).not.toHaveBeenCalled();
    });

    it('calls getDataPaths to resolve the log directory', async () => {
      const { getAuditLogger: fresh } = await freshModule();
      fresh();
      expect(getDataPaths).toHaveBeenCalled();
    });

    it('caches the log path so getDataPaths is called only once', async () => {
      const { getAuditLogger: fresh } = await freshModule();
      fresh();
      fresh();
      expect(getDataPaths).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // logChatEvent()
  // =========================================================================

  describe('logChatEvent()', () => {
    const baseParams = {
      agentId: 'agent-1',
      sessionId: 'sess-1',
      provider: 'openai',
      model: 'gpt-4o',
    };

    it('maps type "error" to audit event type "system.error"', async () => {
      await logChatEvent({ ...baseParams, type: 'error' });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'system.error' })
      );
    });

    it('maps type "start" to audit event type "message.receive"', async () => {
      await logChatEvent({ ...baseParams, type: 'start' });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'message.receive' })
      );
    });

    it('maps type "complete" to audit event type "message.send"', async () => {
      await logChatEvent({ ...baseParams, type: 'complete' });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'message.send' })
      );
    });

    it('sets severity to "info" when no error', async () => {
      await logChatEvent({ ...baseParams, type: 'complete' });
      expect(mockLogger.log).toHaveBeenCalledWith(expect.objectContaining({ severity: 'info' }));
    });

    it('sets severity to "error" when error is present', async () => {
      await logChatEvent({ ...baseParams, type: 'error', error: 'api_error' });
      expect(mockLogger.log).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });

    it('sets actor type to "agent" with the provided agentId', async () => {
      await logChatEvent({ ...baseParams, type: 'complete', agentId: 'the-agent' });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: { type: 'agent', id: 'the-agent' },
        })
      );
    });

    it('sets resource type to "session" with sessionId', async () => {
      await logChatEvent({ ...baseParams, type: 'complete', sessionId: 'sess-99' });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          resource: expect.objectContaining({ type: 'session', id: 'sess-99' }),
        })
      );
    });

    it('sets resource name to "provider/model"', async () => {
      await logChatEvent({
        ...baseParams,
        type: 'complete',
        provider: 'anthropic',
        model: 'claude-3',
      });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          resource: expect.objectContaining({ name: 'anthropic/claude-3' }),
        })
      );
    });

    it('includes inputTokens in details', async () => {
      await logChatEvent({ ...baseParams, type: 'complete', inputTokens: 100 });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ inputTokens: 100 }),
        })
      );
    });

    it('includes outputTokens in details', async () => {
      await logChatEvent({ ...baseParams, type: 'complete', outputTokens: 50 });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ outputTokens: 50 }),
        })
      );
    });

    it('includes durationMs in details', async () => {
      await logChatEvent({ ...baseParams, type: 'complete', durationMs: 1234 });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ durationMs: 1234 }),
        })
      );
    });

    it('includes toolCallCount in details', async () => {
      await logChatEvent({ ...baseParams, type: 'complete', toolCallCount: 3 });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ toolCallCount: 3 }),
        })
      );
    });

    it('sets outcome to "success" when no error', async () => {
      await logChatEvent({ ...baseParams, type: 'complete' });
      expect(mockLogger.log).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'success' }));
    });

    it('sets outcome to "failure" when error is present', async () => {
      await logChatEvent({ ...baseParams, type: 'error', error: 'rate_limit' });
      expect(mockLogger.log).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failure' }));
    });

    it('sets correlationId from requestId', async () => {
      await logChatEvent({ ...baseParams, type: 'complete', requestId: 'req-xyz' });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({ correlationId: 'req-xyz' })
      );
    });

    it('sets correlationId to undefined when requestId is omitted', async () => {
      await logChatEvent({ ...baseParams, type: 'complete' });
      const call = mockLogger.log.mock.calls[0]![0] as Record<string, unknown>;
      expect(call.correlationId).toBeUndefined();
    });

    it('includes error string in details', async () => {
      await logChatEvent({ ...baseParams, type: 'error', error: 'context_length_exceeded' });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ error: 'context_length_exceeded' }),
        })
      );
    });

    it('includes provider and model in details', async () => {
      await logChatEvent({ ...baseParams, type: 'complete' });
      expect(mockLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ provider: 'openai', model: 'gpt-4o' }),
        })
      );
    });
  });
});
