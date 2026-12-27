/** When a schedule trigger runs: again and again by a cron expression, or once `at` a time. */

import { getNextRunTime, validateCronExpression } from '@ownpilot/core/scheduler';
import type { ScheduleConfig } from '@ownpilot/core/services';
import { fromWallClock, readWallClock, toWallClock } from '../utils/wall-clock.js';

/** Null when it does not run any more. */
export function nextFire(config: ScheduleConfig, now = new Date()): Date | null {
  if (config.at) {
    const clock = readWallClock(config.at);
    const time = clock ? fromWallClock(clock) : null;
    return time && time > now ? time : null;
  }
  try {
    return config.cron ? getNextRunTime(config.cron, now) : null;
  } catch {
    return null; // An expression that nobody can read
  }
}

/** What is wrong with a schedule that somebody gives, or undefined. */
export function scheduleProblem(config: Record<string, unknown>): string | undefined {
  const { at, cron } = config;
  if (at !== undefined) {
    if (cron !== undefined) return 'A schedule has either "cron" or "at", not both';
    const clock = typeof at === 'string' ? readWallClock(at) : undefined;
    if (!clock) return '"at" must be a date with a time, such as 2026-05-31T15:00';
    const now = new Date();
    if (fromWallClock(clock) <= now) {
      return `The time ${clock} is over. It is now ${toWallClock(now)}.`;
    }
    return undefined;
  }
  if (typeof cron !== 'string' || !cron) {
    return 'A schedule needs a cron expression ("cron"), or a time to run once ("at")';
  }
  const { valid, error } = validateCronExpression(cron);
  return valid ? undefined : (error ?? 'Invalid cron expression');
}
