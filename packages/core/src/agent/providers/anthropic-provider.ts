/**
 * Anthropic Provider
 *
 * Native Anthropic/Claude API implementation with prompt caching
 * and extended thinking support (adaptive + manual modes).
 */

import { ok, err } from '../../types/result.js';
import { InternalError, TimeoutError, ValidationError } from '../../types/errors.js';
import type { Result } from '../../types/result.js';
import type {
  ProviderConfig,
  CompletionRequest,
  CompletionResponse,
  StreamChunk,
  ToolCall,
  Message,
  TokenUsage,
  AIProvider,
} from '../types.js';
import { BaseProvider, DEFAULT_RETRY_CONFIG } from '../base-provider.js';
import type { ProviderHealthResult } from '../provider-types.js';
import { withRetry } from '../retry.js';
import {
  logRequest,
  logResponse,
  logError,
  buildRequestDebugInfo,
  buildResponseDebugInfo,
  calculatePayloadBreakdown,
  isDebugEnabled,
} from '../debug.js';
import { getErrorMessage } from '../../services/error-utils.js';
import { sanitizeToolName, desanitizeToolName } from '../tool-namespace.js';
import { getDefaultModelForProvider, loadProviderConfig } from './configs/index.js';
import { hasFixedSampling, isAdaptiveOnlyClaude } from './model-params.js';
import { readSseData, runProviderHealthCheck } from './shared.js';

/**
 * Anthropic API response types
 */
interface AnthropicContent {
  type: 'text' | 'tool_use' | 'thinking' | 'redacted_thinking';
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  /** Thinking text (for type: 'thinking') */
  thinking?: string;
  /** Thinking signature for verification (for type: 'thinking') */
  signature?: string;
  /** Encrypted redacted thinking data (for type: 'redacted_thinking') */
  data?: string;
}

interface AnthropicResponse {
  id?: string;
  content?: AnthropicContent[];
  model?: string;
  stop_reason?: string;
  usage?: AnthropicUsage;
}

const CACHE_CONTROL = { type: 'ephemeral' } as const;

/** `input_tokens` counts only the uncached remainder of the prompt. */
interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

function mapAnthropicUsage(usage: AnthropicUsage | undefined, outputTokens?: number): TokenUsage {
  const cached = usage?.cache_read_input_tokens;
  const written = usage?.cache_creation_input_tokens;
  const promptTokens = (usage?.input_tokens ?? 0) + (cached ?? 0) + (written ?? 0);
  const completionTokens = outputTokens ?? usage?.output_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    ...(cached != null && { cachedTokens: cached }),
    ...(written != null && { cacheWriteTokens: written }),
  };
}

interface AnthropicStreamEvent {
  type: string;
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    stop_reason?: string;
    /** Thinking content delta */
    thinking?: string;
    /** Thinking signature delta */
    signature?: string;
  };
  content_block?: AnthropicContent;
  index?: number;
  message?: {
    id?: string;
    usage?: AnthropicUsage;
  };
  usage?: AnthropicUsage;
  /** Present on `type: 'error'` events */
  error?: { type?: string; message?: string };
}

/**
 * Anthropic provider
 */
export class AnthropicProvider extends BaseProvider {
  readonly type: AIProvider = 'anthropic';

  constructor(config: ProviderConfig) {
    super({
      ...config,
      baseUrl: config.baseUrl ?? 'https://api.anthropic.com/v1',
    });
  }

  isReady(): boolean {
    return !!this.config.apiKey;
  }

  async healthCheck(): Promise<Result<ProviderHealthResult, InternalError>> {
    return runProviderHealthCheck({
      providerId: 'anthropic',
      ready: this.isReady(),
      notConfiguredError: 'API key not configured',
      // 401 is auth error — still means the endpoint is reachable
      authErrorIsOk: true,
      request: (signal) =>
        fetch(`${this.config.baseUrl}/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': this.config.apiKey ?? '',
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify({
            model: getDefaultModelForProvider('anthropic')?.id,
            max_tokens: 1,
            messages: [],
          }),
          signal,
        }),
    });
  }

  async complete(
    request: CompletionRequest
  ): Promise<Result<CompletionResponse, InternalError | TimeoutError | ValidationError>> {
    if (!this.isReady()) {
      return err(new ValidationError('Anthropic API key not configured'));
    }

    // Extract system message (merging any extras so none are silently dropped)
    const systemMessage = this.extractSystemMessage(request.messages);
    const otherMessages = request.messages.filter((m) => m.role !== 'system');

    const anthropicTools = this.buildAnthropicTools(request);
    const thinkingEnabled = !!request.thinking;
    const adaptiveOnly = isAdaptiveOnlyClaude(request.model.model);
    const fixedSampling = adaptiveOnly || hasFixedSampling('anthropic', request.model.model);

    const body: Record<string, unknown> = {
      model: request.model.model,
      max_tokens: request.model.maxTokens ?? 4096,
      system: systemMessage ? this.buildSystemBlocks(systemMessage) : undefined,
      messages: this.withTailBreakpoint(
        this.buildAnthropicMessages(otherMessages),
        !!request.tools?.length
      ),
      // Temperature is incompatible with thinking — omit when enabled
      ...(thinkingEnabled || fixedSampling ? {} : { temperature: request.model.temperature }),
      top_p: fixedSampling ? undefined : request.model.topP,
      stop_sequences: request.model.stop as string[] | undefined,
      tools: anthropicTools,
      tool_choice: anthropicTools
        ? this.mapAnthropicToolChoice(request.toolChoice, thinkingEnabled)
        : undefined,
    };

    // Add thinking configuration
    if (request.thinking) {
      body.thinking = this.buildThinkingParam(request.thinking, adaptiveOnly);
      // Adaptive thinking supports effort via output_config
      if (request.thinking.type === 'adaptive' && request.thinking.effort) {
        body.output_config = { effort: request.thinking.effort };
      }
    }

    const endpoint = `${this.config.baseUrl}/messages`;

    // Log request with payload breakdown (skipped when debug logging is off)
    if (isDebugEnabled()) {
      const anthropicDebugInfo = buildRequestDebugInfo(
        'anthropic',
        request.model.model,
        endpoint,
        request.messages,
        request.tools,
        request.model.maxTokens ?? 4096,
        request.model.temperature,
        false
      );
      anthropicDebugInfo.payload = calculatePayloadBreakdown(body);
      logRequest(anthropicDebugInfo);
    }

    const startTime = Date.now();

    // Use retry wrapper for the actual API call
    const result = await withRetry(async () => {
      try {
        this.clearRequestTimeout();
        this.abortController = new AbortController();
        const anthropicTimeout = this.config.timeout ?? 300000;
        this.requestTimeoutId = setTimeout(() => {
          this.abortController?.abort();
        }, anthropicTimeout);

        const response = await fetch(endpoint, {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify(body),
          signal: this.abortController.signal,
        });
        this.clearRequestTimeout();

        if (!response.ok) {
          const errorText = await response.text();
          const error = new InternalError(`Anthropic API error: ${response.status} - ${errorText}`);
          logError('anthropic', error, `HTTP ${response.status}`);
          return err(error);
        }

        const data = (await response.json()) as AnthropicResponse;

        // Extract text, tool use, and thinking from content blocks
        let textContent = '';
        let thinkingContent = '';
        const toolCalls: ToolCall[] = [];
        const thinkingBlocks: Record<string, unknown>[] = [];

        for (const block of data.content ?? []) {
          if (block.type === 'text') {
            textContent += block.text ?? '';
          } else if (block.type === 'tool_use') {
            toolCalls.push({
              id: block.id ?? '',
              name: desanitizeToolName(block.name ?? ''),
              arguments: JSON.stringify(block.input ?? {}),
            });
          } else if (block.type === 'thinking') {
            thinkingContent += block.thinking ?? '';
            thinkingBlocks.push({
              type: 'thinking',
              thinking: block.thinking,
              signature: block.signature,
            });
          } else if (block.type === 'redacted_thinking') {
            thinkingBlocks.push({
              type: 'redacted_thinking',
              data: block.data,
            });
          }
        }

        const completionResponse: CompletionResponse = {
          id: data.id ?? '',
          content: textContent,
          toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
          finishReason: this.mapAnthropicStopReason(data.stop_reason ?? 'end_turn'),
          usage: mapAnthropicUsage(data.usage),
          model: data.model ?? request.model.model,
          createdAt: new Date(),
          thinkingContent: thinkingContent || undefined,
          thinkingBlocks: thinkingBlocks.length > 0 ? thinkingBlocks : undefined,
        };

        // Log response
        if (isDebugEnabled()) {
          logResponse(
            buildResponseDebugInfo('anthropic', completionResponse.model, Date.now() - startTime, {
              content: completionResponse.content,
              toolCalls: completionResponse.toolCalls,
              finishReason: completionResponse.finishReason,
              usage: completionResponse.usage,
              rawResponse: data,
            })
          );
        }

        return ok(completionResponse);
      } catch (error) {
        // Clear timer on the fetch-error path too — a network error before
        // `await fetch` returns would otherwise leave a 5-minute setTimeout
        // pinned to the event loop calling abort() on an already-failed request.
        this.clearRequestTimeout();
        if (error instanceof Error && error.name === 'AbortError') {
          const timeoutError = new TimeoutError('Anthropic request', this.config.timeout ?? 300000);
          logError('anthropic', timeoutError, 'Request timeout');
          return err(timeoutError);
        }
        const internalError = new InternalError(
          `Anthropic request failed: ${getErrorMessage(error)}`
        );
        logError('anthropic', internalError, 'Request exception');
        return err(internalError);
      }
    }, DEFAULT_RETRY_CONFIG);

    // Cast result to expected type (withRetry only returns our specific error types)
    return result as Result<CompletionResponse, InternalError | TimeoutError | ValidationError>;
  }

  async *stream(
    request: CompletionRequest
  ): AsyncGenerator<Result<StreamChunk, InternalError>, void, unknown> {
    if (!this.isReady()) {
      yield err(new InternalError('Anthropic API key not configured'));
      return;
    }

    const systemMessage = this.extractSystemMessage(request.messages);
    const otherMessages = request.messages.filter((m) => m.role !== 'system');

    const streamTools = this.buildAnthropicTools(request);
    const thinkingEnabled = !!request.thinking;
    const adaptiveOnly = isAdaptiveOnlyClaude(request.model.model);
    const fixedSampling = adaptiveOnly || hasFixedSampling('anthropic', request.model.model);

    const body: Record<string, unknown> = {
      model: request.model.model,
      max_tokens: request.model.maxTokens ?? 4096,
      system: systemMessage ? this.buildSystemBlocks(systemMessage) : undefined,
      messages: this.withTailBreakpoint(
        this.buildAnthropicMessages(otherMessages),
        !!request.tools?.length
      ),
      // Temperature is incompatible with thinking — omit when enabled
      ...(thinkingEnabled || fixedSampling ? {} : { temperature: request.model.temperature }),
      tools: streamTools,
      tool_choice: streamTools
        ? this.mapAnthropicToolChoice(request.toolChoice, thinkingEnabled)
        : undefined,
      stream: true,
    };

    // Add thinking configuration
    if (request.thinking) {
      body.thinking = this.buildThinkingParam(request.thinking, adaptiveOnly);
      if (request.thinking.type === 'adaptive' && request.thinking.effort) {
        body.output_config = { effort: request.thinking.effort };
      }
    }

    // Log streaming request with payload breakdown
    if (isDebugEnabled()) {
      const anthropicStreamDebugInfo = buildRequestDebugInfo(
        'anthropic',
        request.model.model,
        `${this.config.baseUrl}/messages`,
        request.messages,
        request.tools,
        request.model.maxTokens ?? 4096,
        request.model.temperature,
        true
      );
      anthropicStreamDebugInfo.payload = calculatePayloadBreakdown(body);
      logRequest(anthropicStreamDebugInfo);
    }

    try {
      this.clearRequestTimeout();
      this.abortController = new AbortController();
      const streamTimeout = this.config.timeout ?? 300000;
      this.requestTimeoutId = setTimeout(() => {
        this.abortController?.abort();
      }, streamTimeout);

      const response = await fetch(`${this.config.baseUrl}/messages`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal: this.abortController.signal,
      });
      this.clearRequestTimeout();

      if (!response.ok || !response.body) {
        yield err(new InternalError(`Anthropic stream error: ${response.status}`));
        return;
      }

      // Track tool calls across content blocks
      const toolCallBlocks: Array<{ id: string; name: string; arguments: string }> = [];
      let currentToolBlockIndex = -1;
      // Input-side usage (including cache counts) arrives in message_start
      let startUsage: AnthropicUsage | undefined;
      // Track thinking blocks for tool use roundtrips
      const thinkingBlocks: Record<string, unknown>[] = [];
      // Current thinking block being streamed
      let currentThinkingText = '';
      let currentThinkingSignature = '';
      // Track current content block type
      let currentBlockType: string | undefined;

      for await (const data of readSseData(response.body)) {
        try {
          const parsed = JSON.parse(data) as AnthropicStreamEvent;

          if (parsed.type === 'message_start') {
            // Capture input token count from the initial message
            startUsage = parsed.message?.usage;
          } else if (parsed.type === 'content_block_start') {
            currentBlockType = parsed.content_block?.type;

            if (currentBlockType === 'tool_use') {
              // Track tool_use blocks as they start
              currentToolBlockIndex = parsed.index ?? toolCallBlocks.length;
              toolCallBlocks[currentToolBlockIndex] = {
                id: parsed.content_block?.id ?? '',
                name: parsed.content_block?.name
                  ? desanitizeToolName(parsed.content_block.name)
                  : '',
                arguments: '',
              };
            } else if (currentBlockType === 'thinking') {
              // Reset current thinking accumulator
              currentThinkingText = '';
              currentThinkingSignature = '';
            } else if (currentBlockType === 'redacted_thinking') {
              // Capture redacted thinking block immediately
              thinkingBlocks.push({
                type: 'redacted_thinking',
                data: parsed.content_block?.data,
              });
            }
          } else if (parsed.type === 'content_block_delta') {
            if (parsed.delta?.type === 'thinking_delta') {
              // Thinking content delta — stream to client
              const thinkingText = parsed.delta.thinking ?? '';
              currentThinkingText += thinkingText;
              yield ok({
                id: '',
                content: thinkingText,
                metadata: { type: 'thinking' },
                done: false,
              });
            } else if (parsed.delta?.type === 'signature_delta') {
              // Capture thinking signature
              currentThinkingSignature += parsed.delta.signature ?? '';
            } else if (
              parsed.delta?.type === 'input_json_delta' &&
              parsed.delta.partial_json != null
            ) {
              // Accumulate tool call arguments
              const blockIdx = parsed.index ?? currentToolBlockIndex;
              if (blockIdx >= 0 && toolCallBlocks[blockIdx]) {
                toolCallBlocks[blockIdx].arguments += parsed.delta.partial_json;
              }
            } else if (parsed.delta?.type === 'text_delta') {
              // Text delta
              yield ok({
                id: '',
                content: parsed.delta?.text,
                done: false,
              });
            }
          } else if (parsed.type === 'content_block_stop') {
            // Finalize thinking block if we were in one
            if (currentBlockType === 'thinking' && currentThinkingText) {
              thinkingBlocks.push({
                type: 'thinking',
                thinking: currentThinkingText,
                signature: currentThinkingSignature || undefined,
              });
            }
            currentBlockType = undefined;
          } else if (parsed.type === 'message_stop') {
            // Emit accumulated tool calls if any, then signal done
            // Filter out sparse array holes (indices may skip non-tool content blocks)
            const completedToolCalls = toolCallBlocks.filter(Boolean);
            yield ok({
              id: '',
              toolCalls: completedToolCalls.length > 0 ? completedToolCalls : undefined,
              done: true,
              // Pass thinking blocks in metadata for tool use preservation
              ...(thinkingBlocks.length > 0 && {
                metadata: { thinkingBlocks },
              }),
            });
            return;
          } else if (parsed.type === 'error') {
            // Mid-stream error event (e.g. overloaded_error after HTTP 200).
            // Without this the stream just ends — no done, no error — and the
            // truncated turn is treated as a successful reply.
            yield err(
              new InternalError(
                `Anthropic stream error: ${parsed.error?.type ?? 'error'} - ${parsed.error?.message ?? 'unknown'}`
              )
            );
            return;
          } else if (parsed.type === 'message_delta') {
            yield ok({
              id: '',
              done: false,
              finishReason: this.mapAnthropicStopReason(parsed.delta?.stop_reason ?? 'end_turn'),
              usage: mapAnthropicUsage(startUsage, parsed.usage?.output_tokens ?? 0),
            });
          }
        } catch {
          // Skip malformed chunks
        }
      }
    } catch (error) {
      this.clearRequestTimeout();
      yield err(
        new InternalError(`Anthropic stream failed: ${getErrorMessage(error)}`, { cause: error })
      );
    }
  }

  async getModels(): Promise<Result<string[], InternalError>> {
    return ok(loadProviderConfig('anthropic')?.models.map((m) => m.id) ?? []);
  }

  /**
   * Build the Anthropic thinking parameter from our ThinkingConfig.
   */
  private buildThinkingParam(
    thinking: NonNullable<CompletionRequest['thinking']>,
    adaptiveOnly: boolean
  ): Record<string, unknown> {
    if (thinking.type === 'adaptive' || adaptiveOnly) {
      return { type: 'adaptive' };
    }
    // Manual mode: type: 'enabled' with budget_tokens
    return {
      type: 'enabled',
      budget_tokens: thinking.budgetTokens ?? 10000,
    };
  }

  /**
   * Build standard Anthropic API headers.
   */
  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-api-key': this.config.apiKey!,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'prompt-caching-2024-07-31',
    };
  }

  /**
   * Collapse all system-role messages into a single Message. Anthropic only
   * accepts one top-level `system` field, so if a caller supplies more than one
   * system message we concatenate their text rather than keeping only the first
   * and silently dropping the rest. The common single-message case is returned
   * unchanged.
   */
  private extractSystemMessage(messages: readonly Message[]): Message | undefined {
    const systemMessages = messages.filter((m) => m.role === 'system');
    if (systemMessages.length <= 1) return systemMessages[0];
    const merged = systemMessages
      .map((m) =>
        typeof m.content === 'string'
          ? m.content
          : m.content
              .filter((c) => c.type === 'text')
              .map((c) => (c as { text: string }).text)
              .join('\n')
      )
      .filter(Boolean)
      .join('\n\n');
    return { role: 'system', content: merged };
  }

  /**
   * Split system message into cacheable blocks for Anthropic prompt caching.
   * Static sections (persona, tools, capabilities) get cache_control so they
   * are cached across requests. Dynamic sections (current context, execution
   * info) are sent without cache_control and change per request.
   */
  private buildSystemBlocks(
    systemMessage: Message
  ): Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }> {
    const text =
      typeof systemMessage.content === 'string'
        ? systemMessage.content
        : systemMessage.content
            .filter((c) => c.type === 'text')
            .map((c) => (c as { text: string }).text)
            .join('\n');

    // Dynamic sections that change per-request — everything from here on is NOT cached
    const dynamicMarkers = ['## Current Context', '## Code Execution', '## File Operations'];
    let splitPoint = text.length;
    for (const marker of dynamicMarkers) {
      const idx = text.indexOf(marker);
      if (idx >= 0 && idx < splitPoint) splitPoint = idx;
    }

    const staticPart = text.slice(0, splitPoint).trimEnd();
    const dynamicPart = text.slice(splitPoint).trimStart();
    const blocks: Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }> = [];

    if (staticPart) {
      blocks.push({ type: 'text', text: staticPart, cache_control: { type: 'ephemeral' } });
    }
    if (dynamicPart) {
      blocks.push({ type: 'text', text: dynamicPart });
    }
    return blocks;
  }

  private buildAnthropicMessages(messages: readonly Message[]) {
    return messages.map((msg) => {
      // Tool result messages: include ALL results (not just the first)
      if (msg.role === 'tool' && msg.toolResults?.length) {
        return {
          role: 'user',
          content: msg.toolResults.map((result) => ({
            type: 'tool_result',
            tool_use_id: result.toolCallId,
            content: result.content,
            is_error: result.isError,
          })),
        };
      }

      // Build contentParts as an array from the start. The previous ternary
      // assigned a string to contentParts when msg.content was a string,
      // which then crashed with "is not a function" at the .unshift() call
      // below for assistant messages carrying thinking blocks.
      const contentParts: unknown[] = [];
      if (typeof msg.content === 'string') {
        if (msg.content) contentParts.push({ type: 'text', text: msg.content });
      } else {
        for (const part of msg.content) {
          if (part.type === 'text') {
            contentParts.push({ type: 'text', text: part.text });
          } else if (part.type === 'image') {
            contentParts.push({
              type: 'image',
              source: part.isUrl
                ? { type: 'url', url: part.data }
                : { type: 'base64', media_type: part.mediaType, data: part.data },
            });
          } else {
            contentParts.push({ type: 'text', text: '[Unsupported content]' });
          }
        }
      }

      // Assistant messages: include thinking blocks before text/tool_use if present
      if (msg.role === 'assistant') {
        const thinkingBlocks = msg.metadata?.thinkingBlocks as
          Record<string, unknown>[] | undefined;
        if (thinkingBlocks?.length) {
          // Prepend thinking blocks — must be sent back unmodified for tool use continuity
          const thinkingParts = thinkingBlocks.map((block) => {
            if (block.type === 'redacted_thinking') {
              return { type: 'redacted_thinking', data: block.data };
            }
            return {
              type: 'thinking',
              thinking: block.thinking,
              signature: block.signature,
            };
          });
          contentParts.unshift(...thinkingParts);
        }

        // Include tool_use blocks in content array
        if (msg.toolCalls?.length) {
          for (const tc of msg.toolCalls) {
            let input: unknown = {};
            try {
              input = JSON.parse(tc.arguments);
            } catch {
              /* keep empty */
            }
            contentParts.push({
              type: 'tool_use',
              id: tc.id,
              name: sanitizeToolName(tc.name),
              input,
            });
          }
        }
      }

      // Use string content for simple text-only messages, array for multi-block
      const content =
        contentParts.length === 1 && typeof msg.content === 'string' && !msg.toolCalls?.length
          ? msg.content
          : contentParts;

      return {
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content,
      };
    });
  }

  /**
   * Cache the conversation up to its last block, so the next request reads all
   * of it back. Skipped for one-off requests, which would only pay the
   * cache-write premium.
   */
  private withTailBreakpoint(
    messages: Array<{ role: string; content: string | unknown[] }>,
    hasTools: boolean
  ) {
    const last = messages.at(-1);
    if (!last || (messages.length === 1 && !hasTools)) return messages;
    const blocks =
      typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
    const tail = blocks.at(-1) as Record<string, unknown> | undefined;
    if (!tail || tail.type === 'thinking' || tail.type === 'redacted_thinking') return messages;
    return [
      ...messages.slice(0, -1),
      { ...last, content: [...blocks.slice(0, -1), { ...tail, cache_control: CACHE_CONTROL }] },
    ];
  }

  private buildAnthropicTools(request: CompletionRequest) {
    if (!request.tools?.length) return undefined;

    // Tools precede the system prompt; their own breakpoint keeps them cached
    // when the system prompt changes.
    const lastIndex = request.tools.length - 1;
    return request.tools.map((tool, i) => ({
      name: sanitizeToolName(tool.name),
      description: tool.description,
      input_schema: tool.parameters,
      ...(i === lastIndex && { cache_control: CACHE_CONTROL }),
    }));
  }

  private mapAnthropicToolChoice(
    toolChoice: CompletionRequest['toolChoice'],
    thinkingEnabled = false
  ): Record<string, unknown> | undefined {
    if (!toolChoice) return undefined;
    if (toolChoice === 'auto') return { type: 'auto' };
    if (toolChoice === 'none') return undefined; // Anthropic: omit tool_choice to disable

    // Thinking is incompatible with forced tool use ('required' / { name })
    if (thinkingEnabled) return { type: 'auto' };

    if (toolChoice === 'required') return { type: 'any' };
    if (typeof toolChoice === 'object' && 'name' in toolChoice) {
      return { type: 'tool', name: sanitizeToolName(toolChoice.name) };
    }
    return undefined;
  }

  private mapAnthropicStopReason(
    reason: string
  ): 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'error' {
    switch (reason) {
      case 'end_turn':
        return 'stop';
      case 'max_tokens':
        return 'length';
      case 'tool_use':
        return 'tool_calls';
      default:
        return 'stop';
    }
  }
}
