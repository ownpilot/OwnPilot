/**
 * Soul heartbeat trigger sync
 *
 * Deploy (souls + crews) stores one `run_heartbeat` schedule trigger per soul,
 * keyed by a top-level `action.agentId`. These helpers keep that trigger in
 * line with the soul's own heartbeat settings when they change afterwards
 * (interval edit, pause/resume), so the soul never says one thing while the
 * scheduler does another.
 */

import { validateCronExpression } from '@ownpilot/core/scheduler';
import { createTriggersRepository, type ScheduleConfig } from '../../db/repositories/triggers.js';

const CRON_REGEX =
  /^[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+$/;

/** Same acceptance rule as POST /souls/deploy: 5-field cron that has a next fire. */
export function isValidHeartbeatCron(interval: string): boolean {
  return CRON_REGEX.test(interval) && validateCronExpression(interval).valid;
}

/**
 * Update the agent's existing run_heartbeat schedule triggers in place (trigger
 * history is keyed by trigger id, so they are never recreated): enabled follows
 * `heartbeat.enabled`, `config.cron` follows a valid `heartbeat.interval`.
 * Triggers already in sync are not written. Never creates a trigger.
 * Returns the number of triggers changed.
 */
export async function syncHeartbeatTriggers(
  agentId: string,
  heartbeat: { enabled: boolean; interval?: string }
): Promise<number> {
  const repo = createTriggersRepository();
  // 'run_heartbeat' is not in TriggerAction's type union (deploy stores it via a
  // cast), so read the stored action loosely.
  const triggers = (await repo.list({ type: 'schedule' })).filter((t) => {
    const action = t.action as { type: string; agentId?: unknown };
    return action.type === 'run_heartbeat' && action.agentId === agentId;
  });

  const interval = heartbeat.interval?.trim();
  let changed = 0;
  for (const trigger of triggers) {
    if (!heartbeat.enabled) {
      if (!trigger.enabled) continue;
      await repo.update(trigger.id, { enabled: false });
      changed++;
      continue;
    }
    const config = trigger.config as ScheduleConfig;
    // An invalid stored interval (pre-validation data) keeps the trigger's own
    // cron rather than breaking a working schedule.
    const cron = interval && isValidHeartbeatCron(interval) ? interval : config.cron;
    if (trigger.enabled && config.cron === cron) continue;
    await repo.update(trigger.id, { enabled: true, config: { ...config, cron } });
    changed++;
  }
  return changed;
}
