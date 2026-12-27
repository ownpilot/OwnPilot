import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  plans: [] as object[],
  steps: {} as Record<string, object[]>,
  settings: {} as Record<string, unknown>,
  create: vi.fn(),
}));

vi.mock('../adapters/index.js', () => ({
  getAdapter: async () => ({
    query: async (sql: string, [id]: [string]) =>
      sql.includes('FROM plan_steps')
        ? (h.steps[id] ?? [])
        : sql.includes('triggers')
          ? []
          : h.plans,
  }),
}));
vi.mock('../repositories/settings/index.js', () => ({
  settingsRepo: {
    get: async (key: string) => h.settings[key] ?? null,
    set: async (key: string, value: unknown) => void (h.settings[key] = value),
  },
}));
vi.mock('../repositories/workflows/index.js', () => ({
  createWorkflowsRepository: () => ({ create: h.create }),
}));

const { copyPlans, planToSteps } = await import('./copy-plans.js');
type Row = Parameters<typeof planToSteps>[0][number];

const row = (type: string, config: object, over: Partial<Row> = {}): Row => ({
  id: `s_${type}`,
  type,
  name: type,
  config,
  dependencies: '[]',
  max_retries: 3,
  timeout_ms: null,
  on_failure: null,
  ...over,
});
const fetch = row('tool_call', { toolName: 'list_goals', toolArgs: { limit: 5 } });
const plan = (id: string, name: string, over = {}) => ({
  id,
  name,
  goal: 'g',
  description: null,
  started_at: null,
  ...over,
});

describe('planToSteps', () => {
  it('keeps order, retries and what each step saw', () => {
    const steps = planToSteps([
      fetch,
      row('parallel', { steps: [{ toolName: 'a', toolArgs: { x: 1 } }, 'b'] }, { max_retries: 9 }),
      row('llm_decision', { prompt: 'Decide', choices: ['yes', 'no'] }, { timeout_ms: 900_000 }),
    ]);
    expect(steps.map(({ id, tool, after, retries }) => ({ id, tool, after, retries }))).toEqual([
      { id: 'step_1', tool: 'list_goals', after: [], retries: 3 },
      { id: 'step_2', tool: 'a', after: ['step_1'], retries: 5 },
      { id: 'step_3', tool: 'b', after: ['step_1'], retries: 5 },
      { id: 'step_4', tool: undefined, after: ['step_2', 'step_3'], retries: 3 },
    ]);
    expect(steps[3]).toMatchObject({ timeoutMs: 300_000 });
    expect(steps[3]!.prompt).toContain('- yes\n- no');
    for (const id of ['step_1', 'step_2', 'step_3']) {
      expect(steps[3]!.prompt).toContain(`{{${id}.output}}`);
    }
  });

  it.each([
    [row('user_input', { question: 'q' }), /asks for an answer/],
    [row('condition', { condition: 'true' }), /jumps/],
    [row('loop', { toolName: 'a' }), /repeats/],
    [row('sub_plan', { subPlanId: 'p' }), /another plan/],
    [{ ...fetch, on_failure: 'skip' }, /goes on after an error/],
    [{ ...fetch, dependencies: '["later"]' }, /waits for a later step/],
    [row('parallel', { steps: [] }), /no tools/],
  ])('does not guess what has no equal: %#', (step, reason) => {
    expect(() => planToSteps([step])).toThrow(reason);
  });
});

describe('copyPlans', () => {
  beforeEach(() => {
    h.create.mockReset();
    h.settings = {};
    h.steps = { p1: [fetch], p2: [row('loop', {})], p3: [fetch], p5: [fetch] };
    h.plans = [
      plan('p1', 'Mine'),
      plan('p2', 'Loops'),
      plan('p3', 'Task Cleanup'),
      plan('p4', 'Empty'),
      plan('p5', 'Daily Memory Digest', { started_at: new Date() }),
    ];
  });

  it('copies each plan once, switched off, without the examples that nobody ran', async () => {
    const { copied, left } = await copyPlans('u');
    expect(copied).toEqual(['Mine', 'Daily Memory Digest']);
    expect(left).toEqual([expect.stringContaining('"Loops": step "loop" repeats')]);
    expect(h.create.mock.calls[0]![0]).toMatchObject({
      name: 'Mine',
      status: 'inactive',
      nodes: [{ type: 'triggerNode' }, { type: 'toolNode', data: { retryCount: 3 } }],
    });

    expect(await copyPlans('u')).toEqual({ copied: [], left: [] });
    expect(h.create).toHaveBeenCalledTimes(2);
  });

  it('goes on after a plan that cannot be saved', async () => {
    h.create.mockRejectedValueOnce(new Error('no space'));
    const { copied, left } = await copyPlans('u');
    expect(copied).toEqual(['Daily Memory Digest']);
    expect(left[0]).toContain('"Mine": no space');
  });
});
