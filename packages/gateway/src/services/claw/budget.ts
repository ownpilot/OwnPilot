/** The budgets of a claw for a day and for a month. */

import type { ClawConfig } from '@ownpilot/core/services/claw';
import { MS_PER_DAY } from '../../config/defaults.js';
import { getClawsRepository } from '../../db/repositories/claws.js';

export interface SpentPeriod {
  period: 'day' | 'month';
  budget: number;
  /** Until it is worth another look: the next day or month, but no longer than a day. */
  waitMs: number;
}

/** The period, by the clock of the gateway, whose budget is used up. */
export async function spentPeriod(
  { id, limits }: Pick<ClawConfig, 'id' | 'limits'>,
  now = new Date()
): Promise<SpentPeriod | null> {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const periods = [
    ['month', limits.monthlyBudgetUsd, new Date(year, month), new Date(year, month + 1)],
    ['day', limits.dailyBudgetUsd, new Date(year, month, day), new Date(year, month, day + 1)],
  ] as const;
  for (const [period, budget, start, end] of periods) {
    if (budget === undefined) continue;
    if ((await getClawsRepository().getCostSince(id, start)) >= budget) {
      return { period, budget, waitMs: Math.min(end.getTime() - now.getTime(), MS_PER_DAY) };
    }
  }
  return null;
}
