/**
 * Reminds the owner of tasks, calendar events and habits when their time has
 * come. The trigger engine calls `sendDueReminders()` at each poll.
 *
 * The rows are the only plan: nothing has to be kept in step when one is
 * changed or deleted. A setting holds what was sent, so that a restart does not
 * send it again. The time is part of the key: with a new time, an entry counts again.
 */

import { settingsRepo } from '../db/repositories/settings/index.js';
import { ALL_DAY_REMINDER_HOUR, CalendarRepository } from '../db/repositories/calendar.js';
import { HabitsRepository } from '../db/repositories/habits.js';
import { TasksRepository } from '../db/repositories/tasks.js';
import { LOCAL_OWNER_ID, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from '../config/defaults.js';
import { getErrorMessage } from '../utils/common.js';
import { fromWallClock, toWallClock } from '../utils/wall-clock.js';
import { getLog } from './log.js';
import { notifyOwner } from './notification-router.js';

const log = getLog('Reminders');

const SENT_KEY = 'reminders_sent';

/** What was missed while the gateway was off is still worth telling for so long. */
const TASK_GRACE_MS = MS_PER_DAY;
const EVENT_GRACE_MS = 30 * MS_PER_MINUTE;
/** Pause before the next try when nobody was reached. */
const RETRY_MS = 5 * MS_PER_MINUTE;

interface Due {
  key: string;
  text: string;
  /** Not due any more after this: then the key can be forgotten, too */
  until: number;
}

const lastTry = new Map<string, number>();
let running = false;

/** "15:00" today, "2026-12-29 15:00" on another day. */
function timeOf(clock: string, now: Date): string {
  const [day, time] = clock.split('T');
  const today = toWallClock(now).startsWith(day!);
  return today ? time!.slice(0, 5) : `${day} ${time!.slice(0, 5)}`;
}

async function dueTasks(now: Date): Promise<Due[]> {
  const tasks = await new TasksRepository(LOCAL_OWNER_ID).getDueReminders(
    new Date(now.getTime() - TASK_GRACE_MS),
    now
  );
  return tasks.map((task) => ({
    key: `task:${task.id}:${task.reminderAt}`,
    text: ['⏰ ' + task.title, task.dueDate?.replace('T', ' ').slice(0, 16)]
      .filter(Boolean)
      .join(' · '),
    until: fromWallClock(task.reminderAt!).getTime() + TASK_GRACE_MS,
  }));
}

async function dueEvents(now: Date): Promise<Due[]> {
  const events = await new CalendarRepository(LOCAL_OWNER_ID).getDueReminders(
    new Date(now.getTime() - EVENT_GRACE_MS),
    now
  );
  return events.map((event) => {
    const when = timeOf(event.startTime, now);
    return {
      key: `event:${event.id}:${event.startTime}:${event.reminderMinutes}`,
      text: [
        '⏰ ' + event.title,
        event.allDay ? event.startTime.slice(0, 10) : when,
        event.location,
      ]
        .filter(Boolean)
        .join(' · '),
      until:
        fromWallClock(event.startTime).getTime() +
        (event.allDay ? ALL_DAY_REMINDER_HOUR * MS_PER_HOUR : 0) +
        EVENT_GRACE_MS,
    };
  });
}

async function dueHabits(now: Date): Promise<Due[]> {
  const [day, time] = toWallClock(now).split('T') as [string, string];
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const habits = await new HabitsRepository(LOCAL_OWNER_ID).getTodayHabits();
  return habits
    .filter((h) => {
      const at = h.reminderTime?.padStart(5, '0');
      return !h.completedToday && at && /^\d\d:\d\d/.test(at) && at.slice(0, 5) <= time;
    })
    .map((h) => ({
      key: `habit:${h.id}:${day}:${h.reminderTime}`,
      text: [
        '⏰ ' + h.name,
        h.targetCount > 1 && `${h.todayCount}/${h.targetCount} ${h.unit ?? ''}`.trim(),
      ]
        .filter(Boolean)
        .join(' · '),
      until: midnight,
    }));
}

/** Tells the owner what is due and was not told yet. Never rejects. */
export async function sendDueReminders(now = new Date()): Promise<void> {
  if (running) return;
  running = true;
  try {
    const due: Due[] = [];
    for (const find of [dueTasks, dueEvents, dueHabits]) {
      try {
        due.push(...(await find(now)));
      } catch (error) {
        log.warn('Could not look for reminders', { error: getErrorMessage(error) });
      }
    }
    const time = now.getTime();
    for (const [key, at] of lastTry) if (time - at >= RETRY_MS) lastTry.delete(key);

    for (const { key, text, until } of due) {
      const sent = settingsRepo.get<Record<string, number>>(SENT_KEY) ?? {};
      if (sent[key] !== undefined || lastTry.has(key)) continue;
      lastTry.set(key, time);
      // The owner asked for it at this time, so it goes through quiet hours.
      const arrived = await notifyOwner(text, {
        source: 'reminder',
        priority: 'urgent',
        type: 'info',
      });
      if (arrived.length === 0) continue;
      const kept = Object.entries(sent).filter(([, end]) => end > time);
      await settingsRepo.set(SENT_KEY, { ...Object.fromEntries(kept), [key]: until });
      lastTry.delete(key);
    }
  } catch (error) {
    log.error('Sending reminders failed', { error: getErrorMessage(error) });
  } finally {
    running = false;
  }
}
