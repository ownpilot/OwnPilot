/** The budgets of a claw, which also bind the claws that it starts. */

import { MAX_CLAW_DEPTH, type ClawConfig } from '@ownpilot/core/services/claw';
import { MS_PER_DAY } from '../../config/defaults.js';
import { getClawsRepository } from '../../db/repositories/claws.js';

export interface SpentPeriod {
  /** `claw`: the one for its whole life. */
  period: 'day' | 'month' | 'claw';
  budget: number;
  /** Until it is worth another look: the next day or month, but no longer than a day. */
  waitMs: number;
}

type Limited = Pick<ClawConfig, 'id' | 'limits' | 'parentClawId'>;

/**
 * The period, by the clock of the gateway, whose budget is used up: its own, or that of a claw
 * that started it. What a claw spends counts for all of these.
 */
export async function spentPeriod(claw: Limited, now = new Date()): Promise<SpentPeriod | null> {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const repo = getClawsRepository();
  let current: Limited | null = claw;
  for (let depth = 0; current && depth <= MAX_CLAW_DEPTH; depth++) {
    const { id, limits, parentClawId }: Limited = current;
    const periods = [
      ['claw', limits.totalBudgetUsd, new Date(0), new Date(year, month, day + 1)],
      ['month', limits.monthlyBudgetUsd, new Date(year, month), new Date(year, month + 1)],
      ['day', limits.dailyBudgetUsd, new Date(year, month, day), new Date(year, month, day + 1)],
    ] as const;
    for (const [period, budget, start, end] of periods) {
      if (budget === undefined) continue;
      if ((await repo.getCostSince(id, start)) >= budget) {
        return { period, budget, waitMs: Math.min(end.getTime() - now.getTime(), MS_PER_DAY) };
      }
    }
    current = parentClawId ? await repo.getByIdAnyUser(parentClawId) : null;
  }
  return null;
}
