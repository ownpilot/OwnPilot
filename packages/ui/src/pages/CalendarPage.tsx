import { useState, useEffect, useCallback } from 'react';
import { useGateway } from '../hooks/useWebSocket';
import {
  Calendar,
  Plus,
  Trash2,
  Clock,
  MapPin,
  RefreshCw,
  AlertTriangle,
  Link,
} from '../components/icons';
import { useDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/ToastProvider';
import { useModalClose, useDebouncedCallback } from '../hooks';
import { SkeletonCard } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { CalendarSubscriptionsModal } from '../components/CalendarSubscriptionsModal';
import { calendarApi } from '../api';
import type { CalendarEvent, CalendarSubscription } from '../api';
import { localDayString } from '../utils/formatters';

const colorOptions = [
  { value: 'blue', label: 'Blue', class: 'bg-primary' },
  { value: 'green', label: 'Green', class: 'bg-success' },
  { value: 'yellow', label: 'Yellow', class: 'bg-warning' },
  { value: 'red', label: 'Red', class: 'bg-error' },
  { value: 'purple', label: 'Purple', class: 'bg-purple-500' },
];

export function CalendarPage() {
  const { confirm } = useDialog();
  const toast = useToast();
  const { subscribe } = useGateway();
  // One hoisted local-today value feeds every "today" test below. Two of the
  // previous expressions each called `new Date()` independently, so a render
  // straddling midnight could classify the same event as both today AND
  // upcoming. The basis must be local: `startDate` is a local calendar day,
  // while `toISOString()` reports the UTC day (round 46).
  const localToday = localDayString();
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState(localToday);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [subscriptions, setSubscriptions] = useState<CalendarSubscription[]>([]);
  const [showSubscriptions, setShowSubscriptions] = useState(false);
  const [viewMode, setViewMode] = useState<'day' | 'week' | 'month'>('week');

  const fetchEvents = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const startDate = getViewStartDate(selectedDate, viewMode);
      const endDate = getViewEndDate(selectedDate, viewMode);

      const params: Record<string, string> = {
        startAfter: startDate,
        startBefore: endDate,
      };

      const data = await calendarApi.list(params);
      setEvents(data as CalendarEvent[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load events');
    } finally {
      setIsLoading(false);
    }
  }, [selectedDate, viewMode]);

  useEffect(() => {
    fetchEvents();
  }, [fetchEvents]);

  const fetchSubscriptions = useCallback(async () => {
    try {
      setSubscriptions(await calendarApi.subscriptions());
    } catch {
      // The events are worth showing without them
    }
  }, []);

  useEffect(() => {
    void fetchSubscriptions();
  }, [fetchSubscriptions]);

  const debouncedRefresh = useDebouncedCallback(() => {
    void fetchEvents();
    void fetchSubscriptions();
  }, 2000);

  useEffect(() => {
    const unsub = subscribe<{ entity: string }>('data:changed', (data) => {
      if (data.entity === 'calendar') debouncedRefresh();
    });
    return () => {
      unsub();
    };
  }, [subscribe, debouncedRefresh]);

  const handleDelete = async (eventId: string) => {
    if (
      !(await confirm({
        message: 'Are you sure you want to delete this event?',
        variant: 'danger',
      }))
    )
      return;

    try {
      await calendarApi.delete(eventId);
      toast.success('Event deleted');
      fetchEvents();
    } catch {
      // API client handles error reporting
    }
  };

  const todayEvents = events.filter(
    (e) => e.startDate === localToday || (e.startDate < localToday && isOnDay(e, localToday))
  );
  const broken = subscriptions.filter((s) => s.error);

  const upcomingEvents = events.filter((e) => e.startDate > localToday);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-border dark:border-dark-border">
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
            Calendar
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            {todayEvents.length} event{todayEvents.length !== 1 ? 's' : ''} today,{' '}
            {upcomingEvents.length} upcoming
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/* View Mode Toggle */}
          <div className="flex bg-bg-tertiary dark:bg-dark-bg-tertiary rounded-lg p-1">
            {(['day', 'week', 'month'] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setViewMode(mode)}
                className={`px-3 py-1 text-sm rounded transition-colors ${
                  viewMode === mode
                    ? 'bg-primary text-white'
                    : 'text-text-secondary dark:text-dark-text-secondary hover:text-text-primary dark:hover:text-dark-text-primary'
                }`}
              >
                {mode.charAt(0).toUpperCase() + mode.slice(1)}
              </button>
            ))}
          </div>
          <button
            onClick={() => setShowSubscriptions(true)}
            className="flex items-center gap-2 px-4 py-2 border border-border dark:border-dark-border text-text-secondary dark:text-dark-text-secondary hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary rounded-lg transition-colors"
          >
            <Link className="w-4 h-4" />
            {subscriptions.length > 0 ? 'Calendars' : 'Connect Google'}
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-lg transition-colors"
          >
            <Plus className="w-4 h-4" />
            Add Event
          </button>
        </div>
      </header>

      {broken.length > 0 && (
        <button
          onClick={() => setShowSubscriptions(true)}
          className="flex items-center gap-2 px-6 py-2 text-sm text-left text-warning bg-warning/10"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          Not up to date: {broken.map((s) => s.name).join(', ')}
        </button>
      )}

      <>
        {/* Date Navigation */}
        <div className="flex items-center justify-between px-6 py-3 border-b border-border dark:border-dark-border">
          <button
            onClick={() => setSelectedDate(navigateDate(selectedDate, viewMode, -1))}
            className="px-3 py-1 text-text-secondary dark:text-dark-text-secondary hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary rounded transition-colors"
          >
            Previous
          </button>
          <div className="flex items-center gap-3">
            <h3 className="text-lg font-medium text-text-primary dark:text-dark-text-primary">
              {formatDateRange(selectedDate, viewMode)}
            </h3>
            <button
              onClick={() => setSelectedDate(localToday)}
              className="px-2 py-1 text-sm text-primary hover:underline"
            >
              Today
            </button>
          </div>
          <button
            onClick={() => setSelectedDate(navigateDate(selectedDate, viewMode, 1))}
            className="px-3 py-1 text-text-secondary dark:text-dark-text-secondary hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary rounded transition-colors"
          >
            Next
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {isLoading ? (
            <SkeletonCard count={5} />
          ) : error ? (
            <EmptyState
              icon={AlertTriangle}
              title="Failed to load events"
              description={error}
              variant="card"
              action={{
                label: 'Try Again',
                onClick: fetchEvents,
                icon: RefreshCw,
              }}
            />
          ) : events.length === 0 ? (
            <EmptyState
              icon={Calendar}
              title="No events scheduled"
              description="Your calendar is empty. Add your first event to start tracking your schedule."
              variant="card"
              iconBgColor="bg-violet-500/10 dark:bg-violet-500/20"
              iconColor="text-violet-500"
              action={{
                label: 'Create Event',
                onClick: () => setShowCreateModal(true),
                icon: Plus,
              }}
            />
          ) : (
            <div className="space-y-3">
              {groupEventsByDate(events, getViewStartDate(selectedDate, viewMode)).map(
                ([date, dateEvents]) => (
                  <div key={date} className="space-y-2">
                    <h4 className="text-sm font-medium text-text-secondary dark:text-dark-text-secondary sticky top-0 bg-bg-primary dark:bg-dark-bg-primary py-1">
                      {formatDateHeader(date)}
                    </h4>
                    {dateEvents.map((event) => (
                      <EventItem
                        key={event.id}
                        event={event}
                        onEdit={() => setEditingEvent(event)}
                        onDelete={() => handleDelete(event.id)}
                      />
                    ))}
                  </div>
                )
              )}
            </div>
          )}
        </div>
      </>

      {showSubscriptions && (
        <CalendarSubscriptionsModal
          subscriptions={subscriptions}
          onChange={() => {
            void fetchSubscriptions();
            void fetchEvents();
          }}
          onClose={() => setShowSubscriptions(false)}
        />
      )}

      {/* Create/Edit Modal */}
      {(showCreateModal || editingEvent) && (
        <EventModal
          event={editingEvent}
          defaultDate={selectedDate}
          onClose={() => {
            setShowCreateModal(false);
            setEditingEvent(null);
          }}
          onSave={() => {
            toast.success(editingEvent ? 'Event updated' : 'Event created');
            setShowCreateModal(false);
            setEditingEvent(null);
            fetchEvents();
          }}
        />
      )}
    </div>
  );
}

const REMINDERS = [
  ['', 'None'],
  ['0', 'When it starts'],
  ['10', '10 minutes before'],
  ['30', '30 minutes before'],
  ['60', '1 hour before'],
  ['1440', '1 day before'],
] as const;

interface EventItemProps {
  event: CalendarEvent;
  onEdit: () => void;
  onDelete: () => void;
}

function EventItem({ event, onEdit, onDelete }: EventItemProps) {
  const colorClass = colorOptions.find((c) => c.value === event.color)?.class ?? 'bg-primary';
  // A copy from a connected calendar is changed there.
  const isReadOnly = event.externalSource?.startsWith('ical:') === true;

  return (
    <div className="flex items-start gap-3 p-4 bg-bg-secondary dark:bg-dark-bg-secondary border border-border dark:border-dark-border rounded-lg hover:border-primary transition-colors">
      <div className={`w-1 h-full min-h-[40px] rounded-full ${colorClass}`} />

      <div
        className={`flex-1 min-w-0 ${isReadOnly ? '' : 'cursor-pointer'}`}
        onClick={isReadOnly ? undefined : onEdit}
      >
        <div className="flex items-center gap-2">
          <span className="font-medium wrap-anywhere text-text-primary dark:text-dark-text-primary">
            {event.title}
          </span>
          {event.isAllDay && (
            <span className="px-2 py-0.5 text-xs bg-bg-tertiary dark:bg-dark-bg-tertiary rounded-full text-text-muted dark:text-dark-text-muted">
              All day
            </span>
          )}
          {isReadOnly && (
            <span
              className="px-2 py-0.5 text-xs bg-primary/10 text-primary rounded-full"
              title="Change it in the calendar that it comes from"
            >
              {event.category}
            </span>
          )}
        </div>

        {event.description && (
          <p className="text-sm text-text-muted dark:text-dark-text-muted mt-1 line-clamp-2">
            {event.description}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs text-text-muted dark:text-dark-text-muted">
          {!event.isAllDay && event.startTime && (
            <span className="flex items-center gap-1">
              <Clock className="w-3 h-3" />
              {event.startTime}
              {event.endTime && ` - ${event.endTime}`}
            </span>
          )}
          {event.location && (
            <span className="flex items-center gap-1">
              <MapPin className="w-3 h-3 shrink-0" />
              <span className="wrap-anywhere">{event.location}</span>
            </span>
          )}
        </div>
      </div>

      {!isReadOnly && (
        <button
          onClick={onDelete}
          className="p-1 text-text-muted dark:text-dark-text-muted hover:text-error transition-colors"
          aria-label="Delete event"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

interface EventModalProps {
  event: CalendarEvent | null;
  defaultDate: string;
  onClose: () => void;
  onSave: () => void;
}

function EventModal({ event, defaultDate, onClose, onSave }: EventModalProps) {
  const { onBackdropClick } = useModalClose(onClose);
  const [title, setTitle] = useState(event?.title ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const [startDate, setStartDate] = useState(event?.startDate ?? defaultDate);
  const [endDate, setEndDate] = useState(event?.endDate ?? '');
  const [startTime, setStartTime] = useState(event?.startTime ?? '');
  const [endTime, setEndTime] = useState(event?.endTime ?? '');
  const [location, setLocation] = useState(event?.location ?? '');
  const [isAllDay, setIsAllDay] = useState(event?.isAllDay ?? false);
  const [color, setColor] = useState(event?.color ?? 'blue');
  const [reminder, setReminder] = useState(event?.reminderMinutes?.toString() ?? '');
  const [isSaving, setIsSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !startDate) return;

    // Validate end date/time is not before start
    if (endDate && endDate < startDate) {
      return; // Silently prevent — UI should make this obvious
    }
    if (endDate === startDate && startTime && endTime && endTime < startTime) {
      return;
    }

    setIsSaving(true);
    try {
      const body = {
        title: title.trim(),
        description: description.trim() || undefined,
        startDate,
        endDate: endDate || undefined,
        startTime: isAllDay ? undefined : startTime || undefined,
        endTime: isAllDay ? undefined : endTime || undefined,
        location: location.trim() || undefined,
        isAllDay,
        reminders: reminder === '' ? [] : [Number(reminder)],
        color,
      };

      if (event) {
        await calendarApi.update(event.id, body);
      } else {
        await calendarApi.create(body);
      }
      onSave();
    } catch {
      // Error is handled by the global API client error callback
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={onBackdropClick}
    >
      <div className="w-full max-w-lg bg-bg-primary dark:bg-dark-bg-primary border border-border dark:border-dark-border rounded-xl shadow-xl">
        <form onSubmit={handleSubmit}>
          <div className="p-6 border-b border-border dark:border-dark-border">
            <h3 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
              {event ? 'Edit Event' : 'Create Event'}
            </h3>
          </div>

          <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto">
            <div>
              <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Event title"
                className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                autoFocus
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                Description
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Add details..."
                rows={3}
                className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50 resize-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="isAllDay"
                checked={isAllDay}
                onChange={(e) => setIsAllDay(e.target.checked)}
                className="w-4 h-4 rounded border-border dark:border-dark-border"
              />
              <label
                htmlFor="isAllDay"
                className="text-sm text-text-secondary dark:text-dark-text-secondary"
              >
                All day event
              </label>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                  Start Date
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                  End Date
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                />
              </div>
            </div>

            {!isAllDay && (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                    Start Time
                  </label>
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                    End Time
                  </label>
                  <input
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                Location
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Add location"
                className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
              />
            </div>

            <div>
              <label
                htmlFor="reminder"
                className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1"
              >
                Reminder
              </label>
              <select
                id="reminder"
                value={reminder}
                onChange={(e) => setReminder(e.target.value)}
                className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
              >
                {REMINDERS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
                {!REMINDERS.some(([value]) => value === reminder) && (
                  <option value={reminder}>{reminder} minutes before</option>
                )}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                Color
              </label>
              <div className="flex gap-2">
                {colorOptions.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setColor(c.value)}
                    className={`w-8 h-8 rounded-full ${c.class} ${
                      color === c.value ? 'ring-2 ring-offset-2 ring-primary' : ''
                    }`}
                    title={c.label}
                    aria-label={`Set color to ${c.label}`}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="p-4 border-t border-border dark:border-dark-border flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-text-secondary dark:text-dark-text-secondary hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!title.trim() || !startDate || isSaving}
              className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-lg disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isSaving ? 'Saving...' : event ? 'Save' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Helper functions
//
// These helpers take a LOCAL 'YYYY-MM-DD' calendar day (`selectedDate` always
// comes from localDayString() or from navigateDate below) and must return one.
// They used to parse with `new Date(dateString)` — UTC midnight — mutate with
// LOCAL getters (getDay/getDate/getMonth) and re-serialize with toISOString()
// (UTC). West of UTC the instant lands on the previous local evening, so the
// weekday/month that gets read is the neighbouring day's: the week of Sunday
// 2026-09-13 anchored to 2026-09-07, September's month view spanned
// 2026-09-02..2026-10-01, and "next month" from 2026-10-01 landed on
// 2026-10-31 — still October. Parsing local and serialising local closes the
// basis on both ends; day mode keeps returning its input verbatim. (round 47)

/** Parse a 'YYYY-MM-DD' calendar day as LOCAL midnight, never UTC midnight. */
function parseLocalDay(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

function getViewStartDate(date: string, mode: 'day' | 'week' | 'month'): string {
  const d = parseLocalDay(date);
  if (mode === 'day') return date;
  if (mode === 'week') {
    const day = d.getDay();
    d.setDate(d.getDate() - day);
    return localDayString(d);
  }
  // month
  d.setDate(1);
  return localDayString(d);
}

function getViewEndDate(date: string, mode: 'day' | 'week' | 'month'): string {
  const d = parseLocalDay(date);
  if (mode === 'day') return date;
  if (mode === 'week') {
    const day = d.getDay();
    d.setDate(d.getDate() + (6 - day));
    return localDayString(d);
  }
  // month
  d.setMonth(d.getMonth() + 1);
  d.setDate(0);
  return localDayString(d);
}

function navigateDate(date: string, mode: 'day' | 'week' | 'month', direction: number): string {
  const d = parseLocalDay(date);
  if (mode === 'day') d.setDate(d.getDate() + direction);
  else if (mode === 'week') d.setDate(d.getDate() + direction * 7);
  else d.setMonth(d.getMonth() + direction);
  return localDayString(d);
}

function formatDateRange(date: string, mode: 'day' | 'week' | 'month'): string {
  const d = parseLocalDay(date);
  const options: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' };

  if (mode === 'day') {
    return d.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }
  if (mode === 'week') {
    const start = parseLocalDay(getViewStartDate(date, 'week'));
    const end = parseLocalDay(getViewEndDate(date, 'week'));
    return `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} - ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
  }
  return d.toLocaleDateString('en-US', options);
}

function formatDateHeader(date: string): string {
  // `date` is a local calendar day; `new Date(dateString)` would be UTC midnight
  // = 20:00 the previous local evening here, which made today's group read as
  // yesterday and TOMORROW's group match the 'Today' label. (round 48)
  const d = parseLocalDay(date);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow';

  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** Whether an event that started before `day` still goes on then. An end at midnight is the day before. */
function isOnDay(event: CalendarEvent, day: string): boolean {
  if (!event.endDate) return false;
  return event.endDate > day || (event.endDate === day && event.endTime !== '00:00');
}

/** One that started before the view, such as a holiday, is shown on its first day. */
function groupEventsByDate(events: CalendarEvent[], firstDay: string): [string, CalendarEvent[]][] {
  const grouped = events.reduce(
    (acc, event) => {
      const date = event.startDate < firstDay ? firstDay : event.startDate;
      if (!acc[date]) acc[date] = [];
      acc[date].push(event);
      return acc;
    },
    {} as Record<string, CalendarEvent[]>
  );

  return Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b));
}
