import { beforeEach, describe, expect, it, vi } from 'vitest';

const adapter = vi.hoisted(() => ({
  isConnected: () => true,
  query: vi.fn(),
  queryOne: vi.fn(),
  execute: vi.fn(),
}));
vi.mock('../../adapters/index.js', () => ({
  getAdapter: async () => adapter,
  getAdapterSync: () => adapter,
}));

import { WorkflowDataStoreRepository } from './data-store.js';

const repo = new WorkflowDataStoreRepository();
beforeEach(() => vi.resetAllMocks());

describe('WorkflowDataStoreRepository', () => {
  it('stores a value as JSON and returns the previous one', async () => {
    adapter.queryOne.mockResolvedValueOnce({ previous: { a: 1 } });
    expect(await repo.set('ns', 'k', { a: 2 })).toEqual({ a: 1 });
    expect(adapter.queryOne.mock.calls[0]![1]).toEqual(['ns', 'k', '{"a":2}', 10_000, 100_000]);
  });

  it('stores a missing value as null', async () => {
    adapter.queryOne.mockResolvedValueOnce({ previous: null });
    expect(await repo.set('ns', 'k', undefined)).toBeNull();
    expect(adapter.queryOne.mock.calls[0]![1][2]).toBe('null');
  });

  it('refuses a new key when the store is full', async () => {
    adapter.queryOne.mockResolvedValueOnce(null);
    await expect(repo.set('ns', 'k', 1)).rejects.toThrow('full');
  });

  it('refuses oversized values and names', async () => {
    await expect(repo.set('ns', 'k', 'x'.repeat(1_000_000))).rejects.toThrow('too large');
    await expect(repo.set('ns', 'k'.repeat(513), 1)).rejects.toThrow('at most');
    await expect(repo.set('n'.repeat(513), 'k', 1)).rejects.toThrow('at most');
    expect(adapter.queryOne).not.toHaveBeenCalled();
  });

  it('reads, lists and deletes within a namespace', async () => {
    adapter.queryOne.mockResolvedValue(null);
    expect(await repo.get('ns', 'k')).toBeNull();
    expect(await repo.has('ns', 'k')).toBe(false);
    adapter.query.mockResolvedValueOnce([{ key: 'a' }, { key: 'b' }]);
    expect(await repo.list('ns')).toEqual(['a', 'b']);
    adapter.execute.mockResolvedValueOnce({ changes: 1 });
    expect(await repo.delete('ns', 'k')).toBe(true);
  });
});
