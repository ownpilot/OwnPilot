/**
 * Tests for usage-tracking.ts — gateway-wide singleton wiring.
 *
 * This module instantiates UsageTracker and BudgetManager on import and
 * wires DB persistence. Tests verify the singletons are exported and
 * the budget alert handler doesn't crash.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Agent, createProvider } from '@ownpilot/core/agent';
import {
  calculateCost,
  checkModelCall,
  estimateCost,
  recordModelCall,
  setModelPriceOverrideResolver,
} from '@ownpilot/core/costs';

const localProviders = vi.hoisted(() => new Set<string>());
vi.mock('../db/repositories/local-providers.js', () => ({
  localProvidersRepo: { getProviderSync: (id: string) => (localProviders.has(id) ? { id } : null) },
}));

// Stored provider billing (sync snapshot) — none unless a test sets it.
const billing = vi.hoisted(() => ({
  byProvider: {} as Record<string, string | undefined>,
  getSync: vi.fn(),
  ensure: vi.fn(),
}));
vi.mock('../db/repositories/model-configs.js', () => ({
  modelConfigsRepo: {
    getProviderBillingTypeSync: (...args: unknown[]) => billing.getSync(...args),
    ensureProviderBillingTypesLoaded: () => billing.ensure(),
  },
}));

const settings = vi.hoisted(() => new Map<string, string>());
vi.mock('../db/repositories/settings/index.js', () => ({
  settingsRepo: {
    get: (key: string) => (settings.has(key) ? JSON.parse(settings.get(key)!) : null),
    initialize: async () => {},
    set: async (key: string, value: unknown) => {
      settings.set(key, JSON.stringify(value));
    },
  },
}));
const usageRepo = vi.hoisted(() => ({ save: vi.fn(), getUsage: vi.fn(), getSpendSince: vi.fn() }));
vi.mock('../db/repositories/costs/usage.js', () => ({ getUsageRepository: () => usageRepo }));

import { runInClawContext } from './claw/context.js';
import {
  usageTracker,
  budgetManager,
  resolveProviderBillingType,
  saveBudget,
} from './usage-tracking.js';

describe('usage-tracking', () => {
  it('exports a UsageTracker instance', () => {
    expect(usageTracker).toBeDefined();
    expect(typeof usageTracker.record).toBe('function');
    expect(typeof usageTracker.setRecordCallback).toBe('function');
  });

  it('exports a BudgetManager instance', () => {
    expect(budgetManager).toBeDefined();
    expect(typeof budgetManager.getStatus).toBe('function');
    expect(typeof budgetManager.canSpend).toBe('function');
    expect(typeof budgetManager.on).toBe('function');
    expect(typeof budgetManager.emit).toBe('function');
  });

  it('budgetManager alert event listener does not crash on emit', () => {
    // The module registers an 'alert' listener on budgetManager.
    // Verify emitting an alert doesn't throw.
    expect(() => {
      budgetManager.emit('alert', {
        type: 'test',
        threshold: 100,
        currentSpend: 50,
        limit: 100,
      });
    }).not.toThrow();
  });

  it('keeps limits and spend after a restart', async () => {
    usageRepo.save.mockResolvedValue(undefined);
    usageRepo.getUsage.mockResolvedValue([]);
    usageRepo.getSpendSince.mockResolvedValue({ daily: 0, weekly: 3, monthly: 9.99 });

    await saveBudget({ dailyLimit: 5, monthlyLimit: 10, limitAction: 'block' });
    await saveBudget({ dailyLimit: undefined });

    // A new process, whose start script does not load the budget.
    vi.resetModules();
    const { budgetManager, checkBudget } = await import('./usage-tracking.js');
    expect((await budgetManager.getStatus()).monthly.limit).toBeUndefined();
    expect((await checkBudget('openai', 'gpt-4o', 100_000)).allowed).toBe(false);
    const status = await budgetManager.getStatus();
    expect(status).toMatchObject({ limitAction: 'block', monthly: { limit: 10, spent: 9.99 } });
    expect(status.daily.limit).toBeUndefined();

    await saveBudget({ monthlyLimit: undefined, limitAction: 'warn' });
  });

  it('limits and counts every metered model call, but not free ones', async () => {
    billing.getSync.mockImplementation((p: string) => (p === 'groq' ? 'free' : undefined));
    billing.ensure.mockResolvedValue(undefined);
    localProviders.add('my-ollama');
    const call = (provider: string) =>
      checkModelCall({ provider, model: 'gpt-4o', inputTokens: 100 });

    const before = (await budgetManager.getStatus()).daily.spent;
    await saveBudget({ dailyLimit: before + 1, limitAction: 'block' });
    expect(await call('openai')).toBeUndefined();

    await recordModelCall({
      provider: 'openai',
      model: 'gpt-4o',
      usage: { inputTokens: 400_000, outputTokens: 0, totalTokens: 400_000 },
      latencyMs: 1,
    });
    expect((await budgetManager.getStatus()).daily.spent).toBeCloseTo(before + 1, 6);
    expect((await call('openai'))?.message).toContain('Daily budget exceeded');
    expect(await call('my-ollama')).toBeUndefined();
    // A local endpoint with a price of its own does cost money.
    setModelPriceOverrideResolver((p) =>
      p === 'my-ollama' ? { inputPricePerMillion: 1 } : undefined
    );
    expect(await call('my-ollama')).toBeDefined();
    setModelPriceOverrideResolver(null);
    expect(await call('groq')).toBeUndefined();

    await saveBudget({ dailyLimit: undefined, limitAction: 'warn' });
  });

  describe('provider billing type', () => {
    beforeEach(() => {
      billing.byProvider = {};
      billing.getSync.mockReset().mockImplementation((p: string) => billing.byProvider[p]);
      billing.ensure.mockReset().mockResolvedValue(undefined);
    });

    const usage = (provider: string) => ({
      userId: 'default',
      provider: provider as never,
      model: 'gpt-4o',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      totalTokens: 2_000_000,
      latencyMs: 1,
      requestType: 'chat' as const,
    });

    it('a usage record waits for the billing snapshot, then prices a subscription provider at 0', async () => {
      let finishLoad!: () => void;
      billing.ensure.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishLoad = () => {
              billing.byProvider.openai = 'subscription'; // snapshot loaded
              resolve();
            };
          })
      );
      const pending = usageTracker.record(usage('openai'));
      await Promise.resolve();
      expect(billing.ensure).toHaveBeenCalledTimes(1);
      finishLoad();
      expect((await pending).cost).toBe(0);
    });

    it('free is 0, pay-per-use and unconfigured providers keep the catalog price', async () => {
      billing.byProvider = { anthropic: 'free', openai: 'pay-per-use' };
      expect((await usageTracker.record(usage('anthropic'))).cost).toBe(0);
      expect((await usageTracker.record(usage('openai'))).cost).toBeCloseTo(12.5, 6);
      expect((await usageTracker.record(usage('azure'))).cost).toBeGreaterThanOrEqual(0);
      expect(calculateCost('openai' as never, 'gpt-4o', 1_000_000, 1_000_000)).toBeCloseTo(12.5, 6);
    });

    it('budget estimates and runner costs (core calculateCost) use the same resolver', () => {
      billing.byProvider = { openai: 'subscription' };
      expect(resolveProviderBillingType('openai')).toBe('subscription');
      expect(calculateCost('openai' as never, 'gpt-4o', 1_000_000, 1_000_000)).toBe(0);
      expect(estimateCost('openai' as never, 'gpt-4o', 'x'.repeat(4000), 1000).estimatedCost).toBe(
        0
      );
    });

    it('a failing billing source never breaks recording or pricing', async () => {
      billing.getSync.mockImplementation(() => {
        throw new Error('boom');
      });
      billing.ensure.mockRejectedValue(new Error('down'));
      expect(resolveProviderBillingType('openai')).toBeUndefined();
      expect((await usageTracker.record(usage('openai'))).cost).toBeCloseTo(12.5, 6);
    });
  });

  it.each(['complete', 'stream', 'an agent'] as const)(
    'reports the cost of a real provider call to its claw: %s',
    async (way) => {
      billing.getSync.mockReturnValue(undefined);
      billing.ensure.mockResolvedValue(undefined);
      vi.stubEnv('OWNPILOT_ALLOW_LOCAL_LLM_URL', 'true'); // no DNS lookup
      const usage = { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 };
      const sse = (chunk: object) => `data: ${JSON.stringify({ id: '1', ...chunk })}\n\n`;
      vi.stubGlobal('fetch', async (_url: string, init: { body: string }) =>
        (JSON.parse(init.body) as { stream?: boolean }).stream
          ? new Response(
              sse({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }) +
                sse({ choices: [], usage }) +
                'data: [DONE]\n\n',
              { headers: { 'content-type': 'text/event-stream' } }
            )
          : Response.json({
              id: '1',
              model: 'gpt-4o',
              choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
              usage,
            })
      );
      const record = vi.spyOn(usageTracker, 'record');
      const addCost = vi.fn();
      try {
        const config = {
          id: 'openai',
          provider: 'openai' as const,
          apiKey: 'test',
          baseUrl: 'https://example.com/v1',
        };
        const model = { model: 'gpt-4o' };
        const request = { messages: [{ role: 'user' as const, content: 'hello' }], model };
        await runInClawContext({ clawId: 'c', userId: 'u', depth: 0, addCost }, async () => {
          const provider = createProvider(config);
          if (way === 'complete') await provider.complete(request);
          else if (way === 'stream') for await (const _chunk of provider.stream(request));
          else {
            const agent = new Agent(
              { name: 'claw', systemPrompt: 'x', provider: config, model },
              { provider }
            );
            expect((await agent.chat('hello')).ok).toBe(true);
          }
        });
        const { cost } = (await record.mock.results[0]!.value) as { cost: number };
        expect(cost).toBeGreaterThan(0);
        expect(addCost.mock.calls).toEqual([[cost]]);
      } finally {
        record.mockRestore();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }
    }
  );

  it('limits and counts a call by its known cost, where tokens do not say it', async () => {
    // The name of the provider does not make a known cost free.
    billing.getSync.mockReturnValue('subscription');
    const image = (cost: number) =>
      checkModelCall({ provider: 'fal', model: 'flux', inputTokens: 0, cost });
    const before = (await budgetManager.getStatus()).daily.spent;
    await saveBudget({ dailyLimit: before + 0.1, limitAction: 'block' });

    expect(await image(0.08)).toBeUndefined();
    await recordModelCall({ provider: 'fal', model: 'flux', latencyMs: 1, cost: 0.08 });
    expect((await budgetManager.getStatus()).daily.spent).toBeCloseTo(before + 0.08, 6);
    expect((await image(0.08))?.message).toContain('Daily budget exceeded');
    await recordModelCall({ provider: 'fal', model: 'flux', latencyMs: 1, cost: 0.08 });
    expect(await image(0)).toBeDefined();
    billing.getSync.mockReturnValue(undefined);

    await saveBudget({ dailyLimit: undefined, limitAction: 'warn' });
  });

  it('tells the claw that made the call what it has cost, also when it was cut off', async () => {
    const addCost = vi.fn();
    await runInClawContext({ clawId: 'c', userId: 'u', depth: 0, addCost }, () =>
      recordModelCall({
        provider: 'openai',
        model: 'gpt-4o',
        latencyMs: 1,
        error: 'The request was aborted',
        usage: { inputTokens: 1_000_000, outputTokens: 0, totalTokens: 1_000_000 },
      })
    );
    expect(addCost).toHaveBeenCalledOnce();
    expect(addCost.mock.calls[0]![0]).toBeGreaterThan(0);
  });
});
