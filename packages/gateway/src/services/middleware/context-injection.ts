/**
 * Context Injection Middleware
 *
 * Gives the agent its context before the agent execution stage, split by how
 * long it stays valid:
 *
 * - System prompt: memories, goals, resources and the soul's skills. Frozen for
 *   the conversation, because providers cache a request by its prefix and any
 *   change here makes them re-read the whole history at full price.
 * - Turn context (`turnContext`, sent with the user message): time, memories
 *   relevant to this message, page context, and the extension sections and tool
 *   suggestions the request-preprocessor picked. What an earlier message of the
 *   conversation already carries is not repeated.
 */

import type { MiddlewareHandler } from 'hono';
import type { MessageMiddleware } from '@ownpilot/core/services';
import { debugLog } from '@ownpilot/core/agent';
import type { IExtensionService } from '@ownpilot/core/services';
import { getMemoryService, hasMemoryService } from '@ownpilot/core/services';
import { getTimeContext, type ContentPart, type Message } from '@ownpilot/core/agent';
import { getExtensionService } from '@ownpilot/core/services';
import { buildEnhancedSystemPrompt } from '../../assistant/index.js';
import { getErrorMessage } from '../../utils/common.js';
import type { RequestRouting } from './request-preprocessor.js';
import { buildPageContextSection, type PageContext } from './page-context-section.js';
import { truncate } from '../../utils/common.js';
import { withoutDocuments } from '../documents.js';
import { getLog } from '../log.js';
import { SoulsRepository } from '../../db/repositories/souls.js';

const log = getLog('Middleware:ContextInjection');

/** Cached context injection result per user+agent+conversation */
interface CachedInjection {
  /** The injected sections (everything after the base prompt) */
  injectedSuffix: string;
  stats: { memoriesUsed: number; goalsUsed: number };
  cachedAt: number;
}

/**
 * How long a conversation keeps its snapshot of memories and goals. New ones are
 * already in the conversation or come in through relevance recall.
 */
const INJECTION_CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_CACHED_INJECTIONS = 200;
const MAX_CATALOG_SKILLS = 50;

const injectionCache = new Map<string, CachedInjection>();

/** Time block the prompt composer writes at agent creation; replaced by the turn context. */
const TIME_BLOCK_MARKER = '\n\n---\n\n## Current Context';
/** Sections the chat route maintains at the end of the prompt; injections go before them. */
const ROUTE_SECTION_MARKERS = ['\n\n## Code Execution', '\n\n## File Operations'];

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

/** Route middleware: a user's edit takes effect on the next message. */
export const refreshContextOnWrite: MiddlewareHandler = async (c, next) => {
  await next();
  if (c.req.method !== 'GET') clearInjectionCache();
};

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
      getConversation(): { id?: string; systemPrompt?: string; messages?: readonly Message[] };
      updateSystemPrompt(p: string): void;
    }>('agent');
    if (!agent) {
      ctx.addWarning('No agent in context, skipping context injection');
      return next();
    }

    const userId = ctx.get<string>('userId') ?? 'default';
    const agentId = ctx.get<string>('agentId') ?? 'chat';

    try {
      const conversation = agent.getConversation();
      const currentSystemPrompt = conversation.systemPrompt || 'You are a helpful AI assistant.';
      const cacheKey = `${userId}|${agentId}|${conversation.id ?? ''}`;
      const history = (conversation.messages ?? [])
        .map((m) => (typeof m.content === 'string' ? m.content : textOf(m.content)))
        .join('\n');

      // 1. Take out what earlier turns injected, and the stale time block
      const { head, tail } = splitBasePrompt(currentSystemPrompt);
      const basePrompt = head + tail;

      // 2. Soul skills section (based on the agent's soul skillAccess)
      const skillsSuffix = await buildSoulSkillsSection(agentId);

      // 3. Orchestrator sections (memories, goals, resources, autonomy) — frozen per conversation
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
        orchestratorSuffix = enhancedPrompt.slice(basePrompt.length) + buildSkillCatalog();
        stats = freshStats;

        // Cache it (evict oldest before insert to enforce cap)
        if (injectionCache.size >= MAX_CACHED_INJECTIONS) {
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

      const finalPrompt = head + skillsSuffix + orchestratorSuffix + tail;
      if (finalPrompt !== currentSystemPrompt) {
        agent.updateSystemPrompt(finalPrompt);
      }

      // 4. Turn context
      const routing = ctx.get<RequestRouting>('routing');
      const extensionSuffix = buildExtensionSections(ctx, history);
      const relevantMemorySuffix = await buildRelevantMemorySection(
        userId,
        withoutDocuments(message.content ?? ''),
        orchestratorSuffix + history
      );
      const toolSuggestionSuffix = buildToolSuggestionSection(routing);
      const dataHintSuffix = buildDataHintSection(routing);
      const pageContextSuffix = buildPageContextSection(ctx.get<PageContext>('pageContext'));
      const focusSuffix = routing?.intentHint ? `\n\n## Request Focus\n${routing.intentHint}` : '';
      const turnContext =
        buildTimeLine() +
        extensionSuffix +
        relevantMemorySuffix +
        pageContextSuffix +
        toolSuggestionSuffix +
        dataHintSuffix +
        focusSuffix;
      ctx.set('turnContext', turnContext);

      // Debug: record injection breakdown in debugLog so /api/v1/debug shows it
      const allSuffixes = [
        { name: 'base_prompt', content: basePrompt },
        { name: 'soul_skills', content: skillsSuffix },
        { name: 'orchestrator', content: orchestratorSuffix },
        { name: 'extensions [turn]', content: extensionSuffix },
        { name: 'relevant_memory [turn]', content: relevantMemorySuffix },
        { name: 'page_context [turn]', content: pageContextSuffix },
        { name: 'tool_suggestions [turn]', content: toolSuggestionSuffix },
        { name: 'data_hints [turn]', content: dataHintSuffix },
        { name: 'request_focus [turn]', content: focusSuffix },
      ];
      const activeSuffixes = allSuffixes
        .filter((s) => s.content.length > 0)
        .map((s) => ({ name: s.name, chars: s.content.length, content: s.content }));
      debugLog.add({
        type: 'system_prompt',
        data: {
          stage: 'context_injection',
          totalChars: finalPrompt.length + turnContext.length,
          sections: activeSuffixes,
        },
      });
      log.debug(
        `System prompt ${finalPrompt.length} chars, turn context ${turnContext.length} chars — ` +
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
 * Sections the conversation already contains are skipped.
 */
function buildExtensionSections(
  ctx: { get<T>(key: string): T | undefined },
  history: string
): string {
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

    sections = sections.filter((section) => !history.includes(section.trim()));
    if (sections.length === 0) return '';
    return '\n\n' + sections.join('\n\n');
  } catch {
    // Extension service not available
    return '';
  }
}

/**
 * One line per installed skill. Full instructions go only with messages that
 * match a skill; this lets the model find the others, whatever the language.
 */
function buildSkillCatalog(): string {
  try {
    const skills = getExtensionService().getEnabledMetadata();
    if (skills.length === 0) return '';
    const lines = skills
      .slice(0, MAX_CATALOG_SKILLS)
      .map((s) => `- ${s.name}: ${truncate(s.description.replace(/\s+/g, ' '), 120)}`);
    return (
      '\n\n## Installed Skills\n' +
      'Before using a skill whose instructions you have not seen, read them with ' +
      '`use_tool("core.skill_get_info", { skillId: "<name>" })`.\n' +
      lines.join('\n')
    );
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

/** Current time for the turn context. */
function buildTimeLine(): string {
  const { currentTime, dayOfWeek, timezone } = getTimeContext();
  const time = currentTime.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `Current time: ${time}, ${dayOfWeek} (${timezone ?? 'unknown timezone'})`;
}

function textOf(parts: readonly ContentPart[]): string {
  return parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
}

/**
 * Split a system prompt around the place injected sections go, without the
 * sections of earlier turns and without the time block.
 */
function splitBasePrompt(prompt: string): { head: string; tail: string } {
  const starts = [TIME_BLOCK_MARKER, ...ROUTE_SECTION_MARKERS]
    .map((marker) => prompt.indexOf(marker))
    .filter((idx) => idx > 0);
  if (starts.length === 0) return { head: truncateAtInjectedMarker(prompt), tail: '' };

  const splitIdx = Math.min(...starts);
  let tail = prompt.slice(splitIdx);
  if (tail.startsWith(TIME_BLOCK_MARKER)) {
    // The block is single-newline lines, so it ends at the first blank line.
    const end = tail.indexOf('\n\n', TIME_BLOCK_MARKER.length);
    tail = end < 0 ? '' : tail.slice(end);
  }
  return {
    head: truncateAtInjectedMarker(prompt.slice(0, splitIdx)),
    tail: truncateAtInjectedMarker(tail),
  };
}

function truncateAtInjectedMarker(prompt: string): string {
  const markers = [
    // Extension sections (injected by context-injection or agent-service at creation)
    '\n\n## Extension:',
    '\n\n## Skill:',
    // Soul skills section (injected by context-injection)
    '\n\n## Your Available Skills',
    '\n\n## Installed Skills',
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
