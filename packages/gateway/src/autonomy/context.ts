/**
 * Pulse Context Gatherer
 *
 * Collects system state for the pulse evaluator. Each data source is
 * independently wrapped in try/catch so partial failures produce
 * zero-values rather than aborting the entire gather.
 */

import { getMemoryService, getGoalService } from '@ownpilot/core/services';
import { MS_PER_DAY } from '../config/defaults.js';
import type { CalendarEvent } from '../db/repositories/calendar.js';
import { getLog } from '../services/log.js';

const log = getLog('PulseContext');

// ============================================================================
// Types
// ============================================================================

export interface GoalSummary {
  id: string;
  title: string;
  progress: number;
  updatedAt: Date;
  dueDate: string | null;
}

export interface PulseContext {
  userId: string;
  gatheredAt: Date;
  timeContext: {
    hour: number;
    dayOfWeek: number;
    isWeekend: boolean;
  };
  goals: {
    active: GoalSummary[];
    stale: Array<{ id: string; title: string; daysSinceUpdate: number }>;
    upcoming: Array<{ id: string; title: string; daysUntilDue: number }>;
  };
  memories: {
    total: number;
    recentCount: number;
    avgImportance: number;
  };
  activity: {
    daysSinceLastActivity: number;
    hasRecentActivity: boolean;
  };
  systemHealth: {
    pendingApprovals: number;
    triggerErrors: number;
  };
  habits: {
    todayHabits: Array<{ name: string; completed: boolean; streak: number }>;
    todayProgress: number;
  };
  tasks: {
    overdue: Array<{ title: string; dueDate: string }>;
    dueToday: Array<{ title: string; priority: string }>;
  };
  calendar: {
    todayEvents: Array<{ title: string; startTime: string }>;
    tomorrowEvents: Array<{ title: string; startTime: string }>;
  };
  recentMemories: Array<{ content: string; type: string; importance: number }>;
  userLocation?: string;
}

// ============================================================================
// Gatherer
// ============================================================================

export async function gatherPulseContext(userId: string): Promise<PulseContext> {
  const now = new Date();
  const ctx: PulseContext = {
    userId,
    gatheredAt: now,
    timeContext: {
      hour: now.getHours(),
      dayOfWeek: now.getDay(),
      isWeekend: now.getDay() === 0 || now.getDay() === 6,
    },
    goals: { active: [], stale: [], upcoming: [] },
    memories: { total: 0, recentCount: 0, avgImportance: 0 },
    activity: { daysSinceLastActivity: 0, hasRecentActivity: true },
    systemHealth: { pendingApprovals: 0, triggerErrors: 0 },
    habits: { todayHabits: [], todayProgress: 0 },
    tasks: { overdue: [], dueToday: [] },
    calendar: { todayEvents: [], tomorrowEvents: [] },
    recentMemories: [],
  };

  // Gather all data sources in parallel, each wrapped in try/catch
  await Promise.all([
    gatherGoals(userId, now, ctx),
    gatherMemories(userId, ctx),
    gatherActivity(userId, now, ctx),
    gatherSystemHealth(userId, ctx),
    gatherHabits(userId, ctx),
    gatherTasks(userId, now, ctx),
    gatherCalendar(userId, now, ctx),
    gatherRecentMemories(userId, ctx),
    gatherUserLocation(userId, ctx),
  ]);

  return ctx;
}

// ============================================================================
// Data Source Gatherers
// ============================================================================

/**
 * The stored calendar day ('YYYY-MM-DD') of a TIMESTAMP day column. The pg
 * adapter returns TIMESTAMP as a Date whose UTC fields are the stored wall
 * clock (`new Date(str + 'Z')`), although repositories declare `string`.
 */
function storedDay(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

/** Whole calendar days from `fromDay` to `toDay` (both 'YYYY-MM-DD'; DST-free). */
function calendarDaysBetween(fromDay: string, toDay: string): number {
  const utc = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
  return Math.round((utc(toDay) - utc(fromDay)) / MS_PER_DAY);
}

/** 'YYYY-MM-DD HH:mm' of a stored calendar wall clock (ISO string or Date). */
function storedWallClock(value: unknown): string {
  const iso =
    value instanceof Date
      ? Number.isNaN(value.getTime())
        ? ''
        : value.toISOString()
      : typeof value === 'string'
        ? value
        : '';
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso) ? iso.slice(0, 16).replace('T', ' ') : iso;
}

async function gatherGoals(userId: string, now: Date, ctx: PulseContext): Promise<void> {
  try {
    const activeGoals = await getGoalService().listGoals(userId, { status: 'active', limit: 50 });

    ctx.goals.active = activeGoals.map((g) => ({
      id: g.id,
      title: g.title,
      progress: g.progress,
      updatedAt: g.updatedAt,
      dueDate: storedDay(g.dueDate),
    }));

    // Stale goals (not updated in >3 days)
    const threeDaysMs = 3 * MS_PER_DAY;
    ctx.goals.stale = activeGoals
      .filter((g) => now.getTime() - g.updatedAt.getTime() > threeDaysMs)
      .map((g) => ({
        id: g.id,
        title: g.title,
        daysSinceUpdate: Math.floor((now.getTime() - g.updatedAt.getTime()) / MS_PER_DAY),
      }));

    // Upcoming deadlines (due today .. 7 days out). due_date is a LOCAL day
    // (TIMESTAMP at 00:00), so count calendar days from the local today —
    // comparing it as an instant against `now` dropped tomorrow's goals in
    // UTC− evenings and was a day short everywhere else.
    const today = localDayString(now);
    ctx.goals.upcoming = activeGoals.flatMap((g) => {
      const dueDay = storedDay(g.dueDate);
      if (!dueDay) return [];
      const daysUntilDue = calendarDaysBetween(today, dueDay);
      return daysUntilDue >= 0 && daysUntilDue <= 7
        ? [{ id: g.id, title: g.title, daysUntilDue }]
        : [];
    });
  } catch (error) {
    log.debug('Failed to gather goals', { error: String(error) });
  }
}

async function gatherMemories(userId: string, ctx: PulseContext): Promise<void> {
  try {
    const stats = await getMemoryService().getStats(userId);
    ctx.memories.total = stats.total;
    ctx.memories.recentCount = stats.recentCount ?? 0;
    ctx.memories.avgImportance = stats.avgImportance ?? 0;
  } catch (error) {
    log.debug('Failed to gather memories', { error: String(error) });
  }
}

async function gatherActivity(userId: string, now: Date, ctx: PulseContext): Promise<void> {
  try {
    // Check last conversation activity via DB
    const { createConversationsRepository } =
      await import('../db/repositories/chat/conversations.js');
    const convRepo = createConversationsRepository();
    const recent = await convRepo.getAll(userId, 1, 0);
    if (recent.length > 0) {
      const lastConv = recent[0]!;
      const lastActivity = lastConv.updatedAt;
      const daysSince = Math.floor((now.getTime() - lastActivity.getTime()) / MS_PER_DAY);
      ctx.activity.daysSinceLastActivity = daysSince;
      ctx.activity.hasRecentActivity = daysSince < 2;
    } else {
      ctx.activity.daysSinceLastActivity = 999;
      ctx.activity.hasRecentActivity = false;
    }
  } catch (error) {
    log.debug('Failed to gather activity', { error: String(error) });
    ctx.activity.daysSinceLastActivity = 0;
    ctx.activity.hasRecentActivity = true;
  }
}

async function gatherSystemHealth(_userId: string, ctx: PulseContext): Promise<void> {
  try {
    // Check pending approvals
    const { getApprovalManager } = await import('./approvals.js');
    const approvalMgr = getApprovalManager();
    const pending = approvalMgr.getPendingActions(_userId);
    ctx.systemHealth.pendingApprovals = pending.length;
  } catch {
    // Approval manager may not be initialized
  }

  try {
    // Check trigger errors in last 24h
    const { createTriggersRepository } = await import('../db/repositories/triggers.js');
    const triggersRepo = createTriggersRepository(_userId);
    const oneDayAgo = new Date(Date.now() - MS_PER_DAY);
    const { total } = await triggersRepo.getRecentHistory({
      status: 'failure',
      from: oneDayAgo.toISOString(),
      limit: 1,
    });
    ctx.systemHealth.triggerErrors = total;
  } catch {
    // Triggers repo may not be available
  }
}

async function gatherHabits(userId: string, ctx: PulseContext): Promise<void> {
  try {
    const { createHabitsRepository } = await import('../db/repositories/habits.js');
    const habitsRepo = createHabitsRepository(userId);
    const progress = await habitsRepo.getTodayProgress();

    ctx.habits.todayHabits = progress.habits.map((h) => ({
      name: h.name,
      completed: h.completedToday,
      streak: h.streakCurrent,
    }));
    ctx.habits.todayProgress = progress.percentage;
  } catch (error) {
    log.debug('Failed to gather habits', { error: String(error) });
  }
}

/** Local-day 'YYYY-MM-DD' string — the storage basis of task dueDates and
 * calendar startTimes. Comparisons against those values MUST use this basis,
 * never toISOString() (UTC): in UTC+ timezones the UTC date lags the local
 * date for |offset| hours after local midnight. */
function localDayString(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

async function gatherTasks(userId: string, now: Date, ctx: PulseContext): Promise<void> {
  try {
    const { TasksRepository } = await import('../db/repositories/index.js');
    const tasksRepo = new TasksRepository(userId);
    const today = localDayString(now);
    // Previous CALENDAR day — `now - 24h` is not that across a DST change.
    const yesterday = localDayString(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
    );

    const [dueToday, overdue] = await Promise.all([
      tasksRepo.list({
        status: ['pending', 'in_progress'],
        dueAfter: today,
        dueBefore: today,
        limit: 20,
      }),
      tasksRepo.list({
        status: ['pending', 'in_progress'],
        dueBefore: yesterday,
        limit: 20,
      }),
    ]);

    ctx.tasks.dueToday = dueToday.map((t) => ({
      title: t.title,
      priority: t.priority,
    }));
    ctx.tasks.overdue = overdue.map((t) => ({
      title: t.title,
      dueDate: t.dueDate ?? '',
    }));
  } catch (error) {
    log.debug('Failed to gather tasks', { error: String(error) });
  }
}

async function gatherCalendar(userId: string, now: Date, ctx: PulseContext): Promise<void> {
  try {
    const { CalendarRepository } = await import('../db/repositories/index.js');
    const { SUBSCRIPTION_SOURCE } = await import('../db/repositories/calendar.js');
    const calendarRepo = new CalendarRepository(userId);

    // Whole LOCAL days on the stored wall-clock basis. "Tomorrow" used to be
    // getUpcoming(1) = now..now+24h, which can never hold tomorrow's events
    // later than the current time of day.
    const tomorrowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const tomorrowEnd = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      23,
      59,
      59,
      999
    );
    const [todayEvents, tomorrowEvents] = await Promise.all([
      calendarRepo.getToday(),
      calendarRepo.getByDateRange(tomorrowStart, tomorrowEnd),
    ]);

    const toSummary = (e: CalendarEvent) => ({
      // Anybody can send an invitation, and Pulse works without its owner: it gets
      // no text of others in its prompt.
      title: e.externalSource?.startsWith(SUBSCRIPTION_SOURCE)
        ? `an event of the calendar "${e.category}"`
        : e.title,
      startTime: storedWallClock(e.startTime),
    });
    ctx.calendar.todayEvents = todayEvents.map(toSummary);
    ctx.calendar.tomorrowEvents = tomorrowEvents.map(toSummary);
  } catch (error) {
    log.debug('Failed to gather calendar', { error: String(error) });
  }
}

async function gatherRecentMemories(userId: string, ctx: PulseContext): Promise<void> {
  try {
    const memories = await getMemoryService().getImportantMemories(userId, {
      threshold: 0.5,
      limit: 10,
    });

    ctx.recentMemories = memories.map((m) => ({
      content: m.content,
      type: m.type,
      importance: m.importance,
    }));
  } catch (error) {
    log.debug('Failed to gather recent memories', { error: String(error) });
  }
}

async function gatherUserLocation(userId: string, ctx: PulseContext): Promise<void> {
  try {
    const memories = await getMemoryService().searchMemories(userId, 'location city', {
      limit: 3,
    });
    const locationMemory = memories.find(
      (m) => m.type === 'preference' || m.content.toLowerCase().includes('location')
    );
    if (locationMemory) {
      ctx.userLocation = locationMemory.content;
    }
  } catch (error) {
    log.debug('Failed to gather user location', { error: String(error) });
  }
}
