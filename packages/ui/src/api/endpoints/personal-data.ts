/**
 * Personal Data API Endpoints
 *
 * Notes, Bookmarks, Contacts, Calendar, Goals, Memories, Triggers
 */

import { apiClient } from '../client';
import type {
  Note,
  BookmarkItem,
  Capture,
  CaptureTarget,
  Contact,
  CalendarEvent,
  CalendarSubscription,
  Goal,
  GoalStep,
  Memory,
  Trigger,
  TriggerHistoryParams,
  PaginatedHistory,
} from '../types';

// ---- Notes ----

export const notesApi = {
  list: (params?: Record<string, string>) => apiClient.get<Note[]>('/notes', { params }),
  create: (body: Record<string, unknown>) => apiClient.post<Note>('/notes', body),
  update: (id: string, body: Record<string, unknown>) =>
    apiClient.patch<Note>(`/notes/${id}`, body),
  delete: (id: string) => apiClient.delete<void>(`/notes/${id}`),
  pin: (id: string) => apiClient.post<void>(`/notes/${id}/pin`),
};

// ---- Bookmarks ----

export const bookmarksApi = {
  list: (params?: Record<string, string>) =>
    apiClient.get<BookmarkItem[]>('/bookmarks', { params }),
  create: (body: Record<string, unknown>) => apiClient.post<BookmarkItem>('/bookmarks', body),
  update: (id: string, body: Record<string, unknown>) =>
    apiClient.patch<BookmarkItem>(`/bookmarks/${id}`, body),
  delete: (id: string) => apiClient.delete<void>(`/bookmarks/${id}`),
  favorite: (id: string) => apiClient.post<void>(`/bookmarks/${id}/favorite`),
};

// ---- Contacts ----

export const contactsApi = {
  list: (params?: Record<string, string>) => apiClient.get<Contact[]>('/contacts', { params }),
  create: (body: Record<string, unknown>) => apiClient.post<Contact>('/contacts', body),
  update: (id: string, body: Record<string, unknown>) =>
    apiClient.patch<Contact>(`/contacts/${id}`, body),
  delete: (id: string) => apiClient.delete<void>(`/contacts/${id}`),
  favorite: (id: string) => apiClient.post<void>(`/contacts/${id}/favorite`),
};

// ---- Habits ----

export interface Habit {
  id: string;
  name: string;
  description?: string;
  frequency: string;
  targetDays: number[];
  targetCount: number;
  unit?: string;
  category?: string;
  reminderTime?: string;
  isArchived: boolean;
  streakCurrent: number;
  streakLongest: number;
  totalCompletions: number;
  createdAt: string;
  updatedAt: string;
}

export interface HabitWithTodayStatus extends Habit {
  completedToday: boolean;
  todayCount: number;
}

interface HabitLog {
  id: string;
  habitId: string;
  date: string;
  count: number;
  notes?: string;
  loggedAt: string;
}

export const habitsApi = {
  list: (params?: { archived?: string; category?: string }) =>
    apiClient.get<{ habits: Habit[]; count: number }>('/habits', { params }),
  getToday: () =>
    apiClient.get<{
      total: number;
      completed: number;
      percentage: number;
      habits: HabitWithTodayStatus[];
    }>('/habits/today'),
  categories: () => apiClient.get<{ categories: string[] }>('/habits/categories'),
  get: (id: string) => apiClient.get<{ habit: Habit }>(`/habits/${id}`),
  create: (body: Record<string, unknown>) => apiClient.post<Habit>('/habits', body),
  update: (id: string, body: Record<string, unknown>) =>
    apiClient.patch<Habit>(`/habits/${id}`, body),
  delete: (id: string) => apiClient.delete<void>(`/habits/${id}`),
  archive: (id: string) => apiClient.post<Habit>(`/habits/${id}/archive`),
  log: (id: string, body?: Record<string, unknown>) =>
    apiClient.post<HabitLog>(`/habits/${id}/log`, body ?? {}),
  getLogs: (id: string, params?: Record<string, string>) =>
    apiClient.get<{ logs: HabitLog[]; count: number }>(`/habits/${id}/logs`, { params }),
  getStats: (id: string) => apiClient.get<Record<string, unknown>>(`/habits/${id}`),
};

// ---- Calendar ----

/** An event of the gateway: one date-time for each end, in the time of the user although it ends in "Z". */
type StoredEvent = Omit<
  CalendarEvent,
  'startDate' | 'endDate' | 'startTime' | 'endTime' | 'isAllDay'
> & { startTime: string; endTime?: string; allDay: boolean };

/** Splits the date-times into the days and times that the forms work with. */
function toCalendarEvent({ startTime, endTime, allDay, ...event }: StoredEvent): CalendarEvent {
  return {
    ...event,
    isAllDay: allDay,
    startDate: startTime.slice(0, 10),
    startTime: allDay ? undefined : startTime.slice(11, 16),
    endDate: endTime?.slice(0, 10),
    endTime: allDay ? undefined : endTime?.slice(11, 16),
  };
}

export const calendarApi = {
  list: async (params?: Record<string, string>) =>
    (await apiClient.get<StoredEvent[]>('/calendar', { params })).map(toCalendarEvent),
  create: async (body: Record<string, unknown>) =>
    toCalendarEvent(await apiClient.post<StoredEvent>('/calendar', body)),
  update: async (id: string, body: Record<string, unknown>) =>
    toCalendarEvent(await apiClient.patch<StoredEvent>(`/calendar/${id}`, body)),
  delete: (id: string) => apiClient.delete<void>(`/calendar/${id}`),
  subscriptions: () => apiClient.get<CalendarSubscription[]>('/calendar/subscriptions'),
  subscribe: (body: { url: string; name: string; reminderMinutes?: number }) =>
    apiClient.post<CalendarSubscription>('/calendar/subscriptions', body),
  syncSubscriptions: () =>
    apiClient.post<CalendarSubscription[]>('/calendar/subscriptions/sync', {}),
  unsubscribe: (id: string) => apiClient.delete<void>(`/calendar/subscriptions/${id}`),
};

// ---- Goals ----

export const goalsApi = {
  list: (params?: Record<string, string>) => apiClient.get<{ goals: Goal[] }>('/goals', { params }),
  create: (data: Record<string, unknown>) => apiClient.post<Goal>('/goals', data),
  delete: (id: string) => apiClient.delete<void>(`/goals/${id}`),
  update: (id: string, data: Record<string, unknown>) =>
    apiClient.patch<Goal>(`/goals/${id}`, data),
  steps: (id: string) => apiClient.get<{ steps: GoalStep[] }>(`/goals/${id}/steps`),
  updateStep: (goalId: string, stepId: string, data: Record<string, unknown>) =>
    apiClient.patch<GoalStep>(`/goals/${goalId}/steps/${stepId}`, data),
};

// ---- Memories ----

export const memoriesApi = {
  list: (params?: Record<string, string>) =>
    apiClient.get<{ memories: Memory[] }>('/memories', { params }),
  /** POST /memories wraps the row; `deduplicated` = an existing similar memory was boosted instead. */
  create: (data: Record<string, unknown>) =>
    apiClient.post<{ memory: Memory; message: string; deduplicated?: boolean }>('/memories', data),
  update: (id: string, data: Record<string, unknown>) =>
    apiClient.patch<Memory>(`/memories/${id}`, data),
  delete: (id: string) => apiClient.delete<void>(`/memories/${id}`),
};

// ---- Captures ----

export const capturesApi = {
  inbox: () =>
    apiClient.get<{ inbox: Capture[]; totalUnprocessed: number }>('/captures/inbox', {
      params: { limit: '50' },
    }),
  create: (body: { content: string }) =>
    apiClient.post<{ capture: Capture; inboxCount: number }>('/captures', body),
  process: (id: string, processedAsType: CaptureTarget) =>
    apiClient.post<{ capture: Capture; message: string }>(`/captures/${id}/process`, {
      processedAsType,
    }),
  delete: (id: string) => apiClient.delete<void>(`/captures/${id}`),
};

// ---- Triggers ----

export const triggersApi = {
  list: (params?: Record<string, string>) =>
    apiClient.get<{ triggers: Trigger[] }>('/triggers', { params }),
  history: (id: string, params?: TriggerHistoryParams) => {
    const p: Record<string, string> = {};
    if (params?.status) p.status = params.status;
    if (params?.from) p.from = params.from;
    if (params?.to) p.to = params.to;
    if (params?.limit != null) p.limit = String(params.limit);
    if (params?.offset != null) p.offset = String(params.offset);
    return apiClient.get<PaginatedHistory>(`/triggers/${id}/history`, {
      params: Object.keys(p).length ? p : undefined,
    });
  },
  delete: (id: string) => apiClient.delete<void>(`/triggers/${id}`),
  create: (data: Pick<Trigger, 'name' | 'type' | 'config' | 'action' | 'enabled'>) =>
    apiClient.post<Trigger>('/triggers', data),
  update: (id: string, data: Record<string, unknown>) =>
    apiClient.patch<Trigger>(`/triggers/${id}`, data),
  fire: (id: string) => apiClient.post<Record<string, unknown>>(`/triggers/${id}/fire`),
  stats: () => apiClient.get<Record<string, unknown>>('/triggers/stats'),
  globalHistory: (params?: TriggerHistoryParams) => {
    const p: Record<string, string> = {};
    if (params?.status) p.status = params.status;
    if (params?.triggerId) p.triggerId = params.triggerId;
    if (params?.from) p.from = params.from;
    if (params?.to) p.to = params.to;
    if (params?.limit != null) p.limit = String(params.limit);
    if (params?.offset != null) p.offset = String(params.offset);
    return apiClient.get<PaginatedHistory>('/triggers/history', {
      params: Object.keys(p).length ? p : undefined,
    });
  },
  due: () => apiClient.get<{ triggers: Trigger[]; count: number }>('/triggers/due'),
  engineStatus: () => apiClient.get<{ running: boolean }>('/triggers/engine/status'),
  engineStart: () =>
    apiClient.post<{ running: boolean; message: string }>('/triggers/engine/start'),
  engineStop: () => apiClient.post<{ running: boolean; message: string }>('/triggers/engine/stop'),
};
