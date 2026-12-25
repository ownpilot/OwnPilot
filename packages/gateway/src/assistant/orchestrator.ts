/**
 * Assistant Orchestrator
 *
 * This is the critical integration layer that connects:
 * - Memories (context injection)
 * - Goals (task awareness)
 * - Autonomy (action approval)
 * - Triggers (proactive behavior)
 *
 * It wraps the Agent to provide a fully autonomous personal AI assistant.
 */

import { getEventSystem } from '@ownpilot/core/events';
import { getMemoryService, getGoalService, getTriggerService } from '@ownpilot/core/services';
import { getBaseName, desanitizeToolName, type ToolCall } from '@ownpilot/core/tools';
import type { CliToolPolicy } from '@ownpilot/core/services';
import { getResourceRegistry } from '../services/resource/registry.js';
import { getApprovalManager, assessRisk, type ActionCategory } from '../autonomy/index.js';
import { needsConfirmation } from '../autonomy/risk.js';
import type { AutonomyConfig } from '../autonomy/types.js';
import { resolveToolAlias } from '../tools/registry/aliases.js';
import { getTriggerEngine } from '../triggers/engine.js';
import { getLog } from '../services/log.js';
import { getCliToolService } from '../services/cli/tool-service.js';

const log = getLog('Orchestrator');

function safeJsonParse(raw: string, fallback: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

interface OrchestratorOptions {
  userId: string;
  agentId?: string;
  /** Maximum memories to inject into context */
  maxMemories?: number;
  /** Maximum goals to inject into context */
  maxGoals?: number;
  /** Whether to check triggers after each message */
  enableTriggers?: boolean;
  /** Whether to enforce autonomy checks */
  enableAutonomy?: boolean;
}

/**
 * Build an enhanced system prompt with user context
 */
export async function buildEnhancedSystemPrompt(
  basePrompt: string,
  options: OrchestratorOptions
): Promise<{ prompt: string; stats: { memoriesUsed: number; goalsUsed: number } }> {
  const memoryService = getMemoryService();
  const goalService = getGoalService();

  const maxMemories = options.maxMemories ?? 10;
  const maxGoals = options.maxGoals ?? 5;

  // Strip previously injected sections to prevent accumulation.
  // The context-injection middleware calls this function on every request,
  // passing the agent's current systemPrompt which already contains sections
  // from the previous invocation. Without stripping, memories/goals/autonomy
  // sections duplicate on each request, bloating the prompt indefinitely.
  const injectedHeaders = [
    '\n---\n## User Context (from memory)',
    '\n---\n## Active Goals',
    '\n---\n## Available Data Resources',
    '\n---\n## Autonomy Level:',
  ];
  let cleanPrompt = basePrompt;
  let earliestIndex = cleanPrompt.length;
  for (const header of injectedHeaders) {
    const idx = cleanPrompt.indexOf(header);
    if (idx >= 0 && idx < earliestIndex) {
      earliestIndex = idx;
    }
  }
  if (earliestIndex < cleanPrompt.length) {
    cleanPrompt = cleanPrompt.slice(0, earliestIndex);
  }

  const sections: string[] = [cleanPrompt];
  let memoriesUsed = 0;
  let goalsUsed = 0;

  // === Parallel fetch: memories + goals ===
  const [memories, goals] = await Promise.all([
    memoryService.listMemories(options.userId, {
      limit: maxMemories,
      orderBy: 'importance',
    }),
    goalService.listGoals(options.userId, { status: 'active', limit: maxGoals }),
  ]);

  // === MEMORIES SECTION ===
  if (memories.length > 0) {
    memoriesUsed = memories.length;
    const memoryLines: string[] = [];

    // Group by type
    const facts = memories.filter((m) => m.type === 'fact');
    const preferences = memories.filter((m) => m.type === 'preference');
    const events = memories.filter((m) => m.type === 'event');

    if (facts.length > 0) {
      memoryLines.push('**Known Facts:**');
      facts.forEach((m) => memoryLines.push(`- ${m.content}`));
    }

    if (preferences.length > 0) {
      memoryLines.push('**User Preferences:**');
      preferences.forEach((m) => memoryLines.push(`- ${m.content}`));
    }

    if (events.length > 0) {
      memoryLines.push('**Recent Events:**');
      events.forEach((m) => memoryLines.push(`- ${m.content}`));
    }

    if (memoryLines.length > 0) {
      sections.push('\n---\n## User Context (from memory)\n' + memoryLines.join('\n'));
    }
  }

  // === GOALS SECTION ===
  if (goals.length > 0) {
    goalsUsed = goals.length;
    const goalLines: string[] = ['## Active Goals'];

    // Fetch all goal steps in parallel (avoids N+1 sequential queries)
    const allSteps = await Promise.all(
      goals.map((g) => goalService.getSteps(options.userId, g.id).catch(() => []))
    );

    for (let i = 0; i < goals.length; i++) {
      const goal = goals[i]!;
      const progressStr = `${Math.round(goal.progress)}%`;
      const dueStr = goal.dueDate ? ` (due: ${goal.dueDate})` : '';
      goalLines.push(`- **${goal.title}** [${progressStr}]${dueStr}`);
      if (goal.description) {
        goalLines.push(`  ${goal.description}`);
      }

      // Include pending steps (already fetched in parallel)
      const pendingSteps = allSteps[i]!.filter(
        (s) => s.status === 'pending' || s.status === 'in_progress'
      );
      if (pendingSteps.length > 0) {
        goalLines.push('  Next steps:');
        pendingSteps.slice(0, 3).forEach((s) => {
          goalLines.push(`  - [ ] ${s.title}`);
        });
      }
    }

    sections.push('\n---\n' + goalLines.join('\n'));
  }

  // === AVAILABLE RESOURCES ===
  const registry = getResourceRegistry();
  const resourceSummary = registry.getSummary();

  if (resourceSummary.length > 0) {
    const resourceLines: string[] = ['## Available Data Resources'];
    for (const r of resourceSummary) {
      resourceLines.push(`- **${r.displayName}** (\`${r.name}\`): ${r.description}`);
      resourceLines.push(`  Capabilities: ${r.capabilities.join(', ')}`);
    }
    sections.push('\n---\n' + resourceLines.join('\n'));
  }

  // === AUTONOMY GUIDANCE ===
  const approvalManager = getApprovalManager();
  const config = approvalManager.getUserConfig(options.userId);

  const autonomyLevelNames = ['Manual', 'Assisted', 'Supervised', 'Autonomous', 'Full'];
  const levelName = autonomyLevelNames[config.level] ?? 'Unknown';

  const autonomyBehavior: Record<number, string> = {
    0: 'Ask for explicit permission before taking any action.',
    1: 'Perform read-only operations freely. Ask permission for any modifications.',
    2: 'Perform most operations freely. Ask permission for destructive or irreversible actions.',
    3: 'Operate autonomously. Only ask for truly destructive actions.',
    4: 'Full autonomy. Take action immediately. The user trusts your judgment.',
  };

  sections.push(
    `\n---\n## Autonomy Level: ${levelName}\n` +
      `${autonomyBehavior[config.level] ?? autonomyBehavior[2]}\n` +
      `- Daily budget remaining: $${(config.dailyBudget - config.dailySpend).toFixed(2)}`
  );

  return {
    prompt: sections.join('\n'),
    stats: { memoriesUsed, goalsUsed },
  };
}

type ToolApprovalResult = {
  approved: boolean;
  requiresApproval: boolean;
  reason?: string;
  risk?: ReturnType<typeof assessRisk>;
};

/** Meta-tools that dispatch another tool by name (see tools/registry/meta-executors.ts). */
const META_DISPATCH_TOOLS = new Set(['use_tool', 'batch_use_tool']);

/** Base name of a registered (`core.x`), sanitized (`core__x`) or bare tool name. */
function toolBaseName(name: string): string {
  return getBaseName(desanitizeToolName(name));
}

/** Tool arguments as a plain object (JSON strings parsed; null/array/scalar -> {}). */
function toArgsObject(raw: unknown): Record<string, unknown> {
  const value: unknown = typeof raw === 'string' ? safeJsonParse(raw, {}) : raw;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The calls a tool call will actually execute. Chat exposes only the meta-tools,
 * so a `use_tool` / `batch_use_tool` call must be judged by the tool(s) it
 * dispatches — scoring the wrapper itself (always low risk) approved everything.
 * Alias names are checked too: the dispatcher resolves an unregistered name
 * through resolveToolAlias, so both forms must pass.
 */
function resolveDispatchedCalls(
  toolName: string,
  parsedArgs: Record<string, unknown>
): Array<{ name: string; args: Record<string, unknown> }> {
  const base = toolBaseName(toolName);
  if (!META_DISPATCH_TOOLS.has(base)) return [{ name: toolName, args: parsedArgs }];

  const entries: unknown[] =
    base === 'use_tool'
      ? [parsedArgs]
      : Array.isArray(parsedArgs.calls)
        ? (parsedArgs.calls as unknown[])
        : [];

  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const { tool_name: inner, arguments: innerArgs } = entry as Record<string, unknown>;
    if (typeof inner !== 'string' || !inner) continue; // dispatcher rejects these
    const args = toArgsObject(innerArgs);
    calls.push({ name: inner, args });
    const alias = resolveToolAlias(inner);
    if (alias && alias !== inner) calls.push({ name: alias, args });
  }
  // Malformed meta call (nothing to dispatch): judge the wrapper itself.
  return calls.length > 0 ? calls : [{ name: toolName, args: parsedArgs }];
}

/**
 * Check if a tool call should be allowed based on autonomy settings
 */
export async function checkToolCallApproval(
  userId: string,
  toolCall: ToolCall,
  context: Record<string, unknown> = {}
): Promise<ToolApprovalResult> {
  const approvalManager = getApprovalManager();
  const config = approvalManager.getUserConfig(userId);

  // Parse arguments once (used by risk assessment and CLI policy check)
  const parsedArgs = toArgsObject(toolCall.arguments || '{}');

  // Every dispatched call must pass; the first rejection rejects the whole call.
  let approvedResult: ToolApprovalResult | undefined;
  for (const call of resolveDispatchedCalls(toolCall.name, parsedArgs)) {
    const result = await checkSingleToolCall(userId, config, call.name, call.args, context);
    if (!result.approved) return result;
    if (!approvedResult || (result.risk?.score ?? 0) > (approvedResult.risk?.score ?? 0)) {
      approvedResult = result;
    }
  }
  return approvedResult ?? { approved: true, requiresApproval: false };
}

async function checkSingleToolCall(
  userId: string,
  config: AutonomyConfig,
  toolName: string,
  parsedArgs: Record<string, unknown>,
  context: Record<string, unknown>
): Promise<ToolApprovalResult> {
  const baseName = toolBaseName(toolName);

  // Map tool name to action category
  const category = mapToolToCategory(toolName);

  // Assess risk
  const risk = assessRisk(category, toolName, parsedArgs, context, config);

  // =========================================================================
  // CLI Tool policy override — per-tool granularity for run_cli_tool / install_cli_tool
  // The per-tool policy (allowed/prompt/blocked) takes precedence over the
  // generic risk score so that users can fine-tune which CLI tools auto-execute.
  // =========================================================================
  if (baseName === 'run_cli_tool' || baseName === 'install_cli_tool') {
    const cliToolName = parsedArgs.name as string | undefined;
    if (cliToolName) {
      const cliPolicy = await getCliToolPolicyForApproval(cliToolName, userId);
      if (cliPolicy === 'blocked') {
        return {
          approved: false,
          requiresApproval: true,
          reason: `CLI tool "${cliToolName}" is blocked by policy. Update it in Settings → CLI Tools.`,
          risk,
        };
      }
      if (cliPolicy === 'allowed' && baseName !== 'install_cli_tool') {
        // allowed = auto-approve for run, but install always requires approval
        return { approved: true, requiresApproval: false, risk };
      }
      if (cliPolicy === 'prompt') {
        // prompt = always require approval regardless of autonomy level
        return {
          approved: false,
          requiresApproval: true,
          reason: `CLI tool "${cliToolName}" requires approval (policy: prompt).`,
          risk,
        };
      }
    }
  }

  // If no approval required, auto-approve
  if (!risk.requiresApproval) {
    return { approved: true, requiresApproval: false, risk };
  }

  // Check if tool is explicitly allowed. The full name must match, so the list
  // cannot be widened by another tool with the same base name; models call
  // `core.x` as `core__x`.
  if (
    config.allowedTools.includes(toolName) ||
    config.allowedTools.includes(desanitizeToolName(toolName))
  ) {
    return { approved: true, requiresApproval: false, risk };
  }

  // Deny lists apply regardless of autonomy level and match the exact OR base
  // name, so a namespace prefix (`core.x`, `core__x`) cannot dodge them.
  if (config.blockedTools.includes(toolName) || config.blockedTools.includes(baseName)) {
    return {
      approved: false,
      requiresApproval: true,
      reason: `Tool "${toolName}" is blocked by your autonomy settings.`,
      risk,
    };
  }
  if ((config.blockedCategories ?? []).includes(category)) {
    return {
      approved: false,
      requiresApproval: true,
      reason: `Tool "${toolName}" is in the blocked category "${category}" of your autonomy settings.`,
      risk,
    };
  }
  const confirmationRequired = config.confirmationRequired ?? [];
  if (needsConfirmation(confirmationRequired, toolName, baseName)) {
    return {
      approved: false,
      requiresApproval: true,
      reason: `Tool "${toolName}" requires explicit confirmation by your autonomy settings.`,
      risk,
    };
  }

  // For supervised/autonomous levels, auto-approve medium risk
  if (config.level >= 2 && risk.level !== 'critical' && risk.level !== 'high') {
    return { approved: true, requiresApproval: false, risk };
  }

  // For autonomous/full levels, auto-approve high risk too
  if (config.level >= 3 && risk.level !== 'critical') {
    return { approved: true, requiresApproval: false, risk };
  }

  // Full autonomy: approve everything except critical
  if (config.level >= 4 && risk.level !== 'critical') {
    return { approved: true, requiresApproval: false, risk };
  }

  // Requires user approval
  return {
    approved: false,
    requiresApproval: true,
    reason: `Tool "${toolName}" requires approval (risk: ${risk.level})`,
    risk,
  };
}

/**
 * Map tool name to action category for risk assessment
 */
function mapToolToCategory(toolName: string): ActionCategory {
  const categoryMap: Record<string, ActionCategory> = {
    // Data tools
    create_memory: 'data_modification',
    delete_memory: 'data_modification',
    create_goal: 'data_modification',
    delete_goal: 'data_modification',
    create_task: 'data_modification',
    delete_task: 'data_modification',
    create_note: 'data_modification',
    delete_note: 'data_modification',

    // Communication tools
    send_email: 'external_communication',
    reply_email: 'external_communication',
    delete_email: 'external_communication',
    send_notification: 'external_communication',
    send_message: 'external_communication',

    // External tools
    fetch_url: 'api_call',
    search_web: 'api_call',
    http_request: 'api_call',

    // System tools
    execute_code: 'system_command',
    run_script: 'system_command',
    file_write: 'file_operation',
    file_delete: 'file_operation',

    // CLI tool execution
    run_cli_tool: 'system_command',
    install_cli_tool: 'system_command',
    list_cli_tools: 'tool_execution',

    // Financial tools
    make_payment: 'financial',
    transfer_funds: 'financial',
    create_subscription: 'financial',
  };

  return categoryMap[toolName] ?? categoryMap[toolBaseName(toolName)] ?? 'tool_execution';
}

/**
 * Evaluate and execute triggers after a chat message
 */
export async function evaluateTriggers(
  userId: string,
  message: string,
  response: string
): Promise<{ triggered: string[]; pending: string[]; executed: string[] }> {
  const triggerService = getTriggerService();
  const triggers = await triggerService.listTriggers(userId, { enabled: true });
  const triggerEngine = getTriggerEngine({ userId });

  const triggered: string[] = [];
  const pending: string[] = [];
  const executed: string[] = [];

  for (const trigger of triggers) {
    let shouldFire = false;

    if (trigger.type === 'condition') {
      // Check message-based conditions
      const condition = trigger.config as { condition?: string };

      if (condition.condition?.includes('message_contains:')) {
        const keyword = condition.condition.replace('message_contains:', '').trim();
        if (message.toLowerCase().includes(keyword.toLowerCase())) {
          shouldFire = true;
        }
      }

      if (condition.condition?.includes('response_contains:')) {
        const keyword = condition.condition.replace('response_contains:', '').trim();
        if (response.toLowerCase().includes(keyword.toLowerCase())) {
          shouldFire = true;
        }
      }
    }

    // Event-based triggers for chat_completed. A running engine already fires
    // them from the 'chat.completed' emit below (it matches the dot AND the
    // legacy underscore form), so firing here too ran each one twice.
    if (trigger.type === 'event' && !triggerEngine.isRunning()) {
      const event = trigger.config as { eventType?: string };
      if (event.eventType === 'chat_completed') {
        shouldFire = true;
      }
    }

    if (shouldFire) {
      triggered.push(trigger.id);

      // Execute the trigger action via the TriggerEngine
      try {
        const result = await triggerEngine.fireTrigger(trigger.id);
        if (result.success) {
          executed.push(trigger.id);
        } else {
          pending.push(trigger.id); // Failed execution, mark as pending
        }
      } catch (error) {
        log.warn(`[Orchestrator] Failed to execute trigger ${trigger.id}:`, error);
        pending.push(trigger.id);
      }
    }
  }

  // Emit chat.completed event via EventBus (triggers subscribe automatically)
  try {
    getEventSystem().emit('chat.completed', 'orchestrator', {
      userId,
      conversationId: '',
      messageLength: message.length,
      responseLength: response.length,
      toolCallsUsed: executed.length,
    });
  } catch {
    // EventSystem may not be initialized during tests
  }

  return { triggered, pending, executed };
}

/**
 * Extract and store memories from a conversation.
 *
 * Parses <memories> tags embedded by the AI in its response,
 * then stores them via batchRemember() for dedup-safe persistence.
 */
export async function extractMemories(
  userId: string,
  _message: string,
  response: string
): Promise<number> {
  const { extractMemoriesFromResponse } = await import('../utils/memory-extraction.js');
  const { memories } = extractMemoriesFromResponse(response);

  if (memories.length === 0) return 0;

  const memoryService = getMemoryService();
  const result = await memoryService.batchRemember(
    userId,
    memories.map((m) => ({
      type: m.type,
      content: m.content,
      source: 'conversation',
      importance: m.importance ?? 0.7,
    }))
  );

  return result.created;
}

/**
 * Update goal progress based on conversation
 */
export async function updateGoalProgress(
  userId: string,
  _message: string,
  response: string,
  _toolCalls?: readonly ToolCall[]
): Promise<void> {
  const goalService = getGoalService();
  const activeGoals = await goalService.getActive(userId);

  for (const goal of activeGoals) {
    const steps = await goalService.getSteps(userId, goal.id);
    const pendingSteps = steps.filter((s) => s.status === 'pending' || s.status === 'in_progress');

    // Sentence-scoped matching: the SENTENCE naming the step must assert
    // completion. The old check matched the title anywhere in the response
    // plus a completion keyword anywhere ELSE, so "I haven't finished
    // Chapter 3" or "Chapter 3 looks hard. Dinner is done." wrongly
    // completed steps (round 36). A leading negation in the same sentence
    // blocks the match.
    const sentences = response.toLowerCase().split(/(?<=[.!?])\s+/);
    const completionRe = /\b(?:done|complete(?:d)?|finished)\b/;
    const negationRe =
      /\b(?:not|never|haven'?t|hasn'?t|didn'?t)\b[^.!?]{0,60}\b(?:done|complete(?:d)?|finished)\b/;

    for (const step of pendingSteps) {
      const titleLower = step.title.toLowerCase();
      const mentionedAsCompleted = sentences.some(
        (s) => s.includes(titleLower) && completionRe.test(s) && !negationRe.test(s)
      );
      if (mentionedAsCompleted) {
        // completeStep auto-recalculates goal progress
        await goalService.completeStep(userId, step.id);
      }
    }
  }
}

/**
 * Look up a CLI tool's per-tool policy for the approval decision.
 * Returns the user's configured policy or falls back to the catalog default.
 */
async function getCliToolPolicyForApproval(
  cliToolName: string,
  userId: string
): Promise<CliToolPolicy> {
  try {
    return await getCliToolService().getToolPolicy(cliToolName, userId);
  } catch {
    // Service not ready (startup race) — default to 'prompt' (safe)
    return 'prompt';
  }
}
