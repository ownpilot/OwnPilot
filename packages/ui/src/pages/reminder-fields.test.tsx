// @vitest-environment happy-dom
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => {
  const client = () => ({
    list: vi.fn(),
    create: vi.fn(async () => ({})),
    update: vi.fn(async () => ({})),
    delete: vi.fn(),
    complete: vi.fn(),
  });
  return { tasksApi: client(), calendarApi: client() };
});
vi.mock('../api', () => api);
vi.mock('../hooks/useWebSocket', () => ({ useGateway: () => ({ subscribe: () => () => {} }) }));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: true, onSkipHomeChange: vi.fn() }),
}));

import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { CalendarPage } from './CalendarPage';
import { TasksPage } from './TasksPage';

const el = <T extends Element>(selector: string) => document.querySelector(selector) as T;
async function open(page: React.ReactNode, title: string): Promise<void> {
  render(<MemoryRouter initialEntries={['/x?tab=calendar']}>{page}</MemoryRouter>);
  await flushAsyncUpdates();
  const item = [...document.querySelectorAll('span, p')].find((e) => e.textContent === title);
  await act(async () => (item as HTMLElement).click());
}
async function choose(id: string, value: string): Promise<void> {
  const field = el<HTMLInputElement | HTMLSelectElement>(id);
  const proto = Object.getPrototypeOf(field) as object;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(
      new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })
    );
  });
  await act(async () => {
    el('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('reminders in the forms', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const day = new Date().toLocaleDateString('sv');
    api.calendarApi.list.mockResolvedValue([
      {
        id: 'e1',
        title: 'Dentist',
        startDate: day,
        startTime: '16:00',
        isAllDay: false,
        reminderMinutes: 45,
      },
    ]);
    api.tasksApi.list.mockResolvedValue([
      {
        id: 't1',
        title: 'Call mom',
        status: 'pending',
        priority: 'normal',
        tags: [],
        reminderAt: '2026-12-28T15:00:00',
      },
    ]);
  });
  afterEach(cleanup);

  it('shows and changes the reminder of an event', async () => {
    await open(<CalendarPage />, 'Dentist');
    expect(el<HTMLSelectElement>('#reminder').value).toBe('45');
    await choose('#reminder', '60');
    expect(api.calendarApi.update).toHaveBeenCalledWith(
      'e1',
      expect.objectContaining({ reminders: [60] })
    );
  });

  it('takes the reminder of an event away', async () => {
    await open(<CalendarPage />, 'Dentist');
    await choose('#reminder', '');
    expect(api.calendarApi.update).toHaveBeenCalledWith(
      'e1',
      expect.objectContaining({ reminders: [] })
    );
  });

  it('shows, changes and takes away the reminder of a task', async () => {
    await open(<TasksPage />, 'Call mom');
    expect(hasText(document.body, '2026-12-28 15:00')).toBe(true);
    expect(el<HTMLInputElement>('#reminderAt').value).toBe('2026-12-28T15:00');
    await choose('#reminderAt', '');
    expect(api.tasksApi.update).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ reminderAt: null })
    );
  });
});
