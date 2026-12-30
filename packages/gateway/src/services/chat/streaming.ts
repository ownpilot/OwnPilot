/**
 * Chat streaming — SSE streaming types, callbacks, and processing.
 *
 * Extracted from chat.ts — contains StreamingConfig, StreamState,
 * createStreamCallbacks, processStreamingViaBus,
 * wireStreamApproval, and extractToolDisplay.
 */

import type { streamSSE } from 'hono/streaming';
import type { StreamChunkResponse, SessionInfo } from '../../types/index.js';
import type { StreamChunk } from '@ownpilot/core/agent';
import type { ToolCall } from '@ownpilot/core/tools';
import type { StreamCallbacks, ToolEndResult } from '@ownpilot/core/services';
import type { IMessageBus } from '@ownpilot/core/services';
import { decideToolCall } from '../permission/ask.js';
import { getSessionInfo } from '../agent/service.js';
import { recordPromptCache } from '../agent/prompt-cache.js';
import {
  extractSuggestions,
  extractMemoriesFromResponse,
  normalizeChatWidgets,
} from '../../utils/index.js';
import { generateApprovalId, createApprovalRequest } from '../permission/execution-approval.js';
import { toBusRequest, type BusRequest } from './bus-request.js';
import { ConversationService, toAttachmentMeta } from '../conversation-service.js';
import { stripThinkOrRecover, ThinkTagSplitter } from '../../utils/think-tags.js';
import { buildStreamTrace } from './trace.js';

/**
 * Extract display-friendly tool name and args from a ToolCall.
 * For use_tool calls, unwraps the inner tool_name and arguments.
 */
export function extractToolDisplay(toolCall: ToolCall): {
  displayName: string;
  displayArgs?: Record<string, unknown>;
  reason?: string;
} {
  let parsedArgs: Record<string, unknown> | undefined;
  try {
    parsedArgs = toolCall.arguments ? JSON.parse(toolCall.arguments) : undefined;
  } catch {
    /* malformed */
  }
  const displayName =
    toolCall.name === 'use_tool' && parsedArgs?.tool_name
      ? String(parsedArgs.tool_name)
      : toolCall.name;
  const displayArgs =
    toolCall.name === 'use_tool' && parsedArgs?.arguments
      ? (parsedArgs.arguments as Record<string, unknown>)
      : parsedArgs;
  const reason = displayArgs?._reason as string | undefined;
  const cleanArgs =
    displayArgs && reason !== undefined
      ? Object.fromEntries(Object.entries(displayArgs).filter(([k]) => k !== '_reason'))
      : displayArgs;
  return { displayName, displayArgs: cleanArgs, reason };
}

/**
 * Wire real-time execution approval via SSE stream.
 * Sends approval_required event and returns a pending ApprovalRequest.
 */
type ApprovalFn =
  | ((
      category: string,
      actionType: string,
      description: string,
      params: Record<string, unknown>
    ) => Promise<boolean>)
  | undefined;
export function wireStreamApproval(
  agent: { setRequestApproval: (fn: ApprovalFn) => void },
  stream: { writeSSE: (data: { data: string; event: string }) => Promise<void> },
  userId: string
) {
  agent.setRequestApproval(
    async (
      _category: string,
      actionType: string,
      description: string,
      params: Record<string, unknown>
    ) => {
      const approvalId = generateApprovalId();
      await stream.writeSSE({
        data: JSON.stringify({
          type: 'approval_required',
          approvalId,
          category: actionType,
          description,
          code: params.code,
          riskAnalysis: params.riskAnalysis,
        }),
        event: 'approval',
      });
      return createApprovalRequest(approvalId, userId);
    }
  );
}

/** Shared configuration for creating stream callbacks. */
// StreamingConfig and StreamState moved to services/streaming-types.ts so
// conversation-service and persistence can consume them without reaching
// back into the routes/ layer. Re-exported here for legacy route callers.
export type { StreamingConfig, StreamState } from '../streaming-types.js';
import type { StreamingConfig, StreamState } from '../streaming-types.js';

type ToolCallDelta = NonNullable<StreamChunk['toolCalls']>[number];

/**
 * The tool calls of a chunk that have an id and a name. The arguments can
 * stream before those; the UI tells calls apart by id, so without one they
 * would collapse into one bogus entry.
 */
function namedToolCalls(toolCalls: readonly ToolCallDelta[] | undefined) {
  return toolCalls?.flatMap(({ id, name, arguments: json }) =>
    typeof id === 'string' && typeof name === 'string'
      ? [{ id, name, arguments: parseObject(json) }]
      : []
  );
}

function parseObject(json: string | undefined): Record<string, unknown> | undefined {
  try {
    return json ? (JSON.parse(json) as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A tool result says in its JSON whether it ran in a sandbox. */
function sandboxInfo(content: string): { sandboxed?: boolean; executionMode?: string } {
  const parsed = parseObject(content);
  if (typeof parsed !== 'object' || parsed === null || parsed.sandboxed === undefined) return {};
  return {
    sandboxed: parsed.sandboxed as boolean,
    ...(parsed.executionMode ? { executionMode: parsed.executionMode as string } : {}),
  };
}

/** The callbacks that turn a chat run into SSE events, and the state they collect. */
export function createStreamCallbacks(config: StreamingConfig): {
  callbacks: StreamCallbacks;
  state: StreamState;
} {
  const { sseStream, conversationId, userId, agentId, provider, model, historyLength } = config;

  const state: StreamState = {
    streamedContent: '',
    lastUsage: undefined,
    traceToolCalls: [],
    startTime: performance.now(),
    thinkingContent: '',
    mcpToolEvents: [],
  };

  // A run calls the model once per tool round, and each call ends with its own
  // `done` chunk. These belong to the current call.
  let callUsage: StreamState['lastUsage'];
  let splitter = new ThinkTagSplitter();
  let callUsesTools = false;
  let isFirstThought = true;

  const send = (event: string, data: Record<string, unknown>): void => {
    try {
      // The stream ignores writes after the client has left.
      void sseStream.writeSSE({ data: JSON.stringify(data), event });
    } catch {
      /* the client has left */
    }
  };
  const sendProgress = (type: string, data: Record<string, unknown>): void =>
    send('progress', { type, ...data, timestamp: new Date().toISOString() });

  const addThinking = (chunkId: string, text: string): void => {
    if (!text) return;
    if (isFirstThought && state.thinkingContent) text = `\n\n${text}`;
    isFirstThought = false;
    state.thinkingContent += text;
    send('chunk', {
      id: chunkId,
      conversationId,
      thinkingDelta: text,
      thinking: true,
      done: false,
    });
  };

  const startTool = (toolCall: ToolCall): void => {
    const { displayName, displayArgs, reason } = extractToolDisplay(toolCall);
    state.traceToolCalls.push({
      id: toolCall.id,
      name: displayName,
      arguments: displayArgs,
      success: true,
      startTime: performance.now(),
      reason,
    });
    sendProgress('tool_start', {
      tool: { id: toolCall.id, name: displayName, arguments: displayArgs, reason },
    });
  };

  const endTool = (
    toolCall: ToolCall,
    result: { content: string; success: boolean; durationMs?: number }
  ): void => {
    const { displayName } = extractToolDisplay(toolCall);
    // Calls of one tool can run side by side and end in any order.
    const entry = state.traceToolCalls.find(
      (call) => call.id === toolCall.id && call.name === displayName && call.startTime !== undefined
    );
    if (entry) {
      entry.result = result.content;
      entry.success = result.success;
      entry.duration = result.durationMs ?? Math.round(performance.now() - entry.startTime!);
      delete entry.startTime;
    }
    sendProgress('tool_end', {
      tool: { id: toolCall.id, name: displayName, reason: entry?.reason },
      result: {
        success: result.success,
        preview: result.content.substring(0, 500),
        durationMs: result.durationMs,
        ...sandboxInfo(result.content),
      },
    });
  };

  /** A CLI provider that runs tools itself reports them in the metadata of its chunks. */
  const reportToolBridge = (metadata: Record<string, unknown>): void => {
    if (metadata.type === 'tool_bridge_status' && metadata.phase === 'round_start') {
      sendProgress('status', {
        message: `ToolBridge round ${String(metadata.round ?? '?')} in progress`,
        data: { round: metadata.round },
      });
    }
    if (metadata.type !== 'tool_bridge_progress') return;
    const call = (metadata.toolCall ?? {}) as Record<string, unknown>;
    const toolCall: ToolCall = {
      id: String(call.id ?? 'tool-bridge'),
      name: String(call.name ?? 'tool'),
      arguments:
        typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {}),
    };
    if (metadata.phase === 'tool_start') startTool(toolCall);
    if (metadata.phase === 'tool_end') {
      const result = (metadata.result ?? {}) as Record<string, unknown>;
      endTool(toolCall, {
        content: String(result.preview ?? ''),
        success: result.success !== false,
        durationMs: typeof result.durationMs === 'number' ? result.durationMs : undefined,
      });
    }
  };

  const callbacks: StreamCallbacks = {
    onChunk(chunk: StreamChunk) {
      const type = chunk.metadata?.type;
      if (type === 'tool_bridge_status' || type === 'tool_bridge_progress') {
        reportToolBridge(chunk.metadata!);
        if (!chunk.content && !chunk.toolCalls?.length) return;
      }
      // Reasoning goes to the thinking panel, not into the answer.
      if ((type === 'thinking' || type === 'reasoning') && chunk.content) {
        addThinking(chunk.id, chunk.content);
        return;
      }

      if (chunk.toolCalls?.length) callUsesTools = true;
      const added = splitter.push(chunk.content ?? '');
      const isThinking = splitter.isThinking;
      if (chunk.done) {
        // Before a tool call, reasoning is no answer yet.
        const recover = !callUsesTools && chunk.finishReason !== 'tool_calls';
        const rest = splitter.finish({ recover });
        added.answer += rest.answer;
        added.thinking += rest.thinking;
        splitter = new ThinkTagSplitter();
        callUsesTools = false;
      }
      addThinking(chunk.id, added.thinking);
      if (chunk.done) isFirstThought = true;
      state.streamedContent += added.answer;
      if (chunk.usage) {
        callUsage = { ...chunk.usage };
        state.lastUsage = callUsage;
      }

      const data: StreamChunkResponse & {
        trace?: Record<string, unknown>;
        session?: SessionInfo;
        thinkingContent?: string;
      } = {
        id: chunk.id,
        conversationId,
        delta: added.answer || undefined,
        thinking: isThinking || undefined,
        toolCalls: namedToolCalls(chunk.toolCalls),
        done: chunk.done,
        finishReason: chunk.finishReason,
        usage: chunk.usage && {
          promptTokens: chunk.usage.promptTokens,
          completionTokens: chunk.usage.completionTokens,
          totalTokens: chunk.usage.totalTokens,
          ...(chunk.usage.cachedTokens != null && { cachedTokens: chunk.usage.cachedTokens }),
        },
      };

      if (chunk.done) {
        const { content, memories } = extractMemoriesFromResponse(state.streamedContent);
        const { suggestions } = extractSuggestions(content);
        if (suggestions.length > 0) data.suggestions = suggestions;
        if (memories.length > 0) data.memories = memories;
        if (state.thinkingContent) data.thinkingContent = state.thinkingContent;
        data.trace = buildStreamTrace(state, {
          provider,
          model,
          historyLength,
          finishReason: chunk.finishReason,
        });
        recordPromptCache(config.agent, conversationId, callUsage);
        data.session = {
          ...getSessionInfo(
            config.agent,
            provider,
            model,
            config.contextWindowOverride,
            // What the provider counted, not an estimate.
            callUsage?.contextTokens ?? callUsage?.promptTokens
          ),
          ...(callUsage?.cachedTokens != null && { cachedTokens: callUsage.cachedTokens }),
        };
        callUsage = undefined;
      }
      send(chunk.done ? 'done' : 'chunk', { ...data });
    },

    async onBeforeToolCall(toolCall: ToolCall) {
      const { approved, reason } = await decideToolCall(
        userId,
        toolCall,
        { agentId, conversationId, provider, model },
        async ({ tools, details }) => {
          const approvalId = generateApprovalId();
          // Before the question goes out, or a quick answer would find nothing.
          const answer = createApprovalRequest(approvalId, userId);
          send('approval', {
            type: 'approval_required',
            approvalId,
            category: tools,
            description: 'The assistant wants to do this. It needs your approval.',
            code: details,
          });
          return answer;
        }
      );
      if (!approved) {
        send('autonomy', {
          type: 'tool_blocked',
          toolCall: { id: toolCall.id, name: toolCall.name },
          reason,
        });
      }
      return { approved, reason };
    },

    onToolStart: startTool,

    onToolEnd(toolCall: ToolCall, { content, isError, durationMs }: ToolEndResult) {
      endTool(toolCall, { content, success: !isError, durationMs });
    },

    onProgress(message: string, data?: Record<string, unknown>) {
      sendProgress('status', { message, data });
    },

    onError(error: Error) {
      send('error', { error: error.message });
    },
  };

  return { callbacks, state };
}

/**
 * Process a streaming request through the MessageBus pipeline.
 */
export async function processStreamingViaBus(
  bus: IMessageBus,
  sseStream: Parameters<Parameters<typeof streamSSE>[1]>[0],
  params: BusRequest & {
    contextWindowOverride?: number;
    onStateReady?: (state: StreamState) => void;
  }
): Promise<void> {
  const {
    agent,
    chatMessage,
    body,
    provider,
    model,
    userId,
    agentId,
    conversationId,
    contextWindowOverride,
  } = params;

  const { callbacks, state } = createStreamCallbacks({
    sseStream,
    agent,
    conversationId,
    userId,
    agentId,
    provider,
    model,
    historyLength: body.historyLength ?? 0,
    contextWindowOverride,
  });
  params.onStateReady?.(state);

  // Track whether the pipeline already reported a failure to the client
  // (thrown errors reach onError) so a failed run gets exactly one error event.
  let errorEventSent = false;
  const streamCallbacks: StreamCallbacks = {
    ...callbacks,
    onError(error: Error) {
      errorEventSent = true;
      callbacks.onError?.(error);
    },
  };

  const { message, context } = toBusRequest({ ...params, stream: true });

  // Process through the pipeline.
  // Set skipPersistenceMessages so the persistence middleware does NOT save messages
  // here — saveStreamingChat (below) is the sole persistence path for web streaming.
  // This prevents the double-write bug: middleware + saveStreamingChat both saving
  // user+assistant messages to the same conversation.
  const result = await bus.process(message, {
    stream: streamCallbacks,
    context: { ...context, skipPersistenceMessages: true },
  });

  // Send routing debug info as supplementary SSE event (after main stream completes)
  const routing = result.response.metadata.routing;
  if (routing) {
    try {
      await sseStream.writeSSE({ data: JSON.stringify({ routing }), event: 'routing' });
    } catch {
      /* stream may have closed */
    }
  }

  // A failed or aborted run (provider error, client disconnect -> agent.cancel(),
  // "already processing", pipeline-stage throw) comes back with a synthetic
  // `Error: <msg>` content. It is not an assistant reply: report it to the
  // client and do NOT persist it or run memory/goal/trigger post-processing on
  // it — same contract as the persistence middleware (which skips failed runs).
  const runError =
    result.response.metadata.error ??
    (result.response.metadata.aborted ? result.response.content : undefined);
  if (runError) {
    if (!errorEventSent) {
      try {
        await sseStream.writeSSE({
          data: JSON.stringify({ error: String(runError) }),
          event: 'error',
        });
      } catch {
        /* client disconnected */
      }
    }
    return;
  }

  // The audit middleware records the usage of this run; do not record it here too.

  // Save both messages AND logs here. The persistence middleware is unreliable
  // when resetContext changes the agent's conversationId mid-stream (race condition).
  // The conversation-service dedup check prevents duplicate user messages.
  const rawAssistantContent = stripThinkOrRecover(result.response.content || state.streamedContent);
  const { content: memStripped } = extractMemoriesFromResponse(rawAssistantContent);
  const { content: suggestionsStripped } = extractSuggestions(memStripped);
  const assistantContent =
    normalizeChatWidgets(suggestionsStripped).trim() ||
    (/<(?:memories|suggestions)>/.test(rawAssistantContent) ? '' : rawAssistantContent);
  if (assistantContent) {
    const toolCalls = result.response.metadata.toolCalls as unknown[] | undefined;
    state.runUsage = agent.getRunUsage?.();
    await new ConversationService(userId).saveStreamingChat(state, {
      conversationId,
      agentId,
      provider,
      model,
      userMessage: chatMessage,
      assistantContent,
      toolCalls,
      finishReason: result.response.metadata.finishReason as string | undefined,
      historyLength: body.historyLength,
      attachments: toAttachmentMeta(body.attachments),
    });
  }
}
