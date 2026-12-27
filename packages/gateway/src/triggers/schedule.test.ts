import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextFire, scheduleProblem } from './schedule.js';

describe('schedule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 31, 12, 0));
  });
  afterEach(() => vi.useRealTimers());

  it('repeats by a cron expression', () => {
    expect(nextFire({ cron: '0 15 * * *' })).toEqual(new Date(2026, 4, 31, 15));
    expect(nextFire({ cron: 'nonsense' })).toBeNull();
    expect(nextFire({})).toBeNull();
  });

  it('runs once at a time by the clock of the gateway', () => {
    expect(nextFire({ at: '2026-05-31T15:00' })).toEqual(new Date(2026, 4, 31, 15));
    expect(nextFire({ at: '2026-05-31T12:00' })).toBeNull();
  });

  it.each([
    [{ cron: '0 8 * * *' }, undefined],
    [{ at: '2026-05-31T15:00' }, undefined],
    [{ at: '2026-05-31T11:00' }, 'is over'],
    [{ at: 'tomorrow' }, 'must be a date with a time'],
    [{ at: '2026-05-31T15:00', cron: '0 8 * * *' }, 'not both'],
    [{ cron: '' }, 'needs a cron expression'],
    [{}, 'needs a cron expression'],
    [{ cron: '99 8 * * *' }, ''],
  ])('says what is wrong with %j', (config, problem) => {
    const said = scheduleProblem(config);
    if (problem === undefined) expect(said).toBeUndefined();
    else expect(said).toContain(problem);
  });
});
