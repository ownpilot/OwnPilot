/**
 * Calendars of other services, such as Google, that the owner reads here.
 *
 * Each is an entry of the service `calendar_subscription` in the Config Center:
 * its address is a secret, because whoever has it can read the calendar. The
 * events are copied into `calendar_events`, so the assistant, the briefing and the
 * reminders treat them like any other, but they can only be changed at their origin.
 */

import { createHash } from 'node:crypto';
import type { ConfigEntry } from '@ownpilot/core/services';
import { LOCAL_OWNER_ID, MS_PER_DAY, MS_PER_MINUTE } from '../../config/defaults.js';
import { CalendarRepository, SUBSCRIPTION_SOURCE } from '../../db/repositories/calendar.js';
import { configServicesRepo } from '../../db/repositories/config-services.js';
import { settingsRepo } from '../../db/repositories/settings/index.js';
import { getErrorMessage } from '../../utils/common.js';
import { download } from '../../utils/download.js';
import { wsGateway } from '../../ws/server.js';
import { getLog } from '../log.js';
import { readIcs, type IcsEvent } from './ics.js';

const log = getLog('CalendarSubscriptions');

export const CALENDAR_SERVICE = 'calendar_subscription';
const STATE_KEY = 'calendar_subscriptions';

const LOOK_EVERY_MS = 5 * MS_PER_MINUTE;
const SYNC_EVERY_MS = 15 * MS_PER_MINUTE;
const PAST_MS = 30 * MS_PER_DAY;
const FUTURE_MS = 365 * MS_PER_DAY;
const MAX_BYTES = 20 * 1024 * 1024;

interface SyncState {
  /** The last try, in ms */
  at: number;
  events: number;
  error?: string;
}

/** What the owner sees. The address is never in it. */
export interface CalendarSubscription {
  id: string;
  name: string;
  reminderMinutes?: number;
  events: number;
  lastSync?: string;
  error?: string;
}

/** Something the owner can put right; the message is for them. */
export class SubscriptionError extends Error {}

const sourceOf = (id: string) => `${SUBSCRIPTION_SOURCE}${id}`;
const states = () => settingsRepo.get<Record<string, SyncState>>(STATE_KEY) ?? {};
const activeEntries = () =>
  configServicesRepo.getEntries(CALENDAR_SERVICE).filter((e) => e.isActive);

function reminderOf({ data }: ConfigEntry): number | undefined {
  const minutes = data.reminder_minutes;
  if (minutes === undefined || minutes === null || minutes === '') return undefined;
  return Number.isInteger(Number(minutes)) && Number(minutes) >= 0 ? Number(minutes) : undefined;
}

function readAddress(value: unknown): string {
  const address = typeof value === 'string' ? value.trim().replace(/^webcals?:/i, 'https:') : '';
  if (!address) throw new SubscriptionError('The address is missing. Enter it again.');
  if (!URL.canParse(address) || new URL(address).protocol !== 'https:') {
    throw new SubscriptionError('The address has to start with https://');
  }
  return address;
}

interface Calendar {
  events: IcsEvent[];
  complete: boolean;
  from: Date;
}

/** Reads the calendar. No error says the address, because errors are logged and shown. */
async function load(address: string, now: Date): Promise<Calendar> {
  let body: string;
  try {
    body = (await download(address, MAX_BYTES)).data.toString('utf8');
  } catch (error) {
    const reason = /HTTP \d+|too large \(.*?\)/i.exec(getErrorMessage(error))?.[0];
    if (/HTTP 40[134]|HTTP 410/.test(reason ?? '')) {
      throw new SubscriptionError(
        `The calendar refused the address (${reason}). It may have been reset: copy it again.`
      );
    }
    throw new SubscriptionError(
      `The calendar could not be reached${reason ? ` (${reason})` : ''}.`
    );
  }
  const from = new Date(now.getTime() - PAST_MS);
  try {
    return { from, ...readIcs(body, from, new Date(now.getTime() + FUTURE_MS)) };
  } catch (error) {
    log.warn('Could not read a calendar', { error: getErrorMessage(error) });
    throw new SubscriptionError(
      'This address does not give a calendar. In Google Calendar, take the “Secret address in iCal format”.'
    );
  }
}

async function store(
  entry: ConfigEntry,
  { from, events, complete }: Calendar,
  now: Date
): Promise<boolean> {
  const source = sourceOf(entry.id);
  const changes = await new CalendarRepository(LOCAL_OWNER_ID).replaceSubscribed(
    source,
    // What could not be read is not gone.
    complete ? from : undefined,
    events.map(({ key, ...event }) => ({
      ...event,
      // The same id at every sync, so that a reminder is not sent again.
      id: `ical-${createHash('sha256').update(`${source}\n${key}`).digest('hex').slice(0, 32)}`,
      externalId: key,
      category: entry.label,
      reminderMinutes: reminderOf(entry),
    }))
  );
  await setState(entry.id, {
    at: now.getTime(),
    events: events.length,
    error: complete
      ? undefined
      : 'Some events could not be read. The calendar may have too many repeating events. Some entries may be missing or old.',
  });
  return changes > 0;
}

async function setState(id: string, state: SyncState | undefined): Promise<void> {
  const { [id]: _old, ...others } = states();
  await settingsRepo.set(STATE_KEY, state ? { ...others, [id]: state } : others);
}

function tellPages(): void {
  wsGateway.broadcast('data:changed', { entity: 'calendar', action: 'updated' });
}

let running: Promise<void> | undefined;

async function sync(all: boolean, now: Date): Promise<void> {
  // Without the service, the settings are not loaded, and "no calendar" would mean nothing.
  if (!configServicesRepo.getByName(CALENDAR_SERVICE)) return;
  const entries = activeEntries();
  let changed =
    (await new CalendarRepository(LOCAL_OWNER_ID).deleteSubscribedExcept(
      entries.map(({ id }) => sourceOf(id))
    )) > 0;

  for (const entry of entries) {
    const last = states()[entry.id];
    if (!all && last && now.getTime() - last.at < SYNC_EVERY_MS) continue;
    try {
      const calendar = await load(readAddress(entry.data.url), now);
      // The owner may have removed it while it was read.
      if (!activeEntries().some(({ id }) => id === entry.id)) continue;
      changed = (await store(entry, calendar, now)) || changed;
    } catch (error) {
      const known = error instanceof SubscriptionError;
      log.warn('A calendar was not synced', { calendar: entry.id, error: getErrorMessage(error) });
      // The events of the last time stay.
      await setState(entry.id, {
        at: now.getTime(),
        events: last?.events ?? 0,
        error: known ? error.message : 'The events could not be stored. See the log.',
      });
    }
  }
  if (changed) tellPages();
}

/** Reads the calendars whose time has come, or all of them. Never two at a time. */
export async function syncCalendars({ all = false, now = new Date() } = {}): Promise<void> {
  while (running) {
    await running;
    if (!all) return;
  }
  running = sync(all, now).finally(() => {
    running = undefined;
  });
  await running;
}

export function listSubscriptions(): CalendarSubscription[] {
  const state = states();
  return activeEntries().map((entry) => ({
    id: entry.id,
    name: entry.label,
    reminderMinutes: reminderOf(entry),
    events: state[entry.id]?.events ?? 0,
    lastSync: state[entry.id] && new Date(state[entry.id]!.at).toISOString(),
    error: state[entry.id]?.error,
  }));
}

const pendingSubscriptions = new Set<string>();

/** Reads the calendar first: an address that does not work is not kept. */
export async function subscribe(
  input: { url: string; name: string; reminderMinutes?: number },
  now = new Date()
): Promise<CalendarSubscription> {
  const url = readAddress(input.url);
  if (pendingSubscriptions.has(url) || activeEntries().some(({ data }) => data.url === url)) {
    throw new SubscriptionError('This calendar is there already.');
  }
  pendingSubscriptions.add(url);
  try {
    const calendar = await load(url, now);
    const entry = await configServicesRepo.createEntry(CALENDAR_SERVICE, {
      label: input.name,
      data: { url, reminder_minutes: input.reminderMinutes },
    });
    await store(entry, calendar, now);
    tellPages();
    return listSubscriptions().find(({ id }) => id === entry.id)!;
  } finally {
    pendingSubscriptions.delete(url);
  }
}

/** Forgets the address and takes the copied events out. False when there is no such calendar. */
export async function unsubscribe(id: string): Promise<boolean> {
  const entries = configServicesRepo.getEntries(CALENDAR_SERVICE);
  const entry = entries.find((e) => e.id === id);
  if (!entry) return false;
  // The default entry can only go when another one takes its place.
  const next = entries.find((e) => e.id !== id && e.isActive);
  if (entry.isDefault && next) await configServicesRepo.setDefaultEntry(CALENDAR_SERVICE, next.id);
  if (!(await configServicesRepo.deleteEntry(id))) return false;
  await setState(id, undefined);
  await new CalendarRepository(LOCAL_OWNER_ID).deleteSubscribedExcept(
    activeEntries().map((e) => sourceOf(e.id))
  );
  tellPages();
  return true;
}

let timer: ReturnType<typeof setInterval> | undefined;

const tick = () =>
  void syncCalendars().catch((error: unknown) =>
    log.warn('Syncing calendars failed', { error: getErrorMessage(error) })
  );

export function startCalendarSync(): void {
  if (timer) return;
  timer = setInterval(tick, LOOK_EVERY_MS);
  timer.unref();
  tick();
}

export function stopCalendarSync(): void {
  clearInterval(timer);
  timer = undefined;
}
