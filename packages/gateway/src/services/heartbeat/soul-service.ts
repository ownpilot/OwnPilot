/**
 * Soul Heartbeat Service
 *
 * Bridges the core HeartbeatRunner with gateway repositories and services.
 * Registers a 'run_heartbeat' action handler with the Trigger Engine.
 *
 * Architecture:
 * - `SoulHeartbeatService` is the canonical class — takes a RuntimeContext
 *   in its constructor (defaults to the process-wide singleton) so tests
 *   can swap individual capabilities without per-global mocking.
 * - Module-level exports (`getHeartbeatRunner`, `runAgentHeartbeat`, etc.)
 *   delegate to a process-default instance for backward compatibility.
 *
 * Crew orchestration:
 * - runInHeartbeatContext() wraps every agent.chat() call so communication
 *   tools (read_agent_inbox, send_agent_message, crew tools) resolve the
 *   correct soul agent ID instead of the generic human userId.
 * - Crew context (members, unread count, coordination pattern) is fetched
 *   on demand and prepended to each task prompt when the soul belongs to
 *   a crew. Results are cached per agent for short-lived re-use.
 */

import {
  HeartbeatRunner,
  AgentCommunicationBus,
  BudgetTracker,
  runInExecContext,
} from '@ownpilot/core/agent';
import { calculateCost } from '@ownpilot/core/costs';
import { getRuntimeContext } from '@ownpilot/core/services';
import type {
  HeartbeatToolCallRecord,
  IHeartbeatAgentEngine,
  IHeartbeatEventBus,
  ISoulRepository,
  IHeartbeatLogRepository,
} from '@ownpilot/core/agent';
import type { AIProvider } from '@ownpilot/core/costs';
import type { RuntimeContext } from '@ownpilot/core/services';
import { buildCrewContextSection, getDefaultModelForProvider } from '@ownpilot/core/agent';
import type { CrewContextInfo } from '@ownpilot/core/agent';
import { getAdapterSync } from '../../db/adapters/index.js';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import { getHeartbeatLogRepository } from '../../db/repositories/heartbeats/log.js';
import { getAgentMessagesRepository } from '../../db/repositories/agents/messages.js';
import { getCrewsRepository } from '../../db/repositories/crew/index.js';
import { syncHeartbeatTriggers } from '../../routes/souls/heartbeat-triggers.js';
import { runInHeartbeatContext } from './context.js';
import { getSessionWorkspacePath } from '../../workspace/file-workspace.js';
import { getLog } from '@ownpilot/core/services';
import { HeartbeatCircuitBreaker, HeartbeatMetricsCollector } from '@ownpilot/core/agent';
import type { BudgetForecaster } from '@ownpilot/core/agent';
import { HEARTBEAT_CREW_CONTEXT_CACHE_TTL_MS, AI_META_TOOL_NAMES } from '../../config/defaults.js';
import { TTLCache } from '../../utils/ttl-cache.js';
import { resolveToolAlias } from '../../tools/registry/aliases.js';
import { spellingsToAllow } from '../permission/gate.js';

const log = getLog('SoulHeartbeatService');

const CREW_CONTEXT_CACHE_TTL_MS =
  parseInt(process.env.SOUL_CREW_CONTEXT_CACHE_TTL_MS ?? '', 10) ||
  HEARTBEAT_CREW_CONTEXT_CACHE_TTL_MS;

/** Bound the size of stored tool-call previews so heartbeat_log rows stay small. */
const TOOL_CALL_PREVIEW_MAX_CHARS = 500;

/** Max query-relevant memories injected per heartbeat task prompt. */
const HEARTBEAT_MEMORY_RECALL_LIMIT = 5;
/** Min task-prompt length before we bother with relevance recall. */
const HEARTBEAT_MEMORY_RECALL_MIN_CHARS = 8;

const META_TOOL_BASE_NAMES = new Set<string>(AI_META_TOOL_NAMES);

/**
 * Coarse soul-autonomy categories → the tool base names they govern. Soul
 * `allowedActions`/`blockedActions`/`requiresApproval` may be exact tool names
 * (e.g. 'search_web') OR capability categories (e.g. crew defaults
 * 'execute_code'/'delete_data'). Map both so a soul's configured restrictions are
 * ENFORCED at the heartbeat tool gate, not merely described in the system prompt.
 */
const SOUL_ACTION_CATEGORY_MATCHERS: Record<string, (toolBase: string) => boolean> = {
  execute_code: (b) => b.startsWith('execute_') || b === 'compile_code' || b === 'package_manager',
  code_execution: (b) =>
    b.startsWith('execute_') || b === 'compile_code' || b === 'package_manager',
  delete_data: (b) => b.startsWith('delete_'),
  modify_files: (b) =>
    [
      'write_file',
      'edit_file',
      'delete_file',
      'move_file',
      'copy_file',
      'create_directory',
    ].includes(b),
  send_email: (b) => b === 'send_email' || b === 'reply_email',
  send_message: (b) => b.startsWith('send_') || b.startsWith('broadcast_'),
};

/** Tools that send or destroy mail. */
const MAIL_ACTION_TOOLS = new Set(['send_email', 'reply_email', 'delete_email']);

function soulActionBaseName(name: string): string {
  return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
}

/** Whether a tool is governed by any of the given soul autonomy actions. */
function toolMatchesSoulActions(toolName: string, actions: string[]): boolean {
  const toolBase = soulActionBaseName(toolName);
  for (const action of actions) {
    if (soulActionBaseName(action) === toolBase) return true;
    const matcher = SOUL_ACTION_CATEGORY_MATCHERS[action];
    if (matcher && matcher(toolBase)) return true;
  }
  return false;
}

/** Meta-tools that run another tool named in their arguments. */
const META_DISPATCH_TOOL_NAMES = new Set<string>(['use_tool', 'batch_use_tool']);

/**
 * The tools a call will actually run, i.e. what the soul action lists must judge:
 * one entry per tool run, listing its possible spellings. Heartbeat agents expose
 * only the meta-tools, so real work arrives as use_tool / batch_use_tool: judge
 * the dispatched tool_name(s), plus their alias spelling (the dispatcher rewrites
 * an unknown name through resolveToolAlias). Other meta-tools (search_tools /
 * get_tool_help) govern nothing. Returns null for a dispatch with no verifiable
 * target or a nested dispatch (refused).
 */
function soulGovernedTools(
  toolName: string,
  args: Record<string, unknown> | undefined
): string[][] | null {
  const base = soulActionBaseName(toolName);
  if (!META_DISPATCH_TOOL_NAMES.has(base)) {
    return META_TOOL_BASE_NAMES.has(base) ? [] : [[toolName]];
  }
  const calls: unknown[] | null =
    base === 'use_tool' ? [args] : Array.isArray(args?.calls) ? (args.calls as unknown[]) : null;
  if (!calls || calls.length === 0) return null;

  const governed: string[][] = [];
  for (const call of calls) {
    const inner =
      call && typeof call === 'object' ? (call as { tool_name?: unknown }).tool_name : undefined;
    if (typeof inner !== 'string' || !inner) return null;
    const alias = resolveToolAlias(inner);
    const spellings = alias ? [inner, alias] : [inner];
    if (spellings.some((n) => META_DISPATCH_TOOL_NAMES.has(soulActionBaseName(n)))) return null;
    if (!spellings.some((n) => META_TOOL_BASE_NAMES.has(soulActionBaseName(n)))) {
      governed.push(spellings);
    }
  }
  return governed;
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…`;
}

/**
 * Query the MemoryService for entries relevant to this heartbeat task and
 * render them as a markdown section to prepend to the prompt. Mirrors the
 * chat path's buildRelevantMemorySection so heartbeats with the opt-in flag
 * get the same auto-recall affordance. Returns '' on miss / error / no
 * MemoryService — never throws, never blocks the heartbeat.
 *
 * The first argument is the soul's `agentId`, which is what
 * `runtime.memory.createMemory(agentId, …)` uses as the scope key in
 * soul-service's saveMemory adapter — so a soul recalls its own memories,
 * not the human user's.
 */
async function buildRelevantMemorySection(agentId: string, taskPrompt: string): Promise<string> {
  const text = taskPrompt.trim();
  if (text.length < HEARTBEAT_MEMORY_RECALL_MIN_CHARS) return '';
  const { hasMemoryService, getMemoryService } = await import('@ownpilot/core');
  if (!hasMemoryService()) return '';

  try {
    const hits = await getMemoryService().hybridSearch(agentId, text, {
      limit: HEARTBEAT_MEMORY_RECALL_LIMIT,
    });
    if (hits.length === 0) return '';

    const lines: string[] = [];
    for (const m of hits) {
      const content = m.content.trim();
      if (!content) continue;
      lines.push(`- ${content}`);
    }
    if (lines.length === 0) return '';

    return `## Relevant memories (from recall)\n${lines.join('\n')}`;
  } catch (err) {
    log.debug('Heartbeat memory recall failed (non-fatal)', { agentId, error: String(err) });
    return '';
  }
}

/**
 * Build a lean record from a raw tool call + result for persistence on the
 * heartbeat log. Args are truncated; tool output bodies are intentionally
 * dropped (only the error preview is kept when the call failed) so storage
 * stays bounded even when an agent makes many large tool calls.
 */
function buildToolCallRecord(
  toolCall: { name: string; arguments: string },
  toolResult: { content: string; isError: boolean; durationMs: number }
): HeartbeatToolCallRecord {
  const record: HeartbeatToolCallRecord = {
    tool: toolCall.name,
    durationMs: toolResult.durationMs,
    success: !toolResult.isError,
  };
  if (toolCall.arguments) {
    record.argsPreview = truncate(toolCall.arguments, TOOL_CALL_PREVIEW_MAX_CHARS);
  }
  if (toolResult.isError && toolResult.content) {
    record.errorPreview = truncate(toolResult.content, TOOL_CALL_PREVIEW_MAX_CHARS);
  }
  return record;
}

// ============================================================================
// Gateway repository adapters
// ============================================================================

/**
 * Bring the soul's run_heartbeat schedule trigger in line with the soul's stored
 * heartbeat settings. Best effort: logged, never thrown into a heartbeat cycle.
 */
async function syncSoulHeartbeatTrigger(agentId: string): Promise<void> {
  try {
    const soul = await getSoulsRepository().getByAgentId(agentId);
    await syncHeartbeatTriggers(agentId, soul ? soul.heartbeat : { enabled: false });
  } catch (err) {
    log.warn(`Failed to sync heartbeat trigger for agent ${agentId}`, { error: String(err) });
  }
}

function createSoulRepoAdapter(): ISoulRepository {
  const repo = getSoulsRepository();
  return {
    getByAgentId: (agentId) => repo.getByAgentId(agentId),
    update: (soul) => repo.update(soul),
    createVersion: (soul, changeReason, changedBy) =>
      repo.createVersion(soul, changeReason, changedBy),
    // The runner auto-pauses here (consecutive errors, budget exceeded). Without
    // the sync the soul's trigger stays enabled and fails every interval.
    setHeartbeatEnabled: async (agentId, enabled) => {
      await repo.setHeartbeatEnabled(agentId, enabled);
      await syncSoulHeartbeatTrigger(agentId);
    },
    updateTaskStatus: (agentId, taskId, status) => repo.updateTaskStatus(agentId, taskId, status),
    updateHeartbeatChecklist: (agentId, checklist) =>
      repo.updateHeartbeatChecklist(agentId, checklist),
  };
}

function createHeartbeatLogRepoAdapter(): IHeartbeatLogRepository {
  const repo = getHeartbeatLogRepository();
  return {
    getRecent: (agentId, limit) => repo.getRecent(agentId, limit),
    getLatest: (agentId) => repo.getLatest(agentId),
    create: (entry) => repo.create(entry),
  };
}

// ============================================================================
// SoulHeartbeatService — class form (takes RuntimeContext explicitly)
// ============================================================================

class SoulHeartbeatService {
  private runner: HeartbeatRunner | null = null;
  /**
   * One runner per soul: HeartbeatRunner keeps its circuit breaker, metrics
   * window and budget forecaster per instance, so a single shared runner let
   * one failing soul open the breaker (skip cycles) for every other soul.
   */
  private readonly agentRunners = new Map<string, HeartbeatRunner>();
  private runnerDeps: {
    agentEngine: IHeartbeatAgentEngine;
    soulRepo: ISoulRepository;
    hbLogRepo: IHeartbeatLogRepository;
    budgetTracker: BudgetTracker;
  } | null = null;
  private communicationBus: AgentCommunicationBus | null = null;
  private circuitBreaker: HeartbeatCircuitBreaker | null = null;
  private metricsCollector: HeartbeatMetricsCollector | null = null;
  private readonly budgetForecasters = new Map<string, BudgetForecaster>();
  private readonly crewContextCache: TTLCache<string, string | null>;
  private readonly runtimeOverride: RuntimeContext | null;

  /**
   * Capabilities resolved on demand. Construction stays cheap and does not
   * require the runtime context to be fully wired — that's only needed when
   * a heartbeat cycle actually runs. Tests can pass an explicit context to
   * pin every capability without touching globals.
   */
  private get runtime(): RuntimeContext {
    return this.runtimeOverride ?? getRuntimeContext();
  }

  constructor(runtime: RuntimeContext | null = null) {
    this.runtimeOverride = runtime;
    this.crewContextCache = new TTLCache<string, string | null>({
      defaultTtlMs: CREW_CONTEXT_CACHE_TTL_MS,
    });
  }

  /**
   * Dispose the AgentCommunicationBus timer and clear cached state. Call in
   * shutdown hooks or test teardown.
   */
  reset(): void {
    this.communicationBus?.dispose();
    this.communicationBus = null;
    this.runner = null;
    this.agentRunners.clear();
    this.runnerDeps = null;
    this.circuitBreaker = null;
    this.metricsCollector = null;
    this.budgetForecasters.clear();
  }

  /** Lazily build (and cache) the HeartbeatRunner. */
  getRunner(): HeartbeatRunner {
    if (!this.runner) {
      this.circuitBreaker = new HeartbeatCircuitBreaker({
        failureThreshold: 3,
        cooldownMs: 60_000,
      });
      this.metricsCollector = new HeartbeatMetricsCollector({
        rollingWindowSize: 10,
      });
      this.runner = this.createRunner(this.circuitBreaker, this.metricsCollector);
    }
    return this.runner;
  }

  /** The runner owning `agentId`'s circuit breaker / metrics / forecaster. */
  getRunnerFor(agentId: string): HeartbeatRunner {
    let runner = this.agentRunners.get(agentId);
    if (!runner) {
      runner = this.createRunner(
        new HeartbeatCircuitBreaker({ failureThreshold: 3, cooldownMs: 60_000 }),
        new HeartbeatMetricsCollector({ rollingWindowSize: 10 })
      );
      this.agentRunners.set(agentId, runner);
    }
    return runner;
  }

  /** Build a runner over the shared engine / repos / communication bus. */
  private createRunner(
    circuitBreaker: HeartbeatCircuitBreaker,
    metricsCollector: HeartbeatMetricsCollector
  ): HeartbeatRunner {
    if (!this.runnerDeps || !this.communicationBus) {
      const msgRepo = getAgentMessagesRepository();
      this.communicationBus = new AgentCommunicationBus(msgRepo, this.createEventBusAdapter());
      this.runnerDeps = {
        soulRepo: createSoulRepoAdapter(),
        hbLogRepo: createHeartbeatLogRepoAdapter(),
        budgetTracker: new BudgetTracker(getAdapterSync()),
        agentEngine: this.createAgentEngine(),
      };
    }
    const deps = this.runnerDeps;
    return new HeartbeatRunner(
      deps.agentEngine,
      deps.soulRepo,
      this.communicationBus,
      deps.hbLogRepo,
      deps.budgetTracker,
      this.createEventBusAdapter(),
      circuitBreaker,
      metricsCollector
    );
  }

  /**
   * The shared AgentCommunicationBus instance. Initialises the runner on
   * first call. Used by crew-tools.ts for broadcast_to_crew.
   */
  getCommunicationBus(): AgentCommunicationBus {
    this.getRunner();
    if (!this.communicationBus) {
      throw new Error('AgentCommunicationBus not initialized — heartbeat runner failed to start');
    }
    return this.communicationBus;
  }

  /**
   * Run a heartbeat cycle for a specific agent. Called by the trigger
   * engine's 'run_heartbeat' action handler.
   */
  runHeartbeatDetailed(
    agentId: string,
    force = false
  ): ReturnType<HeartbeatRunner['runHeartbeat']> {
    return this.getRunnerFor(agentId).runHeartbeat(agentId, force);
  }

  async runHeartbeat(
    agentId: string,
    force = false
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const result = await this.runHeartbeatDetailed(agentId, force);
      if (result.ok) {
        const failures = result.value.tasks.filter((task) => task.status === 'failure');
        if (failures.length)
          return {
            success: false,
            error: failures.map((task) => task.error || task.taskId).join('; '),
          };
        log.info(`Heartbeat completed for agent ${agentId}`, {
          tasksRun: result.value.tasks.length,
          cost: result.value.totalCost,
          durationMs: result.value.durationMs,
        });
        return { success: true };
      } else {
        log.warn(`Heartbeat failed for agent ${agentId}: ${result.error.message}`);
        // A soul paused before its trigger was synced (e.g. auto-paused by an
        // older build) would otherwise fail like this every interval.
        if (result.error.message === 'Soul not found or heartbeat disabled') {
          await syncSoulHeartbeatTrigger(agentId);
        }
        return { success: false, error: result.error.message };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error(`Heartbeat error for agent ${agentId}: ${msg}`);
      return { success: false, error: msg };
    }
  }

  // ---------------------------------------------------------------------------
  // Crew context (membership + unread count) injected into task prompts
  // ---------------------------------------------------------------------------

  private async buildCrewContext(agentId: string, crewId: string): Promise<string | null> {
    try {
      const crewRepo = getCrewsRepository();
      const soulsRepo = getSoulsRepository();
      const msgRepo = getAgentMessagesRepository();

      const [crew, members, unreadCount] = await Promise.all([
        crewRepo.getById(crewId),
        crewRepo.getMembers(crewId),
        msgRepo.countUnread(agentId),
      ]);

      if (!crew || members.length === 0) return null;

      const memberInfos = await Promise.all(
        members.map(async (m) => {
          const soul = await soulsRepo.getByAgentId(m.agentId);
          return {
            agentId: m.agentId,
            name: soul?.identity.name ?? m.agentId,
            emoji: soul?.identity.emoji ?? '🤖',
            role: m.role,
            isCurrentAgent: m.agentId === agentId,
          };
        })
      );

      const ctx: CrewContextInfo = {
        crewId,
        crewName: crew.name,
        coordinationPattern: crew.coordinationPattern,
        members: memberInfos,
        unreadCount,
      };

      return buildCrewContextSection(ctx);
    } catch (err) {
      log.warn('Failed to build crew context for heartbeat', {
        agentId,
        crewId,
        error: String(err),
      });
      return null;
    }
  }

  private async getCachedCrewContext(agentId: string, crewId: string): Promise<string | null> {
    const cacheKey = `${agentId}:${crewId}`;
    const cached = this.crewContextCache.get(cacheKey);
    if (cached !== null) return cached;
    const value = await this.buildCrewContext(agentId, crewId);
    // Cache null as empty string to avoid repeated DB lookups for solo agents
    this.crewContextCache.set(cacheKey, value ?? '');
    return value;
  }

  // ---------------------------------------------------------------------------
  // Agent engine — sends each heartbeat task prompt to the LLM
  // ---------------------------------------------------------------------------

  private createAgentEngine(): IHeartbeatAgentEngine {
    const runtime = this.runtime;
    const getCachedCrewContext = (agentId: string, crewId: string) =>
      this.getCachedCrewContext(agentId, crewId);

    return {
      async processMessage(request) {
        // Dynamic import to avoid circular dependencies
        const { getOrCreateChatAgent } = await import('../agent/service.js');

        // Use provider/model from soul config (passed via context) when available,
        // otherwise resolve via the LLMRouter capability.
        const ctxProvider = request.context?.provider as string | undefined;
        const ctxModel = request.context?.model as string | undefined;
        const ctxFallbackProvider = request.context?.fallbackProvider as string | undefined;
        const ctxFallbackModel = request.context?.fallbackModel as string | undefined;

        const picked = await runtime.llm.pick({
          explicitProvider: ctxProvider,
          explicitModel: ctxModel,
          process: 'pulse',
          errorContext: 'soul heartbeat',
        });

        const provider = picked.provider || 'anthropic';
        const model = picked.model || getDefaultModelForProvider(provider)?.id || 'default';

        const fallbackProvider = ctxFallbackProvider ?? picked.fallbackProvider;
        const fallbackModel = ctxFallbackModel ?? picked.fallbackModel;
        const fallback =
          fallbackProvider && fallbackModel
            ? { provider: fallbackProvider, model: fallbackModel }
            : undefined;

        // Dedicated per-soul agent. The bare (provider, model, fallback) key is
        // shared with the scheduler / channel routing / other souls: a second
        // soul firing mid-task failed with "already processing", and every
        // soul's prompts + replies were replayed into the next soul's task.
        const agent = await getOrCreateChatAgent(
          provider,
          model,
          fallback,
          null,
          `soul-heartbeat-${request.agentId}`
        );

        // Inject crew context at the top of the task prompt when in a crew.
        const crewId = request.context?.crewId as string | undefined;
        let taskMessage = request.message;
        if (crewId) {
          log.info(`[Heartbeat ${request.agentId}] Injecting crew context (crew: ${crewId})`);
          const crewSection = await getCachedCrewContext(request.agentId, crewId);
          if (crewSection) {
            taskMessage = `${crewSection}\n${taskMessage}`;
          }
        }

        // Opt-in auto memory recall — mirrors the chat path's
        // context-injection middleware so heartbeats can leverage the same
        // hybrid (vector + FTS) recall instead of forcing every prompt to
        // call the recall_memory tool explicitly. Soft-fails on any error
        // so the heartbeat still runs without memories on a recall miss.
        const wantRecall = request.context?.injectRelevantMemories === true;
        if (wantRecall) {
          const memorySection = await buildRelevantMemorySection(request.agentId, request.message);
          if (memorySection) {
            taskMessage = `${memorySection}\n\n${taskMessage}`;
          }
        }

        // Claw mode (autonomy level 5) — bypass all tool restrictions
        const clawMode = request.context?.clawMode === true;

        // Enforce allowedTools (task-level) and skillAccess (soul-level) restrictions.
        const allowedTools = request.context?.allowedTools as string[] | undefined;
        const skillAccessAllowed = request.context?.skillAccessAllowed as string[] | undefined;
        const skillAccessBlocked = request.context?.skillAccessBlocked as string[] | undefined;

        // Soul-level autonomy lists (allowed/blocked/requiresApproval). These were
        // previously injected into the system prompt only — never enforced at the
        // tool gate — so a heartbeat (fully unattended) could call any tool the
        // model chose. Load them so the gate below ENFORCES them.
        let soulAllowedActions: string[] = [];
        let soulBlockedActions: string[] = [];
        let soulRequiresApproval: string[] = [];
        try {
          const soul = await getSoulsRepository().getByAgentId(request.agentId);
          soulAllowedActions = soul?.autonomy?.allowedActions ?? [];
          soulBlockedActions = soul?.autonomy?.blockedActions ?? [];
          soulRequiresApproval = soul?.autonomy?.requiresApproval ?? [];
        } catch (err) {
          log.warn(
            `[Heartbeat ${request.agentId}] Could not load soul autonomy; tool gate runs without per-soul action lists: ${err instanceof Error ? err.message : String(err)}`
          );
        }

        // Authorization gate. ALWAYS install it for non-claw heartbeats (claw mode
        // = autonomy level 5 is deliberately unrestricted). Previously the gate was
        // installed only when a skillAccess/allowedTools filter happened to exist,
        // so the common default soul ran tool calls with NO approval gate at all.
        const gate = clawMode ? null : runtime.permissions;

        // Per-call workspace scoping. Heartbeats share the cached chat agent
        // across souls, so we cannot setWorkspaceDir on its registry without
        // racing across concurrent souls. Instead we wrap each chat() call in
        // an ExecContext — ToolRegistry consults that AsyncLocalStorage as a
        // third-tier fallback for `context.workspaceDir`, so file-system
        // tools spawned by this heartbeat only see this soul's session dir.
        const taskWorkspaceId = request.context?.workspaceId as string | undefined;
        let workspaceDir: string | undefined;
        if (taskWorkspaceId) {
          try {
            workspaceDir = getSessionWorkspacePath(taskWorkspaceId);
          } catch (err) {
            log.warn(
              `[Heartbeat ${request.agentId}] Could not resolve workspaceId="${taskWorkspaceId}"; file tools will use process.cwd(): ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }

        // Per-task tool-call audit trail. Heartbeat operators have no other
        // way to see which tools a soul actually invoked, so we record a
        // bounded preview per call and return it for persistence with the
        // heartbeat_log row.
        const toolCalls: HeartbeatToolCallRecord[] = [];

        const runChat = () =>
          runInHeartbeatContext({ agentId: request.agentId, crewId }, () =>
            agent.chat(taskMessage, {
              onBeforeToolCall: gate
                ? async (toolCall) => {
                    let parsedArgs: Record<string, unknown> | undefined;
                    if (toolCall.arguments) {
                      try {
                        parsedArgs = JSON.parse(toolCall.arguments) as Record<string, unknown>;
                      } catch {
                        parsedArgs = undefined;
                      }
                    }

                    // Soul autonomy enforcement (deny lists first), applied to the
                    // tool(s) that will actually run: the meta-tools themselves are
                    // never blocked (they are how the agent reaches any tool), but
                    // a use_tool / batch_use_tool call is judged by what it dispatches.
                    const governed = soulGovernedTools(toolCall.name, parsedArgs);
                    if (governed === null) {
                      return {
                        approved: false,
                        reason: `Tool '${toolCall.name}' call has no verifiable target tool`,
                      };
                    }
                    // Deny lists match ANY spelling.
                    const spellings = governed.flat();
                    const blocked = spellings.find((n) =>
                      toolMatchesSoulActions(n, soulBlockedActions)
                    );
                    if (blocked) {
                      return {
                        approved: false,
                        reason: `Tool '${blocked}' is blocked by this soul's autonomy policy (blockedActions)`,
                      };
                    }
                    // requiresApproval in an UNATTENDED heartbeat = no UI to
                    // approve → fail closed (block), matching the non-interactive
                    // downgrade the trigger 'tool' action applies.
                    const needsApproval = spellings.find((n) =>
                      toolMatchesSoulActions(n, soulRequiresApproval)
                    );
                    if (needsApproval) {
                      return {
                        approved: false,
                        reason: `Tool '${needsApproval}' requires approval and cannot be auto-approved in an unattended heartbeat`,
                      };
                    }
                    // Mail is irreversible and leaves the machine: unattended
                    // runs may touch it only when the soul allows it by name.
                    const unlistedMail = spellings.find(
                      (n) =>
                        MAIL_ACTION_TOOLS.has(soulActionBaseName(n)) &&
                        !toolMatchesSoulActions(n, soulAllowedActions)
                    );
                    if (unlistedMail) {
                      return {
                        approved: false,
                        reason: `Tool '${unlistedMail}' must be listed in this soul's allowedActions to run in an unattended heartbeat`,
                      };
                    }
                    // allowedActions, when set, is an allowlist: anything not on
                    // it (and not a meta-tool) is denied. It must admit the
                    // spelling the dispatcher will actually run.
                    const notAllowed =
                      soulAllowedActions.length > 0
                        ? governed
                            .flatMap(([name, alias]) => spellingsToAllow(name!, alias ?? null))
                            .find((n) => !toolMatchesSoulActions(n, soulAllowedActions))
                        : undefined;
                    if (notAllowed) {
                      return {
                        approved: false,
                        reason: `Tool '${notAllowed}' is not in this soul's allowedActions`,
                      };
                    }

                    const decision = await gate.check({
                      actorId: request.agentId,
                      tool: toolCall.name,
                      context: {
                        actorType: 'soul-heartbeat',
                        allowedTools,
                        skillAccessAllowed,
                        skillAccessBlocked,
                        args: parsedArgs,
                      },
                    });
                    if (decision.type === 'allow') {
                      return { approved: true };
                    }
                    return { approved: false, reason: decision.reason };
                  }
                : undefined,
              onToolEnd: (toolCall, toolResult) => {
                toolCalls.push(buildToolCallRecord(toolCall, toolResult));
              },
            })
          );

        const result = workspaceDir
          ? await runInExecContext({ workspaceDir }, runChat)
          : await runChat();

        if (!result.ok) {
          throw result.error;
        }

        const usage = result.value.usage;
        const cost = usage
          ? calculateCost(
              provider as AIProvider,
              model,
              usage.promptTokens ?? 0,
              usage.completionTokens ?? 0,
              undefined,
              usage
            )
          : undefined;

        return {
          content: result.value.content,
          tokenUsage: usage
            ? { input: usage.promptTokens, output: usage.completionTokens }
            : undefined,
          cost,
          toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        };
      },

      async saveMemory(agentId, content, source) {
        try {
          await runtime.memory.createMemory(agentId, {
            content,
            source,
            type: 'fact',
          });
        } catch (err) {
          log.warn('Failed to save heartbeat memory', { agentId, error: String(err) });
        }
      },

      // H4: Implemented — was missing, causing silent output loss for note-type tasks
      async createNote(note) {
        try {
          await runtime.memory.createMemory('system', {
            content: note.content,
            source: note.source,
            type: 'fact',
            tags: [note.category],
          });
        } catch (err) {
          log.warn('Failed to create heartbeat note', {
            category: note.category,
            error: String(err),
          });
        }
      },

      // M8: Use chatId when provided, not always 'default'
      async sendToChannel(channel, message, chatId) {
        try {
          const { sendTelegramMessage } = await import('../../tools/notification-tools.js');
          if (channel === 'telegram') {
            await sendTelegramMessage(chatId ?? 'default', message);
          } else {
            log.debug(`Channel ${channel} not supported for heartbeat output`);
          }
        } catch (err) {
          log.warn('Failed to send heartbeat output to channel', {
            channel,
            error: String(err),
          });
        }
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Event bus adapter — bridges core IHeartbeatEventBus to the EventSystem
  // ---------------------------------------------------------------------------

  // H5: Wire to real EventBus so soul.heartbeat.* events reach UI/WS subscribers
  private createEventBusAdapter(): IHeartbeatEventBus {
    const runtime = this.runtime;
    return {
      emit(event, payload) {
        try {
          runtime.events.emit(event as never, 'soul-heartbeat', payload as never);
        } catch {
          // EventSystem may not be initialized in tests — fall through to log
        }
        log.info(`[HeartbeatEvent] ${event}`, payload as Record<string, unknown>);
      },
    };
  }
}

// ============================================================================
// Process-default instance + backward-compatible module-level exports
// ============================================================================

let _defaultInstance: SoulHeartbeatService | null = null;

function getDefaultInstance(): SoulHeartbeatService {
  if (!_defaultInstance) {
    _defaultInstance = new SoulHeartbeatService();
  }
  return _defaultInstance;
}

/**
 * Reset the default singleton — disposes the AgentCommunicationBus timer.
 * Call in server shutdown hooks and test teardown.
 */
export function resetHeartbeatRunner(): void {
  if (_defaultInstance) {
    _defaultInstance.reset();
    _defaultInstance = null;
  }
}

export function getHeartbeatRunner(): HeartbeatRunner {
  return getDefaultInstance().getRunner();
}

/**
 * Returns the shared AgentCommunicationBus instance (initialises the runner
 * if not yet started). Used by crew-tools.ts for broadcast_to_crew.
 */
export function getCommunicationBus(): AgentCommunicationBus {
  return getDefaultInstance().getCommunicationBus();
}

/**
 * Run a heartbeat cycle for a specific agent.
 * Called by the trigger engine's 'run_heartbeat' action handler.
 */
export async function runAgentHeartbeat(
  agentId: string,
  force = false
): Promise<{ success: boolean; error?: string }> {
  return getDefaultInstance().runHeartbeat(agentId, force);
}

/** Detailed task outcomes, using the same per-agent runner and circuit breaker as scheduled cycles. */
export function runAgentHeartbeatDetailed(
  agentId: string,
  force = false
): ReturnType<HeartbeatRunner['runHeartbeat']> {
  return getDefaultInstance().runHeartbeatDetailed(agentId, force);
}
