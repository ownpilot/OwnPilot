import { useState } from 'react';
import { calendarApi } from '../api';
import type { CalendarSubscription } from '../api';
import { Modal } from './Modal';
import { useDialog } from './ConfirmDialog';
import { useToast } from './ToastProvider';
import { AlertTriangle, RefreshCw, Trash2 } from './icons';

const REMINDERS = [
  ['', 'None'],
  ['0', 'When it starts'],
  ['10', '10 minutes before'],
  ['30', '30 minutes before'],
  ['60', '1 hour before'],
] as const;

const inputClass =
  'w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50';
const labelClass =
  'block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1';

interface Props {
  subscriptions: CalendarSubscription[];
  /** Called after each change, to load the calendars and the events again */
  onChange: () => void;
  onClose: () => void;
}

/** Adds, syncs and removes calendars of other services, such as Google. */
export function CalendarSubscriptionsModal({ subscriptions, onChange, onClose }: Props) {
  const { confirm } = useDialog();
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('Google');
  const [reminder, setReminder] = useState('10');
  const [busy, setBusy] = useState(false);

  /** Errors are shown by the API client. */
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
      onChange();
    } catch {
      // Shown already
    } finally {
      setBusy(false);
    }
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const added = await calendarApi.subscribe({
        url: url.trim(),
        name: name.trim(),
        reminderMinutes: reminder === '' ? undefined : Number(reminder),
      });
      toast.success(`${added.name}: ${added.events} events`);
      setUrl('');
    });
  };

  const remove = async ({ id, name: calendar }: CalendarSubscription) => {
    const message = `Remove "${calendar}" and its events from OwnPilot? The calendar itself stays as it is.`;
    if (!(await confirm({ message, variant: 'danger' }))) return;
    await run(() => calendarApi.unsubscribe(id));
  };

  return (
    <Modal onClose={onClose} title="Connected calendars" size="lg">
      <div className="space-y-6">
        {subscriptions.length > 0 && (
          <div className="space-y-2">
            {subscriptions.map((calendar) => (
              <div
                key={calendar.id}
                className="flex items-start gap-3 p-3 bg-bg-secondary dark:bg-dark-bg-secondary border border-border dark:border-dark-border rounded-lg"
              >
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-text-primary dark:text-dark-text-primary">
                    {calendar.name}
                  </p>
                  <p className="text-xs text-text-muted dark:text-dark-text-muted">
                    {calendar.events} events
                    {calendar.lastSync &&
                      ` · read ${new Date(calendar.lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
                  </p>
                  {calendar.error && (
                    <p className="flex items-start gap-1 mt-1 text-sm text-error">
                      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                      {calendar.error}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void remove(calendar)}
                  disabled={busy}
                  aria-label={`Remove ${calendar.name}`}
                  className="p-1 text-text-muted dark:text-dark-text-muted hover:text-error transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => void run(async () => void (await calendarApi.syncSubscriptions()))}
              disabled={busy}
              className="flex items-center gap-2 text-sm text-primary hover:underline disabled:opacity-50"
            >
              <RefreshCw className="w-4 h-4" />
              Read them now
            </button>
          </div>
        )}

        <form onSubmit={add} className="space-y-4">
          <div className="text-sm text-text-secondary dark:text-dark-text-secondary space-y-1">
            <p>In Google Calendar, on a computer:</p>
            <ol className="list-decimal pl-5">
              <li>Open Settings, and choose your calendar on the left.</li>
              <li>Under “Integrate calendar”, copy the “Secret address in iCal format”.</li>
            </ol>
            <p>
              The iCal address of Outlook, Apple and others works as well. Whoever has the address
              can read the calendar, so it is stored encrypted.
            </p>
          </div>
          <div>
            <label htmlFor="calendar-url" className={labelClass}>
              Address
            </label>
            <input
              id="calendar-url"
              type="password"
              autoComplete="off"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"
              className={inputClass}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="calendar-name" className={labelClass}>
                Name
              </label>
              <input
                id="calendar-name"
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="calendar-reminder" className={labelClass}>
                Reminder
              </label>
              <select
                id="calendar-reminder"
                value={reminder}
                onChange={(e) => setReminder(e.target.value)}
                className={inputClass}
              >
                {REMINDERS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-xs text-text-muted dark:text-dark-text-muted">
            Events are read every 15 minutes. Change them in the calendar that they come from.
          </p>
          <button
            type="submit"
            disabled={busy || !url.trim() || !name.trim()}
            className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-lg disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {busy ? 'Reading...' : 'Connect'}
          </button>
        </form>
      </div>
    </Modal>
  );
}
