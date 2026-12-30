/**
 * Agent Execution Middleware
 *
 * Core pipeline stage: calls agent.chat() and produces the response.
 * This is the "innermost" middleware — it actually generates the AI response.
 */

import { randomUUID } from 'node:crypto';
import type { MessageMiddleware, StreamCallbacks, ToolEndResult } from '@ownpilot/core/services';
import type { ToolCall } from '@ownpilot/core/tools';
import type { ContentPart, TokenUsage } from '@ownpilot/core/agent';
import type { NormalizedMessage, MessageProcessingResult } from '@ownpilot/core/services';
import { decideToolCall, type AskPerson } from '../permission/ask.js';
import { withTurnContext } from '../agent/turn-context.js';
import { buildTurnTrace, traceToolCall, type TracedToolCall } from '../chat/trace.js';
import { recordPromptCache } from '../agent/prompt-cache.js';
import { stripThinkOrRecover } from '../../utils/think-tags.js';
import { getLog } from '../log.js';

const log = getLog('Middleware:AgentExecution');

/** Minimal agent interface needed by this middleware */
interface ChatAgent {
  chat(
    message: string | readonly ContentPart[],
    options?: Record<string, unknown>
  ): Promise<{
    ok: boolean;
    value?: {
      id: string;
      content: string;
      finishReason?: string;
      toolCalls?: Array<{ id: string; name: string; arguments: string }>;
      usage?: TokenUsage;
    };
    error?: { message: string; stack?: string };
  }>;
  getConversation(): { id: string; systemPrompt?: string };
  setAdditionalTools?(tools: string[]): void;
  clearAdditionalTools?(): void;
  /** Usage summed over the model calls of the last run, also when it failed */
  getRunUsage?(): TokenUsage | undefined;
}

/**
 * Create middleware that executes the AI agent.
 *
 * Expects:
 *   ctx.get('agent')    — the ChatAgent instance
 *   ctx.get('userId')   — user ID for autonomy checks
 *   ctx.get('provider') — AI provider name
 *   ctx.get('model')    — AI model name
 *   ctx.get('outsideData') — the message has text of somebody else in it, so few tools may run
 *   ctx.get('askPerson') — asks the person in the chat for a yes, where that is possible
 *
 * Sets:
 *   ctx.set('agentResult') — raw agent.chat() result
 *   ctx.set('usage')       — token usage data
 *   ctx.set('ranTools')    — the tools that ran, also when the turn failed
 *   ctx.set('traceInfo')   — the trace to store with the answer
 */
export function createAgentExecutionMiddleware(): MessageMiddleware {
  return async (message, ctx, next) => {
    const agent = ctx.get<ChatAgent>('agent');
    if (!agent) {
      ctx.addWarning('No agent in context');
      ctx.aborted = true;
      ctx.abortReason = 'No agent available to process message';
      return next();
    }

    const userId = ctx.get<string>('userId') ?? 'default';
    const agentId = ctx.get<string>('agentId') ?? 'chat';
    const provider = ctx.get<string>('provider') ?? 'unknown';
    const model = ctx.get<string>('model') ?? 'unknown';
    const conversationId = ctx.get<string>('conversationId');
    const directTools = ctx.get<string[]>('directTools');
    const stream = ctx.get<StreamCallbacks>('stream');

    // Expose direct tools if requested
    if (directTools?.length && agent.setAdditionalTools) {
      agent.setAdditionalTools(directTools);
    }

    const startTime = Date.now();
    const ranTools: TracedToolCall[] = [];
    ctx.set('ranTools', ranTools);

    try {
      const chatOptions: Record<string, unknown> = {};

      // Add thinking config if provided
      const thinking = ctx.get<{
        type: 'enabled' | 'adaptive';
        budgetTokens?: number;
        effort?: string;
      }>('thinking');
      if (thinking) {
        chatOptions.thinking = thinking;
      }

      // Add streaming callbacks if streaming
      if (stream) {
        chatOptions.stream = true;
        chatOptions.onChunk = stream.onChunk;
        chatOptions.onToolStart = stream.onToolStart;
        chatOptions.onProgress = stream.onProgress;
      }

      // The response has only the last step, so the tools are collected as they end.
      chatOptions.onToolEnd = (toolCall: ToolCall, result: ToolEndResult) => {
        ranTools.push(traceToolCall(toolCall, result));
        stream?.onToolEnd?.(toolCall, result);
      };

      // Add autonomy check callback.
      // If the stream provides onBeforeToolCall (e.g., to send SSE events for blocked tools),
      // use it — it's expected to include autonomy checking itself.
      // Otherwise, use the middleware's default autonomy check.
      if (stream?.onBeforeToolCall) {
        chatOptions.onBeforeToolCall = stream.onBeforeToolCall;
      } else {
        chatOptions.onBeforeToolCall = async (toolCall: {
          id: string;
          name: string;
          arguments: string;
        }) => {
          const approval = await decideToolCall(
            userId,
            toolCall,
            { agentId, conversationId, provider, model, outsideData: ctx.get('outsideData') },
            ctx.get<AskPerson>('askPerson')
          );

          if (!approval.approved) {
            log.info(
              `Tool call blocked: ${toolCall.name} - ${approval.reason ?? 'Requires approval'}`
            );
          }

          return { approved: approval.approved, reason: approval.reason };
        };
      }

      // Convert attachments to ContentPart[] for vision models
      const text = withTurnContext(ctx.get<string>('turnContext'), message.content);
      let chatContent: string | readonly ContentPart[] = text;
      if (message.attachments?.length) {
        const parts: ContentPart[] = [{ type: 'text', text }];
        for (const att of message.attachments) {
          if (att.type === 'image' && att.data) {
            parts.push({
              type: 'image',
              data: att.data,
              mediaType: att.mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
            });
          }
        }
        chatContent = parts;
      }

      const result = await agent.chat(chatContent, chatOptions);

      // Clear direct tools after chat
      if (directTools?.length && agent.clearAdditionalTools) {
        agent.clearAdditionalTools();
      }

      const durationMs = Date.now() - startTime;

      // Store raw result in context for downstream middleware
      ctx.set('agentResult', result);
      ctx.set('durationMs', durationMs);

      if (!result.ok) {
        ctx.set('error', result.error);
        const partialUsage = agent.getRunUsage?.();
        if (partialUsage) ctx.set('usage', partialUsage);

        return {
          response: {
            id: randomUUID(),
            sessionId: message.sessionId,
            role: 'assistant' as const,
            content: `Error: ${result.error?.message ?? 'Unknown error'}`,
            metadata: {
              ...message.metadata,
              provider,
              model,
              error: result.error?.message,
            },
            timestamp: new Date(),
          },
          streamed: !!stream,
          durationMs,
          stages: ['agent-execution'],
          warnings: [`Agent error: ${result.error?.message}`],
        };
      }

      // Store usage
      // With chunks, each model call is recorded at its done event instead.
      if (!stream?.onChunk)
        recordPromptCache(agent, agent.getConversation().id, result.value?.usage);
      if (result.value?.usage) {
        ctx.set('usage', result.value.usage);
      }

      const trace = buildTurnTrace({
        provider,
        model,
        duration: durationMs,
        toolCalls: ranTools,
        usage: result.value?.usage,
        finishReason: result.value?.finishReason,
        streaming: !!stream,
      });
      ctx.set('traceInfo', trace);

      const responseMessage: NormalizedMessage = {
        id: result.value?.id ?? randomUUID(),
        sessionId: message.sessionId,
        role: 'assistant',
        // Without streaming, the providers put the reasoning in front of the answer.
        content: stripThinkOrRecover(result.value?.content ?? ''),
        metadata: {
          source: message.metadata.source,
          provider,
          model,
          conversationId: agent.getConversation().id,
          toolCalls: result.value?.toolCalls?.map((tc) => ({
            id: tc.id,
            name: tc.name,
            arguments: tc.arguments
              ? (() => {
                  try {
                    return JSON.parse(tc.arguments);
                  } catch {
                    return {};
                  }
                })()
              : {},
          })),
          tokens: result.value?.usage
            ? {
                input: result.value.usage.promptTokens,
                output: result.value.usage.completionTokens,
                context: result.value.usage.contextTokens,
              }
            : undefined,
          routing: ctx.get('routing') ?? undefined,
          trace,
        },
        timestamp: new Date(),
      };

      // Build pipeline result — downstream middleware can augment it
      const pipelineResult: MessageProcessingResult = {
        response: responseMessage,
        streamed: !!stream,
        durationMs,
        stages: ['agent-execution'],
      };

      // Store for downstream middleware (post-processing, persistence, audit)
      ctx.set('pipelineResult', pipelineResult);

      // Notify stream that pipeline is done
      if (stream?.onDone) {
        stream.onDone(pipelineResult);
      }

      // Return directly — outer middleware receives this via their next() calls
      return pipelineResult;
    } catch (error) {
      // Clear direct tools on error too
      if (directTools?.length && agent.clearAdditionalTools) {
        agent.clearAdditionalTools();
      }

      const err = error instanceof Error ? error : new Error(String(error));
      log.error('Agent execution failed', { error: err.message, stack: err.stack });

      // Notify stream of error
      if (stream?.onError) {
        stream.onError(err);
      }

      return {
        response: {
          id: randomUUID(),
          sessionId: message.sessionId,
          role: 'assistant' as const,
          content: `Error: ${err.message}`,
          metadata: { ...message.metadata, error: err.message },
          timestamp: new Date(),
        },
        streamed: !!stream,
        durationMs: Date.now() - startTime,
        stages: ['agent-execution'],
        warnings: [`Agent execution error: ${err.message}`],
      };
    }
  };
}
