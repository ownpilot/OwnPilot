/** Work that an identity does at set times: a claw that runs once, and the trigger that starts it. */

import type { AgentSoul } from '@ownpilot/core/agent';
import { getClawService, type ClawConfig } from '@ownpilot/core/services/claw';
import { createTriggersRepository } from '../../db/repositories/triggers.js';
import { resolveToolAlias } from '../../tools/registry/aliases.js';

export interface ScheduledWork {
  soul: Pick<AgentSoul, 'id' | 'identity'>;
  name: string;
  mission: string;
  /** The only tools that it may use. An empty list allows all that the identity may use. */
  tools: string[];
  cron?: string;
  /** False keeps the schedule, but paused. */
  enabled: boolean;
  dailyBudgetUsd?: number;
  monthlyBudgetUsd?: number;
  timeoutMs?: number;
}

/** Profiles name a few tools as models do, such as `create_note` for `add_note`. */
const realName = (tool: string): string => resolveToolAlias(tool) ?? tool;

export async function createScheduledClaw(
  userId: string,
  work: ScheduledWork
): Promise<ClawConfig> {
  const { soul, name, mission, tools, cron, enabled, timeoutMs, ...budgets } = work;
  const claw = await getClawService().createClaw({
    userId,
    name,
    mission,
    mode: 'single-shot',
    soulId: soul.id,
    allowedTools: [...new Set(tools.map(realName))],
    limits: { ...budgets, ...(timeoutMs && { cycleTimeoutMs: timeoutMs }) },
  });
  if (cron) {
    await createTriggersRepository(userId).create({
      name: `${name}: ${cron}`.slice(0, 200),
      type: 'schedule',
      config: { cron },
      action: { type: 'tool', payload: { tool: 'start_claw', claw_id: claw.id } },
      enabled,
    });
  }
  return claw;
}
