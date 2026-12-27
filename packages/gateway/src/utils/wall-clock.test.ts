import { afterEach, describe, expect, it } from 'vitest';
import { fromWallClock, readWallClock, toWallClock } from './wall-clock.js';

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

// The tests of the pipeline run in UTC, where a mistake with zones does not show.
describe.each([
  ['Europe/Istanbul', '2026-05-31T12:00:00Z'],
  ['America/New_York', '2026-05-31T19:00:00Z'],
  ['UTC', '2026-05-31T15:00:00Z'],
])('in %s', (tz, instant) => {
  it('goes from the clock to the instant and back', () => {
    process.env.TZ = tz;
    // The driver puts a Z behind a stored time.
    for (const stored of ['2026-05-31T15:00', '2026-05-31 15:00:00', '2026-05-31T15:00:00.000Z']) {
      expect(fromWallClock(stored).toISOString()).toBe(new Date(instant).toISOString());
    }
    expect(toWallClock(new Date(instant))).toBe('2026-05-31T15:00:00');
  });

  it('converts a given time only when it has a zone', () => {
    process.env.TZ = tz;
    expect(readWallClock('2026-05-31T15:00')).toBe('2026-05-31T15:00:00');
    expect(readWallClock(' 2026-05-31 15:00 ')).toBe('2026-05-31T15:00:00');
    expect(readWallClock(instant)).toBe('2026-05-31T15:00:00');
    expect(readWallClock('2026-05-31T15:00:00+03:00')).toBe(
      toWallClock(new Date('2026-05-31T12:00:00Z'))
    );
  });
});

it.each(['', '15:00', '2026-05-31', 'tomorrow at 3', '2026-02-30T10:00', '2026-05-31T15:00 PM'])(
  'does not read %j',
  (text) => expect(readWallClock(text)).toBeUndefined()
);
