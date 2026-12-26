/** What the expense tools do. Core has their definitions. */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { getErrorMessage } from '@ownpilot/core/services';
import { resolveAllowedPath } from '@ownpilot/core/tools';
import { ExpensesRepository, type Expense } from '../db/repositories/expenses.js';
import { validateBody } from '../middleware/validation.js';
import {
  expenseChangesSchema,
  expenseExportSchema,
  expensePeriodSchema,
  expenseQuerySchema,
  newExpenseSchema,
  periodRange,
} from '../services/expenses.js';
import type { ToolExecutionResult } from '../services/tool/executor.js';
import { notifyDataChanged } from '../ws/data-changed.js';

interface Caller {
  repo: ExpensesRepository;
  workspaceDir?: string;
}

const expenseId = z.string().min(1);

/** By tool name; the keys of each schema are the parameters of the definition. */
export const EXPENSE_TOOLS = {
  add_expense: tool(newExpenseSchema, async (input, { repo }) => {
    const expense = await repo.create({ ...input, source: 'assistant' });
    notifyDataChanged('expense', 'created', expense.id);
    return expense;
  }),

  batch_add_expenses: tool(
    z.object({ expenses: z.array(newExpenseSchema).min(1).max(100) }),
    async (input, { repo }) => {
      const expenses = await repo.createMany(
        input.expenses.map((expense) => ({ ...expense, source: 'assistant' }))
      );
      notifyDataChanged('expense', 'created');
      return { added: expenses.length, expenses };
    }
  ),

  query_expenses: tool(expenseQuerySchema, async ({ aggregate, ...query }, { repo }) => {
    const [expenses, totalCount, summary] = await Promise.all([
      repo.list(query),
      repo.count(query),
      aggregate ? repo.getSummary(query) : undefined,
    ]);
    return { count: expenses.length, totalCount, expenses, ...(summary && { summary }) };
  }),

  expense_summary: tool(expensePeriodSchema, async (input, { repo }) => {
    const range = periodRange(input);
    return { ...range, ...(await repo.getSummary(range)) };
  }),

  update_expense: tool(
    expenseChangesSchema.extend({ expenseId }),
    async ({ expenseId: id, ...changes }, { repo }) => {
      const expense = await repo.update(id, changes);
      if (!expense) throw new Error(`Expense not found: ${id}`);
      notifyDataChanged('expense', 'updated', id);
      return expense;
    }
  ),

  delete_expense: tool(z.object({ expenseId }), async ({ expenseId: id }, { repo }) => {
    if (!(await repo.delete(id))) throw new Error(`Expense not found: ${id}`);
    notifyDataChanged('expense', 'deleted', id);
    return { message: 'Expense deleted.' };
  }),

  export_expenses: tool(expenseExportSchema, async (input, { repo, workspaceDir }) => {
    const { format, outputPath, ...filter } = input;
    const path = await resolveAllowedPath(outputPath, workspaceDir);
    if (!path) throw new Error(`Access denied to path: ${outputPath}`);
    const expenses = await repo.list(filter);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, format === 'csv' ? toCsv(expenses) : JSON.stringify(expenses, null, 2));
    return { format, path, count: expenses.length };
  }),
};

function tool<S extends z.ZodObject>(
  schema: S,
  run: (input: z.output<S>, caller: Caller) => Promise<unknown>
) {
  return {
    schema,
    execute: (args: unknown, caller: Caller) =>
      run(validateBody(schema, args) as z.output<S>, caller),
  };
}

export async function executeExpenseTool(
  name: string,
  args: Record<string, unknown>,
  userId = 'default',
  workspaceDir?: string
): Promise<ToolExecutionResult> {
  if (!Object.hasOwn(EXPENSE_TOOLS, name)) {
    return { success: false, error: `Unknown expense tool: ${name}` };
  }
  try {
    const { execute } = EXPENSE_TOOLS[name as keyof typeof EXPENSE_TOOLS];
    const repo = new ExpensesRepository(userId);
    return { success: true, result: await execute(args, { repo, workspaceDir }) };
  } catch (error) {
    return { success: false, error: getErrorMessage(error) };
  }
}

const CSV_COLUMNS = [
  'id',
  'date',
  'amount',
  'currency',
  'category',
  'description',
  'paymentMethod',
  'tags',
  'notes',
] as const;

function toCsv(expenses: Expense[]): string {
  const cell = (value: unknown) => {
    if (typeof value === 'number') return String(value);
    const text = Array.isArray(value) ? value.join(';') : String(value ?? '');
    // A spreadsheet runs a text that begins like this as a formula.
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  const rows = expenses.map((expense) => CSV_COLUMNS.map((column) => cell(expense[column])));
  // With the mark at the start, Excel reads it as UTF-8.
  return `\uFEFF${[CSV_COLUMNS, ...rows].map((row) => row.join(',')).join('\r\n')}\r\n`;
}
