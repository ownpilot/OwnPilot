/**
 * Tests for the Pulse Reporter
 *
 * Covers all branches of reportPulseResult:
 * - Broadcast notification via EventBus when reportMessage is set
 * - Broadcast notification when a successful non-skipped action exists
 * - No notification when there's no reportMessage and no successful actions
 * - data:changed events for memories, goals, notifications
 * - Skipped / failed actions are excluded from data:changed
 * - Error handling (EventBus throws)
 * - Legacy broadcaster parameter is ignored
 */

import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { PulseResult } from '@ownpilot/core/services';

// ============================================================================
// Mock log so we can assert on log.warn in the error branch
// ============================================================================

const mockLog = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};

vi.mock('../services/log.js', () => ({
  getLog: () => mockLog,
}));

// ============================================================================
// Mock EventSystem
// ============================================================================

const mockEventEmit = vi.fn();
const notifyDataChanged = vi.hoisted(() => vi.fn());

vi.mock('../ws/data-changed.js', () => ({ notifyDataChanged }));

vi.mock('@ownpilot/core/events', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getEventSystem: vi.fn(() => ({
      emit: mockEventEmit,
    })),
  };
});

// ============================================================================
// Helpers
// ============================================================================

function makeResult(overrides: Partial<PulseResult> = {}): PulseResult {
  return {
    pulseId: 'pulse-1',
    userId: 'user-1',
    timestamp: new Date(),
    signalsFound: 0,
    llmCalled: false,
    actionsExecuted: [],
    reportMessage: '',
    urgencyScore: 0,
    ...overrides,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('reportPulseResult', () => {
  let reportPulseResult: typeof import('./reporter.js').reportPulseResult;

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ reportPulseResult } = await import('./reporter.js'));
  });

  // --------------------------------------------------------------------------
  // Notification broadcasting via EventBus
  // --------------------------------------------------------------------------

  it('emits system notification via EventBus when reportMessage is set', async () => {
    const result = makeResult({
      pulseId: 'p-100',
      reportMessage: 'Daily summary ready.',
      signalsFound: 3,
      urgencyScore: 42,
      actionsExecuted: [],
    });

    await reportPulseResult(result);

    expect(mockEventEmit).toHaveBeenCalledWith('gateway.system.notification', 'pulse-reporter', {
      type: 'info',
      message: 'Daily summary ready.',
      action: 'pulse',
    });
  });

  it('emits notification with default message when reportMessage is empty but a successful action exists', async () => {
    const result = makeResult({
      pulseId: 'p-200',
      reportMessage: '',
      signalsFound: 1,
      urgencyScore: 10,
      actionsExecuted: [{ type: 'create_memory', success: true, output: {} }],
    });

    await reportPulseResult(result);

    expect(mockEventEmit).toHaveBeenCalledWith('gateway.system.notification', 'pulse-reporter', {
      type: 'info',
      message: 'Pulse cycle completed.',
      action: 'pulse',
    });
  });

  it('does not emit notification when reportMessage is empty and all actions are skipped', async () => {
    const result = makeResult({
      reportMessage: '',
      actionsExecuted: [{ type: 'create_memory', success: true, skipped: true, output: {} }],
    });

    await reportPulseResult(result);

    expect(mockEventEmit).not.toHaveBeenCalledWith(
      'gateway.system.notification',
      expect.anything(),
      expect.anything()
    );
  });

  it('does not emit notification when reportMessage is empty and all actions failed', async () => {
    const result = makeResult({
      reportMessage: '',
      actionsExecuted: [{ type: 'create_memory', success: false, output: {}, error: 'fail' }],
    });

    await reportPulseResult(result);

    expect(mockEventEmit).not.toHaveBeenCalledWith(
      'gateway.system.notification',
      expect.anything(),
      expect.anything()
    );
  });

  it('does not emit notification when reportMessage is empty and no actions exist', async () => {
    const result = makeResult({
      reportMessage: '',
      actionsExecuted: [],
    });

    await reportPulseResult(result);

    expect(mockEventEmit).not.toHaveBeenCalled();
    expect(notifyDataChanged).not.toHaveBeenCalled();
  });

  it.each([
    ['a new memory', ['create_memory'], ['memory']],
    ['a memory cleanup', ['run_memory_cleanup'], ['memory']],
    ['goal progress', ['update_goal_progress'], ['goal']],
    ['two memory actions', ['create_memory', 'run_memory_cleanup'], ['memory']],
    ['both kinds', ['create_memory', 'update_goal_progress'], ['memory', 'goal']],
    ['any other action', ['send_user_notification'], []],
  ])('after %s, UIs load again what changed', async (_what, types, entities) => {
    await reportPulseResult(
      makeResult({
        reportMessage: 'done',
        actionsExecuted: types.map((type) => ({ type, success: true, output: {} })),
      })
    );

    expect(notifyDataChanged.mock.calls).toEqual(entities.map((e) => [e, 'updated']));
  });

  it('reports no change for a skipped or failed action', async () => {
    await reportPulseResult(
      makeResult({
        reportMessage: 'done',
        actionsExecuted: [
          { type: 'create_memory', success: true, skipped: true, output: {} },
          { type: 'update_goal_progress', success: false, output: {}, error: 'boom' },
        ],
      })
    );

    expect(notifyDataChanged).not.toHaveBeenCalled();
  });

  // --------------------------------------------------------------------------
  // Error handling
  // --------------------------------------------------------------------------

  it('catches errors from EventBus and logs them via log.warn', async () => {
    mockEventEmit.mockImplementation(() => {
      throw new Error('EventBus closed');
    });

    const result = makeResult({
      reportMessage: 'test',
      actionsExecuted: [],
    });

    // Should NOT throw
    await reportPulseResult(result);

    expect(mockLog.warn).toHaveBeenCalledWith('EventBus emission failed', {
      error: 'Error: EventBus closed',
    });
  });

  it('catches non-Error thrown values and stringifies them', async () => {
    mockEventEmit.mockImplementation(() => {
      throw 'plain string error';
    });

    const result = makeResult({
      reportMessage: 'test',
      actionsExecuted: [],
    });

    await reportPulseResult(result);

    expect(mockLog.warn).toHaveBeenCalledWith('EventBus emission failed', {
      error: 'plain string error',
    });
  });
});
