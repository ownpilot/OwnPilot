// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { CalendarPage } from '../pages/CalendarPage';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { localDayString } from '../utils/formatters';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  subscriptions: vi.fn(),
  subscribe: vi.fn(),
  syncSubscriptions: vi.fn(),
  unsubscribe: vi.fn(),
}));
vi.mock('../api', async (original) => ({ ...(await original<object>()), calendarApi: api }));
vi.mock('../hooks/useWebSocket', () => ({ useGateway: () => ({ subscribe: () => () => {} }) }));
vi.mock('./ConfirmDialog', () => ({ useDialog: () => ({ confirm: async () => true }) }));
const success = vi.hoisted(() => vi.fn());
vi.mock('./ToastProvider', () => ({ useToast: () => ({ success, error: vi.fn() }) }));

const google = { id: 'c1', name: 'Google', events: 12, lastSync: '2026-12-28T10:00:00Z' };
const event = (id: string, more = {}) => ({
  id,
  title: id,
  startDate: localDayString(),
  isAllDay: true,
  ...more,
});

let page: HTMLElement;
async function open() {
  page = render(
    <MemoryRouter>
      <CalendarPage />
    </MemoryRouter>
  );
  await flushAsyncUpdates();
}
async function click(find: string) {
  const button = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === find || b.getAttribute('aria-label') === find
  );
  await act(async () => button!.click());
  await flushAsyncUpdates();
}
function type(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('connected calendars', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.list.mockResolvedValue([]);
    api.subscriptions.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('connects a calendar with a reminder and loads its events', async () => {
    api.subscribe.mockResolvedValue(google);
    await open();
    await click('Connect Google');
    expect(document.querySelector('#calendar-url')!.getAttribute('type')).toBe('password');
    type('#calendar-url', ' https://calendar.google.com/x/basic.ics ');
    api.list.mockClear();
    await click('Connect');

    expect(api.subscribe).toHaveBeenCalledWith({
      url: 'https://calendar.google.com/x/basic.ics',
      name: 'Google',
      reminderMinutes: 10,
    });
    expect(success).toHaveBeenCalledWith('Google: 12 events');
    expect(api.list).toHaveBeenCalled();
  });

  it('says on the page which calendar is not up to date', async () => {
    api.subscriptions.mockResolvedValue([{ ...google, error: 'It was reset' }]);
    await open();
    expect(page.textContent).toContain('Not up to date: Google');
    await click('Calendars');
    expect(hasText(document.body, 'It was reset')).toBe(true);
    await click('Remove Google');
    expect(api.unsubscribe).toHaveBeenCalledWith('c1');
  });

  it('shows where a copy comes from and does not let it be changed', async () => {
    api.list.mockResolvedValue([
      event('Mine'),
      event('Copy', { externalSource: 'ical:c1', category: 'Google' }),
    ]);
    await open();
    expect(hasText(page, 'Google')).toBe(true);
    expect(page.querySelectorAll('[aria-label="Delete event"]')).toHaveLength(1);
  });

  it('shows an event that started earlier and still goes on under the first day', async () => {
    // A Monday, the first day of the week that the page shows.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 28, 12) });
    const day = (offset: number) => localDayString(new Date(Date.now() + offset * 86_400_000));
    api.list.mockResolvedValue([
      event('Holiday', { startDate: day(-20), endDate: day(3) }),
      event('Over at midnight', {
        startDate: day(-1),
        endDate: day(0),
        endTime: '00:00',
        isAllDay: false,
      }),
    ]);
    await open();
    expect(page.textContent).toContain('1 event today');
    expect(page.querySelectorAll('h4')).toHaveLength(1);
  });

  it('shows the events also when the calendars cannot be loaded', async () => {
    api.subscriptions.mockRejectedValue(new Error('offline'));
    api.list.mockResolvedValue([event('Mine')]);
    await open();
    expect(hasText(page, 'Mine')).toBe(true);
  });
});
