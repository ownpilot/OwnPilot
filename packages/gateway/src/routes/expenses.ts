/** Expenses API: the owner's spending, by period and category. */

import { Hono, type Context } from 'hono';
import type { ExpenseCategory } from '@ownpilot/core/tools';
import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { ExpensesRepository, type ExpenseTotal } from '../db/repositories/expenses.js';
import { pagination } from '../middleware/pagination.js';
import { readBody, validateBody, ValidationError } from '../middleware/validation.js';
import {
  expenseChangesSchema,
  expensePeriodSchema,
  expenseQuerySchema,
  newExpenseSchema,
  periodRange,
} from '../services/expenses.js';
import { notifyDataChanged } from '../ws/data-changed.js';
import { apiError, apiResponse, ERROR_CODES, getErrorMessage, notFoundError } from './helpers.js';

const CATEGORIES: Record<ExpenseCategory, { color: string }> = {
  food: { color: '#FF6B6B' },
  transport: { color: '#4ECDC4' },
  utilities: { color: '#45B7D1' },
  entertainment: { color: '#96CEB4' },
  shopping: { color: '#FFEAA7' },
  health: { color: '#DDA0DD' },
  education: { color: '#98D8C8' },
  travel: { color: '#F7DC6F' },
  subscription: { color: '#BB8FCE' },
  housing: { color: '#85C1E9' },
  other: { color: '#AEB6BF' },
};

const MONTH_NAMES = Array.from({ length: 12 }, (_, i) =>
  new Date(2000, i).toLocaleString('en-US', { month: 'long' })
);

const filterSchema = expenseQuerySchema.pick({
  startDate: true,
  endDate: true,
  category: true,
  search: true,
});

/** Days from the first to the last, both included. */
const dayCount = (start: string, end: string) =>
  Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000)) + 1;

/** The query of the URL, without parameters that are there but empty. */
const queryOf = (c: Context) =>
  Object.fromEntries(Object.entries(c.req.query()).filter(([, value]) => value !== ''));

const repository = () => new ExpensesRepository(LOCAL_OWNER_ID);

const EMPTY: ExpenseTotal = { amount: 0, count: 0, byCategory: {} };
const amounts = (byCategory: ExpenseTotal['byCategory']) =>
  Object.fromEntries(Object.entries(byCategory).map(([name, { amount }]) => [name, amount]));

export const expensesRoutes = new Hono();

expensesRoutes.onError((error, c) =>
  error instanceof ValidationError
    ? apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: error.message }, 400)
    : apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(error) }, 500)
);

/** GET / - Expenses, newest first: startDate, endDate, category, search, limit, offset */
expensesRoutes.get('/', pagination({ defaultLimit: 100, maxLimit: 1000 }), async (c) => {
  const { limit, offset } = c.get('pagination')!;
  const { limit: _limit, offset: _offset, ...query } = queryOf(c);
  const filter = validateBody(filterSchema, query);
  const [expenses, total] = await Promise.all([
    repository().list({ ...filter, limit, offset }),
    repository().count(filter),
  ]);
  return apiResponse(c, { expenses, total, limit, offset, categories: CATEGORIES });
});

/**
 * GET /summary - Totals of a period, or from startDate to endDate. Amounts of
 * different currencies cannot be added up: the figures are those of `currency`,
 * the one that is used most, and totalByCurrency has the others.
 */
expensesRoutes.get('/summary', async (c) => {
  const input = validateBody(expensePeriodSchema, queryOf(c));
  const range = periodRange(input);
  const { count, currencies, mainCurrency } = await repository().getSummary(range);
  const main = (mainCurrency && currencies[mainCurrency]) || EMPTY;
  const { startDate, endDate } = range;

  return apiResponse(c, {
    period: input.period,
    startDate,
    endDate,
    summary: {
      currency: mainCurrency,
      totalExpenses: count,
      grandTotal: main.amount,
      dailyAverage:
        startDate && endDate
          ? Math.round((main.amount / dayCount(startDate, endDate)) * 100) / 100
          : 0,
      totalByCurrency: Object.fromEntries(
        Object.entries(currencies).map(([currency, { amount }]) => [currency, amount])
      ),
      totalByCategory: amounts(main.byCategory),
      topCategories: Object.entries(main.byCategory)
        .map(([category, data]) => ({
          category,
          ...data,
          percentage: main.amount > 0 ? Math.round((data.amount / main.amount) * 100) : 0,
          color: CATEGORIES[category as ExpenseCategory]?.color ?? CATEGORIES.other.color,
        }))
        .sort((a, b) => b.amount - a.amount),
    },
    categories: CATEGORIES,
  });
});

/** GET /monthly?year=2026 - The months of a year, in the currency that is used most in it */
expensesRoutes.get('/monthly', async (c) => {
  const year = c.req.query('year') ?? String(new Date().getFullYear());
  if (!/^\d{4}$/.test(year)) {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'year must be a 4-digit year (YYYY)' },
      400
    );
  }
  const [{ mainCurrency }, summaries] = await Promise.all([
    repository().getSummary({ startDate: `${year}-01-01`, endDate: `${year}-12-31` }),
    repository().getMonths(Number(year)),
  ]);
  const months = summaries.map(({ count, currencies }, i) => {
    const main = (mainCurrency && currencies[mainCurrency]) || EMPTY;
    return {
      month: MONTH_NAMES[i],
      monthNum: String(i + 1).padStart(2, '0'), // goes into dates
      total: main.amount,
      count,
      byCategory: amounts(main.byCategory),
      year: Number(year),
    };
  });
  return apiResponse(c, {
    year: Number(year),
    currency: mainCurrency,
    months,
    yearTotal: Math.round(months.reduce((sum, { total }) => sum + total, 0) * 100) / 100,
    expenseCount: months.reduce((sum, { count }) => sum + count, 0),
    categories: CATEGORIES,
  });
});

expensesRoutes.get('/:id', async (c) => {
  const id = c.req.param('id');
  const expense = await repository().get(id);
  return expense ? apiResponse(c, expense) : notFoundError(c, 'Expense', id);
});

expensesRoutes.post('/', async (c) => {
  const input = await readBody(c, newExpenseSchema);
  const expense = await repository().create({ ...input, source: 'web' });
  notifyDataChanged('expense', 'created', expense.id);
  return apiResponse(c, expense, 201);
});

expensesRoutes.put('/:id', async (c) => {
  const id = c.req.param('id');
  const expense = await repository().update(id, await readBody(c, expenseChangesSchema));
  if (!expense) return notFoundError(c, 'Expense', id);
  notifyDataChanged('expense', 'updated', id);
  return apiResponse(c, expense);
});

expensesRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (!(await repository().delete(id))) return notFoundError(c, 'Expense', id);
  notifyDataChanged('expense', 'deleted', id);
  return apiResponse(c, { message: 'Expense deleted' });
});
