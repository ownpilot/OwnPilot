/** Reads a calendar in the iCal format (RFC 5545) into the events of a span of time. */

import ical, { type Attendee, type ParameterValue, type VEvent } from 'node-ical';
import { toWallClock } from '../../utils/wall-clock.js';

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

/** Text of a property. Others may have written it, so it has a limit. */
function text(value: ParameterValue | undefined, max: number): string | undefined {
  const raw = typeof value === 'object' && value !== null ? value.val : value;
  const clean = String(raw ?? '')
    .replaceAll('\0', '')
    .trim();
  return clean ? clean.slice(0, max) : undefined;
}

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

/** Throws when the text is not a whole calendar. */
export function readIcs(body: string, from: Date, to: Date): IcsEvent[] {
  // A page to log in, or half a file, must not look like an empty calendar.
  if (!/^\s*BEGIN:VCALENDAR/i.test(body) || !/END:VCALENDAR\s*$/i.test(body)) {
    throw new Error('Not a calendar');
  }
  const owner = (/^X-WR-CALNAME:(.*)$/im.exec(body)?.[1] ?? '').trim().toLowerCase();

  const found = new Map<string, IcsEvent>();
  for (const component of Object.values(ical.sync.parseICS(body))) {
    if (component?.type !== 'VEVENT' || !component.start) continue;
    const instances = ical.expandRecurringEvent(component, { from, to, expandOngoing: true });
    for (const { start, end, isFullDay, isRecurring, event } of instances) {
      if (text(event.status, 20) === 'CANCELLED' || isDeclined(event, owner)) continue;
      // The end of a whole day is the midnight after it: the table has the last second instead.
      const last = isFullDay ? new Date(end.getTime() - 1000) : end;
      const key = isRecurring
        ? `${component.uid}/${toWallClock(event.recurrenceid ?? start)}`
        : component.uid;
      found.set(key, {
        key,
        title: text(event.summary, 500) ?? '(No title)',
        description: text(event.description, 2000),
        location: text(event.location, 500),
        startTime: toWallClock(start),
        endTime: last > start ? toWallClock(last) : undefined,
        allDay: isFullDay,
      });
      if (found.size > MAX_EVENTS) throw new Error('Too many events');
    }
  }
  return [...found.values()];
}
