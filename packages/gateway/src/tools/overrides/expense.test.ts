/**
 * Expense Override Registration Tests
 *
 * Verifies registerExpenseOverrides swaps the file-based executors for
 * DB-backed ones without touching parse_receipt, and forwards args and
 * errors correctly through the new executor.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ToolRegistry } from '@ownpilot/core/tools';
import { registerExpenseOverrides } from './expense.js';

const mockExecuteExpenseTool = vi.fn();

vi.mock('../expense-tools.js', () => ({
  executeExpenseTool: (...args: unknown[]) => mockExecuteExpenseTool(...args),
}));

type Handler = (args: unknown) => Promise<{ content: string; isError: boolean }>;

/** A real registry: a fake hid that `register()` refuses names that already exist. */
function makeRegistry(existing: string[]) {
  const registry = new ToolRegistry();
  const placeholder = vi.fn(async () => ({ content: 'placeholder' }));
  for (const name of existing) {
    registry.register(
      { name, description: `${name} def`, parameters: { type: 'object', properties: {} } },
      placeholder
    );
  }
  const isOverridden = (name: string) => registry.get(name)!.executor !== placeholder;
  const handler = (name: string) => registry.get(name)!.executor as unknown as Handler;
  return { registry, isOverridden, handler };
}

const DB_TOOLS = [
  'add_expense',
  'batch_add_expenses',
  'query_expenses',
  'expense_summary',
  'update_expense',
  'delete_expense',
  'export_expenses',
];

describe('registerExpenseOverrides', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('replaces every DB-backed tool', () => {
    const { registry, isOverridden } = makeRegistry(DB_TOOLS);

    registerExpenseOverrides(registry, 'user-1');

    expect(DB_TOOLS.filter((name) => !isOverridden(name))).toEqual([]);
  });

  it('does NOT override parse_receipt (vision-based, stays in core)', () => {
    const { registry, isOverridden } = makeRegistry([...DB_TOOLS, 'parse_receipt']);

    registerExpenseOverrides(registry, 'user-1');

    expect(isOverridden('parse_receipt')).toBe(false);
  });

  it('does not add tools that are missing from the registry', () => {
    const { registry } = makeRegistry(['add_expense']);

    registerExpenseOverrides(registry, 'user-1');

    expect(registry.getDefinitions().map((d) => d.name)).toEqual(['add_expense']);
  });

  it('forwards tool name, args, and userId to executeExpenseTool; serializes success', async () => {
    const { registry, handler: get } = makeRegistry(['add_expense']);
    mockExecuteExpenseTool.mockResolvedValue({
      success: true,
      result: { id: 'exp-1', amount: 12 },
    });

    registerExpenseOverrides(registry, 'user-42');
    const handler = get('add_expense');
    const result = await handler({ amount: 12, description: 'coffee' });

    expect(mockExecuteExpenseTool).toHaveBeenCalledWith(
      'add_expense',
      { amount: 12, description: 'coffee' },
      'user-42'
    );
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content)).toEqual({ id: 'exp-1', amount: 12 });
  });

  it('marks handler result as error when the underlying executor fails with an error string', async () => {
    const { registry, handler: get } = makeRegistry(['delete_expense']);
    mockExecuteExpenseTool.mockResolvedValue({ success: false, error: 'not found' });

    registerExpenseOverrides(registry, 'user-1');
    const handler = get('delete_expense');
    const result = await handler({ id: 'exp-x' });

    expect(result.isError).toBe(true);
    expect(result.content).toBe('not found');
  });

  it('falls back to generic message when executor returns failure without an error field', async () => {
    const { registry, handler: get } = makeRegistry(['query_expenses']);
    mockExecuteExpenseTool.mockResolvedValue({ success: false });

    registerExpenseOverrides(registry, 'user-1');
    const handler = get('query_expenses');
    const result = await handler({});

    expect(result.isError).toBe(true);
    expect(result.content).toBe('Expense operation failed');
  });
});
