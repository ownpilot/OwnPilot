/**
 * Plans Seed Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { MockPlansRepository } = vi.hoisted(() => {
  const MockPlansRepository = vi.fn().mockImplementation(function () {
    return {
      list: vi.fn(),
      create: vi.fn(),
      addStep: vi.fn(),
    };
  });
  return { MockPlansRepository };
});

vi.mock('../repositories/plans.js', () => ({
  PlansRepository: MockPlansRepository,
}));

vi.mock('../../services/log.js', () => ({
  getLog: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })),
}));

import { seedExamplePlans } from './plans-seed.js';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

function makeRepo() {
  return MockPlansRepository.mock.results[MockPlansRepository.mock.results.length - 1]!.value as {
    list: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    addStep: ReturnType<typeof vi.fn>;
  };
}

describe('seedExamplePlans', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a PlansRepository with the given userId', async () => {
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 'p1' }),
        addStep: vi.fn().mockResolvedValue(undefined),
      };
    });
    await seedExamplePlans('user-123');
    expect(MockPlansRepository).toHaveBeenCalledWith('user-123');
  });

  it('defaults userId to "default"', async () => {
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 'p1' }),
        addStep: vi.fn().mockResolvedValue(undefined),
      };
    });
    await seedExamplePlans();
    expect(MockPlansRepository).toHaveBeenCalledWith('default');
  });

  it('skips plans that already exist', async () => {
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi
          .fn()
          .mockResolvedValue([
            { name: 'Weekly Goal Review' },
            { name: 'Daily Memory Digest' },
            { name: 'Task Cleanup' },
          ]),
        create: vi.fn(),
        addStep: vi.fn(),
      };
    });

    const result = await seedExamplePlans();
    const repo = makeRepo();
    expect(repo.create).not.toHaveBeenCalled();
    expect(result.created).toBe(0);
    expect(result.skipped).toBe(3);
  });

  it('creates plans that do not exist yet', async () => {
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 'new-plan' }),
        addStep: vi.fn().mockResolvedValue(undefined),
      };
    });

    const result = await seedExamplePlans();
    const repo = makeRepo();
    expect(repo.create).toHaveBeenCalledTimes(3);
    expect(result.created).toBe(3);
    expect(result.skipped).toBe(0);
  });

  it('creates steps for each plan', async () => {
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 'plan-id' }),
        addStep: vi.fn().mockResolvedValue(undefined),
      };
    });

    await seedExamplePlans();
    const repo = makeRepo();
    // All 3 example plans combined have 3+2+2 = 7 steps
    expect(repo.addStep).toHaveBeenCalledTimes(7);
  });

  it('adds steps with correct orderNum (1-based)', async () => {
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi
          .fn()
          .mockResolvedValue([{ name: 'Daily Memory Digest' }, { name: 'Task Cleanup' }]),
        create: vi.fn().mockResolvedValue({ id: 'plan-id' }),
        addStep: vi.fn().mockResolvedValue(undefined),
      };
    });

    await seedExamplePlans();
    const repo = makeRepo();
    // Only "Weekly Goal Review" (3 steps) is created
    expect(repo.addStep.mock.calls[0]?.[1]).toMatchObject({ orderNum: 1 });
    expect(repo.addStep.mock.calls[1]?.[1]).toMatchObject({ orderNum: 2 });
    expect(repo.addStep.mock.calls[2]?.[1]).toMatchObject({ orderNum: 3 });
  });

  it('skips and counts failed plan creates', async () => {
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi.fn().mockResolvedValue([]),
        create: vi
          .fn()
          .mockResolvedValueOnce({ id: 'p1' })
          .mockRejectedValueOnce(new Error('DB error'))
          .mockResolvedValueOnce({ id: 'p3' }),
        addStep: vi.fn().mockResolvedValue(undefined),
      };
    });

    const result = await seedExamplePlans();
    expect(result.created).toBe(2);
    expect(result.skipped).toBe(1);
  });

  it('mixes skipped (existing) and created (new) plans', async () => {
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi.fn().mockResolvedValue([{ name: 'Weekly Goal Review' }]),
        create: vi.fn().mockResolvedValue({ id: 'plan-id' }),
        addStep: vi.fn().mockResolvedValue(undefined),
      };
    });

    const result = await seedExamplePlans();
    expect(result.created).toBe(2);
    expect(result.skipped).toBe(1);
  });
});

describe('seedExamplePlans regressions', () => {
  const EXAMPLE_NAMES = ['Weekly Goal Review', 'Daily Memory Digest', 'Task Cleanup'];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('F1272: recognises example plans that sit beyond the first page of plans', async () => {
    const all = [
      ...Array.from({ length: 120 }, (_, i) => ({ id: `p${i}`, name: `User plan ${i}` })),
      ...EXAMPLE_NAMES.map((name) => ({ id: name, name })),
    ];
    const create = vi.fn();
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi.fn(async (opts: { limit?: number; offset?: number } = {}) =>
          all.slice(opts.offset ?? 0, (opts.offset ?? 0) + (opts.limit ?? 20))
        ),
        create,
        addStep: vi.fn(),
      };
    });

    const result = await seedExamplePlans('u');
    expect(create).not.toHaveBeenCalled();
    expect(result).toEqual({ created: 0, skipped: 3 });
  });

  it('F1273: rolls back a plan whose steps could not be added', async () => {
    const del = vi.fn().mockResolvedValue(true);
    const addStep = vi.fn().mockRejectedValueOnce(new Error('db hiccup')).mockResolvedValue({});
    MockPlansRepository.mockImplementation(function () {
      return {
        list: vi.fn().mockResolvedValue([]),
        create: vi.fn(async (p: { name: string }) => ({ id: `id-${p.name}`, name: p.name })),
        addStep,
        delete: del,
      };
    });

    const result = await seedExamplePlans('u');
    expect(del).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith('id-Weekly Goal Review');
    expect(result).toEqual({ created: 2, skipped: 1 });
  });
});
