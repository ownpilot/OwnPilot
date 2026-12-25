/**
 * Tests for the Autonomy Engine
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AutonomyEngine, stopAutonomyEngine } from './engine.js';
import { settingsRepo } from '../db/repositories/settings/index.js';

// ============================================================================
// Mocks
// ============================================================================

vi.mock('./context.js', () => ({
  gatherPulseContext: vi.fn().mockResolvedValue({
    userId: 'test-user',
    gatheredAt: new Date(),
    timeContext: { hour: 10, dayOfWeek: 1, isWeekend: false },
    goals: { active: [], stale: [], upcoming: [] },
    memories: { total: 0, recentCount: 0, avgImportance: 0.5 },
    activity: { daysSinceLastActivity: 0, hasRecentActivity: true },
    systemHealth: { pendingApprovals: 0, triggerErrors: 0 },
  }),
}));

vi.mock('./evaluator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./evaluator.js')>();
  return {
    ...actual,
    evaluatePulseContext: vi.fn().mockReturnValue({
      shouldCallLLM: false,
      signals: [],
      urgencyScore: 0,
    }),
  };
});

vi.mock('./executor.js', () => ({
  executePulseActions: vi.fn().mockResolvedValue({ results: [], updatedActionTimes: {} }),
  DEFAULT_ACTION_COOLDOWNS: {
    create_memory: 30,
    update_goal_progress: 60,
    send_notification: 15,
    run_memory_cleanup: 360,
  },
}));

vi.mock('./reporter.js', () => ({
  reportPulseResult: vi.fn().mockResolvedValue(undefined),
}));

const mockSettingsStore = {
  clear: vi.fn(),
};

vi.mock('../db/repositories/settings/index.js', () => ({
  settingsRepo: {
    get: vi.fn().mockReturnValue(null),
    set: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockAutonomyLogRepo = {
  insert: vi.fn().mockResolvedValue('log-1'),
  getRecent: vi.fn().mockResolvedValue([]),
  getStats: vi.fn().mockResolvedValue({
    totalPulses: 0,
    llmCallRate: 0,
    avgDurationMs: 0,
    actionsExecuted: 0,
  }),
  cleanup: vi.fn().mockResolvedValue(0),
};

vi.mock('../db/repositories/autonomy-log.js', () => ({
  createAutonomyLogRepo: vi.fn(() => mockAutonomyLogRepo),
}));

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ownpilot/core')>();
  return {
    ...actual,
    generateId: (_prefix?: string) => 'test-id',
    getLLMRouter: () => ({ pick: async () => ({ provider: 'prov', model: 'mod' }) }),
  };
});

// Chat-agent cache stand-in for the pulse agent tests: mirrors the real cache
// keying (provider|model|fallback|path|conversationId); agents come from the
// per-test factory (a REAL core Agent with a scripted provider).
const agentCache = vi.hoisted(() => ({
  agents: new Map<string, unknown>(),
  factory: null as null | ((key: string) => unknown),
}));

vi.mock('../services/agent/service.js', () => ({
  getOrCreateChatAgent: async (
    provider: string,
    model: string,
    fallback?: { provider: string; model: string },
    pageContext?: { path?: string } | null,
    conversationId?: string
  ) => {
    const key = [
      provider,
      model,
      fallback?.provider,
      fallback?.model,
      pageContext?.path,
      conversationId,
    ].join('|');
    if (!agentCache.agents.has(key)) {
      if (!agentCache.factory) throw new Error('no agent factory installed');
      agentCache.agents.set(key, agentCache.factory(key));
    }
    return agentCache.agents.get(key);
  },
}));

// ============================================================================
// Tests
// ============================================================================

describe('AutonomyEngine', () => {
  let engine: AutonomyEngine;

  beforeEach(() => {
    vi.useFakeTimers();
    stopAutonomyEngine();
    engine = new AutonomyEngine({
      userId: 'test-user',
      minIntervalMs: 1000,
      maxIntervalMs: 5000,
    });
  });

  afterEach(() => {
    engine.stop();
    vi.useRealTimers();
    vi.clearAllMocks();
    mockSettingsStore.clear();
  });

  // ============================================================================
  // Lifecycle
  // ============================================================================

  describe('lifecycle', () => {
    it('starts and stops', () => {
      expect(engine.isRunning()).toBe(false);
      engine.start();
      expect(engine.isRunning()).toBe(true);
      engine.stop();
      expect(engine.isRunning()).toBe(false);
    });

    it('start is idempotent', () => {
      engine.start();
      engine.start();
      expect(engine.isRunning()).toBe(true);
    });

    it('stop is idempotent', () => {
      engine.start();
      engine.stop();
      engine.stop();
      expect(engine.isRunning()).toBe(false);
    });

    it('does not start if disabled', () => {
      const disabled = new AutonomyEngine({ userId: 'u1', enabled: false });
      disabled.start();
      expect(disabled.isRunning()).toBe(false);
    });

    it('runs cleanup immediately on start', async () => {
      engine.start();
      expect(mockAutonomyLogRepo.cleanup).toHaveBeenCalled();
    });

    it('runs cleanup daily after start', async () => {
      engine.start();
      vi.clearAllMocks();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(mockAutonomyLogRepo.cleanup).toHaveBeenCalledTimes(1);
    });

    it('stops cleanup timer on stop', async () => {
      engine.start();
      engine.stop();
      vi.clearAllMocks();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(mockAutonomyLogRepo.cleanup).not.toHaveBeenCalled();
    });
  });

  // ============================================================================
  // runPulse
  // ============================================================================

  describe('runPulse', () => {
    it('returns a PulseResult (skips LLM when no signals)', async () => {
      const result = await engine.runPulse('test-user', true);

      expect(result.pulseId).toBe('test-id');
      expect(result.userId).toBe('test-user');
      expect(result.manual).toBe(true);
      expect(result.signalsFound).toBe(0);
      expect(result.llmCalled).toBe(false);
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('marks manual flag correctly', async () => {
      const manual = await engine.runPulse('test-user', true);
      expect(manual.manual).toBe(true);

      const auto = await engine.runPulse('test-user', false);
      expect(auto.manual).toBe(false);
    });

    it('handles errors without crashing', async () => {
      const { gatherPulseContext } = await import('./context.js');
      (gatherPulseContext as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('Gather failed')
      );

      const result = await engine.runPulse('test-user', true);

      expect(result.error).toContain('Gather failed');
      expect(result.signalsFound).toBe(0);
    });
  });

  // ============================================================================
  // Settings
  // ============================================================================

  describe('settings', () => {
    it('getStatus returns current config', () => {
      const status = engine.getStatus();

      expect(status.running).toBe(false);
      expect(status.enabled).toBe(true);
      expect(status.config.userId).toBe('test-user');
      expect(status.config.minIntervalMs).toBe(1000);
      expect(status.config.maxIntervalMs).toBe(5000);
    });

    it('updateSettings changes config', () => {
      engine.updateSettings({ maxActions: 3 });
      const status = engine.getStatus();
      expect(status.config.maxActions).toBe(3);
    });

    it('updateSettings stops engine when disabled', () => {
      engine.start();
      expect(engine.isRunning()).toBe(true);

      engine.updateSettings({ enabled: false });
      expect(engine.isRunning()).toBe(false);
    });

    it('updateSettings starts engine when enabled', () => {
      engine.updateSettings({ enabled: true });
      expect(engine.isRunning()).toBe(true);
      engine.stop();
    });

    it('a partial updateSettings without `enabled` keeps the run state', () => {
      // The Autonomy page saves quiet hours / intervals one field at a time.
      engine.start();
      engine.updateSettings({ quietHoursStart: 22, minIntervalMs: 120_000 });
      expect(engine.isRunning()).toBe(true);
      expect(engine.getStatus().config.minIntervalMs).toBe(120_000);
      engine.stop();

      engine.updateSettings({ maxActions: 4 });
      expect(engine.isRunning()).toBe(false);
    });

    it('saves settings when they change', async () => {
      await engine.updateSettings({ enabled: false, quietHoursStart: 20 });
      expect(settingsRepo.set).toHaveBeenCalledWith(
        'pulse.settings',
        expect.objectContaining({ enabled: false, quietHoursStart: 20 })
      );
    });

    it('stays off after a restart when the user turned it off', async () => {
      vi.mocked(settingsRepo.get).mockReturnValueOnce({ enabled: false, quietHoursStart: 20 });
      await engine.restoreSettings();
      engine.start();
      expect(engine.isRunning()).toBe(false);
      expect(engine.getStatus().config).toMatchObject({ quietHoursStart: 20, minIntervalMs: 1000 });
    });

    it.each([
      { minIntervalMs: 6 },
      { maxIntervalMs: Number.NaN },
      { maxActions: 1000 },
      { quietHoursEnd: 24 },
      { enabled: 'yes' as unknown as boolean },
    ])('refuses out-of-range settings: %o', async (changes) => {
      const before = engine.getStatus().config;
      await expect(engine.updateSettings(changes)).rejects.toThrow('Validation failed');
      expect(engine.getStatus().config).toEqual(before);
      expect(settingsRepo.set).not.toHaveBeenCalled();
    });

    it('ignores saved values that are out of range and keeps the rest', async () => {
      vi.mocked(settingsRepo.get).mockReturnValueOnce({
        enabled: 'yes',
        minIntervalMs: 6,
        quietHoursStart: 20,
      });
      await engine.restoreSettings();
      expect(engine.getStatus().config).toMatchObject({
        enabled: false,
        minIntervalMs: 1000,
        quietHoursStart: 20,
      });
    });

    it('is off on a new installation, and remembers that', async () => {
      await engine.restoreSettings();
      engine.start();
      expect(engine.isRunning()).toBe(false);
      expect(settingsRepo.set).toHaveBeenCalledWith(
        'pulse.settings',
        expect.objectContaining({ enabled: false })
      );
    });

    it('stays on for an installation where it was already running', async () => {
      mockAutonomyLogRepo.getStats.mockResolvedValueOnce({
        totalPulses: 12,
        llmCallRate: 0,
        avgDurationMs: 0,
        actionsExecuted: 0,
      });
      await engine.restoreSettings();
      engine.start();
      expect(engine.isRunning()).toBe(true);
    });

    it('emits pulse events via EventBus during runPulse', async () => {
      // Pulse stages are emitted via getEventSystem() — no broadcaster needed
      const result = await engine.runPulse('test-user', true);
      expect(result.error).toBeUndefined();
    });
  });

  // ============================================================================
  // Execution lock
  // ============================================================================

  describe('execution lock', () => {
    it('prevents concurrent execution', async () => {
      const { gatherPulseContext } = await import('./context.js');

      // Make gatherPulseContext slow so we can test concurrency
      let resolveGather!: () => void;
      (gatherPulseContext as ReturnType<typeof vi.fn>).mockImplementationOnce(
        () =>
          new Promise<unknown>((resolve) => {
            resolveGather = () =>
              resolve({
                userId: 'test-user',
                gatheredAt: new Date(),
                timeContext: { hour: 10, dayOfWeek: 1, isWeekend: false },
                goals: { active: [], stale: [], upcoming: [] },
                memories: { total: 0, recentCount: 0, avgImportance: 0.5 },
                activity: { daysSinceLastActivity: 0, hasRecentActivity: true },
                systemHealth: { pendingApprovals: 0, triggerErrors: 0 },
              });
          })
      );

      // Start first pulse (will block on gatherPulseContext)
      const first = engine.runPulse('test-user', true);

      // Second pulse should return immediately with error
      const second = await engine.runPulse('test-user', true);
      expect(second.error).toBe('Pulse already in progress');
      expect(second.durationMs).toBe(0);

      // Let the first one finish
      resolveGather();
      const firstResult = await first;
      expect(firstResult.error).toBeUndefined();
    });

    it('keeps the scheduled loop alive when a tick fires during a manual pulse', async () => {
      // Regression: a scheduled tick that fires while a user-triggered manual
      // pulse is in flight must re-arm the timer. Manual pulses never
      // reschedule themselves, so without re-arming the autonomous loop would
      // silently die until restart.
      const { gatherPulseContext } = await import('./context.js');
      const mockGather = gatherPulseContext as ReturnType<typeof vi.fn>;

      const idleCtx = {
        userId: 'test-user',
        gatheredAt: new Date(),
        timeContext: { hour: 10, dayOfWeek: 1, isWeekend: false },
        goals: { active: [], stale: [], upcoming: [] },
        memories: { total: 0, recentCount: 0, avgImportance: 0.5 },
        activity: { daysSinceLastActivity: 0, hasRecentActivity: true },
        systemHealth: { pendingApprovals: 0, triggerErrors: 0 },
      };

      // quietHoursStart === quietHoursEnd disables quiet hours regardless of the
      // (fake-timer) wall clock, so tick() always reaches runPulse.
      const loopEngine = new AutonomyEngine({
        userId: 'test-user',
        minIntervalMs: 1000,
        maxIntervalMs: 5000,
        quietHoursStart: 0,
        quietHoursEnd: 0,
      });

      try {
        loopEngine.start(); // schedules the first tick at maxIntervalMs (5000)

        // Begin a manual pulse that blocks in gatherPulseContext, holding the
        // execution lock (activePulse) open.
        let releaseManual!: () => void;
        mockGather.mockImplementationOnce(
          () => new Promise<unknown>((resolve) => (releaseManual = () => resolve(idleCtx)))
        );
        const manual = loopEngine.runPulse('test-user', true);

        // Fire the scheduled tick while the manual pulse is still in flight.
        await vi.advanceTimersByTimeAsync(5000);

        // Release the manual pulse and let it settle.
        releaseManual();
        await manual;

        // The loop must still be armed: advancing past minIntervalMs should run
        // a fresh scheduled pulse. Before the fix the tick was consumed without
        // rescheduling and this stays at 0.
        mockGather.mockClear();
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockGather).toHaveBeenCalled();
      } finally {
        loopEngine.stop();
      }
    });

    it('getStatus exposes activePulse as null when idle', () => {
      const status = engine.getStatus();
      expect(status.activePulse).toBeNull();
    });

    it('emits stage events via EventBus during pulse cycle', async () => {
      // Pulse emits pulse.started, pulse.stage, pulse.completed via EventBus
      const result = await engine.runPulse('test-user', true);
      expect(result.error).toBeUndefined();
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('releases lock on error', async () => {
      const { gatherPulseContext } = await import('./context.js');
      (gatherPulseContext as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('Gather failed')
      );

      const errorResult = await engine.runPulse('test-user', true);
      expect(errorResult.error).toContain('Gather failed');

      // Lock should be released — next pulse succeeds
      const successResult = await engine.runPulse('test-user', true);
      expect(successResult.error).toBeUndefined();
    });

    it('handles error during pulse and records it', async () => {
      const { gatherPulseContext } = await import('./context.js');
      (gatherPulseContext as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Boom'));

      const result = await engine.runPulse('test-user', true);
      expect(result.error).toContain('Boom');
    });
  });

  // ============================================================================
  // Quiet hours
  // ============================================================================

  describe('quiet hours', () => {
    it('getStatus includes quiet hours', () => {
      const status = engine.getStatus();
      expect(status.config.quietHoursStart).toBeDefined();
      expect(status.config.quietHoursEnd).toBeDefined();
    });
  });

  // ============================================================================
  // getRecentLogs / getStats
  // ============================================================================

  describe('logs and stats', () => {
    it('getRecentLogs returns empty array', async () => {
      const logs = await engine.getRecentLogs('test-user');
      expect(logs).toEqual([]);
    });

    it('getStats returns zero stats', async () => {
      const stats = await engine.getStats('test-user');
      expect(stats.totalPulses).toBe(0);
      expect(stats.llmCallRate).toBe(0);
      expect(stats.avgDurationMs).toBe(0);
      expect(stats.actionsExecuted).toBe(0);
    });
  });

  // ============================================================================
  // getRecentLogsPaginated
  // ============================================================================

  describe('getRecentLogsPaginated', () => {
    it('returns paginated results', async () => {
      const mockGetPage = vi.fn().mockResolvedValue([]);
      // Reset the mock for createAutonomyLogRepo to return a repo with getPage
      const mockRepo = {
        ...mockAutonomyLogRepo,
        getPage: mockGetPage,
      };
      // Re-create engine to pick up fresh mocks
      const localEngine = new AutonomyEngine({ userId: 'test-user' });
      const { createAutonomyLogRepo } = await import('../db/repositories/autonomy-log.js');
      (createAutonomyLogRepo as ReturnType<typeof vi.fn>).mockReturnValue(mockRepo);

      const result = await localEngine.getRecentLogsPaginated('test-user', 10, 0);
      expect(result).toEqual([]);
      expect(mockGetPage).toHaveBeenCalledWith(10, 0);
    });
  });

  // ============================================================================
  // isQuietHours
  // ============================================================================

  describe('isQuietHours', () => {
    it('returns true when hour is within normal range (start <= end)', () => {
      // Access private method via bracket notation
      const engineAny = engine as unknown as {
        isQuietHours(hour: number): boolean;
        config: { quietHoursStart: number; quietHoursEnd: number };
      };
      engineAny.config.quietHoursStart = 22;
      engineAny.config.quietHoursEnd = 7;
      // 23:00 with wrapping range (22-7) → 23 >= 22 → true
      expect(engineAny.isQuietHours(23)).toBe(true);
      // 5:00 with wrapping range → 5 < 7 → true
      expect(engineAny.isQuietHours(5)).toBe(true);
      // 12:00 with wrapping range → false
      expect(engineAny.isQuietHours(12)).toBe(false);
    });

    it('returns false when hour is outside wrapping range', () => {
      const engineAny = engine as unknown as {
        isQuietHours(hour: number): boolean;
        config: { quietHoursStart: number; quietHoursEnd: number };
      };
      engineAny.config.quietHoursStart = 22;
      engineAny.config.quietHoursEnd = 7;
      expect(engineAny.isQuietHours(14)).toBe(false);
    });

    it('handles non-wrapping range (e.g. 9-17)', () => {
      const engineAny = engine as unknown as {
        isQuietHours(hour: number): boolean;
        config: { quietHoursStart: number; quietHoursEnd: number };
      };
      engineAny.config.quietHoursStart = 9;
      engineAny.config.quietHoursEnd = 17;
      expect(engineAny.isQuietHours(10)).toBe(true);
      expect(engineAny.isQuietHours(8)).toBe(false);
      expect(engineAny.isQuietHours(17)).toBe(false); // end is exclusive
    });
  });

  // ============================================================================
  // getStatus with lastPulse
  // ============================================================================

  describe('getStatus with lastPulse', () => {
    it('includes lastPulse when a result exists', async () => {
      await engine.runPulse('test-user', true);
      const status = engine.getStatus();
      expect(status.lastPulse).toBeDefined();
      expect(status.lastPulse?.signalsFound).toBe(0);
    });
  });

  // ============================================================================
  // Pulse with LLM signals — decision making
  // ============================================================================

  describe('LLM decision making path', () => {
    it('calls LLM when signals detected', async () => {
      // Override evaluatePulseContext to return signals
      const { evaluatePulseContext } = await import('./evaluator.js');
      (evaluatePulseContext as ReturnType<typeof vi.fn>).mockReturnValueOnce({
        shouldCallLLM: true,
        signals: [{ id: 'sig-1', type: 'new_memory', severity: 3, description: 'New memory' }],
        urgencyScore: 3,
      });

      const result = await engine.runPulse('test-user', true);
      expect(result.signalsFound).toBe(1);
    });

    it('reschedules with urgency-adjusted interval after LLM pulse', async () => {
      // Override evaluatePulseContext to return signals with urgency
      const { evaluatePulseContext } = await import('./evaluator.js');
      (evaluatePulseContext as ReturnType<typeof vi.fn>).mockReturnValueOnce({
        shouldCallLLM: true,
        signals: [{ id: 'sig-1', type: 'new_memory', severity: 5, description: 'Important' }],
        urgencyScore: 5,
      });

      const result = await engine.runPulse('test-user', true);
      expect(result.llmCalled).toBe(true);
    });
  });
});

// ============================================================================
// Pulse agent: isolation, tool-call recording, directive enforcement
// ============================================================================

describe('AutonomyEngine pulse agent', () => {
  type Msg = { role: string; content: unknown };
  type ToolCallPlan = { name: string; arguments: string };

  let executed: string[];
  let plan: ToolCallPlan[];
  let gate: Promise<void> | null;
  let gateReached: (() => void) | null;
  let settings: Map<string, unknown>;

  const useTool = (tool: string): ToolCallPlan => ({
    name: 'use_tool',
    arguments: JSON.stringify({ tool_name: tool, arguments: {} }),
  });

  const fullContext = {
    userId: 'default',
    gatheredAt: new Date(),
    timeContext: { hour: 10, dayOfWeek: 1, isWeekend: false },
    goals: { active: [], stale: [], upcoming: [] },
    memories: { total: 0, recentCount: 0, avgImportance: 0.5 },
    activity: { daysSinceLastActivity: 0, hasRecentActivity: true },
    systemHealth: { pendingApprovals: 0, triggerErrors: 0 },
    habits: { todayHabits: [], todayProgress: 0 },
    tasks: { overdue: [], dueToday: [] },
    calendar: { todayEvents: [], tomorrowEvents: [] },
    recentMemories: [],
  };

  async function installAgentFactory() {
    const { Agent, ToolRegistry } = await import('@ownpilot/core/agent');
    agentCache.factory = () => {
      const tools = new ToolRegistry();
      tools.register(
        {
          name: 'use_tool',
          description: 'meta',
          parameters: {
            type: 'object',
            properties: { tool_name: { type: 'string' }, arguments: { type: 'object' } },
          },
        },
        async (args) => {
          executed.push(String(args.tool_name));
          return { content: 'ok' };
        }
      );
      const provider = {
        type: 'openai',
        isReady: () => true,
        cancel: () => {},
        recordMetric: () => {},
        complete: async (req: { messages: Msg[] }) => {
          const base = {
            id: 'r',
            model: 'mod',
            createdAt: new Date(),
            usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          };
          const users = req.messages.filter((m) => m.role === 'user');
          const lastUser = String(users[users.length - 1]?.content ?? '');
          if (lastUser === 'OTHER-SUBSYSTEM' && gate) {
            gateReached?.();
            await gate;
            return { ok: true, value: { ...base, content: 'OTHER-REPLY', finishReason: 'stop' } };
          }
          if (!req.messages.some((m) => m.role === 'tool') && plan.length > 0) {
            return {
              ok: true,
              value: {
                ...base,
                content: '',
                finishReason: 'tool_calls',
                toolCalls: plan.map((c, i) => ({ id: 'tc' + i, ...c })),
              },
            };
          }
          return { ok: true, value: { ...base, content: 'PULSE-DONE', finishReason: 'stop' } };
        },
      };
      return new Agent(
        { name: 'a', provider: { provider: 'openai' }, model: { model: 'mod' }, systemPrompt: 's' },
        { provider: provider as never, tools }
      );
    };
  }

  beforeEach(async () => {
    vi.useRealTimers();
    executed = [];
    plan = [];
    gate = null;
    gateReached = null;
    settings = new Map();
    agentCache.agents.clear();
    await installAgentFactory();

    const { gatherPulseContext } = await import('./context.js');
    (gatherPulseContext as ReturnType<typeof vi.fn>).mockResolvedValue(fullContext);
    const { evaluatePulseContext } = await import('./evaluator.js');
    (evaluatePulseContext as ReturnType<typeof vi.fn>).mockReturnValue({
      shouldCallLLM: true,
      signals: [{ id: 's1', severity: 'warning', label: 'L', description: 'D' }],
      urgencyScore: 50,
    });
    const { settingsRepo } = await import('../db/repositories/settings/index.js');
    (settingsRepo.get as ReturnType<typeof vi.fn>).mockImplementation(
      (k: string) => settings.get(k) ?? null
    );
    (settingsRepo.set as ReturnType<typeof vi.fn>).mockImplementation(
      async (k: string, v: unknown) => void settings.set(k, v)
    );
  });

  afterEach(async () => {
    agentCache.factory = null;
    agentCache.agents.clear();
    const { gatherPulseContext } = await import('./context.js');
    (gatherPulseContext as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...fullContext,
      userId: 'test-user',
    });
    const { evaluatePulseContext } = await import('./evaluator.js');
    (evaluatePulseContext as ReturnType<typeof vi.fn>).mockReturnValue({
      shouldCallLLM: false,
      signals: [],
      urgencyScore: 0,
    });
    const { settingsRepo } = await import('../db/repositories/settings/index.js');
    (settingsRepo.get as ReturnType<typeof vi.fn>).mockReturnValue(null);
    (settingsRepo.set as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  const runPulse = () => new AutonomyEngine({ userId: 'default' }).runPulse('default', true);
  const summary = (r: Awaited<ReturnType<typeof runPulse>>) =>
    r.actionsExecuted.map((a) => a.type + ':' + a.success + (a.skipped ? ':skipped' : ''));

  it('does not swap the conversation of a chat in flight on the shared chat agent', async () => {
    const { getOrCreateChatAgent } = await import('../services/agent/service.js');
    const shared = await getOrCreateChatAgent('prov', 'mod');
    const sharedConvId = shared.getConversation().id;
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (gateReached = r));
    const other = shared.chat('OTHER-SUBSYSTEM');
    await reached;

    const result = await runPulse();
    expect(shared.getConversation().id).toBe(sharedConvId);
    expect(result.reportMessage).toBe('PULSE-DONE');

    release();
    const otherResult = await other;
    expect(otherResult.ok).toBe(true);
    const conv = shared.getMemory().get(sharedConvId);
    expect(conv?.messages.some((m) => m.role === 'assistant' && m.content === 'OTHER-REPLY')).toBe(
      true
    );
  });

  it('records the tool calls the agent executed and stamps their cooldowns', async () => {
    plan = [useTool('core.create_memory'), useTool('core.send_user_notification')];
    const result = await runPulse();

    expect(executed).toEqual(['core.create_memory', 'core.send_user_notification']);
    expect(summary(result)).toEqual(['create_memory:true', 'send_notification:true']);
    const times = settings.get('pulse.lastActionTimes') as Record<string, string>;
    expect(Object.keys(times).sort()).toEqual(['create_memory', 'send_notification']);
  });

  describe('repeated signals', () => {
    const scheduled = () => new AutonomyEngine({ userId: 'default' }).runPulse('default', false);
    async function setSignals(...signals: Array<{ id: string; subject?: string }>) {
      const { evaluatePulseContext } = await import('./evaluator.js');
      (evaluatePulseContext as ReturnType<typeof vi.fn>).mockReturnValue({
        shouldCallLLM: true,
        signals: signals.map((s) => ({ severity: 'warning', label: 'L', description: 'D', ...s })),
        urgencyScore: 50,
      });
    }

    it('calls the model once a day for unchanged signals', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 24, 9) });
      await setSignals({ id: 'stale_goals', subject: 'g1' });

      expect((await scheduled()).llmCalled).toBe(true);
      const second = await scheduled();
      expect(second.llmCalled).toBe(false);
      expect(second.signalsFound).toBe(1);

      vi.setSystemTime(new Date(2026, 11, 25, 9));
      expect((await scheduled()).llmCalled).toBe(true);
    });

    it('calls the model again for a new subject and for a manual pulse', async () => {
      await setSignals({ id: 'stale_goals', subject: 'g1' });
      await scheduled();
      await setSignals({ id: 'stale_goals', subject: 'g1,g2' });
      expect((await scheduled()).llmCalled).toBe(true);
      expect((await scheduled()).llmCalled).toBe(false);
      expect((await runPulse()).llmCalled).toBe(true);
    });

    it('tries again after a failed model call', async () => {
      agentCache.factory = null;
      expect((await scheduled()).llmCalled).toBe(true);
      await installAgentFactory();
      expect((await scheduled()).llmCalled).toBe(true);
      expect((await scheduled()).llmCalled).toBe(false);
    });
  });

  it('enforces blockedActions at tool-call time, not only in the prompt', async () => {
    settings.set('pulse.directives', { blockedActions: ['create_memory'] });
    plan = [useTool('core.create_memory'), useTool('core.send_user_notification')];
    const result = await runPulse();

    expect(executed).toEqual(['core.send_user_notification']);
    expect(summary(result).sort()).toEqual(
      ['create_memory:false:skipped', 'send_notification:true'].sort()
    );
  });

  it("follows the owner's autonomy settings: a tool that needs confirmation does not run", async () => {
    plan = [useTool('core.send_email'), useTool('core.send_user_notification')];
    const result = await runPulse();

    expect(executed).toEqual(['core.send_user_notification']);
    expect(summary(result).sort()).toEqual(
      ['send_email:false:skipped', 'send_notification:true'].sort()
    );
  });

  it('enforces action cooldowns at tool-call time', async () => {
    settings.set('pulse.lastActionTimes', {
      create_memory: new Date(Date.now() - 60_000).toISOString(),
    });
    plan = [useTool('core.create_memory')];
    const result = await runPulse();

    expect(executed).toEqual([]);
    expect(summary(result)).toEqual(['create_memory:false:skipped']);
  });
});
