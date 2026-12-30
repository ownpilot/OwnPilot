/**
 * Calendar Events Repository (PostgreSQL)
 *
 * CRUD operations for calendar events
 */

import { BaseRepository, parseJsonField } from './base.js';
import { buildUpdateStatement, type RawSetClause } from './query-helpers.js';
import { MS_PER_DAY } from '../../config/defaults.js';

export interface CalendarEvent {
  id: string;
  userId: string;
  title: string;
  description?: string;
  location?: string;
  startTime: string; // ISO string — matches API response format for UI consumption
  endTime?: string; // ISO string — matches API response format for UI consumption
  allDay: boolean;
  timezone: string;
  recurrence?: string;
  reminderMinutes?: number;
  category?: string;
  tags: string[];
  color?: string;
  externalId?: string;
  externalSource?: string;
  attendees: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateEventInput {
  title: string;
  description?: string;
  location?: string;
  startTime: string | Date;
  endTime?: string | Date;
  allDay?: boolean;
  timezone?: string;
  recurrence?: string;
  reminderMinutes?: number;
  category?: string;
  tags?: string[];
  color?: string;
  externalId?: string;
  externalSource?: string;
  attendees?: string[];
}

export interface UpdateEventInput {
  title?: string;
  description?: string;
  location?: string;
  startTime?: string | Date;
  endTime?: string | Date;
  allDay?: boolean;
  timezone?: string;
  recurrence?: string;
  /** null clears the reminder. */
  reminderMinutes?: number | null;
  category?: string;
  tags?: string[];
  color?: string;
  attendees?: string[];
}

export interface EventQuery {
  startAfter?: string | Date;
  startBefore?: string | Date;
  category?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

interface EventRow {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  location: string | null;
  // TIMESTAMP columns: the pg adapter parses them as `new Date(str + 'Z')`.
  start_time: string | Date;
  end_time: string | Date | null;
  all_day: boolean;
  timezone: string;
  recurrence: string | null;
  reminder_minutes: number | null;
  category: string | null;
  tags: string;
  color: string | null;
  external_id: string | null;
  external_source: string | null;
  attendees: string;
  created_at: string;
  updated_at: string;
}

function rowToEvent(row: EventRow): CalendarEvent {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description ?? undefined,
    location: row.location ?? undefined,
    startTime: timestampToISO(row.start_time) ?? '',
    endTime: row.end_time ? timestampToISO(row.end_time) : undefined,
    allDay: row.all_day === true,
    timezone: row.timezone,
    recurrence: row.recurrence ?? undefined,
    reminderMinutes: row.reminder_minutes ?? undefined,
    category: row.category ?? undefined,
    tags: parseJsonField(row.tags, []),
    color: row.color ?? undefined,
    externalId: row.external_id ?? undefined,
    externalSource: row.external_source ?? undefined,
    attendees: parseJsonField(row.attendees, []),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function toISOString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Normalise a TIMESTAMP column to the declared ISO string. The pg adapter
 * hands back a Date (stored wall clock read as UTC), which in-process callers
 * that rely on the `string` type (`.startsWith`, interpolation) mishandle; the
 * JSON wire form is unchanged (`Date#toJSON` is the same ISO string).
 */
function timestampToISO(value: string | Date): string | undefined {
  if (!(value instanceof Date)) return value;
  return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
}

/**
 * Serialise a Date range bound on the storage basis: start_time holds the
 * user's LOCAL wall clock (POST /calendar writes `${startDate}T${HH:mm}:00`)
 * in a zone-less TIMESTAMP, so a bound must be the local wall clock too —
 * toISOString() (UTC digits) shifted every window by the UTC offset.
 */
function toLocalWallClock(date: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
  );
}

function toRangeBound(value: string | Date): string {
  return value instanceof Date ? toLocalWallClock(value) : value;
}

/** `external_source` of an event that is a copy of one in a subscribed calendar starts with this. */
export const SUBSCRIPTION_SOURCE = 'ical:';

/**
 * The title for a prompt of something that can act without its owner. Anybody can
 * send an invitation, so the title of an event from outside is left out there.
 */
export const titleWithoutOutsideText = (
  event: Pick<CalendarEvent, 'title' | 'category' | 'externalSource'>
) =>
  event.externalSource?.startsWith(SUBSCRIPTION_SOURCE)
    ? `an event of the calendar "${event.category}"`
    : event.title;

/** An event of a subscribed calendar. Its id has to be the same at every sync. */
export type SubscribedEvent = Pick<
  CreateEventInput,
  'title' | 'description' | 'location' | 'allDay' | 'reminderMinutes' | 'category' | 'externalId'
> & { id: string; startTime: string; endTime?: string };

/** The hour from which a reminder of a whole day counts. */
export const ALL_DAY_REMINDER_HOUR = 9;
const ALL_DAY_START = `CASE WHEN all_day THEN INTERVAL '${ALL_DAY_REMINDER_HOUR} hours' ELSE INTERVAL '0' END`;

export class CalendarRepository extends BaseRepository {
  private userId: string;

  constructor(userId = 'default') {
    super();
    this.userId = userId;
  }

  async create(input: CreateEventInput): Promise<CalendarEvent> {
    const id = crypto.randomUUID();

    await this.execute(
      `INSERT INTO calendar_events (id, user_id, title, description, location, start_time, end_time,
        all_day, timezone, recurrence, reminder_minutes, category, tags, color,
        external_id, external_source, attendees)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [
        id,
        this.userId,
        input.title,
        input.description ?? null,
        input.location ?? null,
        toISOString(input.startTime),
        input.endTime ? toISOString(input.endTime) : null,
        input.allDay ?? false,
        input.timezone ?? 'UTC',
        input.recurrence ?? null,
        input.reminderMinutes ?? null,
        input.category ?? null,
        JSON.stringify(input.tags ?? []),
        input.color ?? null,
        input.externalId ?? null,
        input.externalSource ?? null,
        JSON.stringify(input.attendees ?? []),
      ]
    );

    const result = await this.get(id);
    if (!result) throw new Error('Failed to create calendar event');
    return result;
  }

  async get(id: string): Promise<CalendarEvent | null> {
    const row = await this.queryOne<EventRow>(
      `SELECT * FROM calendar_events WHERE id = $1 AND user_id = $2`,
      [id, this.userId]
    );
    return row ? rowToEvent(row) : null;
  }

  async getByExternalId(externalId: string, source: string): Promise<CalendarEvent | null> {
    const row = await this.queryOne<EventRow>(
      `SELECT * FROM calendar_events WHERE external_id = $1 AND external_source = $2 AND user_id = $3`,
      [externalId, source, this.userId]
    );
    return row ? rowToEvent(row) : null;
  }

  async update(id: string, input: UpdateEventInput): Promise<CalendarEvent | null> {
    const existing = await this.get(id);
    if (!existing) return null;

    const fields = [
      { column: 'title', value: input.title },
      { column: 'description', value: input.description },
      { column: 'location', value: input.location },
      {
        column: 'start_time',
        value: input.startTime !== undefined ? toISOString(input.startTime) : undefined,
      },
      {
        column: 'end_time',
        value: input.endTime !== undefined ? toISOString(input.endTime) : undefined,
      },
      { column: 'all_day', value: input.allDay },
      { column: 'timezone', value: input.timezone },
      { column: 'recurrence', value: input.recurrence },
      { column: 'reminder_minutes', value: input.reminderMinutes },
      { column: 'category', value: input.category },
      { column: 'tags', value: input.tags !== undefined ? JSON.stringify(input.tags) : undefined },
      { column: 'color', value: input.color },
      {
        column: 'attendees',
        value: input.attendees !== undefined ? JSON.stringify(input.attendees) : undefined,
      },
    ];

    const hasChanges = fields.some((f) => f.value !== undefined);
    if (!hasChanges) return existing;

    const rawClauses: RawSetClause[] = [{ sql: 'updated_at = NOW()' }];

    const stmt = buildUpdateStatement(
      'calendar_events',
      fields,
      [
        { column: 'id', value: id },
        { column: 'user_id', value: this.userId },
      ],
      1,
      rawClauses
    );

    if (!stmt) return existing;

    await this.execute(stmt.sql, stmt.params);

    return this.get(id);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.execute(
      `DELETE FROM calendar_events WHERE id = $1 AND user_id = $2`,
      [id, this.userId]
    );
    return result.changes > 0;
  }

  /** Why the event cannot be changed here, or undefined when it can. */
  async whyReadOnly(id: string): Promise<string | undefined> {
    const event = await this.get(id);
    if (!event?.externalSource?.startsWith(SUBSCRIPTION_SOURCE)) return undefined;
    return `"${event.title}" comes from the calendar "${event.category}", which can only be read here. Change it in that calendar.`;
  }

  /**
   * Makes the copy of a subscribed calendar equal to `events`. What is older than
   * `from` stays, because the events do not reach further back, and so do the rows of the
   * UIDs in `unread`, which are there but could not be read. Returns how many rows changed.
   */
  async replaceSubscribed(
    source: string,
    from: Date,
    events: SubscribedEvent[],
    unread: string[] = []
  ): Promise<number> {
    return this.transaction(async () => {
      const written = await this.execute(
        `INSERT INTO calendar_events (id, user_id, title, description, location, start_time, end_time,
          all_day, reminder_minutes, category, external_id, external_source)
         SELECT e.id, $1, e.title, e.description, e.location, e."startTime", e."endTime",
           e."allDay", e."reminderMinutes", e.category, e."externalId", $2
         FROM jsonb_to_recordset($3::jsonb) AS e(id text, title text, description text,
           location text, "startTime" timestamp, "endTime" timestamp, "allDay" boolean,
           "reminderMinutes" integer, category text, "externalId" text)
         ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, description = EXCLUDED.description,
           location = EXCLUDED.location, start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time,
           all_day = EXCLUDED.all_day, reminder_minutes = EXCLUDED.reminder_minutes,
           category = EXCLUDED.category, updated_at = NOW()
         WHERE (calendar_events.title, calendar_events.description, calendar_events.location,
             calendar_events.start_time, calendar_events.end_time, calendar_events.all_day,
             calendar_events.reminder_minutes, calendar_events.category)
           IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.description, EXCLUDED.location,
             EXCLUDED.start_time, EXCLUDED.end_time, EXCLUDED.all_day,
             EXCLUDED.reminder_minutes, EXCLUDED.category)`,
        [this.userId, source, JSON.stringify(events)]
      );
      // The key of one time of a repeating event is its UID, a slash and that time.
      const removed = await this.execute(
        `DELETE FROM calendar_events
         WHERE user_id = $1 AND external_source = $2 AND start_time >= $3 AND NOT (id = ANY($4::text[]))
           AND NOT (external_id = ANY($5::text[]))
           AND NOT (regexp_replace(external_id, '/[^/]*$', '') = ANY($5::text[]))`,
        [this.userId, source, toLocalWallClock(from), events.map(({ id }) => id), unread]
      );
      return written.changes + removed.changes;
    });
  }

  /** Removes the copies of the calendars that are not subscribed any more. */
  async deleteSubscribedExcept(sources: string[]): Promise<number> {
    const { changes } = await this.execute(
      `DELETE FROM calendar_events
       WHERE user_id = $1 AND external_source LIKE $2 AND NOT (external_source = ANY($3::text[]))`,
      [this.userId, `${SUBSCRIPTION_SOURCE}%`, sources]
    );
    return changes;
  }

  async list(query: EventQuery = {}): Promise<CalendarEvent[]> {
    let sql = `SELECT * FROM calendar_events WHERE user_id = $1`;
    const params: unknown[] = [this.userId];
    let paramIndex = 2;

    if (query.startAfter) {
      // One that started before and still goes on, such as a holiday, counts as well.
      sql += ` AND (start_time >= $${paramIndex} OR end_time > $${paramIndex++})`;
      params.push(toRangeBound(query.startAfter));
    }

    if (query.startBefore) {
      sql += ` AND start_time <= $${paramIndex++}`;
      params.push(toRangeBound(query.startBefore));
    }

    if (query.category) {
      sql += ` AND category = $${paramIndex++}`;
      params.push(query.category);
    }

    if (query.search) {
      sql += ` AND (title ILIKE $${paramIndex} OR description ILIKE $${paramIndex} OR location ILIKE $${paramIndex})`;
      params.push(`%${this.escapeLike(query.search)}%`);
      paramIndex++;
    }

    sql += ` ORDER BY start_time ASC`;

    if (query.limit) {
      sql += ` LIMIT $${paramIndex++}`;
      params.push(query.limit);
    }

    if (query.offset) {
      sql += ` OFFSET $${paramIndex++}`;
      params.push(query.offset);
    }

    const rows = await this.query<EventRow>(sql, params);
    return rows.map(rowToEvent);
  }

  async getToday(): Promise<CalendarEvent[]> {
    const today = new Date();
    const startOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    // Calendar end of day, not start + 24h (a DST day is 23h or 25h long).
    const endOfDay = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
      23,
      59,
      59,
      999
    );

    return this.list({
      startAfter: startOfDay,
      startBefore: endOfDay,
    });
  }

  async getUpcoming(days = 7): Promise<CalendarEvent[]> {
    const now = new Date();
    const futureDate = new Date(now.getTime() + days * MS_PER_DAY);

    return this.list({
      startAfter: now,
      startBefore: futureDate,
    });
  }

  async getByDateRange(start: Date, end: Date): Promise<CalendarEvent[]> {
    return this.list({
      startAfter: start,
      startBefore: end,
    });
  }

  /**
   * Events that start after `since` and whose reminder is not after `now`. An
   * event of the whole day counts from nine o'clock: nobody wants to be woken at midnight.
   */
  async getDueReminders(since: Date, now: Date): Promise<CalendarEvent[]> {
    const rows = await this.query<EventRow>(
      `SELECT * FROM calendar_events
       WHERE user_id = $1 AND reminder_minutes IS NOT NULL
         AND start_time + ${ALL_DAY_START} > $2
         AND start_time + ${ALL_DAY_START} - reminder_minutes * INTERVAL '1 minute' <= $3
       ORDER BY start_time`,
      [this.userId, toLocalWallClock(since), toLocalWallClock(now)]
    );
    return rows.map(rowToEvent);
  }

  async getCategories(): Promise<string[]> {
    const rows = await this.query<{ category: string }>(
      `SELECT DISTINCT category FROM calendar_events WHERE user_id = $1 AND category IS NOT NULL ORDER BY category`,
      [this.userId]
    );
    return rows.map((r) => r.category);
  }

  async count(): Promise<number> {
    const row = await this.queryOne<{ count: string }>(
      `SELECT COUNT(*) as count FROM calendar_events WHERE user_id = $1`,
      [this.userId]
    );
    return parseInt(row?.count ?? '0', 10);
  }

  async search(searchQuery: string, limit = 20): Promise<CalendarEvent[]> {
    return this.list({ search: searchQuery, limit });
  }
}

// Factory function
export function createCalendarRepository(userId = 'default'): CalendarRepository {
  return new CalendarRepository(userId);
}
