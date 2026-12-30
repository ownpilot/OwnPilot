/**
 * Audit Middleware
 *
 * Records usage tracking and request logging after message processing.
 */

import type { MessageMiddleware } from '@ownpilot/core/services';
import type { TokenUsage } from '@ownpilot/core/agent';
import type { AIProvider } from '@ownpilot/core/costs';
import { usageTracker } from '../usage-tracking.js';
import { LogsRepository } from '../../db/repositories/index.js';
import { logChatEvent } from '../../audit/index.js';
import { getLog } from '../log.js';

const log = getLog('Middleware:Audit');

/**
 * Create middleware that records usage and logs requests.
 *
 * Reads from context:
 *   ctx.get('userId'), ctx.get('provider'), ctx.get('model')
 *   ctx.get('agentResult'), ctx.get('durationMs')
 *   ctx.get('conversationId'), ctx.get('agentId')
 *   ctx.get('requestId'), ctx.get('usage'), ctx.get('ranTools')
 */
export function createAuditMiddleware(): MessageMiddleware {
  return async (message, ctx, next) => {
    const result = await next();

    const userId = ctx.get<string>('userId') ?? 'default';
    const provider = ctx.get<string>('provider') ?? 'unknown';
    const model = ctx.get<string>('model') ?? 'unknown';
    const durationMs = ctx.get<number>('durationMs') ?? result.durationMs;
    const conversationId = ctx.get<string>('conversationId');
    const agentId = ctx.get<string>('agentId') ?? 'chat';
    const requestId = ctx.get<string>('requestId');
    const usage = ctx.get<TokenUsage>('usage');
    const agentResult = ctx.get<{ ok: boolean; error?: { message: string } }>('agentResult');

    // Model calls are metered where they are made; a CLI tool makes its own.
    try {
      if (!provider.startsWith('cli-')) {
        // already recorded
      } else if (agentResult?.ok && usage) {
        await usageTracker.record({
          userId,
          sessionId: conversationId,
          provider: provider as AIProvider,
          model,
          inputTokens: usage.promptTokens,
          outputTokens: usage.completionTokens,
          totalTokens: usage.totalTokens,
          cachedTokens: usage.cachedTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          latencyMs: Math.round(durationMs),
          requestType: 'chat',
        });
      } else if (!agentResult?.ok) {
        // A run that fails part-way still paid for the calls it made.
        const failedUsage = agentResult && usage;
        await usageTracker.record({
          userId,
          provider: provider as AIProvider,
          model,
          inputTokens: failedUsage?.promptTokens ?? 0,
          outputTokens: failedUsage?.completionTokens ?? 0,
          totalTokens: failedUsage?.totalTokens ?? 0,
          cachedTokens: failedUsage?.cachedTokens,
          cacheWriteTokens: failedUsage?.cacheWriteTokens,
          latencyMs: Math.round(durationMs),
          requestType: 'chat',
          error: agentResult?.error?.message,
        });
      }
    } catch {
      // Ignore tracking errors
    }

    // Audit event logging
    try {
      await logChatEvent({
        type: agentResult?.ok ? 'complete' : 'error',
        agentId,
        sessionId: conversationId ?? 'unknown',
        provider,
        model,
        inputTokens: usage?.promptTokens,
        outputTokens: usage?.completionTokens,
        durationMs: Math.round(durationMs),
        toolCallCount: ctx.get<unknown[]>('ranTools')?.length ?? 0,
        error: agentResult?.ok ? undefined : agentResult?.error?.message,
        requestId,
      });
    } catch (e) {
      log.warn('Event logging failed', { error: e });
    }

    // Request log to DB
    try {
      const logsRepo = new LogsRepository(userId);
      await logsRepo.log({
        conversationId,
        type: 'chat',
        provider,
        model,
        endpoint: 'chat/completions',
        method: 'POST',
        requestBody: { message: message.content, source: message.metadata.source },
        responseBody: { contentLength: result.response.content.length },
        statusCode: agentResult?.ok ? 200 : 500,
        inputTokens: usage?.promptTokens,
        outputTokens: usage?.completionTokens,
        totalTokens: usage?.totalTokens,
        durationMs: Math.round(durationMs),
        error: agentResult?.ok ? undefined : agentResult?.error?.message,
      });
    } catch {
      // Ignore
    }

    return result;
  };
}
