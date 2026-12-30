/** Reads a calendar in the iCal format (RFC 5545) into the events of a span of time. */

import ical, { type Attendee, type ParameterValue, type VEvent } from 'node-ical';
import { getErrorMessage } from '../../utils/common.js';
import { toWallClock } from '../../utils/wall-clock.js';
import { getLog } from '../log.js';

const log = getLog('Calendar');

export interface IcsEvent {
  /** The same for this event at every read, also after it was moved */
  key: string;
  title: string;
  description?: string;
  location?: string;
  /** Wall clock, as in the table */
  startTime: string;
  endTime?: string;
  allDay: boolean;
}

/** More than this is not a calendar of a person. */
const MAX_EVENTS = 5000;
/** Every day for a year is less. */
const MAX_REPEATS = 1000;
/** Reading blocks the gateway. A calendar with hundreds of repeating events takes a small part of this. */
const MAX_REPEATING_MS = 2000;
/** Rules for seconds or minutes, which no appointment has and which take long to work out */
const STRANGE_RULE = /FREQ=(SECONDLY|MINUTELY|HOURLY)|BY(MINUTE|SECOND)=\d+,/;

/** Text of a property. Others may have written it, so it has a limit and no hidden characters. */
function text(value: ParameterValue | undefined, max: number): string | undefined {
  const raw = typeof value === 'object' && value !== null ? value.val : value;
  const clean = String(raw ?? '')
    .replace(/[^\P{C}\n\t\u200d]/gu, '')
    .trim();
  return clean ? clean.slice(0, max) : undefined;
}

/** The same in one line: a title must not look like more than one entry of a list. */
const line = (value: ParameterValue | undefined, max: number) =>
  text(value, max)?.replace(/\s+/g, ' ');

/** Google names the calendar of a person after their address, so their answer to an invitation can be found. */
function isDeclined(event: VEvent, owner: string): boolean {
  if (!owner.includes('@') || !event.attendee) return false;
  return [event.attendee].flat().some((attendee: Attendee) => {
    if (typeof attendee === 'string') return false;
    return (
      attendee.val.toLowerCase() === `mailto:${owner}` &&
      String(attendee.params?.PARTSTAT).toUpperCase() === 'DECLINED'
    );
  });
}

/**
 * Throws when the text is not a whole calendar. `unread` has the UIDs of the events
 * that could not be worked out, or for which there was no time: they are not gone.
 */
export function readIcs(
  body: string,
  from: Date,
  to: Date
): { events: IcsEvent[]; unread: string[] } {
  // A page to log in, or half a file, must not look like an empty calendar.
  if (!/^\s*BEGIN:VCALENDAR/i.test(body) || !/END:VCALENDAR\s*$/i.test(body)) {
    throw new Error('Not a calendar');
  }
  const owner = (/^X-WR-CALNAME:(.*)$/im.exec(body)?.[1] ?? '').trim().toLowerCase();

  let repeatingMs = 0;
  const unread: string[] = [];
  const found = new Map<string, IcsEvent>();
  for (const component of Object.values(ical.sync.parseICS(body))) {
    if (component?.type !== 'VEVENT' || !component.start) continue;
    if (component.rrule && repeatingMs > MAX_REPEATING_MS) {
      unread.push(component.uid);
      continue;
    }
    let instances;
    const started = Date.now();
    try {
      if (component.rrule && STRANGE_RULE.test(component.rrule.toString())) {
        throw new Error('Repeats too often');
      }
      instances = ical.expandRecurringEvent(component, { from, to, expandOngoing: true });
      if (instances.length > MAX_REPEATS) throw new Error('Repeats too often');
    } catch (error) {
      // Anybody can send an invitation: a strange one must not stop the calendar.
      unread.push(component.uid);
      log.warn('Left out an event', { error: getErrorMessage(error) });
      continue;
    } finally {
      if (component.rrule) repeatingMs += Date.now() - started;
    }
    for (const { start, end, isFullDay, isRecurring, event } of instances) {
      if (text(event.status, 20) === 'CANCELLED' || isDeclined(event, owner)) continue;
      // The end of a whole day is the midnight after it: the table has the last second instead.
      const last = isFullDay ? new Date(end.getTime() - 1000) : end;
      const key = isRecurring
        ? `${component.uid}/${toWallClock(event.recurrenceid ?? start)}`
        : component.uid;
      found.set(key, {
        key,
        title: line(event.summary, 500) ?? '(No title)',
        description: text(event.description, 2000),
        location: line(event.location, 500),
        startTime: toWallClock(start),
        endTime: last > start ? toWallClock(last) : undefined,
        allDay: isFullDay,
      });
      if (found.size > MAX_EVENTS) throw new Error('Too many events');
    }
  }
  return { events: [...found.values()], unread };
}
