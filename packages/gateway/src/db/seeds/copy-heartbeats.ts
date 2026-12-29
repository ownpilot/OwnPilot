/**
 * Up to 0.10 an identity had a scheduler of its own, with a list of tasks: its heartbeat. Each
 * stored task is copied once into a claw that has this identity, with a schedule trigger that
 * starts it. Where a claw cannot do the same, that schedule is paused or left out, and the log and a
 * message say why.
 * The stored tasks stay as they are.
 */

import type { AgentSoul } from '@ownpilot/core/agent';
import { getErrorMessage, type ScheduleConfig } from '@ownpilot/core/services';
import { silentCatch } from '@ownpilot/core/utils';
import { MS_PER_DAY } from '../../config/defaults.js';
import { createScheduledClaw } from '../../services/claw/scheduled.js';
import { getLog } from '../../services/log.js';
import { notifyOwner } from '../../services/notification-router.js';
import { soulForbids } from '../../services/permission/soul-policy.js';
import { nextFire } from '../../triggers/schedule.js';
import { getAdapter } from '../adapters/index.js';
import { parseJsonField } from '../repositories/base.js';
import { settingsRepo } from '../repositories/settings/index.js';

const log = getLog('CopyHeartbeats');

/** Ids of the identities that need no further look. */
const SETTING = 'heartbeats.copied';
const MAX_MISSION = 9_000;
const MAX_BUDGET_USD = 10_000;

/** With these the identities of a team worked together. */
const TEAM_TOOLS =
  /(^|\.)(send_agent_message|read_agent_inbox|reply_to_agent|get_crew_members|delegate_task|broadcast_to_crew|claim_task|submit_result|request_review|share_knowledge|get_crew_memory|coordinate)$/;

export interface HeartbeatTask {
  name: string;
  description?: string;
  prompt?: string;
  schedule: string;
  dailyAt?: string;
  weeklyOn?: number;
  condition?: string;
  tools?: string[];
  outputTo?: { type: string };
}

interface QuietHours {
  start: string;
  end: string;
  timezone?: string;
}

interface Heartbeat {
  enabled?: boolean;
  interval?: string;
  checklist?: HeartbeatTask[];
  quietHours?: QuietHours;
  maxDurationMs?: number;
}

type Autonomy = Partial<AgentSoul['autonomy']> & {
  maxCostPerDay?: number;
  maxCostPerMonth?: number;
  clawMode?: { enabled?: boolean };
};

interface SoulRow {
  id: string;
  agent_id: string;
  identity: unknown;
  autonomy: unknown;
  heartbeat: unknown;
}

interface TriggerRow {
  id: string;
  config: unknown;
  enabled: boolean;
}

/** When a cron expression runs in the days from the next midnight. */
function firesOf(cron: string, days: number): Date[] {
  const start = new Date();
  start.setHours(24, 0, 0, 0);
  const fires: Date[] = [];
  let at: Date | null = new Date(start.getTime() - 1);
  while ((at = nextFire({ cron }, at)) && at.getTime() < start.getTime() + days * MS_PER_DAY) {
    fires.push(at);
  }
  return fires;
}

function isQuiet(at: Date, { start, end, timezone }: QuietHours): boolean {
  const clock = at.toLocaleTimeString('en-GB', {
    timeZone: timezone || undefined,
    hour: '2-digit',
    minute: '2-digit',
  });
  const [from, to] = [start.padStart(5, '0'), end.padStart(5, '0')];
  return from > to ? clock >= from || clock < to : clock >= from && clock < to;
}

/** The cron expression without the hours that are quiet. The offset of today decides. */
function withoutQuietHours(cron: string, quiet: QuietHours): string | undefined {
  const [minute, hour, ...rest] = cron.trim().split(/\s+/);
  const hours = { quiet: new Set<number>(), other: new Set<number>() };
  for (const fire of firesOf(`${minute} ${hour} * * *`, 1)) {
    hours[isQuiet(fire, quiet) ? 'quiet' : 'other'].add(fire.getHours());
  }
  if (hours.quiet.size === 0) return cron;
  const mixed = [...hours.quiet].some((at) => hours.other.has(at));
  if (mixed || hours.other.size === 0) return undefined;
  return [minute, [...hours.other].sort((a, b) => a - b).join(','), ...rest].join(' ');
}

/** When a task ran. Throws with what has no counterpart. */
export function cronOfTask(task: HeartbeatTask, interval: string, quiet?: QuietHours): string {
  let cron = interval;
  if (task.schedule === 'daily') {
    const [hour, minute] = (task.dailyAt ?? '').split(':').map(Number);
    if (hour === undefined || minute === undefined || Number.isNaN(hour + minute)) {
      throw new Error('it is daily, but has no time');
    }
    cron = [minute, hour, ...interval.trim().split(/\s+/).slice(2)].join(' ');
  } else if (task.schedule === 'weekly') {
    // It ran the first time that its identity woke up on that day, outside the quiet hours.
    const first = firesOf(interval, 8).find(
      (at) => at.getDay() === task.weeklyOn && !(quiet && isQuiet(at, quiet))
    );
    if (!first) throw new Error('its identity does not wake up on its day of the week');
    cron = `${first.getMinutes()} ${first.getHours()} * * ${task.weeklyOn}`;
  } else if (task.schedule !== 'every') {
    throw new Error(`it waits for a condition (${task.condition ?? 'none'})`);
  }
  if (!nextFire({ cron })) throw new Error('its schedule is invalid');
  const awake = quiet ? withoutQuietHours(cron, quiet) : cron;
  if (!awake) throw new Error('its schedule cannot leave out the quiet hours');
  return awake;
}

/** What the claw has to do with its result, and the tool for it. */
function delivery(output: HeartbeatTask['outputTo']): { text: string; tool: string } | undefined {
  switch (output?.type) {
    case 'channel':
      return { text: 'Send the result to me with claw_send_output.', tool: 'claw_send_output' };
    case 'memory':
    case 'note':
      return { text: 'Store the result with create_memory.', tool: 'create_memory' };
    case 'inbox':
    case 'broadcast':
      throw new Error('its result went to other agents');
    default:
      return undefined;
  }
}

/** Gives what has no counterpart, one line for each task. */
async function copyTasks(userId: string, row: SoulRow, triggers: TriggerRow[]) {
  const heartbeat = parseJsonField<Heartbeat>(row.heartbeat, {});
  const autonomy = parseJsonField<Autonomy>(row.autonomy, {});
  const identity = parseJsonField<AgentSoul['identity']>(row.identity, {} as never);
  const tasks = heartbeat.checklist ?? [];
  // The trigger decided when it ran; without one it never did.
  const trigger = triggers.find(({ enabled }) => enabled) ?? triggers[0];
  const interval =
    (trigger && parseJsonField<ScheduleConfig>(trigger.config, {} as ScheduleConfig).cron) ||
    heartbeat.interval ||
    '';
  const { maxCostPerDay, maxCostPerMonth, clawMode } = autonomy;
  const wasOn = Boolean(heartbeat.enabled && trigger?.enabled && maxCostPerDay !== 0);
  const share = (budget: number) =>
    Math.min(MAX_BUDGET_USD, Math.round((budget / tasks.length) * 10_000) / 10_000);

  const copied: string[] = [];
  const paused: string[] = [];
  for (const task of tasks) {
    const name = `${identity.name || 'Agent'}: ${task.name}`;
    const problems: string[] = [];
    const attempt = <T>(action: () => T): T | undefined => {
      try {
        return action();
      } catch (error) {
        problems.push((error as Error).message);
        return undefined;
      }
    };
    const cron = attempt(() => cronOfTask(task, interval, heartbeat.quietHours));
    const deliver = attempt(() => delivery(task.outputTo));
    const tools = clawMode?.enabled ? [] : [...(task.tools ?? [])];
    if (tools.some((tool) => TEAM_TOOLS.test(tool))) problems.push('it uses a tool for teams');
    if (deliver) {
      if (tools.length > 0) tools.push(deliver.tool);
      if (deliver.tool === 'create_memory' && (await soulForbids(autonomy, deliver.tool, {}))) {
        problems.push('its identity may not use create_memory, which now stores its result');
      }
    }
    const work = task.prompt || [task.name, task.description].filter(Boolean).join('\n\n');
    await createScheduledClaw(userId, {
      soul: { id: row.id, identity },
      name,
      mission: [work.slice(0, MAX_MISSION), deliver?.text].filter(Boolean).join('\n\n'),
      tools,
      // Without its time it gets no schedule: another one could run it more often than before.
      cron,
      enabled: wasOn && problems.length === 0,
      timeoutMs: Math.min(Math.max(heartbeat.maxDurationMs ?? 120_000, 1000), 3_600_000),
      ...(maxCostPerDay !== undefined && { dailyBudgetUsd: share(maxCostPerDay) }),
      // Here a zero meant that there is no limit.
      ...(maxCostPerMonth && { monthlyBudgetUsd: share(maxCostPerMonth) }),
    });
    copied.push(name);
    if (problems.length > 0) paused.push(`"${name}": ${problems.join(', ')}`);
  }
  return { copied, paused };
}

export async function copyHeartbeats(
  userId: string,
  channelsReady: Promise<unknown> = Promise.resolve()
): Promise<{ copied: string[]; paused: string[] }> {
  const db = await getAdapter();
  const seen = new Set((await settingsRepo.get<string[]>(SETTING)) ?? []);
  const souls = await db.query<SoulRow>(
    'SELECT id, agent_id, identity, autonomy, heartbeat FROM agent_souls ORDER BY created_at'
  );
  const copied: string[] = [];
  const paused: string[] = [];
  const failed: string[] = [];
  for (const soul of souls) {
    if (seen.has(soul.id)) continue;
    // All or nothing: a second try must not start the same work twice.
    const copy = db.transaction(async () => {
      const triggers = await db.query<TriggerRow>(
        `SELECT id, config, enabled FROM triggers
         WHERE action->>'type' = 'run_heartbeat' AND action->>'agentId' = $1`,
        [soul.agent_id]
      );
      const done = await copyTasks(userId, soul, triggers);
      await settingsRepo.set(SETTING, [...seen, soul.id]);
      return done;
    });
    try {
      const result = await copy;
      seen.add(soul.id);
      copied.push(...result.copied);
      paused.push(...result.paused);
    } catch (error) {
      failed.push(soul.agent_id);
      log.error(`The tasks of ${soul.agent_id} were not copied: ${getErrorMessage(error)}`);
    }
  }
  // Nothing runs these any more, also not those of an identity that is gone. Where the copy
  // failed they stay: the next start has to see which of them were on.
  await db.execute(
    `UPDATE triggers SET enabled = FALSE, next_fire = NULL
     WHERE action->>'type' = 'run_heartbeat' AND enabled
       AND NOT (COALESCE(action->>'agentId', '') = ANY($1::text[]))`,
    [failed]
  );
  if (copied.length > 0) {
    const text = [
      `The scheduled tasks of your profiles are claws now: ${copied.join(', ')}.`,
      ...(paused.length > 0
        ? [`Please check these, they do not run by themselves now: ${paused.join('; ')}.`]
        : []),
    ].join('\n');
    log.warn(text);
    // Not awaited: some channels take long to connect.
    void channelsReady
      .catch(silentCatch('copyHeartbeats.channels'))
      .then(() => notifyOwner(text, { source: 'claws' }));
  }
  return { copied, paused };
}
