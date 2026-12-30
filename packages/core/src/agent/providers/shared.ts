/**
 * Shared provider plumbing.
 *
 * The four LLM providers (anthropic, google, openai, openai-compatible) each
 * duplicated three pieces of infrastructure verbatim: the SSE stream reader
 * loop, the boot-time health-check scaffold, and the approximate token
 * counter. They live here once now — provider files keep only the genuinely
 * provider-specific parts (request building, event dispatch, quirk handling).
 */

import { ok } from '../../types/result.js';
import type { Result } from '../../types/result.js';
import type { InternalError } from '../../types/errors.js';
import type { Message, TokenUsage } from '../types.js';
import type { ProviderHealthResult } from '../provider-types.js';

// ---------------------------------------------------------------------------
// SSE reader
// ---------------------------------------------------------------------------

/**
 * Read an SSE response body and yield the payload of each `data: ` line
 * (trimmed, empty payloads skipped). Handles chunk buffering across reads and
 * always cancels the reader on exit — including when the consumer `return`s
 * out of its `for await` loop mid-stream (generator finalization runs the
 * `finally`).
 *
 * Protocol markers like `[DONE]` are NOT interpreted here; consumers handle
 * them in their own loop body.
 */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  try {
    const decoder = new TextDecoder();
    let buffer = '';
    let offset = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Process complete lines via offset tracking
      for (let newlineIdx; (newlineIdx = buffer.indexOf('\n', offset)) !== -1;) {
        const line = buffer.slice(offset, newlineIdx);
        offset = newlineIdx + 1;
        if (line.startsWith('data: ')) {
          const data = line.slice(6).trim();
          if (data) yield data;
        }
      }

      // Discard already-processed prefix to keep the buffer bounded
      if (offset > 0) {
        buffer = buffer.slice(offset);
        offset = 0;
      }
    }

    // Flush the final line if the stream ended without a trailing newline.
    // Some providers emit their terminal event ([DONE], message_stop, final
    // usage) in the same segment as EOF with no closing '\n'; that payload is
    // held in `buffer` and would otherwise be dropped, losing usage/cost data
    // or the stream terminator.
    buffer += decoder.decode();
    if (buffer.startsWith('data: ')) {
      const data = buffer.slice(6).trim();
      if (data) yield data;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already released */
    }
  }
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

/** Usage block of OpenAI-style chat completion responses. */
export interface OpenAIStyleUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  /** DeepSeek reports cache hits here instead */
  prompt_cache_hit_tokens?: number;
}

export function mapOpenAIStyleUsage(usage: OpenAIStyleUsage): TokenUsage {
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens;
  return {
    promptTokens: usage.prompt_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0,
    ...(cached != null && { cachedTokens: cached }),
  };
}

type CacheSample = NonNullable<TokenUsage['cacheSample']>;

/** A missing read count isn't a miss. Writes alone don't establish reuse. */
export function addCacheSample(previous?: CacheSample, usage?: TokenUsage): CacheSample {
  const input = usage?.promptTokens ?? 0;
  const read = usage?.cachedTokens;
  const reported =
    read != null &&
    Number.isSafeInteger(input) &&
    input > 0 &&
    Number.isSafeInteger(read) &&
    read >= 0 &&
    read <= input;
  const sample = usage?.cacheSample ?? {
    calls: 1,
    reportedCalls: reported ? 1 : 0,
    inputTokens: reported ? input : 0,
    readTokens: reported ? read : 0,
  };
  if (!previous) return sample;
  return {
    calls: previous.calls + sample.calls,
    reportedCalls: previous.reportedCalls + sample.reportedCalls,
    inputTokens: previous.inputTokens + sample.inputTokens,
    readTokens: previous.readTokens + sample.readTokens,
  };
}

/** Add the usage of one more model call to a running total. */
export function addTokenUsage(total: TokenUsage | undefined, call: TokenUsage): TokenUsage {
  const sum = (a?: number, b?: number) =>
    a == null && b == null ? undefined : (a ?? 0) + (b ?? 0);
  const cachedTokens = sum(total?.cachedTokens, call.cachedTokens);
  const cacheWriteTokens = sum(total?.cacheWriteTokens, call.cacheWriteTokens);
  return {
    promptTokens: (total?.promptTokens ?? 0) + call.promptTokens,
    completionTokens: (total?.completionTokens ?? 0) + call.completionTokens,
    totalTokens: (total?.totalTokens ?? 0) + call.totalTokens,
    ...(cachedTokens != null && { cachedTokens }),
    ...(cacheWriteTokens != null && { cacheWriteTokens }),
    contextTokens: call.contextTokens ?? call.promptTokens,
    ...(total && { cacheSample: addCacheSample(addCacheSample(undefined, total), call) }),
  };
}

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------

export interface ProviderHealthCheckTarget {
  providerId: string;
  /** Result of the provider's isReady() — false short-circuits to 'unavailable'. */
  ready: boolean;
  /** Error message when not ready, e.g. 'API key not configured'. */
  notConfiguredError: string;
  /** Issue the probe request. Must pass `signal` through to fetch. */
  request: (signal: AbortSignal) => Promise<Response>;
  /**
   * Treat HTTP 401 as status 'ok' — the endpoint is reachable, the key is
   * just wrong (used by providers whose probe hits an authenticated route).
   */
  authErrorIsOk?: boolean;
}

const HEALTH_CHECK_TIMEOUT_MS = 5000;

/**
 * Boot-time provider health check scaffold: 5s timeout, readiness gate,
 * probe request, HTTP status mapping. Never rejects — failures are reported
 * as `status: 'unavailable'` in the result value.
 */
export async function runProviderHealthCheck(
  target: ProviderHealthCheckTarget
): Promise<Result<ProviderHealthResult, InternalError>> {
  const start = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), HEALTH_CHECK_TIMEOUT_MS);

  try {
    if (!target.ready) {
      clearTimeout(timeoutId);
      return ok({
        providerId: target.providerId,
        status: 'unavailable',
        error: target.notConfiguredError,
        checkedAt: new Date(),
      });
    }

    const response = await target.request(controller.signal);
    clearTimeout(timeoutId);

    if (response.ok) {
      return ok({
        providerId: target.providerId,
        status: 'ok',
        latencyMs: Date.now() - start,
        checkedAt: new Date(),
      });
    }

    const isAuthOk = (target.authErrorIsOk ?? false) && response.status === 401;
    return ok({
      providerId: target.providerId,
      status: isAuthOk ? 'ok' : 'unavailable',
      error: isAuthOk ? undefined : `HTTP ${response.status}: ${response.statusText}`,
      latencyMs: Date.now() - start,
      checkedAt: new Date(),
    });
  } catch (error) {
    clearTimeout(timeoutId);
    return ok({
      providerId: target.providerId,
      status: 'unavailable',
      error: error instanceof Error ? error.message : String(error),
      checkedAt: new Date(),
    });
  }
}

// ---------------------------------------------------------------------------
// Token counting
// ---------------------------------------------------------------------------

/**
 * Approximate token count for a message list (~4 chars per token). Shared by
 * every provider's countTokens().
 */
export function approximateTokenCount(messages: readonly Message[]): number {
  let totalChars = 0;
  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      totalChars += msg.content.length;
    } else {
      for (const part of msg.content) {
        if (part.type === 'text') {
          totalChars += part.text.length;
        }
      }
    }
  }
  return Math.ceil(totalChars / 4);
}
