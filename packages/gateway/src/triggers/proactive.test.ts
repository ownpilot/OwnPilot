/**
 * Proactive Triggers Tests
 *
 * Tests the proactive trigger management functions:
 * - initializeDefaultTriggers
 * - getProactiveStatus
 * - enableProactiveFeature / disableProactiveFeature
 * - enableAllProactive / disableAllProactive
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockTriggerService = {
  listTriggers: vi.fn(async () => []),
  createTrigger: vi.fn(async (_userId: string, input: Record<string, unknown>) => ({
    id: `t-${input.name}`,
    ...input,
    enabled: (input.enabled as boolean | undefined) ?? false,
    lastFired: null,
    fireCount: 0,
  })),
  updateTrigger: vi.fn(async () => ({})),
};

vi.mock('../services/trigger-service.js', () => ({
  getTriggerService: () => mockTriggerService,
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    getServiceRegistry: vi.fn(() => ({
      get: vi.fn((token: { name: string }) => {
        const services: Record<string, unknown> = { trigger: mockTriggerService };
        return services[token.name];
      }),
    })),
    getTriggerService: vi.fn(() => mockTriggerService),
  };
});

import { DEFAULT_TRIGGERS, initializeDefaultTriggers } from './proactive.js';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Proactive Triggers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ========================================================================
  // DEFAULT_TRIGGERS
  // ========================================================================

  describe('DEFAULT_TRIGGERS', () => {
    it('contains at least 5 default triggers', () => {
      expect(DEFAULT_TRIGGERS.length).toBeGreaterThanOrEqual(5);
    });

    it('all default triggers are disabled by default', () => {
      for (const trigger of DEFAULT_TRIGGERS) {
        expect(trigger.enabled).toBe(false);
      }
    });

    it('each trigger has required fields', () => {
      for (const trigger of DEFAULT_TRIGGERS) {
        expect(trigger.name).toBeTruthy();
        expect(trigger.description).toBeTruthy();
        expect(trigger.type).toBeTruthy();
        expect(trigger.config).toBeDefined();
        expect(trigger.action).toBeDefined();
        expect(typeof trigger.priority).toBe('number');
      }
    });
  });

  // ========================================================================
  // initializeDefaultTriggers
  // ========================================================================

  describe('initializeDefaultTriggers', () => {
    it('creates all triggers when none exist', async () => {
      mockTriggerService.listTriggers.mockResolvedValue([]);

      const result = await initializeDefaultTriggers('user-1');

      expect(result.created).toBe(DEFAULT_TRIGGERS.length);
      expect(result.skipped).toBe(0);
      expect(mockTriggerService.createTrigger).toHaveBeenCalledTimes(DEFAULT_TRIGGERS.length);
    });

    it('skips triggers that already exist', async () => {
      mockTriggerService.listTriggers.mockResolvedValue([
        { name: DEFAULT_TRIGGERS[0]!.name },
        { name: DEFAULT_TRIGGERS[1]!.name },
      ]);

      const result = await initializeDefaultTriggers('user-1');

      expect(result.skipped).toBe(2);
      expect(result.created).toBe(DEFAULT_TRIGGERS.length - 2);
    });

    it('skips all when all exist', async () => {
      mockTriggerService.listTriggers.mockResolvedValue(
        DEFAULT_TRIGGERS.map((t) => ({ name: t.name }))
      );

      const result = await initializeDefaultTriggers('user-1');

      expect(result.created).toBe(0);
      expect(result.skipped).toBe(DEFAULT_TRIGGERS.length);
      expect(mockTriggerService.createTrigger).not.toHaveBeenCalled();
    });

    it('counts create failures as skipped', async () => {
      mockTriggerService.listTriggers.mockResolvedValue([]);
      mockTriggerService.createTrigger.mockRejectedValueOnce(new Error('DB error'));

      const result = await initializeDefaultTriggers('user-1');

      // First trigger fails, rest succeed
      expect(result.skipped).toBe(1);
      expect(result.created).toBe(DEFAULT_TRIGGERS.length - 1);
    });

    it('defaults to userId "default"', async () => {
      mockTriggerService.listTriggers.mockResolvedValue(
        DEFAULT_TRIGGERS.map((t) => ({ name: t.name }))
      );

      await initializeDefaultTriggers();

      expect(mockTriggerService.listTriggers).toHaveBeenCalledWith('default');
    });
  });
});
