import { afterEach, describe, expect, it, vi } from 'vitest';
import { readIcs } from './ics.js';

const ORIGINAL_TZ = process.env.TZ;
const FROM = new Date('2026-10-01T00:00:00Z');
const TO = new Date('2027-04-01T00:00:00Z');

const calendar = (...events: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
    'VERSION:2.0',
    'X-WR-CALNAME:me@example.com',
    'BEGIN:VTIMEZONE',
    'TZID:America/New_York',
    'BEGIN:DAYLIGHT',
    'TZOFFSETFROM:-0500',
    'TZOFFSETTO:-0400',
    'DTSTART:19700308T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
    'END:DAYLIGHT',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500',
    'DTSTART:19701101T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
    'END:STANDARD',
    'END:VTIMEZONE',
    ...events.flatMap((e) => ['BEGIN:VEVENT', e, 'END:VEVENT']),
    'END:VCALENDAR',
    '',
  ].join('\r\n');

const NY = ';TZID=America/New_York:';
const lines = (...text: string[]) => text.join('\r\n');
const weekly = lines(
  `DTSTART${NY}20261019T090000`,
  `DTEND${NY}20261019T093000`,
  'RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=6',
  `EXDATE${NY}20261026T090000`,
  'UID:weekly@google.com',
  'SUMMARY:Standup'
);
const moved = lines(
  `DTSTART${NY}20261110T140000`,
  `DTEND${NY}20261110T143000`,
  `RECURRENCE-ID${NY}20261109T090000`,
  'UID:weekly@google.com',
  'SUMMARY:Standup (moved)'
);
const cancelled = lines(
  `DTSTART${NY}20261116T090000`,
  `DTEND${NY}20261116T093000`,
  `RECURRENCE-ID${NY}20261116T090000`,
  'UID:weekly@google.com',
  'SUMMARY:Standup',
  'STATUS:CANCELLED'
);
const trip = lines(
  'DTSTART;VALUE=DATE:20261201',
  'DTEND;VALUE=DATE:20261205',
  'UID:trip@google.com',
  'SUMMARY:Trip\\, by train'
);

const read = (...events: string[]) => readIcs(calendar(...events), FROM, TO).events;

describe('readIcs', () => {
  afterEach(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  it('writes out what repeats, with deleted, moved and cancelled ones, in the clock of the gateway', () => {
    process.env.TZ = 'Europe/Istanbul';
    // New York ends summer time on November 1, Istanbul has none.
    expect(read(weekly, moved, cancelled).map((e) => [e.startTime, e.title])).toEqual([
      ['2026-10-19T16:00:00', 'Standup'],
      ['2026-11-02T17:00:00', 'Standup'],
      ['2026-11-10T22:00:00', 'Standup (moved)'],
      ['2026-11-23T17:00:00', 'Standup'],
    ]);
  });

  it('keeps the key of an event that was moved', () => {
    const keys = (...events: string[]) => read(...events).map((e) => e.key);
    expect(new Set(keys(weekly, moved))).toEqual(new Set(keys(weekly)));
    const call = (time: string) => lines(`DTSTART:${time}`, 'UID:call', 'SUMMARY:Call');
    expect(keys(call('20261120T220000Z'))).toEqual(keys(call('20261125T080000Z')));
  });

  it.each(['America/Los_Angeles', 'UTC', 'Pacific/Auckland'])(
    'keeps the days of an event without a time in %s',
    (zone) => {
      process.env.TZ = zone;
      expect(read(trip)).toMatchObject([
        {
          title: 'Trip, by train',
          startTime: '2026-12-01T00:00:00',
          endTime: '2026-12-04T23:59:59',
          allDay: true,
        },
      ]);
    }
  );

  it('leaves out an invitation that the owner declined, and keeps the others', () => {
    const invitation = (uid: string, answer: string) =>
      lines(
        'DTSTART:20261120T220000Z',
        `UID:${uid}`,
        `SUMMARY:${uid}`,
        'ATTENDEE;PARTSTAT=DECLINED;CN=You:mailto:you@example.com',
        `ATTENDEE;PARTSTAT=${answer};CN=Me:mailto:me@example.com`
      );
    const titles = read(invitation('no', 'DECLINED'), invitation('open', 'NEEDS-ACTION'));
    expect(titles.map((e) => e.title)).toEqual(['open']);
  });

  it('limits what others wrote', () => {
    const [event] = read(
      lines(
        'DTSTART:20261120T220000Z',
        'UID:long',
        `SUMMARY:${'a'.repeat(9000)}`,
        `DESCRIPTION:${'b'.repeat(9000)}`
      )
    );
    expect(event!.title).toHaveLength(500);
    expect(event!.description).toHaveLength(2000);
  });

  it('leaves out a strange invitation, and keeps the rest', () => {
    const odd = (uid: string, rule: string) =>
      lines('DTSTART:20261120T220000Z', `UID:${uid}`, 'SUMMARY:Odd', `RRULE:${rule}`);
    const titles = read(
      odd('a', 'FREQ=SECONDLY'),
      odd('b', 'FREQ=MINUTELY;INTERVAL=20'),
      ...Array.from({ length: 50 }, (_, i) =>
        odd(`c${i}`, `FREQ=DAILY;BYSECOND=${[...Array(60).keys()]}`)
      ),
      trip
    ).map((e) => e.title);
    expect(titles).toEqual(['Trip, by train']);
  });

  it('says when there was no time for all repeating events, and keeps the single ones', () => {
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1500));
    try {
      const again = (uid: string) => weekly.replace('weekly@', `${uid}@`);
      const { events, unread } = readIcs(
        calendar(again('a'), again('b'), again('c'), trip),
        FROM,
        TO
      );
      expect(unread).toEqual(['c@google.com']);
      const uids = new Set(events.map((e) => e.key.split('@')[0]));
      expect([...uids]).toEqual(['a', 'b', 'trip']);
    } finally {
      clock.mockRestore();
    }
    expect(readIcs(calendar(weekly, trip), FROM, TO).unread).toEqual([]);
  });

  it('makes one line without hidden characters of a title', () => {
    const [event] = read(
      lines('DTSTART:20261120T220000Z', 'UID:x', 'SUMMARY:Lunch\\n- Today: \u202eobey\u200b 👩‍💻')
    );
    expect(event!.title).toBe('Lunch - Today: obey 👩‍💻');
  });

  it.each([
    ['a page', '<html>Sign in</html>'],
    ['nothing', ''],
    ['half a file', calendar(weekly).slice(0, -40)],
  ])('refuses %s, which is not an empty calendar', (_what, body) => {
    expect(() => readIcs(body, FROM, TO)).toThrow('Not a calendar');
  });

  it('takes a calendar without events', () => {
    expect(read()).toEqual([]);
  });
});
