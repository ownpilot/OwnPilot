/**
 * Times the user means, such as "15:00 on Tuesday", are stored without a zone:
 * they are what the clock on the wall shows where the gateway runs, the same
 * clock that the schedules use. These functions go between that and an instant.
 */

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** An instant as the clock shows it: 'YYYY-MM-DDTHH:mm:ss'. */
export function toWallClock(date: Date): string {
  const day = `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const WALL_CLOCK = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?/;

/**
 * The instant of a stored time. A "Z" at its end is ignored: the database
 * driver puts it there, the stored time has no zone.
 */
export function fromWallClock(value: string): Date {
  const [, y, mo, d, h, mi, s] = (WALL_CLOCK.exec(value) ?? []).map(Number);
  return new Date(y ?? NaN, (mo ?? NaN) - 1, d, h, mi, s || 0);
}

/**
 * A time that a person, a model or a program gives, in the stored form. One
 * with a zone is converted. Undefined when it is not a date with a time.
 */
export function readWallClock(input: string): string | undefined {
  const text = input.trim();
  const match = WALL_CLOCK.exec(text);
  if (!match) return undefined;
  const zone = text.slice(match[0].length);
  if (zone && !/^(Z|[+-]\d\d:?\d\d)$/i.test(zone)) return undefined;
  const date = zone ? new Date(text.replace(' ', 'T')) : fromWallClock(text);
  if (Number.isNaN(date.getTime())) return undefined;
  const clock = toWallClock(date);
  // February 30 is not a day, although Date makes March 2 of it.
  return !zone && clock.slice(0, 10) !== text.slice(0, 10) ? undefined : clock;
}
