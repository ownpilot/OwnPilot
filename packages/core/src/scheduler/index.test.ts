import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Mocks — must come before any imports that transitively load these modules
// =============================================================================

vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('node:path', () => ({
  join: vi.fn((...args: string[]) => args.join('/')),
  dirname: vi.fn((p: string) => p.split('/').slice(0, -1).join('/')),
}));

vi.mock('../services/get-log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../services/error-utils.js', () => ({
  getErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : String(err))),
}));

let idCounter = 0;
vi.mock('../services/id-utils.js', () => ({
  generateId: vi.fn((prefix: string) => `${prefix}_test_${++idCounter}`),
}));

// =============================================================================
// Subject under test
// =============================================================================

import { parseCronExpression, getNextRunTime, validateCronExpression } from './index.js';

// =============================================================================
// parseCronExpression
// =============================================================================

describe('parseCronExpression', () => {
  it('parses a valid 5-field expression', () => {
    const parts = parseCronExpression('* * * * *');
    expect(parts).not.toBeNull();
    expect(parts!.minute).toBe('*');
    expect(parts!.hour).toBe('*');
    expect(parts!.dayOfMonth).toBe('*');
    expect(parts!.month).toBe('*');
    expect(parts!.dayOfWeek).toBe('*');
  });

  it('parses a specific expression with all fields', () => {
    const parts = parseCronExpression('30 9 15 6 1');
    expect(parts).not.toBeNull();
    expect(parts!.minute).toBe('30');
    expect(parts!.hour).toBe('9');
    expect(parts!.dayOfMonth).toBe('15');
    expect(parts!.month).toBe('6');
    expect(parts!.dayOfWeek).toBe('1');
  });

  it('returns null for fewer than 5 fields', () => {
    expect(parseCronExpression('* * * *')).toBeNull();
    expect(parseCronExpression('* *')).toBeNull();
    expect(parseCronExpression('*')).toBeNull();
    expect(parseCronExpression('')).toBeNull();
  });

  it('returns null for more than 5 fields', () => {
    expect(parseCronExpression('* * * * * *')).toBeNull();
    expect(parseCronExpression('0 9 1 * * extra')).toBeNull();
  });

  it('handles extra leading/trailing whitespace', () => {
    const parts = parseCronExpression('  0 9 * * *  ');
    expect(parts).not.toBeNull();
    expect(parts!.minute).toBe('0');
    expect(parts!.hour).toBe('9');
  });

  it('handles tab-separated fields', () => {
    const parts = parseCronExpression('0\t9\t*\t*\t*');
    expect(parts).not.toBeNull();
    expect(parts!.minute).toBe('0');
  });

  it('parses step expressions correctly', () => {
    const parts = parseCronExpression('*/5 * * * *');
    expect(parts).not.toBeNull();
    expect(parts!.minute).toBe('*/5');
  });

  it('parses range expressions correctly', () => {
    const parts = parseCronExpression('* * * * 1-5');
    expect(parts).not.toBeNull();
    expect(parts!.dayOfWeek).toBe('1-5');
  });

  it('parses list expressions correctly', () => {
    const parts = parseCronExpression('0 10 * * 0,6');
    expect(parts).not.toBeNull();
    expect(parts!.hour).toBe('10');
    expect(parts!.dayOfWeek).toBe('0,6');
  });
});

// =============================================================================
// getNextRunTime
// =============================================================================

describe('getNextRunTime', () => {
  it('returns null for invalid cron', () => {
    expect(getNextRunTime('invalid cron expr')).toBeNull();
    expect(getNextRunTime('* * * *')).toBeNull();
  });

  it('returns next minute for every-minute cron', () => {
    const from = new Date('2026-02-21T10:00:00.000Z');
    const next = getNextRunTime('* * * * *', from);
    expect(next).not.toBeNull();
    // Should be exactly 1 minute later
    expect(next!.getTime()).toBe(new Date('2026-02-21T10:01:00.000Z').getTime());
  });

  it('correctly finds next specific hour and minute', () => {
    // Cron: 30 14 * * * (2:30 PM daily in local time)
    // Use a local-time based "from" well before 14:30 so the next match is 14:30 today
    const from = new Date();
    from.setHours(8, 0, 0, 0); // 8:00 AM local time
    const next = getNextRunTime('30 14 * * *', from);
    expect(next).not.toBeNull();
    // matchesCron uses getHours() / getMinutes() — local time
    expect(next!.getHours()).toBe(14);
    expect(next!.getMinutes()).toBe(30);
  });

  it('returns time after from (not same minute)', () => {
    // If from is at 9:00:30, next should be 9:01:00
    const from = new Date('2026-02-21T09:00:30.000Z');
    const next = getNextRunTime('* * * * *', from);
    expect(next).not.toBeNull();
    expect(next!.getTime()).toBeGreaterThan(from.getTime());
  });

  it('accepts from parameter as a past date', () => {
    const from = new Date('2026-01-01T00:00:00.000Z');
    const next = getNextRunTime('* * * * *', from);
    expect(next).not.toBeNull();
    expect(next!.getTime()).toBe(new Date('2026-01-01T00:01:00.000Z').getTime());
  });

  it('works across a day boundary', () => {
    // Cron: 0 0 * * * (midnight in local time)
    // From: 23:30 local time → next should be midnight the following day
    const from = new Date();
    from.setHours(23, 30, 0, 0); // 23:30 local time today
    // Compute tomorrow properly (handles month-end rollover)
    const tomorrow = new Date(from);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const next = getNextRunTime('0 0 * * *', from);
    expect(next).not.toBeNull();
    // matchesCron uses getHours() / getMinutes() — local time
    expect(next!.getHours()).toBe(0);
    expect(next!.getMinutes()).toBe(0);
    // Day should have rolled over
    expect(next!.getDate()).toBe(tomorrow.getDate());
  });

  it('works across a month boundary', () => {
    // Cron: 0 9 1 * * (1st of every month at 9:00 local time)
    // From: mid-month local time → next match should be the 1st of the next month
    const from = new Date();
    from.setDate(15);
    from.setHours(10, 0, 0, 0); // 10 AM local time on the 15th
    const next = getNextRunTime('0 9 1 * *', from);
    expect(next).not.toBeNull();
    // Should land on the 1st of a month in local time
    expect(next!.getDate()).toBe(1);
    expect(next!.getHours()).toBe(9);
  });

  it('returns Date with seconds and milliseconds zeroed', () => {
    const from = new Date('2026-02-21T09:00:45.123Z');
    const next = getNextRunTime('* * * * *', from);
    expect(next).not.toBeNull();
    expect(next!.getSeconds()).toBe(0);
    expect(next!.getMilliseconds()).toBe(0);
  });

  it('handles */5 step correctly', () => {
    // From 9:00 → next */5 minute match should be 9:05
    const from = new Date('2026-02-21T09:00:00.000Z');
    const next = getNextRunTime('*/5 * * * *', from);
    expect(next).not.toBeNull();
    expect(next!.getUTCMinutes()).toBe(5);
  });

  it('uses current time as default when from is not provided', () => {
    const before = Date.now();
    const next = getNextRunTime('* * * * *');
    const after = Date.now();
    expect(next).not.toBeNull();
    // Should be roughly 1 minute in the future
    expect(next!.getTime()).toBeGreaterThan(before);
    expect(next!.getTime()).toBeLessThanOrEqual(after + 61_000);
  });

  // ---------- 'L' (last day of month) scheduling ----------

  it('schedules the next L run on the actual last day, not a near-month duplicate', () => {
    // From Jan 28 09:00:30 (a non-last day) — the buggy 28-31 range returned Jan 29,
    // firing the "monthly" task on four consecutive days. Correct target: Jan 31.
    const next = getNextRunTime('0 9 L * *', new Date('2026-01-28T09:00:30'));
    expect(next).not.toBeNull();
    expect(next!.getMonth()).toBe(0); // still January
    expect(next!.getDate()).toBe(31); // the actual last day of January
    expect(next!.getHours()).toBe(9);
    expect(next!.getMinutes()).toBe(0);
  });

  it('rolls from the last day of January to the last day of February', () => {
    const next = getNextRunTime('0 9 L * *', new Date('2026-01-31T09:00:30'));
    expect(next).not.toBeNull();
    expect(next!.getMonth()).toBe(1);
    expect(next!.getDate()).toBe(28);
  });

  it('rolls from the last day of February into a 31-day month', () => {
    const next = getNextRunTime('0 9 L * *', new Date('2026-02-28T09:00:30'));
    expect(next).not.toBeNull();
    expect(next!.getMonth()).toBe(2); // March
    expect(next!.getDate()).toBe(31);
  });

  it('schedules the next run on a listed day outside the range part', () => {
    // '0 9 1-5,10 * *' from Jan 6 09:00:30 → next fire is Jan 10, not next month
    const next = getNextRunTime('0 9 1-5,10 * *', new Date('2026-01-06T09:00:30'));
    expect(next).not.toBeNull();
    expect(next!.getMonth()).toBe(0); // January
    expect(next!.getDate()).toBe(10);
    expect(next!.getHours()).toBe(9);
  });

  it('finds the next Feb 29 even when it is more than a year away', () => {
    // A 365-day scan horizon wrongly returned null here: the next fire of a
    // Feb-29-only schedule can be up to 4 years (1461 days) out.
    const next = getNextRunTime('0 9 29 2 *', new Date('2026-09-05T10:30:00'));
    expect(next).not.toBeNull();
    expect(next!.getFullYear()).toBe(2028);
    expect(next!.getMonth()).toBe(1);
    expect(next!.getDate()).toBe(29);
    expect(next!.getHours()).toBe(9);
  });

  it('boundary: finds Feb 29 when it is within a year', () => {
    const next = getNextRunTime('0 9 29 2 *', new Date('2027-11-01T10:30:00'));
    expect(next).not.toBeNull();
    expect(next!.getFullYear()).toBe(2028);
    expect(next!.getMonth()).toBe(1);
    expect(next!.getDate()).toBe(29);
  });

  it('never-fire day/month combos still return null', () => {
    // February 30 does not exist — must never match, at any horizon
    expect(getNextRunTime('0 9 30 2 *', new Date('2026-09-05T10:30:00'))).toBeNull();
  });

  describe('DST transitions (America/New_York)', () => {
    let savedTz: string | undefined;
    beforeEach(() => {
      savedTz = process.env.TZ;
      process.env.TZ = 'America/New_York';
    });
    afterEach(() => {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
    });

    it('never returns a time at or before `from` inside the fall-back repeated hour', () => {
      // 2026-11-01 01:10:30 EST is the SECOND 01:10. Local-field stepping
      // re-resolved it to 01:10 EDT (an hour earlier) and returned a past
      // time, so every poll re-fired the schedule until 01:30 EST.
      const from = new Date('2026-11-01T06:10:30Z');
      for (const cron of ['*/5 * * * *', '30 1 * * *', '* * * * *']) {
        const next = getNextRunTime(cron, from);
        expect(next).not.toBeNull();
        expect(next!.getTime()).toBeGreaterThan(from.getTime());
      }
      expect(getNextRunTime('30 1 * * *', from)!.toISOString()).toBe('2026-11-02T06:30:00.000Z');
    });

    it('fires a fixed wall time once on the fall-back day (first occurrence)', () => {
      const fires: string[] = [];
      let next = getNextRunTime('30 1 * * *', new Date('2026-11-01T04:00:00Z'));
      for (
        let t = Date.parse('2026-11-01T04:00:00Z');
        t < Date.parse('2026-11-01T08:00:00Z');
        t += 60_000
      ) {
        if (next && next.getTime() <= t) {
          fires.push(new Date(t).toISOString());
          next = getNextRunTime('30 1 * * *', new Date(t));
        }
      }
      expect(fires).toEqual(['2026-11-01T05:30:00.000Z']);
    });

    it('skips a wall time that does not exist on the spring-forward day', () => {
      expect(getNextRunTime('30 2 * * *', new Date('2026-03-08T06:00:00Z'))!.toISOString()).toBe(
        '2026-03-09T06:30:00.000Z'
      );
    });
  });
});

// =============================================================================
// validateCronExpression
// =============================================================================

describe('validateCronExpression', () => {
  it('returns valid=true with nextFire for a correct expression', () => {
    const result = validateCronExpression('* * * * *');
    expect(result.valid).toBe(true);
    expect(result.nextFire).toBeInstanceOf(Date);
    expect(result.error).toBeUndefined();
  });

  it('accepts L in the day-of-month field', () => {
    const result = validateCronExpression('0 9 L * *');
    expect(result.valid).toBe(true);
    expect(result.nextFire).toBeInstanceOf(Date);
  });

  it('accepts L combined with a month restriction', () => {
    const result = validateCronExpression('0 9 L 2 *');
    expect(result.valid).toBe(true);
  });

  it('rejects L in fields other than day-of-month', () => {
    const result = validateCronExpression('0 L * * *');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/day-of-month/);
  });

  it('accepts compound field syntax (lists of ranges, steps)', () => {
    expect(validateCronExpression('0 9 1-5,10 * *').valid).toBe(true);
    expect(validateCronExpression('0 9 * * 1-5,0').valid).toBe(true);
    expect(validateCronExpression('5-10/2 * * * *').valid).toBe(true);
    expect(validateCronExpression('5/15 * * * *').valid).toBe(true);
  });

  it('accepts leap-day schedules regardless of current date', () => {
    // '0 9 29 2 *' fires every Feb 29; the 4-year horizon guarantees the next
    // fire is always found (max gap between Feb 29s is 1461 days < 4y+1d).
    const result = validateCronExpression('0 9 29 2 *');
    expect(result.valid, result.error).toBe(true);
    expect(result.nextFire).toBeInstanceOf(Date);
  });

  it('still rejects impossible day/month combinations', () => {
    const result = validateCronExpression('0 9 30 2 *');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/no matching time/i);
  });

  it('rejects malformed step suffixes in range/value/list forms up front', () => {
    // Regression: field validation never parsed /step outside the asterisk
    // form — '5-10/0' passed field checks and died only in the ~600ms
    // next-fire scan with a misleading "no matching time" error, and list
    // forms like '0 9 1-5/0,10 * *' were accepted as VALID while the
    // matcher silently dropped the broken element (days 1-5 vanished).
    for (const expr of [
      '5-10/0 * * * *',
      '5-10/xyz * * * *',
      '5/xyz * * * *',
      '0 9 1-5/0,10 * *',
      '0 9 1-5/xyz,10 * *',
    ]) {
      const result = validateCronExpression(expr);
      expect(result.valid, `${expr}: ${result.error}`).toBe(false);
      expect(result.error).toMatch(/step/i);
    }
  });

  it('validates every cron list element and its entire step', () => {
    for (const field of ['1-60,0', '*/5,60', '*/2.5', '2x', '1-2-3', '1/2/3', '59,5-1']) {
      expect(validateCronExpression(`${field} * * * *`).valid, field).toBe(false);
    }
    expect(validateCronExpression('0,1-59/2 * * * *').valid).toBe(true);
  });

  it('still accepts valid step suffixes in every form (boundary)', () => {
    expect(validateCronExpression('5-10/2 * * * *').valid).toBe(true);
    expect(validateCronExpression('5/15 * * * *').valid).toBe(true);
    expect(validateCronExpression('0 9 1-5/2,10 * *').valid).toBe(true);
  });

  it('returns error for empty string', () => {
    const result = validateCronExpression('');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/empty|required/i);
  });

  it('returns error for whitespace-only string', () => {
    const result = validateCronExpression('   ');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/empty/i);
  });

  it('returns error for wrong field count (< 5)', () => {
    const result = validateCronExpression('* * * *');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/expected 5 fields/i);
  });

  it('returns error for wrong field count (> 5)', () => {
    const result = validateCronExpression('* * * * * *');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/expected 5 fields/i);
  });

  it('returns error for minute out of range (> 59)', () => {
    const result = validateCronExpression('60 * * * *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('minute');
  });

  it('returns error for minute out of range (negative)', () => {
    // Negative numbers parse to NaN-like issues via parseInt; -1 parses but is < 0
    // Actually parseInt('-1') = -1 which is < 0 (min), so this validates as error
    const result = validateCronExpression('-1 * * * *');
    expect(result.valid).toBe(false);
  });

  it('returns error for hour out of range (> 23)', () => {
    const result = validateCronExpression('0 24 * * *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('hour');
  });

  it('returns error for day of month out of range (0)', () => {
    const result = validateCronExpression('0 9 0 * *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('day');
  });

  it('returns error for day of month out of range (> 31)', () => {
    const result = validateCronExpression('0 9 32 * *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('day');
  });

  it('returns error for month out of range (0)', () => {
    const result = validateCronExpression('0 9 1 0 *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('month');
  });

  it('returns error for month out of range (> 12)', () => {
    const result = validateCronExpression('0 9 1 13 *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('month');
  });

  it('returns error for day of week out of range (> 6)', () => {
    const result = validateCronExpression('0 9 * * 7');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('day of week');
  });

  it('returns error for invalid range start > end', () => {
    const result = validateCronExpression('* * * * 5-3');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/range start.*must be.*<= end|start.*<=.*end/i);
  });

  it('returns error for invalid range in minute field', () => {
    const result = validateCronExpression('50-10 * * * *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('minute');
  });

  it('returns error for invalid step (*/0)', () => {
    const result = validateCronExpression('*/0 * * * *');
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/step.*positive/i);
  });

  it('returns error for non-numeric value in minute field', () => {
    const result = validateCronExpression('abc * * * *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('minute');
  });

  it('returns error for non-numeric value in list', () => {
    const result = validateCronExpression('* * * * 1,abc');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('day of week');
  });

  it('validates a step expression as valid', () => {
    const result = validateCronExpression('*/15 * * * *');
    expect(result.valid).toBe(true);
    expect(result.nextFire).toBeInstanceOf(Date);
  });

  it('validates a range expression as valid', () => {
    const result = validateCronExpression('0 9 * * 1-5');
    expect(result.valid).toBe(true);
    expect(result.nextFire).toBeInstanceOf(Date);
  });

  it('validates a list expression as valid', () => {
    const result = validateCronExpression('0 10 * * 0,6');
    expect(result.valid).toBe(true);
    expect(result.nextFire).toBeInstanceOf(Date);
  });

  it('provides nextFire that is in the future', () => {
    const result = validateCronExpression('* * * * *');
    expect(result.valid).toBe(true);
    expect(result.nextFire!.getTime()).toBeGreaterThan(Date.now());
  });

  it('returns error for range with out-of-range end value', () => {
    const result = validateCronExpression('* * * * 0-7');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('day of week');
  });

  it('returns error for list with out-of-range value', () => {
    const result = validateCronExpression('0 9 * * 1,7');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('day of week');
  });
});
