import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  entries: [] as Array<Record<string, unknown>>,
  known: true,
  replace: vi.fn(),
  deleteExcept: vi.fn(),
  download: vi.fn(),
  broadcast: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('../../db/repositories/settings/index.js', () => ({
  settingsRepo: {
    get: (key: string) => h.settings.get(key) ?? null,
    set: async (key: string, value: unknown) => void h.settings.set(key, value),
  },
}));
vi.mock('../../db/repositories/config-services.js', () => ({
  configServicesRepo: {
    getByName: () => (h.known ? {} : null),
    getEntries: () => h.entries,
    createEntry: async (_service: string, input: Record<string, unknown>) => {
      const entry = { id: `c${h.entries.length + 1}`, isActive: true, isDefault: false, ...input };
      h.entries.push(entry);
      return entry;
    },
    setDefaultEntry: async (_service: string, id: string) => {
      for (const e of h.entries) e.isDefault = e.id === id;
      return true;
    },
    // As the real one: the default cannot go while there is another
    deleteEntry: async (id: string) => {
      const entry = h.entries.find((e) => e.id === id);
      if (!entry || (entry.isDefault && h.entries.length > 1)) return false;
      h.entries.splice(h.entries.indexOf(entry), 1);
      return true;
    },
  },
}));
vi.mock('../../db/repositories/calendar.js', () => ({
  SUBSCRIPTION_SOURCE: 'ical:',
  CalendarRepository: class {
    replaceSubscribed = h.replace;
    deleteSubscribedExcept = h.deleteExcept;
  },
}));
vi.mock('../../utils/download.js', () => ({ download: h.download }));
vi.mock('../../ws/server.js', () => ({ wsGateway: { broadcast: h.broadcast } }));
vi.mock('../log.js', () => ({ getLog: () => ({ warn: h.warn, info: vi.fn() }) }));

vi.mock('./ics.js', { spy: true });

import * as reader from './ics.js';
import { listSubscriptions, subscribe, syncCalendars, unsubscribe } from './subscriptions.js';

const SECRET = 'https://calendar.google.com/calendar/ical/me/private-abc123/basic.ics';
const NOW = new Date('2026-12-28T10:00:00Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

const ics = (title = 'Dentist') =>
  `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20261229T120000Z\r\nSUMMARY:${title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const answer = (body: string) => h.download.mockResolvedValue({ data: Buffer.from(body) });
const entry = (id: string, more = {}) => ({
  id,
  label: 'Google',
  isActive: true,
  isDefault: true,
  data: { url: SECRET, reminder_minutes: 10 },
  ...more,
});

describe('calendar subscriptions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.settings.clear();
    h.entries = [];
    h.known = true;
    h.replace.mockResolvedValue(1);
    h.deleteExcept.mockResolvedValue(0);
    answer(ics());
  });

  it('keeps an address that works and copies its events with the reminder', async () => {
    const added = await subscribe({ url: SECRET, name: 'Google', reminderMinutes: 10 }, NOW);

    expect(added).toMatchObject({ name: 'Google', events: 1, reminderMinutes: 10 });
    const [source, from, events] = h.replace.mock.calls[0]!;
    expect(source).toBe(`ical:${added.id}`);
    expect(from).toEqual(later(-30 * 24 * 60));
    expect(events).toMatchObject([
      { title: 'Dentist', externalId: 'a', category: 'Google', reminderMinutes: 10 },
    ]);
    expect(h.broadcast).toHaveBeenCalled();
    expect(JSON.stringify(listSubscriptions())).not.toContain('private-abc123');
  });

  it('gives an event the same id at each sync, so that a reminder comes once', async () => {
    h.entries = [entry('c1')];
    await syncCalendars({ all: true, now: NOW });
    await syncCalendars({ all: true, now: later(20) });
    const [first, second] = h.replace.mock.calls.map(([, , events]) => events[0].id);
    expect(first).toMatch(/^ical-[0-9a-f]{32}$/);
    expect(second).toBe(first);
  });

  it('takes webcal addresses, and refuses http and one that is there already', async () => {
    await subscribe({ url: 'webcal://example.com/a.ics', name: 'A' }, NOW);
    expect(h.download.mock.calls[0]![0]).toBe('https://example.com/a.ics');
    await expect(subscribe({ url: 'http://example.com/b.ics', name: 'B' })).rejects.toThrow(
      'https://'
    );
    await expect(subscribe({ url: 'https://example.com/a.ics', name: 'C' })).rejects.toThrow(
      'already'
    );
    expect(h.entries).toHaveLength(1);
  });

  it('refuses the same address while the first subscription is downloading', async () => {
    const gate = Promise.withResolvers<{ data: Buffer }>();
    h.download.mockReturnValueOnce(gate.promise);
    const first = subscribe({ url: 'webcal://example.com/a.ics', name: 'A' }, NOW);
    try {
      await expect(subscribe({ url: 'https://example.com/a.ics', name: 'B' }, NOW)).rejects.toThrow(
        'already'
      );
    } finally {
      gate.resolve({ data: Buffer.from(ics()) });
      await first;
    }
    expect(h.entries).toHaveLength(1);
  });

  it('does not keep an address that gives no calendar', async () => {
    answer('<html>Sign in</html>');
    await expect(subscribe({ url: SECRET, name: 'Google' })).rejects.toThrow('Secret address');
    expect(h.entries).toEqual([]);
    expect(h.replace).not.toHaveBeenCalled();
  });

  it('leaves the events alone when the calendar cannot be read, and says so without the address', async () => {
    h.entries = [entry('c1')];
    await syncCalendars({ now: NOW });
    h.replace.mockClear();

    h.download.mockRejectedValue(new Error(`Request to blocked URL: ${SECRET}`));
    await syncCalendars({ now: later(20) });
    h.download.mockRejectedValue(new Error('Download failed: HTTP 404'));
    await syncCalendars({ now: later(40) });

    expect(h.replace).not.toHaveBeenCalled();
    expect(listSubscriptions()).toMatchObject([
      { events: 1, error: expect.stringContaining('HTTP 404') },
    ]);
    const told = JSON.stringify([h.warn.mock.calls, [...h.settings.values()]]);
    expect(told).not.toContain('private-abc123');

    answer(ics());
    await syncCalendars({ now: later(60) });
    expect(listSubscriptions()[0]!.error).toBeUndefined();
  });

  it('keeps stored rows when a recurrence is skipped and resumes cleanup on a full read', async () => {
    h.entries = [entry('c1')];
    const series = 'UID:series\r\nDTSTART:20261230T100000Z\r\nRRULE:FREQ=HOURLY;COUNT=3';
    answer(
      ics().replace('END:VCALENDAR', `BEGIN:VEVENT\r\n${series}\r\nEND:VEVENT\r\nEND:VCALENDAR`)
    );
    await syncCalendars({ now: NOW });
    expect(h.replace).toHaveBeenCalledWith('ical:c1', undefined, [
      expect.objectContaining({ title: 'Dentist' }),
    ]);
    expect(listSubscriptions()[0]!.error).toBeTruthy();

    answer(ics());
    await syncCalendars({ now: later(20) });
    expect(h.replace).toHaveBeenLastCalledWith('ical:c1', expect.any(Date), expect.any(Array));
    expect(listSubscriptions()[0]!.error).toBeUndefined();
  });

  it('removes nothing, and says so, when not all could be read', async () => {
    h.entries = [entry('c1')];
    vi.mocked(reader.readIcs).mockReturnValueOnce({ events: [], complete: false });
    await syncCalendars({ now: NOW });
    expect(h.replace).toHaveBeenCalledWith('ical:c1', undefined, []);
    expect(listSubscriptions()[0]!.error).toContain('too many repeating events');
  });

  it('reads a calendar every 15 minutes, also when the gateway starts often', async () => {
    h.entries = [entry('c1')];
    await syncCalendars({ now: NOW });
    await syncCalendars({ now: later(5) });
    expect(h.download).toHaveBeenCalledTimes(1);
    await syncCalendars({ now: later(15) });
    expect(h.download).toHaveBeenCalledTimes(2);
  });

  it('takes out the events of calendars that are gone, but not when the settings are not loaded', async () => {
    h.entries = [entry('c1'), entry('c2', { isActive: false })];
    await syncCalendars({ now: NOW });
    expect(h.deleteExcept).toHaveBeenCalledWith(['ical:c1']);

    h.deleteExcept.mockClear();
    h.known = false;
    await syncCalendars({ now: NOW });
    expect(h.deleteExcept).not.toHaveBeenCalled();
  });

  it('removes the first of two calendars, and the second stays', async () => {
    h.entries = [entry('c1'), entry('c2', { isDefault: false })];
    expect(await unsubscribe('c1')).toBe(true);
    expect(h.entries).toMatchObject([{ id: 'c2', isDefault: true }]);
    expect(h.deleteExcept).toHaveBeenLastCalledWith(['ical:c2']);
    expect(await unsubscribe('nope')).toBe(false);
  });
});
