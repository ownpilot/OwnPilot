/**
 * The trace of a chat turn: what the "debug info" of an answer shows. The live
 * answer, the stored message and the answer without streaming all use it.
 */

import type { TokenUsage } from '@ownpilot/core/agent';
import type { ToolCall } from '@ownpilot/core/tools';
import type { ToolEndResult } from '@ownpilot/core/services';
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

/** A tool that ran in a turn, as the trace shows it. */
export interface TracedToolCall {
  id: string;
  name: string;
  arguments?: Record<string, unknown>;
  result?: string;
  success: boolean;
  duration?: number;
}

export function traceToolCall(toolCall: ToolCall, result: ToolEndResult): TracedToolCall {
  const { displayName, displayArgs } = extractToolDisplay(toolCall);
  return {
    id: toolCall.id,
    name: displayName,
    arguments: displayArgs,
    result: result.content,
    success: !result.isError,
    duration: result.durationMs,
  };
}

/** The whole trace: the pages show it only when none of these fields is missing. */
export function buildTurnTrace(turn: {
  provider: string;
  model: string;
  duration: number;
  toolCalls: readonly TracedToolCall[];
  usage?: TokenUsage;
  mcpToolEvents?: StreamState['mcpToolEvents'];
  /** Messages the client had before this one */
  historyLength?: number;
  finishReason?: string;
  streaming: boolean;
}) {
  const { provider, model, duration, usage, mcpToolEvents = [] } = turn;
  const toolCalls = turn.toolCalls.map(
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
    mcpToolEvents,
    events: [
      ...toolCalls.map(({ name, duration, success }) => ({
        type: 'tool_call',
        name,
        duration,
        success,
      })),
      ...mcpEventsForTrace(mcpToolEvents),
    ],
    request: {
      provider,
      model,
      endpoint: '/api/v1/chat',
      messageCount: (turn.historyLength ?? 0) + 1,
      streaming: turn.streaming,
    },
    response: { status: 'success' as const, finishReason: turn.finishReason },
  };
}

export type TurnTrace = ReturnType<typeof buildTurnTrace>;

export function buildStreamTrace(
  state: StreamState,
  info: { provider: string; model: string; historyLength?: number; finishReason?: string }
): TurnTrace {
  return buildTurnTrace({
    ...info,
    duration: Math.round(performance.now() - state.startTime),
    toolCalls: state.traceToolCalls,
    usage: state.runUsage ?? state.lastUsage,
    mcpToolEvents: state.mcpToolEvents,
    streaming: true,
  });
}
