/**
 * Context Injection Middleware
 *
 * Injects memories, goals, and relevant extension/skill sections into
 * the agent's system prompt before the agent execution stage.
 *
 * When the request-preprocessor middleware has set routing decisions in
 * PipelineContext, only relevant extension sections are injected.
 * Otherwise, falls back to injecting all enabled extension sections.
 *
 * Caches the orchestrator injection (memories/goals) per userId+agentId
 * to avoid redundant DB queries on every message. Extension injection
 * is always per-request (routing differs per message).
 */

import type { MessageMiddleware } from '@ownpilot/core/services';
import { debugLog } from '@ownpilot/core/agent';
import type { IExtensionService } from '@ownpilot/core/services';
import { getMemoryService, hasMemoryService } from '@ownpilot/core/services';
import { getTimeContext } from '@ownpilot/core/agent';
import { getExtensionService } from '@ownpilot/core/services';
import { buildEnhancedSystemPrompt } from '../../assistant/index.js';
import { getErrorMessage } from '../../utils/common.js';
import type { RequestRouting } from './request-preprocessor.js';
import { buildPageContextSection, type PageContext } from './page-context-section.js';
import { getLog } from '../log.js';
import { SoulsRepository } from '../../db/repositories/souls.js';

const log = getLog('Middleware:ContextInjection');

/** Cached context injection result per user+agent */
interface CachedInjection {
  /** The injected sections (everything after the base prompt) */
  injectedSuffix: string;
  stats: { memoriesUsed: number; goalsUsed: number };
  cachedAt: number;
}

/** Cache TTL: 2 minutes — memories/goals rarely change within a conversation */
const INJECTION_CACHE_TTL_MS = 2 * 60 * 1000;

const injectionCache = new Map<string, CachedInjection>();

/** Start of the base prompt's time block; static injections go before it, dynamic ones after. */
const CACHE_SPLIT_MARKER = '\n\n---\n\n## Current Context';

/** Clear injection cache (call on new session, memory updates, etc.) */
export function clearInjectionCache(userId?: string): void {
  if (userId) {
    for (const key of injectionCache.keys()) {
      if (key.startsWith(`${userId}|`)) injectionCache.delete(key);
    }
  } else {
    injectionCache.clear();
  }
}

/** Min user-message length before we bother with relevance recall. */
const RELEVANT_RECALL_MIN_CHARS = 8;
/** Max query-relevant memories injected per message. */
const RELEVANT_RECALL_LIMIT = 5;

/**
 * Build a DYNAMIC (uncached) section of memories relevant to the current user
 * message via hybrid (vector + FTS) search. Complements the static
 * importance-ranked memories in the cached orchestrator block: this surfaces
 * the *right* memory for *this* message. Returns '' on any miss/error so chat
 * never breaks. `alreadyInjected` is the static block text, used to avoid
 * repeating memories that are already present.
 */
async function buildRelevantMemorySection(
  userId: string,
  messageText: string,
  alreadyInjected: string
): Promise<string> {
  const text = messageText.trim();
  if (text.length < RELEVANT_RECALL_MIN_CHARS) return '';
  if (!hasMemoryService()) return '';

  try {
    const hits = await getMemoryService().hybridSearch(userId, text, {
      limit: RELEVANT_RECALL_LIMIT,
    });
    if (hits.length === 0) return '';

    const lines: string[] = [];
    for (const m of hits) {
      const content = m.content.trim();
      if (!content) continue;
      // Skip memories already present in the static importance block.
      if (alreadyInjected.includes(content)) continue;
      lines.push(`- ${content}`);
    }
    if (lines.length === 0) return '';

    return '\n\n---\n\n## Relevant to this message (from memory)\n' + lines.join('\n');
  } catch (err) {
    log.debug('Relevant memory recall failed (non-fatal)', String(err));
    return '';
  }
}

/**
 * Create middleware that injects memories/goals and relevant extension sections
 * into the agent's system prompt.
 *
 * Expects `ctx.get('agent')` to be set by the route handler before processing.
 */
export function createContextInjectionMiddleware(): MessageMiddleware {
  return async (message, ctx, next) => {
    const agent = ctx.get<{
      getConversation(): { systemPrompt?: string };
      updateSystemPrompt(p: string): void;
    }>('agent');
    if (!agent) {
      ctx.addWarning('No agent in context, skipping context injection');
      return next();
    }

    const userId = ctx.get<string>('userId') ?? 'default';
    const agentId = ctx.get<string>('agentId') ?? 'chat';
    const cacheKey = `${userId}|${agentId}`;

    try {
      const currentSystemPrompt =
        agent.getConversation().systemPrompt || 'You are a helpful AI assistant.';

      // 1. Strip all previously injected sections to get the base prompt
      const basePrompt = stripInjectedSections(currentSystemPrompt);

      // 2. Build extension sections based on routing (per-request)
      const extensionSuffix = buildExtensionSections(ctx);

      // 2b. Build soul skills section (per-request, based on agent's soul skillAccess)
      const skillsSuffix = await buildSoulSkillsSection(agentId);

      // 3. Build orchestrator sections (memories, goals, resources, autonomy) — cached
      let orchestratorSuffix: string;
      let stats: { memoriesUsed: number; goalsUsed: number };

      const cached = injectionCache.get(cacheKey);
      if (cached && Date.now() - cached.cachedAt < INJECTION_CACHE_TTL_MS) {
        orchestratorSuffix = cached.injectedSuffix;
        stats = cached.stats;
      } else {
        // Cache miss or expired — rebuild from DB
        const { prompt: enhancedPrompt, stats: freshStats } = await buildEnhancedSystemPrompt(
          basePrompt,
          {
            userId,
            agentId,
            maxMemories: 10,
            maxGoals: 5,
            enableTriggers: true,
            enableAutonomy: true,
          }
        );

        // Extract the suffix that buildEnhancedSystemPrompt added
        orchestratorSuffix = enhancedPrompt.slice(basePrompt.length);
        stats = freshStats;

        // Cache it (evict oldest before insert to enforce cap)
        if (injectionCache.size >= 50) {
          const oldest = injectionCache.keys().next().value;
          if (oldest) injectionCache.delete(oldest);
        }
        injectionCache.set(cacheKey, {
          injectedSuffix: orchestratorSuffix,
          stats,
          cachedAt: Date.now(),
        });

        if (stats.memoriesUsed > 0 || stats.goalsUsed > 0) {
          log.info(`Injected ${stats.memoriesUsed} memories, ${stats.goalsUsed} goals`);
        }
      }

      // 3b. Build query-relevant memory section (per-request, DYNAMIC/uncached).
      // Complements the static importance-ranked memories with memories relevant
      // to *this* message via hybrid search.
      const relevantMemorySuffix = await buildRelevantMemorySection(
        userId,
        message.content ?? '',
        orchestratorSuffix
      );

      // 4. Build tool suggestion and data hint sections (per-request)
      const routing = ctx.get<RequestRouting>('routing');
      const toolSuggestionSuffix = buildToolSuggestionSection(routing);
      const dataHintSuffix = buildDataHintSection(routing);

      // 4b. Build page context section (per-request)
      const pageContext = ctx.get<PageContext>('pageContext');
      const pageContextSuffix = buildPageContextSection(pageContext);

      // 5. Build request focus hint
      const focusSuffix = routing?.intentHint
        ? `\n---\n## Request Focus\n${routing.intentHint}`
        : '';

      // 6. Combine sections with Anthropic prompt-cache awareness.
      //
      // Layout goal:
      //   [STATIC / cached block]  extensions + skills + orchestrator (memories/goals)
      //   [DYNAMIC / uncached]     ## Current Context (time, hourly), tool suggestions,
      //                            data hints, request focus
      //
      // Anthropic splits at the first occurrence of "## Current Context",
      // "## Code Execution", or "## File Operations". Everything before that
      // split gets cache_control:ephemeral — so we place stable content there.
      //
      // Orchestrator (memories/goals) is now placed in the STATIC block so
      // Anthropic caches it when memories/goals haven't changed.
      //
      // When the base prompt contains ## Current Context (set at agent-creation
      // time by PromptComposer), we regenerate it with the current hour so the
      // AI always sees the correct date/time.

      const splitIdx = basePrompt.indexOf(CACHE_SPLIT_MARKER);

      const finalPrompt =
        splitIdx > 0
          ? (() => {
              // Build a fresh ## Current Context block (rounded to hour)
              const tc = getTimeContext();
              const rounded = new Date(tc.currentTime);
              rounded.setMinutes(0, 0, 0);
              const timeStr = rounded.toLocaleString(undefined, {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              });
              const freshTimeContext =
                `\n\n---\n\n## Current Context` +
                `\n- Current time: ${timeStr}` +
                `\n- Day: ${tc.dayOfWeek}` +
                `\n- User's timezone: ${tc.timezone ?? 'Unknown'}`;

              // Preserve sections after ## Current Context in base prompt
              // (## Code Execution, ## File Operations added by the chat route).
              // The time block is single-newline lines, so it ends at the first
              // blank line — the chat route appends with "\n\n## ", not "---".
              const oldTimeEnd = basePrompt.indexOf('\n\n', splitIdx + CACHE_SPLIT_MARKER.length);
              const afterTimeContext = oldTimeEnd >= 0 ? basePrompt.slice(oldTimeEnd) : '';

              return (
                // Static (cached) block: base content + extensions + skills + orchestrator
                basePrompt.slice(0, splitIdx) +
                extensionSuffix +
                skillsSuffix +
                orchestratorSuffix +
                // Dynamic (uncached) block: fresh time + code/file sections + routing
                freshTimeContext +
                afterTimeContext +
                relevantMemorySuffix +
                pageContextSuffix +
                toolSuggestionSuffix +
                dataHintSuffix +
                focusSuffix
              );
            })()
          : // Fallback: no ## Current Context in base prompt — append everything
            // (orchestrator still moves to "before any dynamic content" position)
            basePrompt +
            extensionSuffix +
            skillsSuffix +
            orchestratorSuffix +
            relevantMemorySuffix +
            pageContextSuffix +
            toolSuggestionSuffix +
            dataHintSuffix +
            focusSuffix;

      if (finalPrompt !== currentSystemPrompt) {
        agent.updateSystemPrompt(finalPrompt);
      }

      // Debug: record injection breakdown in debugLog so /api/v1/debug shows it
      // Order reflects final prompt layout: static block first, then dynamic
      const allSuffixes = [
        { name: 'base_prompt', content: basePrompt },
        { name: 'extensions', content: extensionSuffix },
        { name: 'soul_skills', content: skillsSuffix },
        { name: 'orchestrator [static]', content: orchestratorSuffix },
        { name: 'relevant_memory [dynamic]', content: relevantMemorySuffix },
        { name: 'page_context', content: pageContextSuffix },
        { name: 'tool_suggestions', content: toolSuggestionSuffix },
        { name: 'data_hints', content: dataHintSuffix },
        { name: 'request_focus', content: focusSuffix },
      ];
      const activeSuffixes = allSuffixes
        .filter((s) => s.content.length > 0)
        .map((s) => ({ name: s.name, chars: s.content.length, content: s.content }));
      debugLog.add({
        type: 'system_prompt',
        data: {
          stage: 'context_injection',
          totalChars: finalPrompt.length,
          sections: activeSuffixes,
        },
      });
      log.debug(
        `System prompt final: ${finalPrompt.length} chars — ` +
          activeSuffixes.map((s) => `${s.name}:${s.chars}`).join(', ')
      );

      ctx.set('contextStats', stats);
    } catch (error) {
      const errorMsg = getErrorMessage(error, String(error));
      log.warn('Failed to build enhanced prompt', { error: errorMsg });
      ctx.addWarning(`Context injection failed: ${errorMsg}`);
    }

    return next();
  };
}

/**
 * Build extension sections based on routing decisions.
 * If routing is present, only inject selected extensions.
 * Otherwise, inject all enabled extensions (backward compat).
 */
function buildExtensionSections(ctx: { get<T>(key: string): T | undefined }): string {
  try {
    const extService = getExtensionService() as IExtensionService & {
      getSystemPromptSectionsForIds?(ids: string[]): string[];
    };
    if (!extService) return '';

    const routing = ctx.get<RequestRouting>('routing');
    let sections: string[];

    if (routing?.relevantExtensionIds && extService.getSystemPromptSectionsForIds) {
      sections = extService.getSystemPromptSectionsForIds(routing.relevantExtensionIds);
    } else {
      // No routing or old service — inject all (backward compat)
      sections = extService.getSystemPromptSections();
    }

    if (sections.length === 0) return '';
    return '\n\n' + sections.join('\n\n');
  } catch {
    // Extension service not available
    return '';
  }
}

/**
 * Build a "## Your Available Skills" section from soul skill access.
 * Informs the agent which skills it has access to and can use.
 */
async function buildSoulSkillsSection(agentId: string): Promise<string> {
  try {
    const soulsRepo = new SoulsRepository();
    const soul = await soulsRepo.getByAgentId(agentId);

    if (!soul?.skillAccess?.allowed?.length) {
      return '';
    }

    const extService = getExtensionService() as IExtensionService & {
      getExtensionById?(id: string):
        | {
            name: string;
            description?: string;
            manifest?: { tools?: { name: string; description?: string }[] };
          }
        | undefined;
    };

    const lines: string[] = [];
    lines.push('## Your Available Skills');
    lines.push(
      'You have been granted access to the following skills. Use them proactively when relevant:\n'
    );

    for (const skillId of soul.skillAccess.allowed) {
      // Try to get extension details
      let skillInfo:
        | {
            name: string;
            description?: string;
            manifest?: { tools?: { name: string; description?: string }[] };
          }
        | undefined;

      if (extService?.getExtensionById) {
        skillInfo = extService.getExtensionById(skillId);
      }

      if (skillInfo) {
        lines.push(`**${skillInfo.name}** (${skillId})`);
        if (skillInfo.description) {
          lines.push(`  Description: ${skillInfo.description}`);
        }
        if (skillInfo.manifest?.tools?.length) {
          const toolNames = skillInfo.manifest.tools.map((t) => t.name).join(', ');
          lines.push(`  Tools: ${toolNames}`);
        }
      } else {
        lines.push(`**${skillId}**`);
      }
      lines.push('');
    }

    lines.push('To use a skill tool: use_tool("tool_name", {args})');
    return '\n\n' + lines.join('\n');
  } catch {
    return '';
  }
}

/**
 * Build a "## Suggested Tools" section from routing tool suggestions.
 * Tells the LLM which tools are most relevant, so it can skip search_tools.
 */
function buildToolSuggestionSection(routing: RequestRouting | undefined): string {
  if (!routing?.suggestedTools?.length) return '';

  const lines = routing.suggestedTools.map((t) => `- ${t.name}${t.brief ? `: ${t.brief}` : ''}`);

  return (
    '\n\n## Suggested Tools\n' +
    'Based on the request, these tools are most relevant:\n' +
    lines.join('\n') +
    '\nCall via: use_tool("tool_name", {args}) or get_tool_help("tool_name") for parameter details.'
  );
}

/**
 * Build a "## Available Data" section from routing table/MCP hints.
 */
function buildDataHintSection(routing: RequestRouting | undefined): string {
  if (!routing) return '';

  const parts: string[] = [];

  if (routing.relevantTables?.length) {
    parts.push(
      `Your data tables that may be relevant: ${routing.relevantTables.join(', ')}.\n` +
        'Use custom data tools (list_custom_records, search_custom_records, add_custom_record) to work with them.'
    );
  }

  if (routing.relevantMcpServers?.length) {
    parts.push(
      `Connected MCP servers: ${routing.relevantMcpServers.join(', ')}.\n` +
        'Use search_tools to discover their available tools.'
    );
  }

  if (parts.length === 0) return '';
  return '\n\n## Available Data\n' + parts.join('\n\n');
}

/**
 * Strip previously injected sections from a system prompt.
 * Strips: extension sections, tool suggestions, data hints, request focus,
 * orchestrator sections (memories, goals, resources, autonomy).
 */
function stripInjectedSections(prompt: string): string {
  // The cache-split layout puts the static injected block BEFORE
  // "## Current Context" and the dynamic block after it. Truncating the whole
  // prompt at the earliest marker would also drop the Current Context block and
  // every base section after it, so strip each side of the split separately.
  const splitIdx = prompt.indexOf(CACHE_SPLIT_MARKER);
  if (splitIdx > 0) {
    return (
      truncateAtInjectedMarker(prompt.slice(0, splitIdx)) +
      truncateAtInjectedMarker(prompt.slice(splitIdx))
    );
  }
  return truncateAtInjectedMarker(prompt);
}

function truncateAtInjectedMarker(prompt: string): string {
  const markers = [
    // Extension sections (injected by context-injection or agent-service at creation)
    '\n\n## Extension:',
    '\n\n## Skill:',
    // Soul skills section (injected by context-injection)
    '\n\n## Your Available Skills',
    // Tool suggestions and data hints (from preprocessor routing)
    '\n\n## Suggested Tools',
    '\n\n## Available Data',
    // Request focus (from request-preprocessor)
    '\n---\n## Request Focus',
    // Query-relevant memory section (dynamic, per-message)
    '\n\n---\n\n## Relevant to this message (from memory)',
    // Page context (dynamic, per-request)
    '\n\n## Page Context',
    // Orchestrator sections (from buildEnhancedSystemPrompt)
    '\n---\n## User Context (from memory)',
    '\n---\n## Active Goals',
    '\n---\n## Available Data Resources',
    '\n---\n## Autonomy Level:',
  ];
  let earliest = prompt.length;
  for (const marker of markers) {
    const idx = prompt.indexOf(marker);
    if (idx >= 0 && idx < earliest) earliest = idx;
  }
  // trimEnd: buildEnhancedSystemPrompt joins its sections with '\n' before the
  // "\n---\n## ..." markers; keeping that separator grew the prompt by one
  // newline per turn and changed the prompt-cached block on every request.
  return earliest < prompt.length ? prompt.slice(0, earliest).trimEnd() : prompt;
}
