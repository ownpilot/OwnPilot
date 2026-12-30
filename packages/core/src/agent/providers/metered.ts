import type { IProvider } from '../provider-types.js';
import type {
  CompletionRequest,
  ProviderConfig,
  StreamChunk,
  TokenUsage,
  ToolCall,
} from '../types.js';
import { checkModelCall, recordModelCall } from '../../costs/model-call-meter.js';
import { err, ok } from '../../types/result.js';
import { TimeoutError } from '../../types/errors.js';

/** Timed out or cancelled. A stream keeps the original error as the cause. */
function wasAborted(error: Error): boolean {
  return (
    error instanceof TimeoutError ||
    (error.cause instanceof Error && error.cause.name === 'AbortError')
  );
}

/** Check every call of this provider against the budget and record what it used. */
export function meterProvider<T extends IProvider>(provider: T, config: ProviderConfig): T {
  const id = config.id ?? config.provider;
  const complete = provider.complete.bind(provider);
  const stream = provider.stream.bind(provider);

  const inputTokens = (request: CompletionRequest) =>
    provider.countTokens(request.messages) +
    (request.tools?.length ? Math.ceil(JSON.stringify(request.tools).length / 4) : 0);

  const check = (request: CompletionRequest) =>
    checkModelCall({
      provider: id,
      model: request.model.model,
      inputTokens: inputTokens(request),
    });

  /** Follows one call that was sent, and records it when it ends. */
  const begin = (request: CompletionRequest) => {
    const startedAt = performance.now();
    let outputChars = 0;
    return {
      received(content?: string, toolCalls?: readonly Partial<ToolCall>[]) {
        outputChars += content?.length ?? 0;
        for (const call of toolCalls ?? []) outputChars += call.arguments?.length ?? 0;
      },
      async end(reported: TokenUsage | undefined, error: Error | undefined) {
        let usage = reported;
        // A stopped or timed-out call is billed as well, but its usage never
        // arrives. Only a call that was refused outright costs nothing.
        const refused = error && outputChars === 0 && !wasAborted(error);
        if (!usage && !refused) {
          const promptTokens = inputTokens(request);
          const completionTokens = Math.ceil(outputChars / 4);
          usage = { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
        }
        await recordModelCall({
          provider: id,
          model: request.model.model,
          latencyMs: Math.round(performance.now() - startedAt),
          error: error?.message,
          usage: usage && {
            inputTokens: usage.promptTokens,
            outputTokens: usage.completionTokens,
            totalTokens: usage.totalTokens,
            cachedTokens: usage.cachedTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
          },
        });
      },
    };
  };

  provider.complete = async (request) => {
    const blocked = await check(request);
    if (blocked) return err(blocked);
    const call = begin(request);
    const result = await complete(request);
    if (result.ok) {
      call.received(result.value.content, result.value.toolCalls);
      await call.end(result.value.usage, undefined);
    } else {
      await call.end(undefined, result.error);
    }
    return result;
  };

  provider.stream = async function* (request) {
    const blocked = await check(request);
    if (blocked) {
      yield err(blocked);
      return;
    }
    const call = begin(request);
    let usage: TokenUsage | undefined;
    let error: Error | undefined;
    let terminal: StreamChunk | undefined;
    try {
      for await (const chunk of stream(request)) {
        if (chunk.ok) {
          usage = chunk.value.usage ?? usage;
          call.received(chunk.value.content, chunk.value.toolCalls);
        } else {
          error = chunk.error;
        }
        // A finish reason, usage trailer and [DONE] describe ONE call.
        // Forward content immediately, but publish completion only once.
        if (chunk.ok && chunk.value.done) {
          const { id, finishReason, responseMetadata, metadata } = chunk.value;
          terminal = {
            id: id || terminal?.id || '',
            done: true,
            finishReason: finishReason ?? terminal?.finishReason,
            responseMetadata: responseMetadata ?? terminal?.responseMetadata,
            metadata: metadata ?? terminal?.metadata,
          };
          if (chunk.value.content || chunk.value.toolCalls?.length)
            yield ok({ ...chunk.value, done: false, finishReason: undefined });
        } else yield chunk;
      }
      if (terminal && !error) yield ok({ ...terminal, usage });
    } catch (thrown) {
      error = thrown instanceof Error ? thrown : new Error(String(thrown));
      throw thrown;
    } finally {
      // Also runs when the reader stops early.
      await call.end(usage, error);
    }
  };

  return provider;
}
