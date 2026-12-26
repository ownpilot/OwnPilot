/**
 * Usage tracking — gateway-wide singleton.
 *
 * Hosts the `UsageTracker` and `BudgetManager` instances plus their DB
 * persistence wiring. Extracted from `routes/costs.ts` so non-route consumers
 * (chat streaming, middleware) don't have to reach into the routes/ layer for
 * what is essentially a service-layer concern.
 *
 * Routes that own the REST surface (costs.ts, dashboard.ts) import from here,
 * just like services and middleware do.
 */

import {
  UsageTracker,
  BudgetManager,
  setProviderBillingTypeResolver,
  setModelCallMeter,
  calculateCost,
  type AIProvider,
  type BillingType,
  type BudgetConfig,
} from '@ownpilot/core/costs';
import { modelConfigsRepo } from '../db/repositories/model-configs.js';
import { localProvidersRepo } from '../db/repositories/local-providers.js';
import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { settingsRepo } from '../db/repositories/settings/index.js';
import { MS_PER_DAY } from '../config/defaults.js';
import { getClawContext } from './claw/context.js';
import { getLog } from './log.js';

const log = getLog('UsageTracking');

/**
 * The provider's stored billing type (Settings → Providers / custom provider),
 * for core `calculateCost`: a provider marked subscription or free must not
 * accrue per-token cost in usage records, budget estimates or runner costs.
 */
export function resolveProviderBillingType(provider: string): BillingType | undefined {
  try {
    return modelConfigsRepo.getProviderBillingTypeSync(provider);
  } catch {
    return undefined; // billing lookup must never break cost tracking
  }
}

setProviderBillingTypeResolver(resolveProviderBillingType);

/** Usage records price through the resolver above — wait for its snapshot on the first record after boot. */
class BillingAwareUsageTracker extends UsageTracker {
  override async record(
    usage: Parameters<UsageTracker['record']>[0]
  ): ReturnType<UsageTracker['record']> {
    try {
      await modelConfigsRepo.ensureProviderBillingTypesLoaded();
    } catch {
      // fall through: the record is still kept, priced without billing info
    }
    return super.record(usage);
  }
}

export const usageTracker: UsageTracker = new BillingAwareUsageTracker();
export const budgetManager = new BudgetManager(usageTracker);

// BUDGET-002: surface budget alerts beyond a log line. Without this hook the
// `alert` event fires, the event bus sees it, and no one acts on it — the
// operator only finds out a threshold was crossed when they read logs.
// We log at warn level and try to write an audit entry so the operator gets
// a structured record. The audit import is dynamic to avoid a circular
// dep (audit/ → services/ would be bad form from services/).
budgetManager.on('alert', (alert: unknown) => {
  const a = alert as { type: string; threshold: number; currentSpend: number; limit?: number };
  const message = `Budget ${a.type} hit ${a.threshold}% (${a.currentSpend.toFixed(4)} / ${(a.limit ?? 0).toFixed(2)})`;
  log.warn(`[Budget] ${message}`);
  // Fire-and-forget audit write; failures must not break usage tracking.
  void (async () => {
    try {
      const { getAuditLogger } = await import('../audit/index.js');
      await getAuditLogger().log({
        type: 'config.change',
        severity: 'warn',
        actor: { type: 'system', id: 'budget-manager' },
        resource: { type: 'budget', id: a.type, name: `${a.type} budget` },
        outcome: 'success',
        details: { alert: a, message },
      });
    } catch {
      // Audit module may not be wired in test env — that's fine.
    }
  })();
});

// Wire DB persistence — fire-and-forget, errors are logged below.
async function wireUsageRepository(): Promise<void> {
  try {
    const { getUsageRepository } = await import('../db/repositories/costs/usage.js');
    const repo = await getUsageRepository();
    usageTracker.setRecordCallback(async (record) => {
      await repo.save(record);
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn(`UsageRepository unavailable, DB persistence disabled: ${msg}`);
  }
}

void wireUsageRepository();

/** Would this call go over a limit? Calls that cost nothing are always allowed. */
export async function checkBudget(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens = 1000
): ReturnType<BudgetManager['canSpend']> {
  const cost = calculateCost(provider as AIProvider, model, inputTokens, outputTokens);
  return checkSpend(provider, cost);
}

async function checkSpend(provider: string, cost: number): ReturnType<BudgetManager['canSpend']> {
  // No cost can also mean an unknown price: that call may well cost money.
  if (cost === 0 && isFree(provider)) return { allowed: true };
  await restoreBudget();
  return budgetManager.canSpend(cost);
}

/** Runs on your own machine, or is marked free or subscription. */
function isFree(provider: string): boolean {
  const billing = resolveProviderBillingType(provider);
  if (billing) return billing !== 'pay-per-use';
  try {
    return localProvidersRepo.getProviderSync(provider) !== null;
  } catch {
    return false;
  }
}

// Every model call of the app goes through this, whoever makes it.
setModelCallMeter({
  async check({ provider, model, inputTokens, cost }) {
    const decision = await (cost === undefined
      ? checkBudget(provider, model, inputTokens)
      : checkSpend(provider, cost));
    return decision.allowed ? undefined : (decision.reason ?? 'Stopped by the spending limit');
  },
  async record({ provider, model, usage, latencyMs, error, cost: known, requestType = 'chat' }) {
    const { cost } = await usageTracker.record({
      userId: LOCAL_OWNER_ID,
      provider: provider as AIProvider,
      model,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      ...usage,
      latencyMs,
      requestType,
      error,
      cost: known,
    });
    getClawContext()?.addCost?.(cost);
  },
});

const BUDGET_KEY = 'costs.budget';
/** How far back the usage pages look at most. */
const RESTORE_DAYS = 366;

/** Change the budget and keep it for the next start. `undefined` removes a limit. */
export async function saveBudget(changes: Partial<BudgetConfig>): Promise<void> {
  await restoreBudget();
  budgetManager.configure(changes);
  await settingsRepo.set<Partial<BudgetConfig>>(BUDGET_KEY, budgetManager.getConfig());
}

let restored: Promise<void> | undefined;

/**
 * Apply the saved budget and count what was spent before the restart. Runs once;
 * every budget check waits for it, so no way of starting the app can skip it.
 */
export function restoreBudget(): Promise<void> {
  restored ??= loadBudget().catch((error: unknown) => {
    restored = undefined; // try again with the next call
    throw error;
  });
  return restored;
}

async function loadBudget(): Promise<void> {
  await settingsRepo.initialize();
  const saved = settingsRepo.get<Partial<BudgetConfig>>(BUDGET_KEY);
  if (saved) budgetManager.configure(saved);

  const { getUsageRepository } = await import('../db/repositories/costs/usage.js');
  const repo = getUsageRepository();
  budgetManager.setSpendSource((since) => repo.getSpendSince(since));

  // Only for the overview; the limits read the stored spend.
  try {
    const now = new Date();
    const from = new Date(now.getTime() - RESTORE_DAYS * MS_PER_DAY);
    usageTracker.restore((await repo.getUsage(from, now)).reverse());
  } catch (error) {
    log.warn('Past usage is missing from the overview until the next start', {
      error: String(error),
    });
  }
}
