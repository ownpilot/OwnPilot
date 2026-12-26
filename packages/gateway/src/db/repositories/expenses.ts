/** Expenses, one row each. Dates are calendar days of the user as YYYY-MM-DD. */

import { generateId } from '@ownpilot/core/services';
import type { ExpenseCategory } from '@ownpilot/core/tools';
import { BaseRepository, parseJsonField } from './base.js';

export interface Expense {
  id: string;
  userId: string;
  date: string;
  amount: number;
  currency: string;
  category: ExpenseCategory;
  description: string;
  paymentMethod?: string;
  tags: string[];
  source: string;
  receiptImage?: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

interface NewExpense {
  date: string;
  amount: number;
  currency?: string;
  category?: string;
  description: string;
  paymentMethod?: string;
  tags?: string[];
  source?: string;
  receiptImage?: string;
  notes?: string;
}

type ExpenseChanges = Partial<Omit<NewExpense, 'source' | 'receiptImage'>>;

export interface ExpenseFilter {
  startDate?: string;
  endDate?: string;
  category?: string;
  minAmount?: number;
  maxAmount?: number;
  /** In description and notes. */
  search?: string;
  /** Has one of these. */
  tags?: string[];
}

export interface ExpenseTotal {
  amount: number;
  count: number;
  byCategory: Record<string, { amount: number; count: number }>;
}

/** Amounts of different currencies are never added up. */
export interface ExpenseSummary {
  count: number;
  currencies: Record<string, ExpenseTotal>;
  /** The one with the most expenses, for where only one fits. */
  mainCurrency: string | null;
}

interface ExpenseRow {
  id: string;
  user_id: string;
  date: string;
  amount: string;
  currency: string;
  category: string;
  description: string;
  payment_method: string | null;
  tags: unknown;
  source: string;
  receipt_image: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface TotalRow {
  currency: string;
  category: string;
  total: string;
  count: string;
}

function rowToExpense(row: ExpenseRow): Expense {
  const tags = parseJsonField<unknown>(row.tags, []);
  return {
    id: row.id,
    userId: row.user_id,
    date: row.date,
    amount: parseFloat(row.amount),
    currency: row.currency,
    category: row.category as ExpenseCategory,
    description: row.description,
    paymentMethod: row.payment_method ?? undefined,
    tags: Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string') : [],
    source: row.source,
    receiptImage: row.receipt_image ?? undefined,
    notes: row.notes ?? undefined,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

/** Amounts have two decimals; adding them up as floats adds more. */
const cents = (amount: number) => Math.round(amount * 100) / 100;

function toSummary(rows: TotalRow[]): ExpenseSummary {
  const currencies: Record<string, ExpenseTotal> = {};
  let count = 0;
  for (const row of rows) {
    const part = { amount: parseFloat(row.total), count: parseInt(row.count, 10) };
    const total = (currencies[row.currency] ??= { amount: 0, count: 0, byCategory: {} });
    total.amount = cents(total.amount + part.amount);
    total.count += part.count;
    total.byCategory[row.category] = part;
    count += part.count;
  }
  const [main] = Object.entries(currencies).sort(
    ([a, x], [b, y]) => y.count - x.count || a.localeCompare(b)
  );
  return { count, currencies, mainCurrency: main?.[0] ?? null };
}

const COLUMNS: Record<keyof ExpenseChanges, string> = {
  date: 'date',
  amount: 'amount',
  currency: 'currency',
  category: 'category',
  description: 'description',
  paymentMethod: 'payment_method',
  tags: 'tags',
  notes: 'notes',
};

export class ExpensesRepository extends BaseRepository {
  constructor(private readonly userId = 'default') {
    super();
  }

  async create(input: NewExpense): Promise<Expense> {
    const row = await this.queryOne<ExpenseRow>(
      `INSERT INTO expenses (id, user_id, date, amount, currency, category, description, payment_method, tags, source, receipt_image, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        generateId('exp'),
        this.userId,
        input.date,
        input.amount,
        input.currency ?? 'TRY',
        input.category ?? 'other',
        input.description,
        input.paymentMethod ?? null,
        JSON.stringify(input.tags ?? []),
        input.source ?? 'manual',
        input.receiptImage ?? null,
        input.notes ?? null,
      ]
    );
    return rowToExpense(row!);
  }

  /** All of them or none. */
  async createMany(inputs: NewExpense[]): Promise<Expense[]> {
    return this.transaction(async () => {
      const created: Expense[] = [];
      for (const input of inputs) created.push(await this.create(input));
      return created;
    });
  }

  async get(id: string): Promise<Expense | null> {
    const row = await this.queryOne<ExpenseRow>(
      `SELECT * FROM expenses WHERE id = $1 AND user_id = $2`,
      [id, this.userId]
    );
    return row ? rowToExpense(row) : null;
  }

  /** Changes only what is given. */
  async update(id: string, changes: ExpenseChanges): Promise<Expense | null> {
    const params: unknown[] = [id, this.userId];
    const sets: string[] = [];
    for (const [field, column] of Object.entries(COLUMNS)) {
      const value = changes[field as keyof ExpenseChanges];
      if (value === undefined) continue;
      params.push(field === 'tags' ? JSON.stringify(value) : value);
      sets.push(`${column} = $${params.length}`);
    }
    if (sets.length === 0) return this.get(id);

    const row = await this.queryOne<ExpenseRow>(
      `UPDATE expenses SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING *`,
      params
    );
    return row ? rowToExpense(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.execute(`DELETE FROM expenses WHERE id = $1 AND user_id = $2`, [
      id,
      this.userId,
    ]);
    return result.changes > 0;
  }

  /** Newest first. Without a limit, all of them. */
  async list(filter: ExpenseFilter & { limit?: number; offset?: number } = {}): Promise<Expense[]> {
    const { where, params } = this.where(filter);
    params.push(filter.limit ?? null, filter.offset ?? 0);
    const rows = await this.query<ExpenseRow>(
      `SELECT * FROM expenses WHERE ${where} ORDER BY date DESC, created_at DESC, id LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    return rows.map(rowToExpense);
  }

  async count(filter: ExpenseFilter = {}): Promise<number> {
    const { where, params } = this.where(filter);
    const row = await this.queryOne<{ count: string }>(
      `SELECT COUNT(*) AS count FROM expenses WHERE ${where}`,
      params
    );
    return parseInt(row?.count ?? '0', 10);
  }

  async getSummary(filter: ExpenseFilter = {}): Promise<ExpenseSummary> {
    const { where, params } = this.where(filter);
    return toSummary(
      await this.query<TotalRow>(
        `SELECT currency, category, SUM(amount) AS total, COUNT(*) AS count
         FROM expenses WHERE ${where} GROUP BY currency, category`,
        params
      )
    );
  }

  /** The summaries of the twelve months, January first. */
  async getMonths(year: number): Promise<ExpenseSummary[]> {
    const { where, params } = this.where({ startDate: `${year}-01-01`, endDate: `${year}-12-31` });
    const rows = await this.query<TotalRow & { month: string }>(
      `SELECT SUBSTRING(date FROM 6 FOR 2) AS month, currency, category, SUM(amount) AS total, COUNT(*) AS count
       FROM expenses WHERE ${where} GROUP BY month, currency, category`,
      params
    );
    return Array.from({ length: 12 }, (_, i) =>
      toSummary(rows.filter((row) => Number(row.month) === i + 1))
    );
  }

  private where(filter: ExpenseFilter): { where: string; params: unknown[] } {
    const params: unknown[] = [this.userId];
    const conditions = ['user_id = $1'];
    const add = (value: unknown, condition: (param: string) => string) => {
      if (value === undefined || value === '') return;
      params.push(value);
      conditions.push(condition(`$${params.length}`));
    };
    add(filter.startDate, (p) => `date >= ${p}`);
    add(filter.endDate, (p) => `date <= ${p}`);
    add(filter.category, (p) => `category = ${p}`);
    add(filter.minAmount, (p) => `amount >= ${p}`);
    add(filter.maxAmount, (p) => `amount <= ${p}`);
    add(
      filter.search && `%${this.escapeLike(filter.search)}%`,
      (p) => `(description ILIKE ${p} OR notes ILIKE ${p})`
    );
    add(
      filter.tags?.length ? filter.tags : undefined,
      (p) =>
        `EXISTS (SELECT 1 FROM jsonb_array_elements_text(tags) AS tag WHERE tag = ANY(${p}::text[]))`
    );
    return { where: conditions.join(' AND '), params };
  }
}
