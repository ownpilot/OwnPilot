import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../db/repositories/settings/index.js', () => ({
  settingsRepo: {
    get: (key: string) => store.get(key) ?? null,
    set: async (key: string, value: unknown) => void store.set(key, value),
  },
}));

const rows = vi.hoisted(() => ({
  tasks: [] as unknown[],
  events: [] as unknown[],
  habits: [] as unknown[],
}));
const bounds = vi.hoisted(() => vi.fn());
vi.mock('../db/repositories/tasks.js', () => ({
  TasksRepository: class {
    getDueReminders = async (since: Date, now: Date) => {
      bounds(since, now);
      return rows.tasks;
    };
  },
}));
vi.mock('../db/repositories/calendar.js', () => ({
  ALL_DAY_REMINDER_HOUR: 9,
  CalendarRepository: class {
    getDueReminders = async () => rows.events;
  },
}));
vi.mock('../db/repositories/habits.js', () => ({
  HabitsRepository: class {
    getTodayHabits = async () => rows.habits;
  },
}));

const notifyOwner = vi.hoisted(() => vi.fn());
vi.mock('./notification-router.js', () => ({ notifyOwner }));

const at = (hour: number, minute = 0, day = 28) => new Date(2026, 11, day, hour, minute, 20);
const texts = () => notifyOwner.mock.calls.map(([text]) => text);

const task = { id: 't1', title: 'Call mom', reminderAt: '2026-12-28T15:00:00' };
const event = {
  id: 'e1',
  title: 'Dentist',
  startTime: '2026-12-28T16:00:00.000Z',
  reminderMinutes: 30,
  location: 'Main Street 5',
  allDay: false,
};
const habit = {
  id: 'h1',
  name: 'Drink water',
  reminderTime: '15:00',
  targetCount: 8,
  todayCount: 2,
  unit: 'glasses',
  completedToday: false,
};

let sendDueReminders: (now?: Date) => Promise<void>;
/** What stays after a restart is the database only. */
async function restart(): Promise<void> {
  vi.resetModules();
  ({ sendDueReminders } = await import('./reminders.js'));
}

describe('sendDueReminders', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    notifyOwner.mockReset().mockResolvedValue(['telegram']);
    store.clear();
    rows.tasks = rows.events = rows.habits = [];
    await restart();
  });

  it('tells what it is, when and where, also in quiet hours', async () => {
    rows.tasks = [{ ...task, dueDate: '2026-12-29' }];
    rows.events = [
      event,
      {
        ...event,
        id: 'e2',
        title: 'Flight',
        startTime: '2026-12-29T07:05:00.000Z',
        location: undefined,
      },
    ];
    rows.habits = [habit];
    await sendDueReminders(at(15, 30));
    expect(texts()).toEqual([
      '⏰ Call mom · 2026-12-29',
      '⏰ Dentist · 16:00 · Main Street 5',
      '⏰ Flight · 2026-12-29 07:05',
      '⏰ Drink water · 2/8 glasses',
    ]);
    expect(notifyOwner.mock.calls[0]![1]).toMatchObject({ priority: 'urgent', source: 'reminder' });
  });

  it('tells each once, also after a restart', async () => {
    rows.tasks = [task];
    rows.events = [event];
    rows.habits = [habit];
    await sendDueReminders(at(15, 30));
    await sendDueReminders(at(15, 31));
    await restart();
    await sendDueReminders(at(15, 32));
    expect(notifyOwner).toHaveBeenCalledTimes(3);
  });

  it('tells again when the time changes, and a habit again on the next day', async () => {
    rows.tasks = [task];
    rows.habits = [habit];
    await sendDueReminders(at(15));
    rows.tasks = [{ ...task, reminderAt: '2026-12-28T17:00:00' }];
    await sendDueReminders(at(17));
    expect(texts()).toHaveLength(3);
    rows.tasks = [];
    await sendDueReminders(at(15, 0, 29));
    expect(texts()).toHaveLength(4);
  });

  it('looks back one day for tasks that were missed while the gateway was off', async () => {
    await sendDueReminders(at(15));
    expect(bounds).toHaveBeenCalledWith(at(15, 0, 27), at(15));
  });

  it('tries again later when nobody was reached', async () => {
    rows.tasks = [task];
    notifyOwner.mockResolvedValue([]);
    await sendDueReminders(at(15));
    await sendDueReminders(at(15, 1));
    expect(notifyOwner).toHaveBeenCalledTimes(1);
    notifyOwner.mockResolvedValue(['web']);
    await sendDueReminders(at(15, 6));
    await sendDueReminders(at(15, 12));
    expect(notifyOwner).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['before its time', { ...habit, reminderTime: '18:30' }],
    ['when it is done', { ...habit, completedToday: true }],
    ['without a time', { ...habit, reminderTime: undefined }],
    ['with a time that is none', { ...habit, reminderTime: 'noon' }],
  ])('says nothing about a habit %s', async (_, row) => {
    rows.habits = [row];
    await sendDueReminders(at(15));
    expect(notifyOwner).not.toHaveBeenCalled();
  });

  it('reads a habit time without its zero', async () => {
    rows.habits = [{ ...habit, reminderTime: '9:00' }];
    await sendDueReminders(at(8, 59));
    expect(notifyOwner).not.toHaveBeenCalled();
    await sendDueReminders(at(9));
    expect(notifyOwner).toHaveBeenCalledTimes(1);
  });

  it('forgets what cannot be due any more', async () => {
    rows.tasks = [task];
    await sendDueReminders(at(15));
    rows.tasks = [{ ...task, id: 't2', reminderAt: '2026-12-30T10:00:00' }];
    await sendDueReminders(at(10, 0, 30));
    expect(Object.keys(store.get('reminders_sent') as object)).toEqual([
      'task:t2:2026-12-30T10:00:00',
    ]);
  });
});
