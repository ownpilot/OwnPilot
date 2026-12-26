/**
 * Expense tools: what the model sees. The gateway replaces the executors,
 * because the expenses are in its database.
 */

import type { ToolDefinition, ToolExecutor } from '../types.js';

export const EXPENSE_CATEGORIES = [
  'food',
  'transport',
  'utilities',
  'entertainment',
  'shopping',
  'health',
  'education',
  'travel',
  'subscription',
  'housing',
  'other',
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

type Properties = ToolDefinition['parameters']['properties'];

const category = {
  type: 'string',
  description: 'Expense category',
  enum: [...EXPENSE_CATEGORIES],
} as const;

const EXPENSE: Properties = {
  date: { type: 'string', description: 'Expense date (YYYY-MM-DD)' },
  amount: { type: 'number', description: 'Expense amount (positive number)' },
  currency: { type: 'string', description: 'Three-letter currency code, e.g. TRY, USD, EUR' },
  category,
  description: { type: 'string', description: 'Description or merchant name' },
  paymentMethod: {
    type: 'string',
    description: 'Payment method (cash, credit_card, debit_card, bank_transfer)',
  },
  tags: { type: 'array', description: 'Tags for filtering', items: { type: 'string' } },
  notes: { type: 'string', description: 'Additional notes' },
};

const NEW_EXPENSE: Properties = {
  ...EXPENSE,
  date: { type: 'string', description: 'Expense date (YYYY-MM-DD). Defaults to today.' },
  currency: {
    type: 'string',
    description: 'Three-letter currency code, e.g. TRY, USD, EUR. Defaults to TRY.',
  },
};
const REQUIRED = ['amount', 'category', 'description'];

const PERIOD: Properties = {
  startDate: { type: 'string', description: 'From this date on (YYYY-MM-DD)' },
  endDate: { type: 'string', description: 'Until this date, included (YYYY-MM-DD)' },
};

const expenseId = { type: 'string', description: 'The ID of the expense' } as const;

const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'add_expense',
    brief: 'Record a purchase, payment, or transaction',
    description:
      'Add a new expense entry to the tracker. Use this to record purchases, payments, or any financial transaction. For a receipt, take the values from the photo.',
    parameters: { type: 'object', properties: NEW_EXPENSE, required: REQUIRED },
  },
  {
    name: 'batch_add_expenses',
    brief: 'Add multiple expenses at once',
    description:
      'Add up to 100 expenses at once. Either all of them are saved or, when one is not valid, none.',
    parameters: {
      type: 'object',
      properties: {
        expenses: {
          type: 'array',
          description: 'The expenses to add',
          items: { type: 'object', properties: NEW_EXPENSE, required: REQUIRED },
        },
      },
      required: ['expenses'],
    },
  },
  {
    name: 'query_expenses',
    brief: 'Query and filter expenses with aggregations',
    description:
      'Find expenses, newest first. Returns the matching expenses and how many there are in total.',
    parameters: {
      type: 'object',
      properties: {
        ...PERIOD,
        category,
        minAmount: { type: 'number', description: 'Minimum amount' },
        maxAmount: { type: 'number', description: 'Maximum amount' },
        search: { type: 'string', description: 'Search in description and notes' },
        tags: {
          type: 'array',
          description: 'Has at least one of these tags',
          items: { type: 'string' },
        },
        limit: { type: 'number', description: 'Maximum number of results (default: 50)' },
        aggregate: {
          type: 'boolean',
          description: 'Also return totals by currency and category of all matching expenses',
        },
      },
      required: [],
    },
  },
  {
    name: 'export_expenses',
    brief: 'Export expenses to CSV or JSON',
    description: 'Export expenses to a CSV or JSON file in the workspace, for example for Excel.',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', description: 'Export format', enum: ['csv', 'json'] },
        outputPath: { type: 'string', description: 'Output file path' },
        ...PERIOD,
        category,
      },
      required: ['format', 'outputPath'],
    },
  },
  {
    name: 'expense_summary',
    brief: 'Get totals by currency and category',
    description:
      'Get the totals of a time period by currency and category. Amounts in different currencies are never added up.',
    parameters: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          description: 'Time period (default: this_month)',
          enum: ['today', 'this_week', 'this_month', 'last_month', 'this_year', 'all_time'],
        },
        startDate: { type: 'string', description: 'Custom start (YYYY-MM-DD). Overrides period.' },
        endDate: { type: 'string', description: 'Custom end (YYYY-MM-DD). Overrides period.' },
      },
      required: [],
    },
  },
  {
    name: 'update_expense',
    brief: 'Update an expense entry',
    description: 'Update an existing expense entry. Only include the fields you want to change.',
    parameters: { type: 'object', properties: { expenseId, ...EXPENSE }, required: ['expenseId'] },
  },
  {
    name: 'delete_expense',
    brief: 'Delete an expense entry by ID',
    description: 'Delete an expense entry by ID',
    parameters: { type: 'object', properties: { expenseId }, required: ['expenseId'] },
  },
];

const needsGateway: ToolExecutor = async () => ({
  content: 'Expenses are only available in the OwnPilot gateway.',
  isError: true,
});

export const EXPENSE_TRACKER_TOOLS: Array<{ definition: ToolDefinition; executor: ToolExecutor }> =
  DEFINITIONS.map((definition) => ({ definition, executor: needsGateway }));
