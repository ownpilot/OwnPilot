/**
 * Autonomy Engine
 *
 * The "heart and soul" — an AI-driven engine that proactively decides
 * what to do without user prompting. Runs on an adaptive timer (5-15 min),
 * gathers rich context, creates a real Agent with tools, and lets the agent
 * act freely — using tools like send_user_notification, memory, weather, etc.
 *
 * Follows the TriggerEngine singleton lifecycle pattern.
 */

import { getEventSystem } from '@ownpilot/core/events';
import { generateId, getErrorMessage, getLLMRouter } from '@ownpilot/core/services';
import { getBaseName, desanitizeToolName } from '@ownpilot/core/tools';
import type {
  IPulseService,
  PulseResult,
  PulseActionResult,
  PulseStats,
  AutonomyLogEntry,
} from '@ownpilot/core/services';
import { gatherPulseContext, type PulseContext } from './context.js';
import {
  evaluatePulseContext,
  calculateNextInterval,
  DEFAULT_RULE_THRESHOLDS,
  type RuleThresholds,
} from './evaluator.js';
import type { Signal } from './evaluator.js';
import { getPulseSystemPrompt, buildPulseUserMessage } from './prompt.js';
import { reportPulseResult } from './reporter.js';
import { createAutonomyLogRepo } from '../db/repositories/autonomy-log.js';
import { settingsRepo } from '../db/repositories/settings/index.js';
import {
  PULSE_MIN_INTERVAL_MS,
  PULSE_MAX_INTERVAL_MS,
  PULSE_QUIET_HOURS_START,
  PULSE_QUIET_HOURS_END,
  PULSE_MAX_ACTIONS,
  PULSE_LOG_RETENTION_DAYS,
  MS_PER_DAY,
} from '../config/defaults.js';
import { validateBody, pulseSettingsSchema } from '../middleware/validation.js';
import { getLog } from '../services/log.js';

const log = getLog('AutonomyEngine');

/** Minutes to wait before the same kind of action runs again. */
interface ActionCooldowns {
  create_memory: number;
  update_goal_progress: number;
  send_notification: number;
  run_memory_cleanup: number;
}

export const DEFAULT_ACTION_COOLDOWNS: ActionCooldowns = {
  create_memory: 30,
  update_goal_progress: 60,
  send_notification: 15,
  run_memory_cleanup: 360,
};

// ============================================================================
// Pulse Directives
// ============================================================================

export interface PulseDirectives {
  disabledRules: string[];
  blockedActions: string[];
  customInstructions: string;
  template: string;
  ruleThresholds: RuleThresholds;
  actionCooldowns: ActionCooldowns;
}

export const DEFAULT_PULSE_DIRECTIVES: PulseDirectives = {
  disabledRules: [],
  blockedActions: [],
  customInstructions: '',
  template: 'balanced',
  ruleThresholds: DEFAULT_RULE_THRESHOLDS,
  actionCooldowns: DEFAULT_ACTION_COOLDOWNS,
};

// ============================================================================
// Pulse tool-call policy
// ============================================================================

/**
 * Dedicated chat-agent cache key for the pulse. The bare (provider, model, fallback)
 * key is shared with the soul heartbeat / scheduler / channel routing, and the pulse
 * swaps (loadConversation) and deletes its own conversation on that agent.
 */
const PULSE_AGENT_CONVERSATION_KEY = 'autonomy-pulse';

/** Pulse action type a tool counts as, for blockedActions / cooldowns / reporting. */
const TOOL_PULSE_ACTION: Record<string, string> = {
  create_memory: 'create_memory',
  batch_create_memories: 'create_memory',
  add_memory: 'create_memory',
  store_memory: 'create_memory',
  update_goal: 'update_goal_progress',
  send_user_notification: 'send_notification',
  delete_memory: 'run_memory_cleanup',
  bulk_delete_memories: 'run_memory_cleanup',
  clear_all_memories: 'run_memory_cleanup',
  archive_memory: 'run_memory_cleanup',
};

/**
 * Base names of the tools a call actually runs. The chat agent reaches tools through
 * the `use_tool` / `batch_use_tool` meta-tools, so the outer name says nothing.
 */
export function resolvePulseToolNames(toolCall: { name?: string; arguments?: string }): string[] {
  const outer = getBaseName(desanitizeToolName(toolCall.name ?? ''));
  if (outer !== 'use_tool' && outer !== 'batch_use_tool') return [outer];
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(toolCall.arguments || '{}') as Record<string, unknown>;
  } catch {
    return [outer];
  }
  const inner =
    outer === 'use_tool'
      ? [args?.tool_name]
      : Array.isArray(args?.calls)
        ? args.calls.map((c) => (c as { tool_name?: unknown } | null)?.tool_name)
        : [];
  const names = inner
    .filter((n): n is string => typeof n === 'string' && n.length > 0)
    .map((n) => getBaseName(desanitizeToolName(n)));
  return names.length > 0 ? names : [outer];
}

/** Map a tool base name to its pulse action type (unmapped tools keep their name). */
export function toPulseActionType(toolBaseName: string): string {
  return Object.hasOwn(TOOL_PULSE_ACTION, toolBaseName)
    ? TOOL_PULSE_ACTION[toolBaseName]!
    : toolBaseName;
}

interface PulseToolCallRecord {
  name: string;
  arguments?: string;
  success: boolean;
  skipped?: boolean;
  error?: string;
}

// ============================================================================
// Configuration
// ============================================================================

interface AutonomyEngineConfig {
  userId: string;
  enabled?: boolean;
  minIntervalMs?: number;
  maxIntervalMs?: number;
  maxActions?: number;
  quietHoursStart?: number;
  quietHoursEnd?: number;
}

// ============================================================================
// Engine
// ============================================================================

const HANDLED_SIGNALS_KEY = 'pulse.handledSignals';
const ENGINE_SETTINGS_KEY = 'pulse.settings';

type StoredEngineSettings = Omit<Required<AutonomyEngineConfig>, 'userId'>;

interface HandledSignals {
  date: string;
  signals: string[];
}

const signalKey = (signal: Signal): string => `${signal.id}:${signal.subject ?? ''}`;

export class AutonomyEngine implements IPulseService {
  private config: Required<AutonomyEngineConfig>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private activePulse: { pulseId: string; stage: string; startedAt: number } | null = null;
  private lastPulseResult?: PulseResult;

  constructor(config: AutonomyEngineConfig) {
    this.config = {
      userId: config.userId,
      enabled: config.enabled ?? true,
      minIntervalMs: config.minIntervalMs ?? PULSE_MIN_INTERVAL_MS,
      maxIntervalMs: config.maxIntervalMs ?? PULSE_MAX_INTERVAL_MS,
      maxActions: config.maxActions ?? PULSE_MAX_ACTIONS,
      quietHoursStart: config.quietHoursStart ?? PULSE_QUIET_HOURS_START,
      quietHoursEnd: config.quietHoursEnd ?? PULSE_QUIET_HOURS_END,
    };
  }

  // ============================================================================
  // IPulseService implementation
  // ============================================================================

  start(): void {
    if (this.running) return;
    if (!this.config.enabled) {
      log.info('Autonomy Engine is disabled.');
      return;
    }
    this.running = true;
    log.info('Autonomy Engine started.', {
      interval: `${this.config.minIntervalMs / 60_000}-${this.config.maxIntervalMs / 60_000} min`,
      quietHours: `${this.config.quietHoursStart}:00-${this.config.quietHoursEnd}:00`,
    });
    this.scheduleNext(this.config.maxIntervalMs);
    this.startCleanupTimer();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    log.info('Autonomy Engine stopped.');
  }

  isRunning(): boolean {
    return this.running;
  }

  async runPulse(userId: string, manual = false): Promise<PulseResult> {
    const pulseId = generateId('pulse');
    const startTime = Date.now();

    // Execution lock — prevent concurrent pulses
    if (this.activePulse) {
      return {
        pulseId,
        userId,
        pulsedAt: new Date(),
        durationMs: 0,
        signalsFound: 0,
        llmCalled: false,
        actionsExecuted: [],
        reportMessage: '',
        urgencyScore: 0,
        error: 'Pulse already in progress',
        manual,
      };
    }

    this.activePulse = { pulseId, stage: 'starting', startedAt: startTime };
    this.broadcastActivity('started', 'starting');

    log.info(`[Pulse ${pulseId}] Starting ${manual ? '(manual)' : '(scheduled)'}`, { userId });

    try {
      // Load user directives
      const directives = this.getDirectives();

      // 1. Gather rich context
      this.setStage('gathering');
      const ctx = await gatherPulseContext(userId);
      log.info(`[Pulse ${pulseId}] Context gathered`, {
        goals: ctx.goals.active.length,
        staleGoals: ctx.goals.stale.length,
        memories: ctx.memories.total,
        pendingApprovals: ctx.systemHealth.pendingApprovals,
        triggerErrors: ctx.systemHealth.triggerErrors,
      });

      // 2. Evaluate signals (skip disabled rules, apply thresholds)
      this.setStage('evaluating');
      const evaluation = evaluatePulseContext(
        ctx,
        directives.disabledRules,
        directives.ruleThresholds
      );

      log.info(`[Pulse ${pulseId}] Evaluation complete`, {
        signalsFound: evaluation.signals.length,
        signals: evaluation.signals.map((s) => `${s.id}(${s.severity})`).join(', ') || 'none',
        urgencyScore: evaluation.urgencyScore,
      });

      // Skip the LLM when there is nothing new. Signals such as a stale goal last
      // for days; without this each one would cost a model call per pulse.
      const nothingNew = !manual && this.allHandledToday(evaluation.signals);
      if (!evaluation.shouldCallLLM || nothingNew) {
        const reason = evaluation.shouldCallLLM
          ? 'All signals were already handled today'
          : 'No signals detected';
        log.info(`[Pulse ${pulseId}] ${reason}, skipping LLM call`);

        const result: PulseResult = {
          pulseId,
          userId,
          pulsedAt: new Date(),
          durationMs: Date.now() - startTime,
          signalsFound: evaluation.signals.length,
          llmCalled: false,
          actionsExecuted: [{ type: 'skip', success: true, skipped: true }],
          reportMessage: '',
          urgencyScore: evaluation.urgencyScore,
          manual,
          signalIds: evaluation.signals.map((s) => s.id),
        };

        await this.logResult(result);
        this.lastPulseResult = result;
        this.broadcastActivity('completed', 'done', {
          signalsFound: result.signalsFound,
          actionsExecuted: 0,
          durationMs: result.durationMs,
        });

        if (this.running && !manual) {
          const nextMs = this.config.maxIntervalMs;
          log.info(`[Pulse] Next pulse in ${Math.round(nextMs / 60_000)}min (nothing new)`);
          this.scheduleNext(nextMs);
        }

        return result;
      }

      // Compute cooldown status for the agent prompt
      const lastActionTimes = this.getLastActionTimes();
      const cooledDownActions: Array<{ type: string; remainingMinutes: number }> = [];
      for (const [actionType, cooldownMin] of Object.entries(directives.actionCooldowns)) {
        if (cooldownMin <= 0) continue;
        const lastTime = lastActionTimes[actionType];
        if (lastTime) {
          const elapsed = (Date.now() - new Date(lastTime).getTime()) / 60_000;
          if (elapsed < cooldownMin) {
            cooledDownActions.push({
              type: actionType,
              remainingMinutes: Math.ceil(cooldownMin - elapsed),
            });
          }
        }
      }

      // 3. Run agent pulse — real agent with tools
      this.setStage('deciding');
      log.info(`[Pulse ${pulseId}] Running agent pulse (LLM decision)...`);
      const agentResult = await this.runAgentPulse(
        userId,
        ctx,
        evaluation.signals,
        directives,
        cooledDownActions
      );

      if (agentResult.ok) await this.markHandledToday(evaluation.signals);

      // 4. Map agent's tool calls to PulseActionResult[] for logging
      const actionResults: PulseActionResult[] = agentResult.toolCalls.map((tc) => ({
        type: tc.name,
        success: tc.success,
        ...(tc.skipped ? { skipped: true } : {}),
        ...(tc.error ? { error: tc.error } : {}),
        output: { arguments: tc.arguments },
      }));

      // If agent didn't use any tools, log a skip
      if (actionResults.length === 0) {
        actionResults.push({ type: 'skip', success: true, skipped: true });
        log.info(`[Pulse ${pulseId}] Agent decided: no actions needed`);
      } else {
        log.info(`[Pulse ${pulseId}] Agent executed ${agentResult.toolCalls.length} action(s)`, {
          actions: agentResult.toolCalls.map((tc) => tc.name).filter(Boolean),
        });
      }

      // Update last action times for executed tool calls (drives the cooldowns)
      const updatedActionTimes = { ...lastActionTimes };
      for (const tc of agentResult.toolCalls) {
        if (tc.success && !tc.skipped) {
          updatedActionTimes[tc.name] = new Date().toISOString();
        }
      }
      await this.saveLastActionTimes(updatedActionTimes);

      // 5. Build result
      const result: PulseResult = {
        pulseId,
        userId,
        pulsedAt: new Date(),
        durationMs: Date.now() - startTime,
        signalsFound: evaluation.signals.length,
        llmCalled: true,
        actionsExecuted: actionResults,
        reportMessage: agentResult.responseContent,
        urgencyScore: evaluation.urgencyScore,
        manual,
        signalIds: evaluation.signals.map((s) => s.id),
      };

      // 6. Report (via EventBus)
      this.setStage('reporting');
      await reportPulseResult(result);

      // 7. Log to DB
      await this.logResult(result);

      this.lastPulseResult = result;

      log.info(`[Pulse ${pulseId}] Completed in ${result.durationMs}ms`, {
        signalsFound: result.signalsFound,
        actionsExecuted: result.actionsExecuted.filter((a) => a.success && !a.skipped).length,
        actionsSkipped: result.actionsExecuted.filter((a) => a.skipped).length,
        urgencyScore: result.urgencyScore,
        reportMessage: result.reportMessage?.slice(0, 200) || '(none)',
      });

      this.broadcastActivity('completed', 'done', {
        signalsFound: result.signalsFound,
        actionsExecuted: result.actionsExecuted.length,
        durationMs: result.durationMs,
      });

      // Adjust interval based on urgency
      if (this.running && !manual) {
        const nextMs = calculateNextInterval(
          evaluation.urgencyScore,
          this.config.minIntervalMs,
          this.config.maxIntervalMs
        );
        log.info(
          `[Pulse] Next pulse in ${Math.round(nextMs / 60_000)}min (urgency: ${evaluation.urgencyScore})`
        );
        this.scheduleNext(nextMs);
      }

      return result;
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      log.error(`[Pulse ${pulseId}] Failed: ${errorMsg}`);
      this.broadcastActivity('error', 'error', { error: errorMsg });

      const result: PulseResult = {
        pulseId,
        userId,
        pulsedAt: new Date(),
        durationMs: Date.now() - startTime,
        signalsFound: 0,
        llmCalled: false,
        actionsExecuted: [],
        reportMessage: '',
        urgencyScore: 0,
        error: errorMsg,
        manual,
      };

      await this.logResult(result);
      this.lastPulseResult = result;

      if (this.running && !manual) {
        this.scheduleNext(this.config.maxIntervalMs);
      }

      return result;
    } finally {
      this.activePulse = null;
    }
  }

  async getRecentLogs(userId: string, limit = 20): Promise<AutonomyLogEntry[]> {
    const repo = createAutonomyLogRepo(userId);
    return repo.getRecent(limit);
  }

  async getRecentLogsPaginated(userId: string, limit = 20, offset = 0) {
    const repo = createAutonomyLogRepo(userId);
    return repo.getPage(limit, offset);
  }

  async getStats(userId: string): Promise<PulseStats> {
    const repo = createAutonomyLogRepo(userId);
    return repo.getStats();
  }

  // ============================================================================
  // EventBus emission helpers
  // ============================================================================

  private broadcastActivity(
    status: 'started' | 'stage' | 'completed' | 'error',
    stage: string,
    extra?: Record<string, unknown>
  ): void {
    try {
      const eventSystem = getEventSystem();
      const pulseId = this.activePulse?.pulseId ?? 'unknown';
      if (status === 'started') {
        eventSystem.emit('pulse.started', 'autonomy-engine', {
          pulseId,
          userId: this.config.userId,
        });
      } else if (status === 'stage') {
        eventSystem.emit('pulse.stage', 'autonomy-engine', {
          pulseId,
          stage: stage as 'gathering' | 'evaluating' | 'deciding' | 'reporting',
        });
      } else if (status === 'completed') {
        eventSystem.emit('pulse.completed', 'autonomy-engine', {
          pulseId,
          userId: this.config.userId,
          durationMs: (extra?.durationMs as number) ?? 0,
          signalsFound: (extra?.signalsFound as number) ?? 0,
          actionsExecuted: (extra?.actionsExecuted as number) ?? 0,
          llmCalled: true,
        });
      }
      // 'error' status doesn't have a dedicated event type — logged by caller
    } catch {
      // EventSystem may not be initialized during tests
    }
  }

  private setStage(stage: string): void {
    if (this.activePulse) {
      this.activePulse.stage = stage;
      this.broadcastActivity('stage', stage);
    }
  }

  /**
   * Load the saved settings. Pulse is off until the user turns it on; an
   * installation from before settings were saved keeps it on if it has been running.
   */
  async restoreSettings(): Promise<void> {
    const stored = settingsRepo.get<Partial<StoredEngineSettings>>(ENGINE_SETTINGS_KEY);
    if (stored) {
      // Field by field: one bad value must not discard the others, and an
      // unreadable `enabled` means off.
      const valid = Object.entries(pulseSettingsSchema.shape).flatMap(([key, field]) => {
        const parsed = field.safeParse(stored[key as keyof StoredEngineSettings]);
        return parsed.success && parsed.data !== undefined ? [[key, parsed.data]] : [];
      });
      this.config = { ...this.config, enabled: false, ...Object.fromEntries(valid) };
      return;
    }
    const { totalPulses } = await createAutonomyLogRepo(this.config.userId).getStats();
    this.config.enabled = totalPulses > 0;
    await this.saveSettings();
  }

  private async saveSettings(): Promise<void> {
    const { userId: _userId, ...settings } = this.config;
    await settingsRepo.set<StoredEngineSettings>(ENGINE_SETTINGS_KEY, settings);
  }

  /**
   * Apply settings at once and save them for the next start. Validated here
   * because the settings also come from a tool the model calls.
   */
  async updateSettings(changes: Partial<AutonomyEngineConfig>): Promise<void> {
    const settings = validateBody(pulseSettingsSchema, changes);
    if (settings.enabled !== undefined) this.config.enabled = settings.enabled;
    if (settings.minIntervalMs !== undefined) this.config.minIntervalMs = settings.minIntervalMs;
    if (settings.maxIntervalMs !== undefined) this.config.maxIntervalMs = settings.maxIntervalMs;
    if (settings.maxActions !== undefined) this.config.maxActions = settings.maxActions;
    if (settings.quietHoursStart !== undefined)
      this.config.quietHoursStart = settings.quietHoursStart;
    if (settings.quietHoursEnd !== undefined) this.config.quietHoursEnd = settings.quietHoursEnd;

    // Only an explicit `enabled` changes the run state: a partial update
    // (quiet hours, intervals) leaves `enabled` undefined and must not stop it.
    if (settings.enabled === false && this.running) {
      this.stop();
    } else if (settings.enabled === true && !this.running) {
      this.start();
    }

    await this.saveSettings();
  }

  getStatus(): {
    running: boolean;
    enabled: boolean;
    config: Required<AutonomyEngineConfig>;
    activePulse: { pulseId: string; stage: string; startedAt: number } | null;
    lastPulse?: { pulsedAt: Date; signalsFound: number; urgencyScore: number };
  } {
    return {
      running: this.running,
      enabled: this.config.enabled,
      config: { ...this.config },
      activePulse: this.activePulse ? { ...this.activePulse } : null,
      lastPulse: this.lastPulseResult
        ? {
            pulsedAt: this.lastPulseResult.pulsedAt,
            signalsFound: this.lastPulseResult.signalsFound,
            urgencyScore: this.lastPulseResult.urgencyScore,
          }
        : undefined,
    };
  }

  // ============================================================================
  // Agent-based Pulse Execution
  // ============================================================================

  private async runAgentPulse(
    _userId: string,
    ctx: PulseContext,
    signals: Signal[],
    directives: PulseDirectives,
    cooledDownActions: Array<{ type: string; remainingMinutes: number }>
  ): Promise<{ ok: boolean; responseContent: string; toolCalls: PulseToolCallRecord[] }> {
    // Collected from the agent callbacks: agent.chat() only returns the FINAL
    // response, which by construction carries no tool calls.
    const toolCalls: PulseToolCallRecord[] = [];
    try {
      const { getOrCreateChatAgent } = await import('../services/agent/service.js');
      const { checkOwnerApproval } = await import('../services/agent/cache.js');
      const resolved = await getLLMRouter().pick({ process: 'pulse' });
      if (!resolved.provider || !resolved.model) {
        throw new Error(
          'No AI provider configured for autonomous pulse. Set a default provider in Settings → AI Models.'
        );
      }
      const provider = resolved.provider;
      const model = resolved.model;
      const fallback =
        resolved.fallbackProvider && resolved.fallbackModel
          ? { provider: resolved.fallbackProvider, model: resolved.fallbackModel }
          : undefined;

      // Get or create a dedicated chat agent with full tool access
      const agent = await getOrCreateChatAgent(
        provider,
        model,
        fallback,
        null,
        PULSE_AGENT_CONVERSATION_KEY
      );

      // Create a fresh conversation for this pulse cycle
      const memory = agent.getMemory();
      const systemPrompt = getPulseSystemPrompt(ctx, directives.customInstructions);
      const conversation = memory.create(systemPrompt);
      agent.loadConversation(conversation.id);

      // Build context message
      const userMessage = buildPulseUserMessage(
        ctx,
        signals,
        directives.blockedActions,
        cooledDownActions
      );

      // Run agent — it uses tools freely (send_user_notification, memory, weather, etc.),
      // except actions the user's directives disable or that are cooling down: those
      // are enforced here, not just described in the prompt. The owner's autonomy
      // settings apply as well.
      const blocked = new Set(directives.blockedActions);
      const result = await agent.chat(userMessage, {
        onBeforeToolCall: async (tc) => {
          for (const name of resolvePulseToolNames(tc)) {
            const action = toPulseActionType(name);
            let reason: string | undefined;
            if (blocked.has(action) || blocked.has(name)) {
              reason = `Pulse action "${action}" is disabled by the pulse directives`;
            } else {
              const cd = cooledDownActions.find((c) => c.type === action);
              if (cd) {
                reason = `Pulse action "${action}" is in cooldown (~${cd.remainingMinutes} min remaining)`;
              }
            }
            if (reason) {
              toolCalls.push({
                name: action,
                arguments: tc.arguments,
                success: false,
                skipped: true,
                error: reason,
              });
              return { approved: false, reason };
            }
          }
          const decision = await checkOwnerApproval(tc);
          if (!decision.approved) {
            toolCalls.push({
              name: resolvePulseToolNames(tc).map(toPulseActionType).join(', '),
              arguments: tc.arguments,
              success: false,
              skipped: true,
              error: decision.reason ?? 'Not approved by your autonomy settings',
            });
          }
          return decision;
        },
        onToolEnd: (tc, res) => {
          for (const name of resolvePulseToolNames(tc)) {
            toolCalls.push({
              name: toPulseActionType(name),
              arguments: tc.arguments,
              success: !res.isError,
              ...(res.isError ? { error: res.content.slice(0, 500) } : {}),
            });
          }
        },
      });

      // Clean up the pulse conversation to avoid accumulating context
      memory.delete(conversation.id);

      if (result.ok) {
        return { ok: true, responseContent: result.value.content ?? '', toolCalls };
      }

      log.warn('Agent pulse returned error result', { error: result.error.message });
      return { ok: false, responseContent: '', toolCalls };
    } catch (error) {
      log.warn('Agent pulse failed', { error: String(error) });
      return {
        ok: false,
        responseContent: `Agent pulse failed: ${getErrorMessage(error)}`,
        toolCalls,
      };
    }
  }

  // ============================================================================
  // Internal
  // ============================================================================

  private getDirectives(): PulseDirectives {
    const stored = settingsRepo.get<Partial<PulseDirectives>>('pulse.directives');
    if (!stored) return DEFAULT_PULSE_DIRECTIVES;
    return {
      ...DEFAULT_PULSE_DIRECTIVES,
      ...stored,
      ruleThresholds: { ...DEFAULT_RULE_THRESHOLDS, ...stored.ruleThresholds },
      actionCooldowns: { ...DEFAULT_ACTION_COOLDOWNS, ...stored.actionCooldowns },
    };
  }

  private getLastActionTimes(): Record<string, string> {
    return settingsRepo.get<Record<string, string>>('pulse.lastActionTimes') ?? {};
  }

  private async saveLastActionTimes(times: Record<string, string>): Promise<void> {
    await settingsRepo.set('pulse.lastActionTimes', times);
  }

  /** Signals the model has already dealt with today, by local date. */
  private getHandledToday(): Set<string> {
    const stored = settingsRepo.get<HandledSignals>(HANDLED_SIGNALS_KEY);
    return new Set(stored?.date === new Date().toDateString() ? stored.signals : []);
  }

  private allHandledToday(signals: readonly Signal[]): boolean {
    const handled = this.getHandledToday();
    return signals.every((s) => handled.has(signalKey(s)));
  }

  private async markHandledToday(signals: readonly Signal[]): Promise<void> {
    const handled = this.getHandledToday();
    for (const s of signals) handled.add(signalKey(s));
    await settingsRepo.set(HANDLED_SIGNALS_KEY, {
      date: new Date().toDateString(),
      signals: [...handled],
    } satisfies HandledSignals);
  }

  private scheduleNext(delayMs: number): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => this.tick(), delayMs);
    this.timer.unref(); // Don't block process exit
  }

  private startCleanupTimer(): void {
    if (this.cleanupTimer) return;
    this.runCleanup();
    this.cleanupTimer = setInterval(() => {
      this.runCleanup().catch((err) => {
        log.warn('Pulse log cleanup failed', { error: String(err) });
      });
    }, MS_PER_DAY);
    this.cleanupTimer.unref();
  }

  private async runCleanup(): Promise<void> {
    try {
      const repo = createAutonomyLogRepo(this.config.userId);
      const purged = await repo.cleanup(PULSE_LOG_RETENTION_DAYS);
      if (purged > 0) {
        log.debug('Purged old pulse logs', { purged });
      }
    } catch (err) {
      log.warn('Pulse log cleanup failed', { error: String(err) });
    }
  }

  private async tick(): Promise<void> {
    if (!this.running) return;

    // A pulse is already in flight — almost always a user-triggered manual
    // pulse (two scheduled pulses can't overlap, since each schedules its
    // successor only on completion). Don't start a second pulse, but DO
    // re-arm the timer: this tick consumed the pending timeout, and manual
    // pulses never reschedule themselves (gated on !manual in runPulse), so
    // without this the autonomous loop silently dies until the engine is
    // restarted. Retry at minInterval so a normal cadence resumes promptly
    // once the in-flight pulse clears.
    if (this.activePulse) {
      this.scheduleNext(this.config.minIntervalMs);
      return;
    }

    // Quiet hours check
    const hour = new Date().getHours();
    if (this.isQuietHours(hour)) {
      log.info('Quiet hours active, skipping pulse cycle.');
      this.scheduleNext(this.config.maxIntervalMs);
      return;
    }

    try {
      await this.runPulse(this.config.userId);
    } catch (error) {
      log.warn('Pulse cycle failed', { error: String(error) });
      if (this.running) {
        this.scheduleNext(this.config.maxIntervalMs);
      }
    }
  }

  private isQuietHours(hour: number): boolean {
    const start = this.config.quietHoursStart;
    const end = this.config.quietHoursEnd;

    if (start <= end) {
      // e.g. 9-17
      return hour >= start && hour < end;
    }
    // Wraps around midnight (e.g. 22-7)
    return hour >= start || hour < end;
  }

  private async logResult(result: PulseResult): Promise<void> {
    try {
      const repo = createAutonomyLogRepo(result.userId);
      await repo.insert({
        userId: result.userId,
        pulsedAt: result.pulsedAt,
        durationMs: result.durationMs,
        signalsFound: result.signalsFound,
        llmCalled: result.llmCalled,
        actionsCount: result.actionsExecuted.length,
        actions: result.actionsExecuted,
        reportMsg: result.reportMessage || null,
        error: result.error ?? null,
        manual: result.manual,
        signalIds: result.signalIds ?? [],
        urgencyScore: result.urgencyScore ?? 0,
      });
    } catch (error) {
      log.warn('Failed to persist pulse result to DB', { error: String(error) });
    }
  }
}

// ============================================================================
// Singleton
// ============================================================================

let engineInstance: AutonomyEngine | null = null;

/**
 * Get or create the singleton AutonomyEngine instance.
 */
export function getAutonomyEngine(config?: AutonomyEngineConfig): AutonomyEngine {
  if (!engineInstance) {
    engineInstance = new AutonomyEngine(config ?? { userId: 'default' });
  }
  return engineInstance;
}

/**
 * Create an IPulseService adapter from the engine instance.
 * This is registered in the ServiceRegistry at boot.
 */
export function createPulseServiceAdapter(engine: AutonomyEngine): IPulseService {
  return {
    start: () => engine.start(),
    stop: () => engine.stop(),
    isRunning: () => engine.isRunning(),
    runPulse: (userId, manual) => engine.runPulse(userId, manual),
    getRecentLogs: (userId, limit) => engine.getRecentLogs(userId, limit),
    getStats: (userId) => engine.getStats(userId),
  };
}

/**
 * Stop and destroy the singleton engine (for testing/shutdown).
 */
export function stopAutonomyEngine(): void {
  if (engineInstance) {
    engineInstance.stop();
    engineInstance = null;
  }
}
