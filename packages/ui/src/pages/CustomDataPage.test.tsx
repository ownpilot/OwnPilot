// @vitest-environment happy-dom

/**
 * CustomDataPage smoke test + regression (round 101).
 *
 * F1014: fetchRecords had no staleness guard. Selecting table A (slow) then
 * table B let A's late response replace the grid: A's rows showed under B's
 * header and the row Delete button deleted A's record. Only the latest records
 * request now writes state.
 *
 * Wire shapes: GET /custom-data/tables -> bare array;
 * GET /tables/:id/records -> { records, total, limit, offset, hasMore };
 * GET /tables/:id/search -> bare array.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { CustomRecord, CustomTable } from '../api';
import { CustomDataPage } from './CustomDataPage';

const mockTables = vi.fn();
const mockRecords = vi.fn();
const mockDeleteRecord = vi.fn();
const mockConfirm = vi.fn();

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  customDataApi: {
    tables: (...a: unknown[]) => mockTables(...a),
    records: (...a: unknown[]) => mockRecords(...a),
    search: vi.fn(),
    createTable: vi.fn(),
    deleteTable: vi.fn(),
    createRecord: vi.fn(),
    updateRecord: vi.fn(),
    deleteRecord: (...a: unknown[]) => mockDeleteRecord(...a),
  },
}));
vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: vi.fn() }),
}));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: mockConfirm }) }));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const ts = { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T10:00:00.000Z' };
const table = (id: string, displayName: string): CustomTable => ({
  id,
  name: id,
  displayName,
  columns: [{ name: 'title', type: 'text' }],
  recordCount: 1,
  ...ts,
});
const rec = (id: string, tableId: string, title: string): CustomRecord => ({
  id,
  tableId,
  data: { title },
  ...ts,
});
const page = (records: CustomRecord[]) => ({
  records,
  total: records.length,
  limit: 100,
  offset: 0,
  hasMore: false,
});

let container: HTMLElement;

async function mount(): Promise<void> {
  container = render(
    createElement(
      MemoryRouter,
      { initialEntries: ['/custom-data?tab=data'] },
      createElement(CustomDataPage)
    )
  );
  await flushAsyncUpdates();
}

async function selectTable(name: string): Promise<void> {
  const btn = Array.from(container.querySelectorAll('aside button')).find((b) =>
    (b.textContent ?? '').includes(name)
  ) as HTMLButtonElement;
  await act(async () => btn.click());
  await flushAsyncUpdates();
}

const firstCells = () =>
  Array.from(container.querySelectorAll('tbody tr')).map((r) => r.querySelector('td')?.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  mockTables.mockResolvedValue([table('movies', 'Movies'), table('books', 'Books')]);
});
afterEach(cleanup);

describe('CustomDataPage', () => {
  it('lists tables and renders the selected table records', async () => {
    mockRecords.mockResolvedValue(page([rec('r1', 'movies', 'Alien')]));
    await mount();
    expect(hasText(container, 'Movies')).toBe(true);
    await selectTable('Movies');
    expect(mockRecords).toHaveBeenCalledWith('movies', 100);
    expect(firstCells()).toEqual(['Alien']);
    expect(container.textContent).toContain('Showing 1 of 1 record');
    // The layout has the <main> of the document.
    expect(container.querySelector('main')).toBeNull();
  });

  it('goes back to the tables, which a phone shows instead of the records', async () => {
    mockRecords.mockResolvedValue(page([rec('r1', 'movies', 'Alien')]));
    await mount();
    await selectTable('Movies');
    const tables = container.querySelector('aside')!;
    expect(tables.classList.contains('hidden')).toBe(true);
    const back = container.querySelector<HTMLButtonElement>('[aria-label="Back to the tables"]')!;
    act(() => back.click());
    expect(tables.classList.contains('hidden')).toBe(false);
    expect(firstCells()).toEqual([]);
  });

  it('says whose a protected table is, instead of asking for records that it does not get', async () => {
    mockTables.mockResolvedValue([
      { ...table('rss', 'RSS Items'), isProtected: true, ownerPluginId: 'news-rss' },
    ]);
    await mount();
    await selectTable('RSS Items');
    expect(hasText(container, 'This table belongs to a plugin')).toBe(true);
    expect(mockRecords).not.toHaveBeenCalled();
    expect(hasText(container, 'Add Record')).toBe(false);
  });

  it('renders the empty states', async () => {
    mockTables.mockResolvedValue([]);
    await mount();
    expect(hasText(container, 'No tables yet')).toBe(true);
  });

  it('survives a failing API', async () => {
    mockTables.mockRejectedValue(new Error('gateway down'));
    await mount();
    expect(hasText(container, 'No tables yet')).toBe(true);
  });

  it('F1014: a late records response for the previous table neither renders nor gets deleted', async () => {
    const pending = new Map<string, (v: unknown) => void>();
    mockRecords.mockImplementation(
      (tableId: string) => new Promise((resolve) => pending.set(tableId, resolve))
    );
    mockConfirm.mockResolvedValue(true);
    mockDeleteRecord.mockResolvedValue({ deleted: true });
    await mount();
    await selectTable('Movies');
    await selectTable('Books');
    await act(async () => pending.get('books')!(page([rec('b1', 'books', 'Dune')])));
    await act(async () => pending.get('movies')!(page([rec('m1', 'movies', 'Alien')])));
    await flushAsyncUpdates();
    expect(firstCells()).toEqual(['Dune']);

    const deleteBtn = container.querySelectorAll('tbody tr td:last-child button')[1] as HTMLElement;
    await act(async () => deleteBtn.click());
    await flushAsyncUpdates();
    expect(mockDeleteRecord).toHaveBeenCalledWith('b1');
  });
});
