import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXPENSE_TRACKER_TOOLS } from '@ownpilot/core/tools';

const repo = vi.hoisted(() => ({
  create: vi.fn(async (input: object) => ({ id: 'exp-1', ...input })),
  createMany: vi.fn(async (inputs: object[]) => inputs),
  list: vi.fn(async (_filter: object): Promise<object[]> => []),
  count: vi.fn(async () => 7),
  update: vi.fn(async (_id: string, _changes: object): Promise<object | null> => null),
  delete: vi.fn(async () => true),
  getSummary: vi.fn(async (_range: object) => ({ count: 0, currencies: {}, mainCurrency: null })),
}));
const notify = vi.hoisted(() => vi.fn());

vi.mock('../db/repositories/expenses.js', () => ({
  ExpensesRepository: vi.fn(function () {
    return repo;
  }),
}));
vi.mock('../ws/data-changed.js', () => ({ notifyDataChanged: notify }));

const { EXPENSE_TOOLS, executeExpenseTool } = await import('./expense-tools.js');

const lunch = { amount: 42.5, description: 'Lunch', category: 'food' };

describe('expense tools', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it.each(EXPENSE_TRACKER_TOOLS.map(({ definition }) => definition))(
    'reads exactly the parameters that $name tells the model',
    ({ name, parameters }) => {
      const { schema } = EXPENSE_TOOLS[name as keyof typeof EXPENSE_TOOLS];
      expect(Object.keys(schema.shape).sort()).toEqual(Object.keys(parameters.properties).sort());
    }
  );

  it('fills in today, by the clock of the user, and the currency', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 1, 0, 30)); // still September in UTC east of it
    await executeExpenseTool('add_expense', lunch);
    expect(repo.create).toHaveBeenCalledWith({
      ...lunch,
      date: '2026-10-01',
      currency: 'TRY',
      source: 'assistant',
    });
    expect(notify).toHaveBeenCalledWith('expense', 'created', 'exp-1');
  });

  it.each([
    [{ ...lunch, amount: -5 }, 'amount'],
    [{ ...lunch, amount: 'a lot' }, 'amount'],
    [{ ...lunch, date: 'yesterday' }, 'date'],
    [{ ...lunch, date: '2026-02-30' }, 'date'],
    [{ ...lunch, category: 'groceries' }, 'category'],
    [{ ...lunch, description: ' ' }, 'description'],
  ])('does not save %j', async (args, field) => {
    const result = await executeExpenseTool('add_expense', args);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining(field) });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('saves no expense of a batch when one is not valid', async () => {
    const batch = (expenses: object[]) => executeExpenseTool('batch_add_expenses', { expenses });
    expect((await batch([lunch, { ...lunch, amount: -1 }])).error).toContain('expenses.1.amount');
    expect(repo.createMany).not.toHaveBeenCalled();

    expect((await batch([lunch, lunch])).result).toMatchObject({ added: 2 });
    expect(repo.createMany).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledOnce();
  });

  it('filters by date and tags, and says how many there are', async () => {
    const filter = { startDate: '2026-11-01', endDate: '2026-11-30', tags: ['work'] };
    const result = await executeExpenseTool('query_expenses', filter);
    expect(repo.list).toHaveBeenCalledWith({ ...filter, limit: 50 });
    expect(result.result).toMatchObject({ count: 0, totalCount: 7 });
    expect(result.result).not.toHaveProperty('summary');
  });

  it('refuses a filter that it does not know', async () => {
    const result = await executeExpenseTool('query_expenses', { dateFrom: '2026-11-01' });
    expect(result).toMatchObject({ success: false, error: expect.stringContaining('dateFrom') });
  });

  it.each([
    [{ period: 'today' }, '2026-10-01', '2026-10-01'],
    [{}, '2026-10-01', '2026-10-01'],
    [{ period: 'this_week' }, '2026-09-27', '2026-10-01'],
    [{ period: 'last_month' }, '2026-09-01', '2026-09-30'],
    [{ period: 'this_year' }, '2026-01-01', '2026-10-01'],
    [
      { period: 'today', startDate: '2026-03-01', endDate: '2026-03-31' },
      '2026-03-01',
      '2026-03-31',
    ],
  ])('summarizes %j', async (args, startDate, endDate) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 1, 0, 30));
    await executeExpenseTool('expense_summary', args);
    expect(repo.getSummary).toHaveBeenCalledWith({ startDate, endDate });
  });

  it('changes only what is given', async () => {
    repo.update.mockResolvedValueOnce({ id: 'e1' });
    await executeExpenseTool('update_expense', { expenseId: 'e1', amount: 9 });
    expect(repo.update).toHaveBeenCalledWith('e1', { amount: 9 });
  });

  it.each(['update_expense', 'delete_expense'])('%s says when there is none', async (name) => {
    repo.delete.mockResolvedValueOnce(false);
    const result = await executeExpenseTool(name, { expenseId: 'gone' });
    expect(result).toEqual({ success: false, error: 'Expense not found: gone' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('answers errors of the database and unknown names', async () => {
    repo.create.mockRejectedValueOnce(new Error('DB down'));
    expect(await executeExpenseTool('add_expense', lunch)).toMatchObject({ error: 'DB down' });
    expect((await executeExpenseTool('toString', {})).success).toBe(false);
  });

  describe('export_expenses', () => {
    let workspace: string;
    beforeEach(async () => {
      workspace = await mkdtemp(join(tmpdir(), 'expenses-'));
      repo.list.mockResolvedValueOnce([
        { ...lunch, id: 'e1', date: '2026-01-01', description: 'Say "hi", you', tags: ['a', 'b'] },
        { ...lunch, id: 'e2', date: '2026-01-02', description: '=1+1', tags: [] },
      ]);
    });
    afterEach(() => rm(workspace, { recursive: true, force: true }));
    const run = (args: object) =>
      executeExpenseTool('export_expenses', { format: 'csv', ...args }, 'u', workspace);

    it('writes all matching expenses to a file that a spreadsheet can open', async () => {
      const { result } = await run({ outputPath: 'out/all.csv', category: 'food' });
      expect(result).toEqual({ format: 'csv', path: join(workspace, 'out', 'all.csv'), count: 2 });
      expect(repo.list).toHaveBeenCalledWith({ category: 'food' });
      const lines = (await readFile(join(workspace, 'out/all.csv'), 'utf8')).split('\r\n');
      expect(lines[1]).toBe('e1,2026-01-01,42.5,,food,"Say ""hi"", you",,a;b,');
      expect(lines[2]).toContain("'=1+1");
    });

    it('does not write over other kinds of files', async () => {
      expect((await run({ outputPath: 'notes.md' })).error).toContain('outputPath');
      expect(repo.list).not.toHaveBeenCalled();
    });

    it('writes nowhere else', async () => {
      const result = await run({ outputPath: resolve('/elsewhere/all.csv') });
      expect(result.error).toContain('Access denied');
      expect(repo.list).not.toHaveBeenCalled();
    });
  });
});
