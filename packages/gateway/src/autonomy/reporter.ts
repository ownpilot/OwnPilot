/**
 * Pulse Reporter
 *
 * Reports pulse completion via EventBus.
 * Proactive Telegram notifications are now handled by the
 * send_user_notification tool that the pulse agent calls directly.
 */

import { getEventSystem } from '@ownpilot/core/events';
import { getLog } from '../services/log.js';
import { notifyDataChanged } from '../ws/data-changed.js';
import type { PulseResult } from '@ownpilot/core/services';

const log = getLog('PulseReporter');

// ============================================================================
// Reporter
// ============================================================================

/**
 * Report pulse results via EventBus.
 */
export async function reportPulseResult(result: PulseResult): Promise<void> {
  try {
    const eventSystem = getEventSystem();

    const successActions = result.actionsExecuted.filter((a) => a.success && !a.skipped);
    const failedActions = result.actionsExecuted.filter((a) => !a.success && !a.skipped);
    const skippedActions = result.actionsExecuted.filter((a) => a.skipped);

    log.info(
      `[PulseReport] Pulse ${result.pulseId} — ${successActions.length} succeeded, ${failedActions.length} failed, ${skippedActions.length} skipped`,
      {
        durationMs: result.durationMs,
        signalsFound: result.signalsFound,
        urgencyScore: result.urgencyScore,
        error: result.error ?? undefined,
      }
    );

    // Broadcast completion notification
    if (result.reportMessage || successActions.length > 0) {
      eventSystem.emit('gateway.system.notification', 'pulse-reporter', {
        type: 'info' as const,
        message: result.reportMessage || 'Pulse cycle completed.',
        action: 'pulse',
      });
    }

    const changed = new Set<'memory' | 'goal'>();
    for (const action of successActions) {
      if (action.type === 'create_memory' || action.type === 'run_memory_cleanup') {
        changed.add('memory');
      }
      if (action.type === 'update_goal_progress') changed.add('goal');
    }
    for (const entity of changed) notifyDataChanged(entity, 'updated');
  } catch (error) {
    log.warn('EventBus emission failed', { error: String(error) });
  }
}
