/**
 * Agent runtime - orchestrates AI interactions
 */

import type { Result } from '../types/result.js';
import { ok, err } from '../types/result.js';
import type { TimeoutError } from '../types/errors.js';
import { InternalError, ValidationError } from '../types/errors.js';
import type {
  AgentConfig,
  AgentState,
  CompletionRequest,
  CompletionResponse,
  ContentPart,
  Message,
  Conversation,
  StreamChunk,
  ToolDefinition,
  ToolCall,
  ModelConfig,
  TokenUsage,
} from './types.js';
import { type IProvider, createProvider } from './provider.js';
import { ToolRegistry, registerCoreTools } from './tools.js';
import type { ConversationMemory } from './memory.js';
import { createMemory } from './memory.js';
import { getDefaultModelForProvider } from './providers/configs/index.js';
import { addTokenUsage } from './providers/shared.js';
import { getErrorMessage } from '../services/error-utils.js';

/**
 * Default agent configuration
 */
const DEFAULT_CONFIG: Partial<AgentConfig> = {
  maxTurns: 50,
  maxToolCalls: 200, // Allow many tool calls for complex multi-step tasks
};

/** Share of the memory budget above which old tool results are shortened. */
const PRUNE_THRESHOLD = 0.6;
/** Below this share, history is too small to be what fills the context. */
const MIN_HISTORY_SHARE = 0.25;
/**
 * Growth since the last compaction, as a share of the budget, before the next
 * one. Without it, recent messages that alone exceed the threshold would be
 * summarized again on every turn.
 */
const RECOMPACT_GROWTH = 0.2;

/**
 * Agent class - the main AI interaction orchestrator
 */
export class Agent {
  readonly name: string;
  private readonly config: AgentConfig;
  private readonly provider: IProvider;
  private readonly tools: ToolRegistry;
  private readonly memory: ConversationMemory;
  private state: AgentState;
  /**
   * Per-request AbortController of the run that currently owns the agent.
   * Created in chat(), aborted and released by cancel(). The signal is
   * checked between turns and passed to tool calls so a running tool can
   * short-circuit and no new tool starts after a cancel. Reset to null when
   * the owning run ends.
   */
  private abortController: AbortController | null = null;
  /** Usage summed over every model call of the current or last chat() run. */
  private runUsage: TokenUsage | undefined;
  /** Provider-reported size of the last request, and the history it covered. */
  private lastPrompt?: { conversationId: string; tokens: number; messageCount: number };
  /** Size of the conversation right after its last compaction */
  private compactedTo?: { conversationId: string; tokens: number };
  /** Additional tool names exposed to the LLM (for direct tool calls from picker) */
  private additionalToolNames: string[] = [];
  /** Per-request override for max tool calls (0 = unlimited, undefined = use config) */
  private maxToolCallsOverride?: number;
  /** When true, expose all tools directly to the LLM instead of through meta-tool indirection */
  private directToolMode = false;
  /**
   * Optional preflight compactor. When set, the agent summarizes older
   * messages BEFORE the first LLM call of a turn once the conversation
   * exceeds `preflightThreshold` of the memory token budget — replacing the
   * lossy front-truncation that the memory window otherwise applies. Returns
   * the summary text, or null to skip. Headless paths (autonomous agents,
   * channels) inject this so long runs retain a summary instead of dropping
   * history. When unset, behavior is unchanged.
   */
  private preflightCompactor?: (olderMessages: readonly Message[]) => Promise<string | null>;
  /** Fraction of the memory token budget that triggers preflight compaction. */
  private preflightThreshold = 0.75;
  /** Messages kept intact at the tail during preflight compaction. */
  private preflightKeepRecent = 6;

  constructor(
    config: AgentConfig,
    options?: {
      tools?: ToolRegistry;
      memory?: ConversationMemory;
      provider?: IProvider;
    }
  ) {
    this.name = config.name;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.provider = options?.provider ?? createProvider(config.provider);
    this.tools = options?.tools ?? new ToolRegistry();
    this.memory = options?.memory ?? createMemory(config.memory);

    // Register core tools if no custom registry provided
    if (!options?.tools) {
      registerCoreTools(this.tools);
    }

    // Initialize state with a new conversation
    const conversation = this.memory.create(config.systemPrompt);
    this.state = {
      conversation,
      toolCallCount: 0,
      turnCount: 0,
      isProcessing: false,
    };
  }

  /**
   * Check if the agent is ready to process requests
   */
  isReady(): boolean {
    return this.provider.isReady();
  }

  /**
   * Get current state
   */
  getState(): Readonly<AgentState> {
    return { ...this.state };
  }

  /**
   * Usage of the current or last chat() run, summed over all its model calls.
   * Lets callers bill a run that failed or was cancelled part-way.
   */
  getRunUsage(): TokenUsage | undefined {
    return this.runUsage;
  }

  /**
   * Get current conversation
   */
  getConversation(): Conversation {
    // Memory replaces the object on every change; the one in state goes stale.
    return this.memory.get(this.state.conversation.id) ?? this.state.conversation;
  }

  /**
   * Get available tool definitions
   */
  getTools(): readonly ToolDefinition[] {
    // Direct tool mode: expose ALL tools except use_tool/batch_use_tool (redundant)
    if (this.directToolMode) {
      return this.tools
        .getDefinitions()
        .filter((t) => t.name !== 'use_tool' && t.name !== 'batch_use_tool');
    }

    if (this.config.tools?.length) {
      const names = this.config.tools.map((t) => String(t));
      // Merge additional tool names (from direct tool registration)
      if (this.additionalToolNames.length > 0) {
        const nameSet = new Set(names);
        for (const name of this.additionalToolNames) {
          if (!nameSet.has(name)) {
            names.push(name);
          }
        }
      }
      return this.tools.getDefinitionsByNames(names);
    }
    return this.tools.getDefinitions();
  }

  /**
   * Get ALL registered tool definitions (ignoring the filter).
   * Used to build a tool catalog for the first message.
   */
  getAllToolDefinitions(): readonly ToolDefinition[] {
    return this.tools.getDefinitions();
  }

  /**
   * Temporarily expose additional tools to the LLM by name.
   * Used when user selects tools from the picker for direct calling.
   * Call clearAdditionalTools() after the chat call to reset.
   */
  setAdditionalTools(toolNames: string[]): void {
    this.additionalToolNames = [...toolNames];
  }

  /**
   * Clear any temporarily added tools.
   */
  clearAdditionalTools(): void {
    this.additionalToolNames = [];
  }

  /**
   * Enable/disable direct tool mode.
   * When enabled, all registered tools are exposed directly to the LLM
   * (excluding `use_tool` and `batch_use_tool` which become redundant).
   * Used for channel flows (Telegram) where simpler/local models
   * can't handle meta-tool indirection.
   */
  setDirectToolMode(enabled: boolean): void {
    this.directToolMode = enabled;
  }

  /**
   * Check if direct tool mode is enabled.
   */
  isDirectToolMode(): boolean {
    return this.directToolMode;
  }

  /**
   * Send a message and get a response
   */
  async chat(
    message: string | readonly ContentPart[],
    options?: {
      stream?: boolean;
      onChunk?: (chunk: StreamChunk) => void;
      /** Callback to approve/reject tool calls before execution */
      onBeforeToolCall?: (toolCall: ToolCall) => Promise<{ approved: boolean; reason?: string }>;
      /** Callback when a tool execution starts */
      onToolStart?: (toolCall: ToolCall) => void;
      /** Callback when a tool execution completes */
      onToolEnd?: (
        toolCall: ToolCall,
        result: { content: string; isError: boolean; durationMs: number }
      ) => void;
      /** Callback for progress updates */
      onProgress?: (message: string, data?: Record<string, unknown>) => void;
      /** Extended thinking configuration (Anthropic) */
      thinking?: CompletionRequest['thinking'];
    }
  ): Promise<Result<CompletionResponse, InternalError | ValidationError | TimeoutError>> {
    if (this.state.isProcessing) {
      return err(new ValidationError('Agent is already processing a request'));
    }

    if (!this.isReady()) {
      return err(new ValidationError('Agent provider is not configured'));
    }

    // Per-request AbortController, doubling as this run's ownership token:
    // cancel() aborts and releases it so a new chat() can start while this
    // run unwinds, and only the owning run may clear shared state afterwards.
    const controller = new AbortController();
    this.abortController = controller;
    // maxToolCalls is a per-request budget; the agent is reused across requests.
    this.state = { ...this.state, isProcessing: true, lastError: undefined, toolCallCount: 0 };
    this.runUsage = undefined;

    try {
      // Auto-recover if the conversation was evicted from memory (e.g. server restart,
      // agent cache reuse). Without this, addUserMessage silently fails and the provider
      // receives an empty messages array, causing a 400 error.
      if (!this.memory.has(this.state.conversation.id)) {
        const recovered = this.memory.create(this.config.systemPrompt);
        this.state = { ...this.state, conversation: recovered };
      }

      // Add user message
      this.memory.addUserMessage(this.state.conversation.id, message);

      // Process with potential tool calls. The signal is plumbed into every
      // tool call and checked between turns, so cancel() stops the loop.
      return await this.runConversationLoop(controller.signal, {
        stream: options?.stream,
        onChunk: options?.onChunk,
        onBeforeToolCall: options?.onBeforeToolCall,
        onToolStart: options?.onToolStart,
        onToolEnd: options?.onToolEnd,
        onProgress: options?.onProgress,
        thinking: options?.thinking,
      });
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      if (this.abortController === controller) {
        this.state = { ...this.state, lastError: errorMessage };
      }
      return err(new InternalError(errorMessage));
    } finally {
      // A cancelled run must not clear the state of a run started after it.
      if (this.abortController === controller) {
        this.abortController = null;
        this.state = { ...this.state, isProcessing: false };
      }
    }
  }

  private async runConversationLoop(
    signal: AbortSignal,
    options?: {
      stream?: boolean;
      onChunk?: (chunk: StreamChunk) => void;
      onBeforeToolCall?: (toolCall: ToolCall) => Promise<{ approved: boolean; reason?: string }>;
      onToolStart?: (toolCall: ToolCall) => void;
      onToolEnd?: (
        toolCall: ToolCall,
        result: { content: string; isError: boolean; durationMs: number }
      ) => void;
      onProgress?: (message: string, data?: Record<string, unknown>) => void;
      thinking?: CompletionRequest['thinking'];
    }
  ): Promise<Result<CompletionResponse, InternalError | ValidationError | TimeoutError>> {
    let turnCount = 0;
    const maxTurns = this.config.maxTurns ?? 10;
    const maxToolCalls = this.maxToolCallsOverride ?? this.config.maxToolCalls ?? 200;
    const isUnlimited = maxToolCalls === 0;
    const cancelled = () => err(new InternalError('Agent request cancelled'));

    while (turnCount < maxTurns) {
      // cancel() only aborts the in-flight provider request and tool signal;
      // without this check the loop would keep calling the model until maxTurns.
      if (signal.aborted) return cancelled();
      turnCount++;
      this.state = { ...this.state, turnCount: this.state.turnCount + 1 };

      // Relieve context pressure before it reaches the memory window, which
      // drops history without a summary. Shortening old tool results is free
      // and safe at any point; summarizing runs only at the start of a fresh
      // turn, so it never lands inside a tool-call roundtrip.
      const convId = this.state.conversation.id;
      if (this.contextPressure() > PRUNE_THRESHOLD && this.memory.pruneOldToolResults(convId)) {
        this.lastPrompt = undefined;
      }
      if (turnCount === 1) {
        await this.maybePreflightCompact(options);
        if (signal.aborted) return cancelled();
      }

      // Get context messages
      const messages = this.memory.getFullContext(this.state.conversation.id);

      // Guard: providers require at least one message. If the context is empty
      // (conversation lost or no messages added), fail fast with a clear error
      // instead of sending an invalid request to the LLM API.
      if (messages.length === 0) {
        return err(
          new InternalError(
            'Empty conversation context — no messages to send to provider. ' +
              `Conversation ${this.state.conversation.id} may have been evicted from memory.`
          )
        );
      }

      // Build completion request
      const request = {
        messages,
        model: this.config.model,
        tools: this.getTools(),
        toolChoice: 'auto' as const,
        stream: options?.stream ?? false,
        thinking: options?.thinking,
        metadata: {
          conversationId: this.state.bridgeConversationId ?? this.state.conversation.id,
        },
      };

      // Notify that we're about to call the model
      const modelLabel =
        this.config.model.model === 'default'
          ? this.config.name || 'AI model'
          : this.config.model.model || 'AI model';
      options?.onProgress?.(`Calling ${modelLabel}...`, {
        model: this.config.model.model,
        turn: turnCount,
        messageCount: messages.length,
      });

      // Get completion
      let response: CompletionResponse;

      if (options?.stream && options.onChunk) {
        // Stream response
        const streamResult = await this.streamCompletion(request, options.onChunk);
        if (!streamResult.ok) {
          return streamResult;
        }
        response = streamResult.value;
      } else {
        // Non-streaming response
        const result = await this.provider.complete(request);
        if (!result.ok) {
          return result;
        }
        response = result.value;
      }

      // A cancelled run must not add to the total of a run started after it.
      if (response.usage && !signal.aborted)
        this.runUsage = addTokenUsage(this.runUsage, response.usage);

      // Cancelled while the model was answering: drop the response before it
      // is stored, so no unanswered tool calls land in the conversation.
      if (signal.aborted) return cancelled();

      // Store bridge conversation ID for session resume across bridge restarts
      if (response.responseMetadata?.bridgeConversationId) {
        this.state = {
          ...this.state,
          bridgeConversationId: response.responseMetadata.bridgeConversationId,
        };
      }

      // Add assistant message (include thinking blocks in metadata for tool use roundtrips)
      this.memory.addAssistantMessage(
        this.state.conversation.id,
        response.content,
        response.toolCalls,
        response.thinkingBlocks ? { thinkingBlocks: response.thinkingBlocks } : undefined
      );

      if (response.usage) {
        this.lastPrompt = {
          conversationId: convId,
          // Only the conversation: the budget already excludes the fixed parts.
          tokens: Math.max(
            0,
            response.usage.promptTokens +
              response.usage.completionTokens -
              this.fixedPromptTokens(request.tools)
          ),
          messageCount: this.memory.get(convId)?.messages.length ?? 0,
        };
      }

      // Check for tool calls - execute if present regardless of finishReason
      // (Some providers like Google may return 'stop' even with tool calls)
      if (response.toolCalls && response.toolCalls.length > 0) {
        // Check tool call limit (0 = unlimited)
        if (!isUnlimited && this.state.toolCallCount + response.toolCalls.length > maxToolCalls) {
          // Answer every stored tool call: providers reject a history whose
          // assistant tool calls have no matching results, which would break
          // every later message in this conversation.
          const message = `Tool call limit exceeded (max ${maxToolCalls})`;
          this.memory.addToolResults(
            this.state.conversation.id,
            response.toolCalls.map((tc) => ({
              toolCallId: tc.id,
              content: `Tool call not executed: ${message}`,
              isError: true,
            }))
          );
          return err(new ValidationError(message));
        }

        // Filter tool calls through approval callback if provided
        const approvedToolCalls: ToolCall[] = [];
        const rejectedResults: { toolCallId: string; content: string; isError: boolean }[] = [];

        for (const toolCall of response.toolCalls) {
          if (options?.onBeforeToolCall) {
            try {
              const approval = await options.onBeforeToolCall(toolCall);
              if (!approval.approved) {
                rejectedResults.push({
                  toolCallId: toolCall.id,
                  content: `Tool call rejected: ${approval.reason ?? 'Not approved by autonomy settings'}`,
                  isError: true,
                });
                continue;
              }
            } catch (approvalErr) {
              // Treat callback errors as rejections to avoid leaving conversation in invalid state
              rejectedResults.push({
                toolCallId: toolCall.id,
                content: `Tool call rejected: approval callback error: ${String(approvalErr)}`,
                isError: true,
              });
              continue;
            }
          }
          approvedToolCalls.push(toolCall);
        }

        // Notify progress if we're about to execute tools
        if (approvedToolCalls.length > 0) {
          options?.onProgress?.(`Executing ${approvedToolCalls.length} tool(s)`, {
            tools: approvedToolCalls.map((tc) => tc.name),
          });
        }

        // Execute approved tool calls with callbacks
        const executionResults: { toolCallId: string; content: string; isError: boolean }[] = [];
        if (approvedToolCalls.length > 0) {
          // Execute in parallel but with callbacks
          const execPromises = approvedToolCalls.map(async (toolCall) => {
            const startTime = Date.now();
            options?.onToolStart?.(toolCall);

            const result = await this.tools.executeToolCall(
              toolCall,
              this.state.conversation.id,
              undefined,
              {
                requestApproval: this.config.requestApproval,
                executionPermissions: this.config.executionPermissions,
                // Propagate the per-turn abort signal so cancel() can stop
                // tools that are about to start. The signal is plumbed
                // through ToolRegistry.execute() into the executor's
                // ToolContext.signal — tools that take a long time
                // should honour it (e.g. forward to fetch/db aborts).
                signal,
              }
            );

            const durationMs = Date.now() - startTime;
            options?.onToolEnd?.(toolCall, {
              content: result.content,
              isError: result.isError ?? false,
              durationMs,
            });

            // Normalize isError to boolean for the local array
            return {
              toolCallId: result.toolCallId,
              content: result.content,
              isError: result.isError ?? false,
            };
          });

          const settled = await Promise.allSettled(execPromises);
          for (let i = 0; i < settled.length; i++) {
            const outcome = settled[i]!;
            if (outcome.status === 'fulfilled') {
              executionResults.push(outcome.value);
            } else {
              // Rejected tool call — report the error back to the model, but keep
              // the ORIGINATING tool_call id. Promise.allSettled preserves input
              // order, so settled[i] corresponds to approvedToolCalls[i]. Using a
              // placeholder id here would orphan the assistant's tool_use block:
              // providers that require a matching tool_result for every tool_use
              // (e.g. Anthropic) reject the NEXT request, breaking the whole
              // conversation rather than degrading this single call.
              executionResults.push({
                toolCallId: approvedToolCalls[i]!.id,
                content: `Tool execution failed: ${getErrorMessage(outcome.reason)}`,
                isError: true,
              });
            }
          }
        }

        // Combine results
        const results = [...rejectedResults, ...executionResults];

        // Add tool results to conversation
        this.memory.addToolResults(this.state.conversation.id, results);

        if (signal.aborted) return cancelled();

        this.state = {
          ...this.state,
          toolCallCount: this.state.toolCallCount + response.toolCalls.length,
        };

        // Continue loop to get next response
        continue;
      }

      // No tool calls, return final response
      return ok(this.runUsage ? { ...response, usage: this.runUsage } : response);
    }

    return err(new ValidationError(`Maximum turns exceeded (${maxTurns})`));
  }

  /**
   * Stream completion and collect final response
   */
  private async streamCompletion(
    request: {
      messages: readonly Message[];
      model: ModelConfig;
      tools: readonly ToolDefinition[];
      toolChoice: 'auto';
      stream: boolean;
      thinking?: CompletionRequest['thinking'];
    },
    onChunk: (chunk: StreamChunk) => void
  ): Promise<Result<CompletionResponse, InternalError | TimeoutError>> {
    let content = '';
    let thinkingContent = '';
    const toolCallsArr: ToolCall[] = [];
    let finishReason: CompletionResponse['finishReason'] = 'stop';
    let usage: CompletionResponse['usage'];
    let responseId = '';
    let thinkingBlocks: Record<string, unknown>[] | undefined;
    let responseMetadata: CompletionResponse['responseMetadata'];

    const generator = this.provider.stream(request);

    for await (const result of generator) {
      if (!result.ok) {
        return result;
      }

      const chunk = result.value;
      onChunk(chunk);

      if (chunk.id) responseId = chunk.id;
      if (chunk.finishReason) finishReason = chunk.finishReason;
      if (chunk.usage) usage = chunk.usage;

      // Separate thinking content from regular content
      if (chunk.content) {
        if (chunk.metadata?.type === 'thinking') {
          thinkingContent += chunk.content;
        } else {
          content += chunk.content;
        }
      }

      // Capture thinking blocks from done chunk metadata (for tool use roundtrips)
      if (chunk.done && chunk.metadata?.thinkingBlocks) {
        thinkingBlocks = chunk.metadata.thinkingBlocks as Record<string, unknown>[];
      }

      // Capture bridge response metadata (for session resume)
      if (chunk.done && chunk.responseMetadata) {
        responseMetadata = chunk.responseMetadata;
      }

      // Accumulate tool calls (use index for parallel tool call support)
      if (chunk.toolCalls) {
        for (const tc of chunk.toolCalls) {
          const idx = (tc as { index?: number }).index;
          if (tc.id) {
            // New tool call — place at the correct index slot if provided
            const targetIdx = idx ?? toolCallsArr.length;
            while (toolCallsArr.length <= targetIdx) {
              toolCallsArr.push({ id: '', name: '', arguments: '' });
            }
            toolCallsArr[targetIdx] = {
              id: tc.id,
              name: tc.name ?? '',
              arguments: tc.arguments ?? '',
              metadata: tc.metadata,
            };
          } else {
            // Argument continuation — route to correct slot via index
            const targetIdx = idx ?? (toolCallsArr.length > 0 ? toolCallsArr.length - 1 : 0);
            if (targetIdx >= 0 && targetIdx < toolCallsArr.length) {
              const target = toolCallsArr[targetIdx];
              if (target && tc.arguments) {
                (target as { arguments: string }).arguments += tc.arguments;
              }
              if (tc.metadata && target) {
                (target as { metadata?: Record<string, unknown> }).metadata = {
                  ...target.metadata,
                  ...tc.metadata,
                };
              }
            }
          }
        }
      }
    }

    return ok({
      id: responseId,
      content,
      toolCalls: toolCallsArr.length > 0 ? toolCallsArr : undefined,
      finishReason,
      usage,
      model: request.model.model,
      createdAt: new Date(),
      thinkingContent: thinkingContent || undefined,
      thinkingBlocks,
      responseMetadata,
    });
  }

  /**
   * Reset conversation
   */
  reset(): Conversation {
    const conversation = this.memory.create(this.config.systemPrompt);
    this.state = {
      conversation,
      toolCallCount: 0,
      turnCount: 0,
      isProcessing: false,
    };
    return conversation;
  }

  /**
   * Load a conversation.
   *
   * CRITICAL: Must reset `bridgeConversationId` to undefined. The gateway caches
   * Agent instances at (provider, model) level, so the same Agent handles MANY
   * distinct conversations via `loadConversation()`. Without this reset, the
   * bridgeConversationId captured from a prior conversation leaks into the new
   * one, making agent.ts:282 send the WRONG `X-Conversation-Id` header to the
   * bridge, which then resumes the WRONG CLI session → catastrophic context mix.
   * See: cross-conversation leak reproduced in f2303c32 inheriting from 65d4ce66.
   */
  loadConversation(conversationId: string): boolean {
    const conversation = this.memory.get(conversationId);
    if (!conversation) return false;

    this.state = {
      ...this.state,
      conversation,
      bridgeConversationId: undefined,
    };
    return true;
  }

  /**
   * Fork current conversation.
   * Resets `bridgeConversationId` because a forked conversation has a new
   * identity and must map to a new bridge session. See loadConversation() docs.
   */
  fork(): Conversation | undefined {
    const forked = this.memory.fork(this.state.conversation.id);
    if (forked) {
      this.state = { ...this.state, conversation: forked, bridgeConversationId: undefined };
    }
    return forked;
  }

  /**
   * Update system prompt
   */
  updateSystemPrompt(prompt: string): void {
    this.memory.updateSystemPrompt(this.state.conversation.id, prompt);
    const conversation = this.memory.get(this.state.conversation.id);
    if (conversation) {
      this.state = { ...this.state, conversation };
    }
  }

  /**
   * Get the tool registry
   */
  getToolRegistry(): ToolRegistry {
    return this.tools;
  }

  /**
   * Get the memory manager
   */
  getMemory(): ConversationMemory {
    return this.memory;
  }

  /**
   * Set the workspace directory for file operations
   * This overrides the default WORKSPACE_DIR environment variable
   */
  setWorkspaceDir(dir: string | undefined): void {
    this.tools.setWorkspaceDir(dir);
  }

  /**
   * Set per-category execution permissions (persistent from DB).
   * undefined = backward compat (non-chat contexts use default behavior).
   */
  setExecutionPermissions(
    permissions: import('./types.js').ExecutionPermissions | undefined
  ): void {
    (
      this.config as { executionPermissions?: import('./types.js').ExecutionPermissions }
    ).executionPermissions = permissions;
  }

  /**
   * Set the approval callback at runtime (used by chat route for SSE-based approval).
   */
  setRequestApproval(
    fn:
      | ((
          category: string,
          actionType: string,
          description: string,
          params: Record<string, unknown>
        ) => Promise<boolean>)
      | undefined
  ): void {
    (this.config as { requestApproval?: typeof fn }).requestApproval = fn;
  }

  /**
   * Override max tool calls at runtime (per-request).
   * 0 = unlimited, undefined = use config default.
   */
  setMaxToolCalls(n: number | undefined): void {
    this.maxToolCallsOverride = n;
  }

  /**
   * Install (or clear) a preflight compactor. When set, the agent summarizes
   * older messages before the first LLM call of a turn once the conversation
   * exceeds `threshold` of the memory token budget. Pass `undefined` to clear.
   */
  setPreflightCompactor(
    fn: ((olderMessages: readonly Message[]) => Promise<string | null>) | undefined,
    opts?: { threshold?: number; keepRecent?: number }
  ): void {
    this.preflightCompactor = fn;
    if (opts?.threshold !== undefined && opts.threshold > 0 && opts.threshold < 1) {
      this.preflightThreshold = opts.threshold;
    }
    if (opts?.keepRecent !== undefined && opts.keepRecent > 0) {
      this.preflightKeepRecent = Math.floor(opts.keepRecent);
    }
  }

  /** Count tokens spent on this run outside the agent loop, such as a summary. */
  addRunUsage(usage: TokenUsage): void {
    this.runUsage = addTokenUsage(this.runUsage, usage);
  }

  /** Estimated size of the system prompt and tool schemas. */
  private fixedPromptTokens(tools: readonly ToolDefinition[] | undefined): number {
    const systemPrompt = this.getConversation().systemPrompt ?? '';
    const schemas = tools?.length ? JSON.stringify(tools) : '';
    return Math.ceil((systemPrompt.length + schemas.length) / 4);
  }

  /**
   * How full the memory token budget is (1 = full, 0 = unlimited budget).
   *
   * Uses the provider's own count of the last request where there is one: the
   * chars/4 estimate runs far low for non-English text. A small history never
   * counts as pressure, since shrinking it would not help.
   */
  private contextPressure(): number {
    const maxTokens = this.memory.getMaxTokens();
    if (maxTokens <= 0) return 0;
    const convId = this.state.conversation.id;
    const estimated = this.memory.estimateContextTokens(convId);
    const last = this.lastPrompt;
    if (last?.conversationId !== convId || estimated < MIN_HISTORY_SHARE * maxTokens) {
      return estimated / maxTokens;
    }
    const measured = last.tokens + this.memory.estimateContextTokens(convId, last.messageCount);
    return Math.max(estimated, measured) / maxTokens;
  }

  /**
   * Run preflight compaction if a compactor is installed and the conversation
   * exceeds the threshold. Fails open: any error leaves the conversation
   * untouched (the memory window still truncates to fit, so the turn proceeds).
   */
  private async maybePreflightCompact(options?: {
    onProgress?: (message: string, data?: Record<string, unknown>) => void;
  }): Promise<void> {
    const compactor = this.preflightCompactor;
    if (!compactor) return;

    const pressure = this.contextPressure();
    if (pressure <= this.preflightThreshold) return;

    const compacted = this.compactedTo;
    if (compacted?.conversationId === this.state.conversation.id) {
      const growth = this.memory.estimateContextTokens(compacted.conversationId) - compacted.tokens;
      if (growth < RECOMPACT_GROWTH * this.memory.getMaxTokens()) return;
    }

    const convId = this.state.conversation.id;
    const maxTokens = this.memory.getMaxTokens();
    try {
      const keep = this.preflightKeepRecent;
      const older = this.memory
        .get(convId)
        ?.messages.slice(0, this.memory.getCompactionCut(convId, keep));
      if (!older?.length) return;

      options?.onProgress?.('Compacting earlier context...', {
        usedTokens: Math.round(pressure * maxTokens),
        maxTokens,
      });

      const summary = await compactor(older);
      if (summary && summary.trim()) {
        this.memory.compactOlderIntoSummary(convId, keep, summary.trim());
        this.lastPrompt = undefined;
        this.compactedTo = {
          conversationId: convId,
          tokens: this.memory.estimateContextTokens(convId),
        };
      }
    } catch {
      // Fail open — proceed with the existing (window-truncated) context.
    }
  }

  /**
   * Forward provider telemetry to the underlying provider hook.
   */
  recordProviderMetric(input: Parameters<IProvider['recordMetric']>[0]): Promise<void> {
    return this.provider.recordMetric(input);
  }

  /**
   * Cancel any ongoing request
   */
  cancel(): void {
    if ('cancel' in this.provider && typeof this.provider.cancel === 'function') {
      this.provider.cancel();
    }
    // Abort the per-turn controller so any in-flight or about-to-start
    // tool call sees its signal trigger. The signal is plumbed into
    // executeToolCall() and forwarded to the executor's ToolContext;
    // tools that take a long time should check it and unwind.
    this.abortController?.abort();
    // Release ownership: the cancelled run unwinds without touching state
    // that a subsequent chat() now owns.
    this.abortController = null;
    this.state = { ...this.state, isProcessing: false };
  }
}

/**
 * Create an agent instance
 */
export function createAgent(
  config: AgentConfig,
  options?: {
    tools?: ToolRegistry;
    memory?: ConversationMemory;
    provider?: IProvider;
  }
): Agent {
  return new Agent(config, options);
}

/**
 * Create a simple agent with minimal configuration
 */
export function createSimpleAgent(
  provider: 'openai' | 'anthropic',
  apiKey: string,
  options?: {
    name?: string;
    systemPrompt?: string;
    model?: string;
  }
): Agent {
  const config: AgentConfig = {
    name: options?.name ?? 'Assistant',
    systemPrompt: options?.systemPrompt ?? 'You are a helpful AI assistant.',
    provider: {
      provider,
      apiKey,
    },
    model: {
      model: options?.model ?? getDefaultModelForProvider(provider)?.id ?? 'default',
      maxTokens: 4096,
      temperature: 0.7,
    },
    // No compactor here, so the size of the history needs its own limit.
    memory: { maxMessages: 100, maxTokens: 60_000 },
  };

  return createAgent(config);
}
