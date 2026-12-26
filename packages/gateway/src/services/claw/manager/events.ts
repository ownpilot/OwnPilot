/**
 * Claw Manager — Event helpers
 *
 * Standalone event emission for the ClawManager so the class body doesn't
 * need these mixed in. Errors are swallowed because the
 * event system may not be initialized during tests.
 */

import { getEventSystem } from '@ownpilot/core/events';
import type { ClawSession, ClawTask } from '@ownpilot/core/services/claw';
import type { ManagedClaw } from '../manager-types.js';

export function emitManagerEvent(type: string, data: Record<string, unknown>): void {
  try {
    const eventSystem = getEventSystem();
    eventSystem.emit(type as never, 'claw-manager', data as never);
  } catch {
    // Event system may not be initialized in tests
  }
}

export function broadcastClawUpdate(clawId: string, session: ClawSession): void {
  emitManagerEvent('claw.update', {
    clawId,
    state: session.state,
    cyclesCompleted: session.cyclesCompleted,
    totalToolCalls: session.totalToolCalls,
    totalCostUsd: session.totalCostUsd,
    lastCycleAt: session.lastCycleAt,
  });
}

/** The plan has changed. The event has the whole plan, so nobody has to fetch it. */
export function emitPlanUpdated(
  clawId: string,
  { session: { tasks } }: ManagedClaw,
  source: 'replace' | 'task',
  taskId?: string
): void {
  const count = (status: ClawTask['status']) => tasks.filter((t) => t.status === status).length;
  emitManagerEvent('claw.plan.updated', {
    clawId,
    source,
    ...(taskId ? { taskId } : {}),
    tasks,
    counts: {
      total: tasks.length,
      pending: count('pending'),
      in_progress: count('in_progress'),
      completed: count('completed'),
      blocked: count('blocked'),
    },
  });
}
