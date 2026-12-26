/**
 * The trace of a chat turn: what the "debug info" of an answer shows. The live
 * answer, the stored message and the answer without streaming all use it.
 */

import type { McpToolEvent } from '../../mcp/mcp-events.js';
import type { StreamState } from '../streaming-types.js';

/** Copy only what the trace shows. */
export function toMcpTraceEvent(event: McpToolEvent): StreamState['mcpToolEvents'][number] {
  return {
    type: event.type,
    toolName: event.toolName,
    arguments: event.arguments,
    result: event.result,
    timestamp: event.timestamp,
  };
}

/** MCP tool events in the shape of the trace's event list. */
export function mcpEventsForTrace(events: StreamState['mcpToolEvents']) {
  return events.map(({ toolName, ...event }) => ({ ...event, name: toolName }));
}

export function buildStreamTrace(
  state: StreamState,
  info: { provider: string; model: string; historyLength?: number; finishReason?: string }
) {
  const { provider, model } = info;
  const duration = Math.round(performance.now() - state.startTime);
  const usage = state.runUsage ?? state.lastUsage;
  const toolCalls = state.traceToolCalls.map(
    ({ id, name, arguments: args, result, success, duration }) => ({
      id,
      name,
      arguments: args,
      result,
      success,
      duration,
    })
  );
  return {
    duration,
    toolCalls,
    modelCalls: usage
      ? [
          {
            provider,
            model,
            inputTokens: usage.promptTokens,
            outputTokens: usage.completionTokens,
            tokens: usage.totalTokens,
            duration,
          },
        ]
      : [],
    autonomyChecks: [],
    dbOperations: { reads: 0, writes: 0 },
    memoryOps: { adds: 0, recalls: 0 },
    triggersFired: [],
    errors: [],
    mcpToolEvents: state.mcpToolEvents,
    events: [
      ...toolCalls.map(({ name, duration, success }) => ({
        type: 'tool_call',
        name,
        duration,
        success,
      })),
      ...mcpEventsForTrace(state.mcpToolEvents),
    ],
    request: {
      provider,
      model,
      endpoint: '/api/v1/chat',
      messageCount: (info.historyLength ?? 0) + 1,
      streaming: true,
    },
    response: { status: 'success' as const, finishReason: info.finishReason },
  };
}
