/**
 * Chat routes
 *
 * Implementation split (Hono handlers live in routes/, pure logic in services/):
 * - services/chat/state.ts:     Shared module-level state (breaks circular dep)
 * - services/chat/streaming.ts: SSE streaming types, callbacks, processing
 * - services/chat/prepare-turn.ts: Conversation, system prompt and user message before the model runs
 * - services/chat/trace.ts:     Trace ("debug info") of a turn
 * - services/chat/prompt.ts:    System prompt init, execution context, demo mode
 * - services/conversation-service.ts: DB save, logging, post-chat processing
 * - routes/chat-fetch-url.ts:   URL content extraction endpoint
 * - routes/chat.ts:             Route handlers (this file) + backward compat re-exports
 */

import { fallbackModel } from '../../services/llm/fallback-model.js';
import { stripTurnContext } from '../../services/agent/turn-context.js';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { ToolCallResponse } from '../../types/index.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  notFoundError,
  getErrorMessage,
  parseJsonBody,
} from '../helpers.js';
import {
  getAgent,
  getOrCreateDefaultAgent,
  getOrCreateChatAgent,
  isDemoMode,
  getDefaultModel,
  getSessionInfo,
  getCliCorrelationId,
} from '../agents/index.js';
import { onMcpToolEvents } from '../../mcp/mcp-events.js';
import { getLLMRouter, getMessageBus } from '@ownpilot/core/services';
import { ChatRepository } from '../../db/repositories/index.js';
import { modelConfigsRepo } from '../../db/repositories/model-configs.js';
import { validateBody, chatMessageSchema } from '../../middleware/validation.js';
import type { MessageProcessingResult } from '@ownpilot/core/services';
import {
  extractSuggestions,
  extractMemoriesFromResponse,
  normalizeChatWidgets,
} from '../../utils/index.js';
import { getLog } from '../../services/log.js';
import { PUBLIC_BASE_URL, MS_PER_MINUTE } from '../../config/defaults.js';
import { createLoginThrottle } from '../../utils/login-throttle.js';
import { getClientIp } from '../../utils/client-ip.js';
import { checkBudget } from '../../services/usage-tracking.js';

// RATE-003: per-IP throttle for the chat endpoint. /chat is the single
// most expensive endpoint — every request hits a paid LLM provider
// (OpenAI, Anthropic, Groq, etc.) and many requests run multi-turn
// tool loops that fan out to additional provider calls. A retry-storm
// from a buggy client or a runaway agent loop could burn the operator's
// monthly LLM budget in minutes. 60/min per IP allows interactive use
// (a fast typist sends ~10/min sustained, automation can burst higher)
// while capping the worst case at roughly $1-2/min cost on commercial
// frontier models.
const chatThrottle = createLoginThrottle({
  maxAttempts: 60,
  windowMs: MS_PER_MINUTE,
  lockoutMs: 5 * MS_PER_MINUTE,
});

const chatThrottleCleanup = setInterval(() => chatThrottle.cleanup(), 2 * MS_PER_MINUTE);
if (typeof chatThrottleCleanup === 'object' && 'unref' in chatThrottleCleanup) {
  chatThrottleCleanup.unref();
}

// Import from split modules
import { promptInitializedConversations } from '../../services/chat/state.js';
import { processStreamingViaBus, wireStreamApproval } from '../../services/chat/streaming.js';
import { toBusRequest } from '../../services/chat/bus-request.js';
import {
  clearTurnOverrides,
  prepareTurn,
  type ChatAgent,
  type ChatBody,
} from '../../services/chat/prepare-turn.js';
import type { McpToolEvent } from '../../mcp/mcp-events.js';
import { generateDemoResponse } from '../../services/chat/prompt.js';
import { acquireAgentLane } from '../../services/agent/agent-lane.js';
import { ConversationService } from '../../services/conversation-service.js';
import {
  buildTurnTrace,
  mcpEventsForTrace,
  toMcpTraceEvent,
  type TurnTrace,
} from '../../services/chat/trace.js';

const log = getLog('Chat');

// =============================================================================
// Routes
// =============================================================================

export const chatRoutes = new Hono();

// Both chat and isolated generation share the same request budget.
chatRoutes.on('POST', ['/', '/generate'], async (c, next) => {
  // Per-IP throttle — see chatThrottle declaration. Skip in test env so
  // sequential test runs don't collide on the shared in-memory bucket.
  if (process.env.NODE_ENV !== 'test') {
    const ip = getClientIp(c.req);
    const throttleResult = chatThrottle.check(ip);
    if (!throttleResult.allowed) {
      c.header('Retry-After', String(Math.ceil(throttleResult.retryAfterMs / 1000)));
      return apiError(
        c,
        {
          code: ERROR_CODES.ACCESS_DENIED,
          message: 'Chat rate limit exceeded. Please retry later.',
        },
        429
      );
    }
  }

  return next();
});

import { chatGenerationRoutes } from './generate.js';
chatRoutes.route('/generate', chatGenerationRoutes);

// Mount history, logs, and context reset sub-routes (extracted for maintainability)
import { chatHistoryRoutes } from './history.js';
chatRoutes.route('/', chatHistoryRoutes);

// Mount fetch-url sub-route
import { chatFetchUrlRoutes } from './fetch-url.js';
chatRoutes.route('/', chatFetchUrlRoutes);

/**
 * Send a chat message
 */
chatRoutes.post('/', async (c) => {
  const rawBody = await parseJsonBody(c);
  const body = validateBody(chatMessageSchema, rawBody) as ChatBody;

  // Idempotency: deduplicate retried requests via Idempotency-Key header.
  // Namespaced by userId in the repo so two users sending the same key value
  // cannot read each other's cached response.
  const idempotencyUserId = LOCAL_OWNER_ID;
  const idempotencyKey = c.req.header('Idempotency-Key');
  if (idempotencyKey) {
    try {
      const idempotencyRepo = (
        await import('../../db/repositories/idempotency-keys.js')
      ).getIdempotencyKeysRepository();
      const cached = await idempotencyRepo.getRecord(idempotencyUserId, idempotencyKey);
      if (cached) {
        const result = cached.result as {
          id: string;
          conversationId: string;
          message: string;
          response: string;
          model: string;
          toolCalls: unknown[];
          usage: unknown;
          processingTime: number;
        };
        return apiResponse(c, {
          id: result.id,
          conversationId: result.conversationId,
          message: result.message,
          response: result.response,
          model: result.model,
          toolCalls: result.toolCalls,
          usage: result.usage,
          processingTime: result.processingTime,
          cached: true,
        });
      }
    } catch {
      // Idempotency failures should not block the request
    }
  }

  // Resolve provider and model: explicit request body > per-process routing > global default
  let provider: string;
  let model: string;
  let requestedModel: string | null;
  let routingFallback: { provider: string; model: string } | undefined;

  if (body.provider || body.model) {
    // User explicitly selected provider/model — honor it directly
    provider = body.provider ?? 'openai';
    requestedModel = body.model ?? (await getDefaultModel(provider));
    model = requestedModel ?? fallbackModel(provider);
  } else {
    // Use per-process model routing with waterfall to global default
    const resolved = await getLLMRouter().pick({ process: 'chat' });
    provider = resolved.provider ?? 'openai';
    requestedModel = resolved.model;
    model = requestedModel ?? fallbackModel(provider);
    if (resolved.fallbackProvider && resolved.fallbackModel) {
      routingFallback = { provider: resolved.fallbackProvider, model: resolved.fallbackModel };
    }
  }

  // CLI providers always use their own default model — ignore any model from the UI.
  // Set requestedModel to a sentinel so validation passes, but leave model empty
  // so the CliChatProvider falls through to its own default (from config.toml / login).
  if (provider.startsWith('cli-')) {
    model = '';
    requestedModel = 'cli-default';
  }

  // Check for demo mode
  if (await isDemoMode()) {
    const demoResponse = generateDemoResponse(body.message, provider, model);

    return apiResponse(c, {
      id: crypto.randomUUID(),
      conversationId: 'demo',
      message: demoResponse,
      response: demoResponse,
      model,
      toolCalls: [],
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      processingTime: 0,
    });
  }

  // Validate model is available for non-demo mode
  if (!requestedModel) {
    return apiError(
      c,
      {
        code: ERROR_CODES.INVALID_REQUEST,
        message: `No model available for provider: ${provider}. Configure a default model in Settings.`,
      },
      400
    );
  }

  // Look up user-configured context window from AI Models settings
  let userContextWindow: number | undefined;
  try {
    const userConfig = await modelConfigsRepo.getModel(LOCAL_OWNER_ID, provider, model);
    userContextWindow = userConfig?.contextWindow ?? undefined;
  } catch {
    // Fall back to pricing defaults if DB lookup fails
  }

  // Pre-spend budget check (BUDGET-001): a configured daily/weekly/monthly or
  // per-request budget MUST be enforced before any LLM call is dispatched, or
  // a buggy agent loop / runaway client can burn through the operator's
  // monthly LLM budget in minutes. We estimate cost from the user message
  // text + a conservative output budget; `checkBudget()` already
  // consults perRequestLimit, dailyLimit, weeklyLimit, monthlyLimit and
  // respects `limitAction` (warn vs block). We only block when allowed=false
  // AND limitAction=block. With limitAction=warn we surface a header so the
  // client can show a soft warning but the request still goes through.
  // Skip in demo mode (no real spend) and on errors from the budget manager
  // (fail-open: a misconfigured budget should not break the API).
  if (provider && model && !provider.startsWith('cli-')) {
    try {
      const inputTokens = Math.ceil((body.message ?? '').length / 4);
      const decision = await checkBudget(provider, model, inputTokens);
      if (!decision.allowed) {
        log.warn(`[Chat] Blocked by budget: ${decision.reason}`);
        c.header('X-Budget-Blocked', 'true');
        c.header('X-Budget-Reason', decision.reason ?? 'budget_exceeded');
        return apiError(
          c,
          {
            code: ERROR_CODES.RATE_LIMITED,
            message: decision.reason ?? 'Request blocked by budget policy.',
            ...(decision.recommendation && { recommendation: decision.recommendation }),
          },
          429
        );
      }
      if (decision.reason) {
        // warn-mode overage — proceed but signal it to the client
        c.header('X-Budget-Warning', decision.reason);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn(`[Chat] Budget check failed (allowing request): ${msg}`);
    }
  }

  // Get agent based on agentId or provider/model from request
  let agent: Awaited<ReturnType<typeof getAgent>>;
  // HDR-001: prefer configured PUBLIC_BASE_URL over request headers
  const gatewayUrl =
    PUBLIC_BASE_URL ||
    `${c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.replace(':', '')}://${c.req.header('x-forwarded-host') ?? c.req.header('host') ?? new URL(c.req.url).host}`;

  if (body.agentId) {
    agent = await getAgent(body.agentId);
    if (!agent) {
      return notFoundError(c, 'Agent', body.agentId);
    }
  } else {
    try {
      agent = await getOrCreateChatAgent(
        provider,
        model,
        routingFallback,
        undefined,
        body.conversationId,
        gatewayUrl
      );
    } catch (error) {
      return apiError(
        c,
        {
          code: ERROR_CODES.INVALID_REQUEST,
          message: getErrorMessage(error, 'Failed to create agent'),
        },
        400
      );
    }
  }

  // The agent is shared, so only one turn may run on it at a time.
  const lane = { release: await acquireAgentLane(agent), streaming: false };
  try {
    // The client left while its message was waiting: do not pay for an answer.
    if (c.req.raw.signal.aborted) return c.body(null);
    return await runChatTurn(
      { c, agent, body, provider, model, userContextWindow, idempotencyKey },
      lane
    );
  } finally {
    if (!lane.streaming) lane.release();
  }
});

interface ChatTurn {
  c: Context;
  agent: ChatAgent;
  body: ChatBody;
  provider: string;
  model: string;
  userContextWindow?: number;
  idempotencyKey?: string;
}

/**
 * One chat turn: prepare the agent, run the message pipeline and answer. The
 * caller holds the agent's lane; a streamed answer outlives this call, so it
 * takes the lane over and releases it itself.
 */
async function runChatTurn(
  turn: ChatTurn,
  lane: { release: () => void; streaming: boolean }
): Promise<Response> {
  const { c, agent, provider, model } = turn;
  const body = await prepareTurn(agent, turn.body, { provider, model });
  if (!body) return notFoundError(c, 'Conversation', turn.body.conversationId!);
  if (!body.stream) return answerTurn({ ...turn, body });
  lane.streaming = true;
  return streamTurn({ ...turn, body }, lane.release);
}

/** Forward the MCP tool events of a CLI provider; returns the function that stops it. */
function forwardMcpEvents(agent: ChatAgent, listener: (event: McpToolEvent) => void): () => void {
  const correlationId = getCliCorrelationId(agent);
  return correlationId ? onMcpToolEvents(correlationId, listener) : () => {};
}

function streamTurn(turn: ChatTurn, releaseLane: () => void): Response {
  const { c, agent, body, provider, model } = turn;
  return streamSSE(c, async (stream) => {
    // A closed browser tab stops the model instead of paying for the rest.
    const clientSignal = c.req.raw.signal;
    const onAbort = () => agent.cancel();
    clientSignal.addEventListener('abort', onAbort);
    let stopMcpEvents = () => {};
    try {
      wireStreamApproval(agent, stream, LOCAL_OWNER_ID);
      await processStreamingViaBus(getMessageBus(), stream, {
        agent,
        chatMessage: body.message,
        body,
        provider,
        model,
        userId: LOCAL_OWNER_ID,
        agentId: body.agentId ?? `chat-${provider}`,
        conversationId: agent.getConversation().id,
        contextWindowOverride: turn.userContextWindow,
        onStateReady: (state) => {
          stopMcpEvents = forwardMcpEvents(agent, (event) => {
            state.mcpToolEvents.push(toMcpTraceEvent(event));
            void stream
              .writeSSE({
                data: JSON.stringify({
                  type: event.type,
                  tool: {
                    id: `mcp-${event.toolName}-${Date.now()}`,
                    name: event.toolName,
                    ...(event.arguments && { arguments: event.arguments }),
                  },
                  ...(event.result && { result: event.result }),
                  timestamp: event.timestamp,
                }),
                event: 'progress',
              })
              .catch((err: unknown) => {
                log.warn(`[chat] MCP tool event SSE write failed: ${getErrorMessage(err)}`);
              });
          });
        },
      });
    } finally {
      clientSignal.removeEventListener('abort', onAbort);
      stopMcpEvents();
      clearTurnOverrides(agent);
      releaseLane();
    }
  });
}

async function answerTurn(turn: ChatTurn): Promise<Response> {
  const { c, agent, body, provider, model, userContextWindow, idempotencyKey } = turn;
  const startTime = performance.now();
  const requestId = c.get('requestId') ?? crypto.randomUUID();
  const userId = LOCAL_OWNER_ID;

  const mcpToolEvents: Array<ReturnType<typeof toMcpTraceEvent>> = [];
  const stopMcpEvents = forwardMcpEvents(agent, (event) => {
    mcpToolEvents.push(toMcpTraceEvent(event));
  });
  let busResult: MessageProcessingResult;
  try {
    const { message, context } = toBusRequest({
      agent,
      chatMessage: body.message,
      body,
      provider,
      model,
      userId,
      agentId: body.agentId ?? `chat-${provider}`,
      conversationId: body.conversationId ?? agent.getConversation().id,
    });
    busResult = await getMessageBus().process(message, { context: { ...context, requestId } });
  } catch (busError) {
    return apiError(
      c,
      {
        code: ERROR_CODES.EXECUTION_ERROR,
        message: getErrorMessage(busError, 'MessageBus processing failed'),
      },
      500
    );
  } finally {
    stopMcpEvents();
    clearTurnOverrides(agent);
  }

  const processingTime = Math.round(performance.now() - startTime);

  if (busResult.response.metadata.error) {
    return apiError(
      c,
      { code: ERROR_CODES.EXECUTION_ERROR, message: busResult.response.metadata.error as string },
      500
    );
  }

  const conversation = agent.getConversation();
  const busUsage = busResult.response.metadata.tokens as
    { input: number; output: number; context?: number } | undefined;
  const usage = busUsage && {
    promptTokens: busUsage.input,
    completionTokens: busUsage.output,
    totalTokens: busUsage.input + busUsage.output,
  };
  const { content: busMemStripped, memories: busMemories } = extractMemoriesFromResponse(
    busResult.response.content
  );
  const { content: busSuggestionsStripped, suggestions: busSuggestions } =
    extractSuggestions(busMemStripped);
  const busCleanContent = normalizeChatWidgets(busSuggestionsStripped);

  const busToolCalls = busResult.response.metadata.toolCalls as ToolCallResponse[] | undefined;
  const turnTrace = busResult.response.metadata.trace as TurnTrace | undefined;
  const busTrace = {
    ...(turnTrace ??
      buildTurnTrace({ provider, model, duration: 0, toolCalls: [], streaming: false })),
    duration: processingTime,
    mcpToolEvents,
    errors: busResult.warnings ?? [],
    events: [
      ...busResult.stages.map((s) => ({ type: 'stage', name: s })),
      ...(turnTrace?.events ?? []),
      ...mcpEventsForTrace(mcpToolEvents),
    ],
    routing: busResult.response.metadata.routing ?? undefined,
  };

  // Persistence middleware saves to ChatRepository but NOT LogsRepository.
  // Save logs here.
  new ConversationService(userId)
    .saveLog({
      conversationId: body.conversationId || conversation.id,
      agentId: body.agentId,
      provider,
      model,
      userMessage: body.message,
      assistantContent: busCleanContent,
      toolCalls: busToolCalls,
      trace: busTrace as Record<string, unknown>,
      usage,
      historyLength: body.historyLength,
      ipAddress: c.req.header('x-forwarded-for') || c.req.header('x-real-ip'),
      userAgent: c.req.header('user-agent'),
    })
    .catch((err) => {
      log.warn('Failed to save chat history:', err);
    });

  // Build response object (used for both JSON return and idempotency cache)
  const responseObj = {
    id: busResult.response.id,
    conversationId: conversation.id,
    message: busCleanContent,
    response: busCleanContent,
    model,
    toolCalls: busToolCalls,
    usage,
    finishReason: 'stop',
    // Use real prompt token count from the provider when available so the
    // UI context bar shows ground truth, not a char/4 estimate.
    session: getSessionInfo(
      agent,
      provider,
      model,
      userContextWindow,
      busUsage?.context ?? busUsage?.input
    ),
    suggestions: busSuggestions.length > 0 ? busSuggestions : undefined,
    memories: busMemories.length > 0 ? busMemories : undefined,
    trace: busTrace,
  };

  // Store idempotency result before returning (fire-and-forget)
  if (idempotencyKey) {
    const idempotencyRepo = (
      await import('../../db/repositories/idempotency-keys.js')
    ).getIdempotencyKeysRepository();
    idempotencyRepo.setRecord(LOCAL_OWNER_ID, idempotencyKey, responseObj).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn(`[chat] idempotency record failed: ${msg}`);
    });
  }

  return c.json({
    success: true,
    data: responseObj,
    meta: {
      requestId,
      timestamp: new Date().toISOString(),
      processingTime,
    },
  });
}

/**
 * Get conversation history
 */
chatRoutes.get('/conversations/:id', async (c) => {
  const id = c.req.param('id');
  const agentId = c.req.query('agentId');
  const userId = LOCAL_OWNER_ID;

  if (await isDemoMode()) {
    return apiResponse(c, {
      id,
      systemPrompt: 'You are a helpful AI assistant.',
      messages: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  // IDOR guard: verify conversation belongs to this user before returning any data
  const chatRepo = new ChatRepository(userId);
  const dbConversation = await chatRepo.getConversation(id);
  if (!dbConversation) {
    return notFoundError(c, 'Conversation', id);
  }

  const agent = agentId ? await getAgent(agentId) : await getOrCreateDefaultAgent();

  if (!agent) {
    return notFoundError(c, 'Agent', agentId!);
  }

  const memory = agent.getMemory();
  const conversation = memory.get(id);

  if (!conversation) {
    return notFoundError(c, 'Conversation', id);
  }

  return apiResponse(c, {
    id: conversation.id,
    systemPrompt: conversation.systemPrompt,
    messages: conversation.messages.map((m) => ({
      role: m.role,
      content: typeof m.content === 'string' ? stripTurnContext(m.content) : m.content,
      toolCalls: m.toolCalls,
      toolResults: m.toolResults,
    })),
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
  });
});

/**
 * Delete conversation
 */
chatRoutes.delete('/conversations/:id', async (c) => {
  const id = c.req.param('id');
  const agentId = c.req.query('agentId');
  const userId = LOCAL_OWNER_ID;

  if (await isDemoMode()) {
    return apiResponse(c, {});
  }

  // IDOR guard: verify conversation belongs to this user before deleting
  const chatRepo = new ChatRepository(userId);
  const dbConversation = await chatRepo.getConversation(id);
  if (!dbConversation) {
    return notFoundError(c, 'Conversation', id);
  }

  const agent = agentId ? await getAgent(agentId) : await getOrCreateDefaultAgent();

  if (!agent) {
    return notFoundError(c, 'Agent', agentId!);
  }

  const memory = agent.getMemory();
  const deleted = memory.delete(id);

  if (!deleted) {
    return notFoundError(c, 'Conversation', id);
  }

  // Delete from database — conversation ownership already verified above
  await chatRepo.deleteConversation(id);

  // Clean up the per-conversation prompt-init cache. `lastExecPermHash` is
  // keyed by userId, not conversationId, so deleting it here was a no-op that
  // also masked the keying mismatch — left out intentionally.
  promptInitializedConversations.delete(id);

  return apiResponse(c, {});
});
