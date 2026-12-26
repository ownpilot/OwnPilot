/** What an expense may be, and the time a period covers: one rule for the API and the tools. */

import { z } from 'zod';
import { EXPENSE_CATEGORIES } from '@ownpilot/core/tools';

/** Expense dates are calendar days of the user, not moments. */
export function localDay(date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

// Stored as text and compared as text, so another form would be in no period.
const day = z.iso.date('must be a day in the form YYYY-MM-DD');
const amount = z.number().positive().max(9_999_999_999);
const text = z.string().trim();
const tags = z.array(z.string()).max(50);

const fields = {
  date: day,
  amount,
  currency: text
    .regex(/^[A-Za-z]{3}$/, 'must be a three-letter code such as TRY')
    .transform((code) => code.toUpperCase()),
  category: z.enum(EXPENSE_CATEGORIES),
  description: text.min(1).max(1000),
  paymentMethod: text.max(200),
  tags,
  notes: text.max(5000),
};

export const newExpenseSchema = z.object({
  ...fields,
  date: day.nullish().transform((date) => date ?? localDay()),
  currency: fields.currency.default('TRY'),
  category: fields.category.default('other'),
  paymentMethod: fields.paymentMethod.optional(),
  tags: tags.optional(),
  notes: fields.notes.optional(),
});

export const expenseChangesSchema = z.object(fields).partial();

const range = { startDate: day.optional(), endDate: day.optional() };

// Strict: a filter that is not known would silently answer for everything.
export const expenseQuerySchema = z.strictObject({
  ...range,
  category: fields.category.optional(),
  minAmount: z.number().optional(),
  maxAmount: z.number().optional(),
  search: z.string().optional(),
  tags: tags.optional(),
  limit: z.number().int().min(1).max(1000).default(50),
  aggregate: z.boolean().default(false),
});

export const expenseExportSchema = z.strictObject({
  ...range,
  category: fields.category.optional(),
  format: z.enum(['csv', 'json']),
  outputPath: text.regex(/\.(csv|json)$/i, 'must end in .csv or .json'),
});

export const expensePeriodSchema = z.strictObject({
  ...range,
  period: z
    .enum(['today', 'this_week', 'this_month', 'last_month', 'this_year', 'all_time'])
    .default('this_month'),
});

/** The first and last day. A given day overrides the period; an open end is undefined. */
export function periodRange({ period, startDate, endDate }: z.output<typeof expensePeriodSchema>): {
  startDate?: string;
  endDate?: string;
} {
  if (startDate || endDate) return { startDate, endDate };
  const now = new Date();
  const [year, month] = [now.getFullYear(), now.getMonth()];
  const until = (start: Date, end = now) => ({
    startDate: localDay(start),
    endDate: localDay(end),
  });
  switch (period) {
    case 'today':
      return until(now);
    case 'this_week':
      return until(new Date(year, month, now.getDate() - now.getDay()));
    case 'this_month':
      return until(new Date(year, month, 1));
    case 'last_month':
      return until(new Date(year, month - 1, 1), new Date(year, month, 0));
    case 'this_year':
      return until(new Date(year, 0, 1));
    case 'all_time':
      return {};
  }
}
