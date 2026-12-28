import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCostSince = vi.hoisted(() => vi.fn());
vi.mock('../../db/repositories/claws.js', () => ({
  getClawsRepository: () => ({ getCostSince }),
}));

import { DEFAULT_CLAW_LIMITS } from '@ownpilot/core/services/claw';
import { spentPeriod } from './budget.js';

const NOW = new Date(2026, 4, 31, 18);
const claw = (budgets: object) => ({ id: 'c1', limits: { ...DEFAULT_CLAW_LIMITS, ...budgets } });

describe('spentPeriod', () => {
  beforeEach(() => getCostSince.mockReset().mockResolvedValue(2));

  it('asks nothing without a budget', async () => {
    expect(await spentPeriod(claw({}), NOW)).toBeNull();
    expect(getCostSince).not.toHaveBeenCalled();
  });

  it('counts from midnight and waits until the next one', async () => {
    expect(await spentPeriod(claw({ dailyBudgetUsd: 2.5 }), NOW)).toBeNull();
    expect(await spentPeriod(claw({ dailyBudgetUsd: 2 }), NOW)).toEqual({
      period: 'day',
      budget: 2,
      waitMs: 6 * 3_600_000,
    });
    expect(getCostSince).toHaveBeenCalledWith('c1', new Date(2026, 4, 31));
  });

  it('counts a month from its first day and looks again after a day at the latest', async () => {
    const spent = await spentPeriod(claw({ monthlyBudgetUsd: 1 }), new Date(2026, 4, 3));
    expect(getCostSince).toHaveBeenCalledWith('c1', new Date(2026, 4, 1));
    expect(spent).toMatchObject({ period: 'month', waitMs: 86_400_000 });
  });
});
