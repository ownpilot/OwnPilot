import type { IProvider } from '../provider-types.js';
import type { CompletionRequest, ProviderConfig, TokenUsage } from '../types.js';
import { checkModelCall, recordModelCall } from '../../costs/model-call-meter.js';
import { err } from '../../types/result.js';

/** Check every call of this provider against the budget and record what it used. */
export function meterProvider<T extends IProvider>(provider: T, config: ProviderConfig): T {
  const id = config.id ?? config.provider;
  const complete = provider.complete.bind(provider);
  const stream = provider.stream.bind(provider);

  const check = (request: CompletionRequest) =>
    checkModelCall({
      provider: id,
      model: request.model.model,
      inputTokens: provider.countTokens(request.messages),
    });
  const record = (
    request: CompletionRequest,
    startedAt: number,
    usage: TokenUsage | undefined,
    error: string | undefined
  ) =>
    recordModelCall({
      provider: id,
      model: request.model.model,
      latencyMs: Math.round(performance.now() - startedAt),
      error,
      usage: usage && {
        inputTokens: usage.promptTokens,
        outputTokens: usage.completionTokens,
        totalTokens: usage.totalTokens,
        cachedTokens: usage.cachedTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
      },
    });

  provider.complete = async (request) => {
    const blocked = await check(request);
    if (blocked) return err(blocked);
    const startedAt = performance.now();
    const result = await complete(request);
    if (result.ok) await record(request, startedAt, result.value.usage, undefined);
    else await record(request, startedAt, undefined, result.error.message);
    return result;
  };

  provider.stream = async function* (request) {
    const blocked = await check(request);
    if (blocked) {
      yield err(blocked);
      return;
    }
    const startedAt = performance.now();
    let usage: TokenUsage | undefined;
    let error: string | undefined;
    try {
      for await (const chunk of stream(request)) {
        if (chunk.ok) usage = chunk.value.usage ?? usage;
        else error = chunk.error.message;
        yield chunk;
      }
    } finally {
      // Also when the reader stops early.
      if (usage || error) await record(request, startedAt, usage, error);
    }
  };

  return provider;
}
