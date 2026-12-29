import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  souls: [] as object[],
  triggers: {} as Record<string, object[]>,
  settings: {} as Record<string, unknown>,
  claw: vi.fn(),
  trigger: vi.fn(),
  execute: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('../adapters/index.js', () => ({
  getAdapter: async () => ({
    query: async (sql: string, [id]: string[] = []) =>
      sql.includes('FROM agent_souls') ? h.souls : (h.triggers[id!] ?? []),
    execute: h.execute,
    transaction: (run: () => Promise<unknown>) => run(),
  }),
}));
vi.mock('../repositories/settings/index.js', () => ({
  settingsRepo: {
    get: async (key: string) => h.settings[key] ?? null,
    set: async (key: string, value: unknown) => void (h.settings[key] = value),
  },
}));
vi.mock('../repositories/triggers.js', () => ({
  createTriggersRepository: () => ({ create: h.trigger }),
}));
vi.mock('../../services/notification-router.js', () => ({ notifyOwner: h.notify }));
vi.mock('@ownpilot/core/services/claw', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getClawService: () => ({ createClaw: h.claw }),
}));

const { copyHeartbeats, cronOfTask } = await import('./copy-heartbeats.js');
type Task = Parameters<typeof cronOfTask>[0];

const task = (over: Partial<Task> = {}): Task => ({
  name: 'Report',
  description: 'Write the report',
  schedule: 'every',
  tools: ['search_web'],
  ...over,
});
const soul = (id: string, tasks: Task[], over: { heartbeat?: object; autonomy?: object } = {}) => ({
  id,
  agent_id: `agent-${id}`,
  identity: { name: 'Scout' },
  autonomy: { maxCostPerDay: 5, maxCostPerMonth: 100, ...over.autonomy },
  heartbeat: { enabled: true, interval: '0 */6 * * *', checklist: tasks, ...over.heartbeat },
});
const trigger = (cron = '0 */6 * * *', enabled = true) => ({ id: 't', config: { cron }, enabled });

beforeEach(() => {
  vi.clearAllMocks();
  h.souls = [];
  h.triggers = {};
  h.settings = {};
  let next = 0;
  h.claw.mockImplementation(async () => ({ id: `claw-${++next}` }));
});

describe('cronOfTask', () => {
  it.each([
    ['at each interval', task(), '0 */6 * * *', '0 */6 * * *'],
    ['daily', task({ schedule: 'daily', dailyAt: '09:30' }), '0 */6 * * *', '30 9 * * *'],
    [
      'on the days of its identity',
      task({ schedule: 'daily', dailyAt: '09:00' }),
      '0 8 * * 1-5',
      '0 9 * * 1-5',
    ],
    ['weekly', task({ schedule: 'weekly', weeklyOn: 1 }), '15 8,17 * * *', '15 8 * * 1'],
  ])('keeps the time of a task that runs %s', (_, given, interval, cron) => {
    expect(cronOfTask(given, interval)).toBe(cron);
  });

  it('leaves out the hours that are quiet', () => {
    const quiet = { start: '23:00', end: '07:00' };
    expect(cronOfTask(task(), '0 */4 * * *', quiet)).toBe('0 8,12,16,20 * * *');
    expect(cronOfTask(task(), '0 9 * * 1', quiet)).toBe('0 9 * * 1');
    const weekly = task({ schedule: 'weekly', weeklyOn: 1 });
    expect(cronOfTask(weekly, '0 */6 * * *', quiet)).toBe('0 12 * * 1');
    expect(cronOfTask(task(), '0 9 1 * *', quiet)).toBe('0 9 1 * *');
    expect(() => cronOfTask(task(), '0 3 * * *', quiet)).toThrow(/quiet hours/);
    expect(() => cronOfTask(task(), '*/15 * * * *', { start: '22:30', end: '07:00' })).toThrow(
      /quiet hours/
    );
  });

  it.each([
    [task({ schedule: 'condition', condition: 'x > 1' }), '0 9 * * *', /condition \(x > 1\)/],
    [task({ schedule: 'daily' }), '0 9 * * *', /no time/],
    [task({ schedule: 'weekly', weeklyOn: 0 }), '0 9 * * 1-5', /day of the week/],
    [task(), 'nonsense', /invalid/],
  ])('says what has no counterpart', (given, interval, reason) => {
    expect(() => cronOfTask(given, interval)).toThrow(reason);
  });
});

describe('copyHeartbeats', () => {
  it('makes one claw with a schedule for each task, which share the budgets', async () => {
    h.souls = [
      soul('s1', [
        task(),
        task({ name: 'News', prompt: 'Read the news', tools: [], outputTo: { type: 'channel' } }),
      ]),
    ];
    h.triggers['agent-s1'] = [trigger('0 9 * * *')];

    expect(await copyHeartbeats('default')).toEqual({
      copied: ['Scout: Report', 'Scout: News'],
      paused: [],
    });
    expect(h.claw).toHaveBeenNthCalledWith(1, {
      userId: 'default',
      name: 'Scout: Report',
      mission: 'Report\n\nWrite the report',
      mode: 'single-shot',
      soulId: 's1',
      allowedTools: ['search_web'],
      limits: { dailyBudgetUsd: 2.5, monthlyBudgetUsd: 50, cycleTimeoutMs: 120_000 },
    });
    expect(h.claw.mock.calls[1]![0]).toMatchObject({
      mission: 'Read the news\n\nSend the result to me with claw_send_output.',
      allowedTools: [],
    });
    // The time of the trigger, not the one that the identity names.
    expect(h.trigger).toHaveBeenNthCalledWith(1, {
      name: 'Scout: Report: 0 9 * * *',
      type: 'schedule',
      config: { cron: '0 9 * * *' },
      action: { type: 'tool', payload: { tool: 'start_claw', claw_id: 'claw-1' } },
      enabled: true,
    });
    expect(h.execute.mock.calls[0]![0]).toMatch(/enabled = FALSE[\s\S]*run_heartbeat/);
    await vi.waitFor(() => expect(h.notify).toHaveBeenCalledTimes(1));
  });

  it('copies once', async () => {
    h.souls = [soul('s1', [task()])];
    h.triggers['agent-s1'] = [trigger()];
    await copyHeartbeats('default');
    expect(await copyHeartbeats('default')).toEqual({ copied: [], paused: [] });
    expect(h.claw).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['its trigger was off', {}, [trigger('0 9 * * *', false)]],
    ['it had no trigger', {}, []],
    ['its identity was paused', { heartbeat: { enabled: false } }, [trigger()]],
    ['its budget for a day was zero', { autonomy: { maxCostPerDay: 0 } }, [trigger()]],
  ])('starts nothing by itself when %s', async (_, over, triggers) => {
    h.souls = [soul('s1', [task()], over)];
    h.triggers['agent-s1'] = triggers;
    await copyHeartbeats('default');
    expect(h.trigger).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ enabled: false }));
  });

  it('takes a budget of zero for a month as none', async () => {
    h.souls = [soul('s1', [task()], { autonomy: { maxCostPerMonth: 0 } })];
    await copyHeartbeats('default');
    expect(h.claw.mock.calls[0]![0].limits).toEqual({
      dailyBudgetUsd: 5,
      cycleTimeoutMs: 120_000,
    });
  });

  it.each([
    ['its result went to other agents', task({ outputTo: { type: 'inbox' } }), {}],
    ['it uses a tool for teams', task({ tools: ['core.read_agent_inbox'] }), {}],
    [
      'its identity may not use create_memory',
      task({ outputTo: { type: 'memory' } }),
      { allowedActions: ['search_web'] },
    ],
  ])('pauses a task and names it when %s', async (reason, given, autonomy) => {
    h.souls = [soul('s1', [given], { autonomy })];
    h.triggers['agent-s1'] = [trigger()];
    const { paused } = await copyHeartbeats('default');
    expect(paused).toEqual([expect.stringContaining(`"Scout: Report": ${reason}`)]);
    expect(h.trigger).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ enabled: false }));
  });

  it('gives a task whose time cannot be kept no schedule, instead of another one', async () => {
    h.souls = [soul('s1', [task({ schedule: 'condition' })])];
    h.triggers['agent-s1'] = [trigger()];
    const { paused } = await copyHeartbeats('default');
    expect(paused).toEqual([expect.stringContaining('it waits for a condition')]);
    expect(h.claw).toHaveBeenCalledTimes(1);
    expect(h.trigger).not.toHaveBeenCalled();
  });

  it('gives a task with a list of tools the one that stores its result, and no more', async () => {
    h.souls = [soul('s1', [task({ tools: ['create_note'], outputTo: { type: 'note' } })])];
    await copyHeartbeats('default');
    expect(h.claw.mock.calls[0]![0].allowedTools).toEqual(['add_note', 'create_memory']);
  });

  it('goes on with the next identity when one cannot be copied', async () => {
    h.souls = [soul('s1', [task()]), soul('s2', [task()])];
    h.claw.mockRejectedValueOnce(new Error('no'));
    expect((await copyHeartbeats('default')).copied).toEqual(['Scout: Report']);
    expect(h.settings['heartbeats.copied']).toEqual(['s2']);
    // The schedule of the first stays on, so that the next start copies it as it was.
    expect(h.execute.mock.calls[0]![1]).toEqual([['agent-s1']]);
  });
});
