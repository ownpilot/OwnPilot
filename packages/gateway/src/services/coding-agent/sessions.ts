/**
 * Coding Agent Session Manager
 *
 * Manages up to 3 concurrent sessions per user. Each session runs an
 * external coding CLI (Claude Code, Codex, Gemini CLI).
 *
 * Two spawn strategies:
 *   - Auto mode: child_process.spawn (no node-pty required)
 *   - Interactive mode: node-pty PTY (requires node-pty, provides full terminal)
 *
 * Output is streamed in real-time to subscribed WebSocket clients via
 * the gateway's SessionManager.
 */

import { randomUUID } from 'node:crypto';
import type {
  CodingAgentSession,
  CodingAgentSessionState,
  CreateCodingSessionInput,
} from '@ownpilot/core/services/coding-agent';
import { isBuiltinProvider } from '@ownpilot/core/services/coding-agent';
import type { PtyHandle } from './pty.js';
import { spawnStreamingPty, spawnStreamingProcess, type PtyOptions } from './pty.js';
import { sessionManager as wsSessionManager } from '../../ws/session.js';
import { codingAgentResultsRepo } from '../../db/repositories/coding-agent/results.js';
import { getLog } from '../log.js';

const log = getLog('CodingAgentSessions');

// =============================================================================
// CONSTANTS
// =============================================================================

const MAX_SESSIONS_PER_USER = 3;
const SESSION_TIMEOUT_MS = 1_800_000; // 30 min default
const CLEANUP_INTERVAL_MS = 60_000; // 1 min
const OUTPUT_BUFFER_MAX = 102_400; // 100 KB ring buffer for reconnection

// =============================================================================
// TYPES
// =============================================================================

type Selection = ReturnType<import('../../acp/acp-client.js').AcpClient['getSelection']>;
export interface AcpSettings {
  model?: Selection;
  effort?: Selection;
  mode?: string;
}
interface ManagedSession {
  settings?: AcpSettings;
  configuring?: boolean;
  lastActivity?: number;
  acpTimeout?: number;
  saveFollowUps?: boolean;
  pendingSave?: Promise<void>;
  abortAcp?: (error: Error) => void;
  /** Called once, when the agent process is closed */
  onAcpClosed?: () => void;
  cancelTimer?: ReturnType<typeof setTimeout>;
  /** Text turns retained for rejoining this session, independent of the plain result buffer. */
  messages?: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>;
  messageLength?: number;
  approval?: {
    request: import('../../acp/types.js').AcpPermissionRequestEvent & { requestId: string };
    finish: (optionId?: string) => void;
  };
  session: CodingAgentSession;
  pty: PtyHandle | null;
  /** ACP client instance (if using ACP mode) */
  acpClient: import('../../acp/acp-client.js').AcpClient | null;
  /** Ring buffer of recent output (last ~100KB) for reconnection replay */
  outputBuffer: string;
  /** WS session IDs subscribed to this coding agent session's output */
  subscribers: Set<string>;
  /** Callbacks fired when the session completes (exit or error) */
  completionCallbacks: Array<(session: CodingAgentSession) => void>;
  /** Structured tool calls from ACP (empty for non-ACP sessions) */
  acpToolCalls: import('../../acp/types.js').AcpToolCall[];
  /** Current plan from ACP (null for non-ACP sessions) */
  acpPlan: import('../../acp/types.js').AcpPlan | null;
}

// =============================================================================
// SESSION MANAGER
// =============================================================================

export class CodingAgentSessionManager {
  private sessions = new Map<string, ManagedSession>();
  private userSessions = new Map<string, Set<string>>();
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.cleanupTimer = setInterval(() => this.cleanup(), CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  // ===========================================================================
  // Public API
  // ===========================================================================

  async createSession(
    input: CreateCodingSessionInput,
    userId: string,
    env: Record<string, string>,
    binary: string,
    cliArgs: string[]
  ): Promise<CodingAgentSession> {
    // Enforce max sessions per user
    const userSet = this.userSessions.get(userId) ?? new Set<string>();
    const activeCount = this.countActiveSessions(userSet);
    if (activeCount >= MAX_SESSIONS_PER_USER) {
      throw new Error(
        `Maximum ${MAX_SESSIONS_PER_USER} concurrent sessions allowed. Terminate an existing session first.`
      );
    }

    const sessionId = randomUUID();
    const cwd = input.cwd ?? process.cwd();
    const mode = input.mode ?? 'auto';

    const session: CodingAgentSession = {
      id: sessionId,
      provider: input.provider,
      displayName: this.buildDisplayName(input.provider, input.prompt),
      state: 'starting',
      mode,
      cwd,
      prompt: input.prompt,
      model: input.model,
      startedAt: new Date().toISOString(),
      userId,
      source: input.source,
    };

    const managed: ManagedSession = {
      session,
      pty: null,
      acpClient: null,
      outputBuffer: '',
      subscribers: new Set(),
      completionCallbacks: [],
      acpToolCalls: [],
      acpPlan: null,
    };

    this.sessions.set(sessionId, managed);
    userSet.add(sessionId);
    this.userSessions.set(userId, userSet);

    // Spawn process
    try {
      const spawnOptions: PtyOptions = {
        cwd,
        env,
        timeout: input.timeout ?? SESSION_TIMEOUT_MS,
        cols: 120,
        rows: 40,
      };

      const streamCallbacks = {
        onData: (data: string) => {
          // Append to ring buffer
          managed.outputBuffer += data;
          if (managed.outputBuffer.length > OUTPUT_BUFFER_MAX) {
            managed.outputBuffer = managed.outputBuffer.slice(-OUTPUT_BUFFER_MAX);
          }
          // Send to all subscribed WS clients
          this.sendToSubscribers(managed, 'coding-agent:session:output', {
            sessionId,
            data,
          });
        },

        onExit: (exitCode: number, signal?: number) => {
          const newState: CodingAgentSessionState = exitCode === 0 ? 'completed' : 'failed';
          session.state = newState;
          session.exitCode = exitCode;
          session.completedAt = new Date().toISOString();

          this.sendToSubscribers(managed, 'coding-agent:session:exit', {
            sessionId,
            exitCode,
            signal,
          });
          this.sendToSubscribers(managed, 'coding-agent:session:state', {
            sessionId,
            state: newState,
          });

          managed.pty?.dispose();
          managed.pty = null;

          // Fire completion callbacks
          this.fireCompletionCallbacks(managed);

          // Persist result to DB (fire-and-forget)
          this.persistResult(managed, exitCode).catch((err) => {
            log.warn(`Failed to persist result for session ${sessionId}`, { error: String(err) });
          });

          log.info(`Coding agent session ${sessionId} exited`, {
            exitCode,
            provider: input.provider,
          });
        },

        onError: (error: string) => {
          session.state = 'failed';
          session.completedAt = new Date().toISOString();

          this.sendToSubscribers(managed, 'coding-agent:session:error', {
            sessionId,
            error,
          });

          // Dispose the PTY just like onExit does. onError is the timeout path:
          // after SIGTERM the streaming exit handler sees killed=true and skips
          // the onExit callback, so without this the PTY handle and its node-pty
          // onData/onExit listeners would leak on every coding-agent timeout.
          managed.pty?.dispose();
          managed.pty = null;

          // Fire completion callbacks on error too
          this.fireCompletionCallbacks(managed);

          // Persist failed result
          this.persistResult(managed, undefined, error).catch((err) => {
            log.warn(`Failed to persist error result for session ${sessionId}`, {
              error: String(err),
            });
          });

          log.error(`Coding agent session ${sessionId} error: ${error}`);
        },
      };

      let handle: PtyHandle;

      // Always prefer PTY for real terminal experience (colors, cursor, stdin).
      // Fall back to simple spawn only when node-pty is not available.
      try {
        handle = await spawnStreamingPty(binary, cliArgs, spawnOptions, streamCallbacks);
      } catch (ptyErr) {
        if (mode === 'interactive') {
          // Interactive mode requires PTY — no fallback
          throw ptyErr;
        }
        // Auto mode: graceful fallback to simple process spawn
        log.info(`PTY not available, falling back to process spawn for session ${sessionId}`);
        handle = spawnStreamingProcess(
          binary,
          cliArgs,
          { ...spawnOptions, closeInput: isBuiltinProvider(input.provider) },
          streamCallbacks
        );
      }

      managed.pty = handle;
      session.state = 'running';

      // Broadcast session creation to all WS clients (for MiniTerminal on other pages)
      wsSessionManager.broadcast(
        'coding-agent:session:created' as never,
        {
          session: {
            id: session.id,
            provider: session.provider,
            displayName: session.displayName,
            state: session.state,
            mode: session.mode,
            cwd: session.cwd,
            prompt: session.prompt,
            startedAt: session.startedAt,
            userId: session.userId,
          },
        } as never
      );

      log.info(`Coding agent session ${sessionId} started`, {
        provider: input.provider,
        mode,
        pid: handle.pid,
        cwd,
        usesPty: mode === 'interactive',
      });

      return session;
    } catch (err) {
      // Cleanup on spawn failure
      this.sessions.delete(sessionId);
      userSet.delete(sessionId);
      throw err;
    }
  }

  /**
   * Create an ACP-mode session: spawns the agent with ACP protocol
   * for structured tool call, plan, and permission tracking.
   */
  async createAcpSession(
    input: CreateCodingSessionInput,
    userId: string,
    env: Record<string, string>,
    binary: string,
    acpArgs: string[],
    mcpServers?: import('../../acp/types.js').AcpMcpServerConfig[],
    onClosed?: () => void
  ): Promise<CodingAgentSession> {
    // Enforce max sessions per user
    const userSet = this.userSessions.get(userId) ?? new Set<string>();
    const activeCount = this.countActiveSessions(userSet);
    if (activeCount >= MAX_SESSIONS_PER_USER) {
      throw new Error(
        `Maximum ${MAX_SESSIONS_PER_USER} concurrent sessions allowed. Terminate an existing session first.`
      );
    }

    const sessionId = randomUUID();
    const cwd = input.cwd ?? process.cwd();

    const session: CodingAgentSession = {
      id: sessionId,
      provider: input.provider,
      displayName: this.buildDisplayName(input.provider, input.prompt),
      state: 'starting',
      mode: 'auto',
      acpEnabled: true,
      acpClosed: false,
      cwd,
      prompt: input.prompt,
      model: input.model,
      startedAt: new Date().toISOString(),
      userId,
      source: input.source,
    };

    const managed: ManagedSession = {
      session,
      pty: null,
      acpClient: null,
      outputBuffer: '',
      subscribers: new Set(),
      completionCallbacks: [],
      acpToolCalls: [],
      acpPlan: null,
    };

    this.sessions.set(sessionId, managed);
    userSet.add(sessionId);
    this.userSessions.set(userId, userSet);

    try {
      managed.onAcpClosed = onClosed;
      managed.saveFollowUps = input.saveFollowUps === true;
      managed.acpTimeout =
        input.timeout && input.timeout > 0
          ? Math.min(input.timeout, 2_147_483_647)
          : SESSION_TIMEOUT_MS;
      const { AcpClient } = await import('../../acp/acp-client.js');

      const acpClient = new AcpClient({
        binary,
        args: acpArgs,
        cwd,
        env,
        ownerSessionId: sessionId,
        mcpServers,
        onPermissionRequest:
          input.source === 'ai-tool'
            ? undefined
            : (request) => {
                if (
                  managed.approval ||
                  managed.cancelTimer ||
                  session.acpClosed ||
                  session.state === 'terminated' ||
                  session.state === 'failed'
                )
                  return Promise.resolve({ outcome: 'cancelled' });
                return new Promise<import('../../acp/types.js').AcpPermissionResponse>(
                  (resolve) => {
                    const requestId = randomUUID();
                    const finish = (optionId?: string) => {
                      clearTimeout(timer);
                      managed.approval = undefined;
                      this.sendToSubscribers(managed, 'coding-agent:acp:permission-resolved', {
                        sessionId,
                        requestId,
                      });
                      resolve(
                        optionId === undefined
                          ? { outcome: 'cancelled' }
                          : { outcome: 'selected', optionId }
                      );
                    };
                    const timer = setTimeout(() => finish(), 120000);
                    timer.unref();
                    managed.approval = { request: { ...request, requestId }, finish };
                    this.sendToSubscribers(managed, 'coding-agent:acp:permission-request', {
                      ...request,
                      requestId,
                    });
                  }
                );
              },
        onUpdate: (eventType: string, payload: Record<string, unknown>) => {
          if (session.acpClosed) return;
          if (
            eventType === 'coding-agent:acp:config-update' ||
            eventType === 'coding-agent:acp:mode-change'
          ) {
            this.syncAcpSettings(managed);
          }
          if (this.isTerminalState(session.state)) return;
          // Permission requests are published only after assigning a one-use ID.
          if (eventType === 'coding-agent:acp:permission-request') return;
          if (eventType === 'coding-agent:acp:message') {
            // Some agents echo the submitted prompt. OwnPilot emits it once, before the turn.
            if (payload.role === 'user') return;
            const content = payload.content;
            if (
              content &&
              typeof content === 'object' &&
              'text' in content &&
              typeof content.text === 'string'
            )
              this.recordMessage(
                managed,
                'assistant',
                content.text,
                payload.startsMessage === true
              );
          }
          // Forward all ACP events to WS subscribers in real-time
          this.sendToSubscribers(managed, eventType, { sessionId, ...payload });

          // Update tracked ACP data from streaming events
          if (eventType === 'coding-agent:acp:tool-call') {
            const tc = (payload as { toolCall?: import('../../acp/types.js').AcpToolCall })
              .toolCall;
            if (tc) managed.acpToolCalls.push(tc);
          }
          if (eventType === 'coding-agent:acp:plan') {
            const plan = (payload as { plan?: import('../../acp/types.js').AcpPlan }).plan;
            if (plan) managed.acpPlan = plan;
          }
        },
        onStateChange: (state) => {
          log.debug(`ACP state change for session ${sessionId}: ${state}`);
          if (state === 'closed' || state === 'error' || state === 'ready')
            managed.approval?.finish();
          if ((state === 'closed' || state === 'error') && !session.acpClosed) {
            if (managed.abortAcp) {
              managed.abortAcp(new Error('ACP connection closed before the agent finished'));
            } else if (session.state === 'completed') {
              // An idle agent may exit on its own. Preserve the previous result.
              this.closeAcp(managed);
              this.publishAcpState(managed);
            }
          }
        },
        onError: (err) => managed.abortAcp?.(err),
      });

      managed.acpClient = acpClient;

      // Bound the handshake even when a registered process never speaks ACP.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          (async () => {
            await acpClient.connect();
            await acpClient.createSession({ cwd, mcpServers });
            // Some agents (including Claude) advertise a literal model ID of
            // "default". Otherwise keep treating it as the legacy sentinel.
            const explicitDefault =
              input.model === 'default' &&
              acpClient.getSelection('model')?.choices.some((choice) => choice.value === 'default');
            const model =
              input.provider !== 'gemini-cli' && (input.model !== 'default' || explicitDefault)
                ? input.model
                : undefined;
            if (model || input.acpEffort) await acpClient.configure(model, input.acpEffort);
            this.syncAcpSettings(managed);
          })(),
          new Promise<never>((_, reject) => {
            managed.abortAcp = reject;
            timer = setTimeout(() => reject(new Error('ACP initialization timed out')), 60000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        managed.abortAcp = undefined;
      }
      if (
        this.isTerminalState(session.state) ||
        acpClient.connectionState === 'closed' ||
        acpClient.connectionState === 'error'
      )
        throw new Error('ACP session closed during initialization');
      session.state = 'running';

      // Broadcast session creation
      wsSessionManager.broadcast(
        'coding-agent:session:created' as never,
        {
          session: {
            id: session.id,
            provider: session.provider,
            displayName: session.displayName,
            state: session.state,
            mode: session.mode,
            cwd: session.cwd,
            prompt: session.prompt,
            startedAt: session.startedAt,
            userId: session.userId,
            acpEnabled: true,
            model: session.model,
          },
        } as never
      );

      log.info(`ACP session ${sessionId} created`, {
        provider: input.provider,
        pid: acpClient.pid,
        cwd,
        agentInfo: acpClient.currentSession?.agentInfo,
      });

      // Start the prompt turn (fire-and-forget — results stream via events)
      this.runAcpPrompt(managed, input.prompt).catch((err) => {
        log.error(`ACP prompt failed for session ${sessionId}`, { error: String(err) });
      });

      return session;
    } catch (err) {
      session.state = 'failed';
      this.closeAcp(managed);
      this.sessions.delete(sessionId);
      userSet.delete(sessionId);
      throw err;
    }
  }

  private recordMessage(
    managed: ManagedSession,
    role: 'user' | 'assistant',
    content: string,
    startsMessage = false
  ) {
    const messages = (managed.messages ??= []);
    const last = messages.at(-1);
    const timestamp = new Date().toISOString();
    if (!startsMessage && role === 'assistant' && last?.role === role) last.content += content;
    else messages.push({ role, content, timestamp });
    let size = (managed.messageLength ?? 0) + content.length;
    while (messages.length > 1 && (size > OUTPUT_BUFFER_MAX || messages.length > 200)) {
      size -= messages.shift()!.content.length;
    }
    if (size > OUTPUT_BUFFER_MAX) {
      messages[0]!.content = messages[0]!.content.slice(-OUTPUT_BUFFER_MAX);
      size = OUTPUT_BUFFER_MAX;
    }
    managed.messageLength = size;
    if (role === 'user')
      this.sendToSubscribers(managed, 'coding-agent:acp:message', {
        sessionId: managed.session.id,
        role,
        content,
        timestamp,
      });
  }

  private syncAcpSettings(managed: ManagedSession) {
    const client = managed.acpClient;
    if (!client) return;
    const settings = {
      model: client.getSelection('model'),
      effort: client.getSelection('thought_level'),
      mode: client.currentSession?.currentMode,
    };
    managed.settings = settings;
    if (settings.model) managed.session.model = settings.model.currentValue;
    this.sendToSubscribers(managed, 'coding-agent:acp:settings', {
      sessionId: managed.session.id,
      settings,
    });
    return settings;
  }

  /** Only model and reasoning choices are editable, one at a time between turns. */
  async configureAcpSession(
    sessionId: string,
    userId: string,
    field: 'model' | 'effort',
    value: string
  ) {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId || !managed.acpClient) return undefined;
    if (managed.session.state !== 'completed' || managed.configuring)
      throw new Error('ACP session busy');
    const client = managed.acpClient;
    managed.configuring = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        client.configure(
          field === 'model' ? value : undefined,
          field === 'effort' ? value : undefined
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            // The agent might still apply the change. Never resume with uncertain settings.
            this.closeAcp(managed);
            this.publishAcpState(managed);
            reject(new Error('ACP settings timed out'));
          }, 30000);
        }),
      ]);
      if (managed.acpClient !== client) return undefined;
      managed.lastActivity = Date.now();
      return this.syncAcpSettings(managed);
    } finally {
      clearTimeout(timer);
      managed.configuring = false;
    }
  }

  /**
   * Send a prompt to an existing ACP session.
   * Returns the prompt result when the turn completes.
   */
  async promptAcpSession(
    sessionId: string,
    userId: string,
    prompt: string
  ): Promise<{ stopReason: string; output: string }> {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId) {
      throw new Error(`Session ${sessionId} not found`);
    }
    if (!managed.acpClient) {
      throw new Error(`Session ${sessionId} is not an ACP session`);
    }

    if (managed.session.state !== 'completed' || managed.configuring)
      throw new Error('ACP session is not ready for a follow-up');
    if (
      this.countActiveSessions(this.userSessions.get(userId) ?? new Set()) >= MAX_SESSIONS_PER_USER
    )
      throw new Error('Maximum concurrent sessions reached. Wait for another turn to finish.');
    return this.runAcpPrompt(managed, prompt, true);
  }

  /** Give a cooperative agent time to stop, then release the session even if it ignores cancel. */
  async cancelAcpSession(sessionId: string, userId: string): Promise<boolean> {
    const managed = this.sessions.get(sessionId);
    if (
      !managed ||
      managed.session.userId !== userId ||
      !managed.acpClient ||
      managed.session.state !== 'running'
    )
      return false;
    if (managed.cancelTimer) return true;
    managed.cancelTimer = setTimeout(
      () => managed.abortAcp?.(new Error('ACP cancellation timed out')),
      5000
    );
    managed.cancelTimer.unref();
    managed.approval?.finish();
    const abort = managed.abortAcp;
    void managed.acpClient.cancel().catch((error) => abort?.(error));
    return true;
  }

  /**
   * Get ACP-specific data for a session (tool calls, plan).
   */
  getAcpData(
    sessionId: string,
    userId: string
  ):
    | {
        toolCalls: import('../../acp/types.js').AcpToolCall[];
        plan: import('../../acp/types.js').AcpPlan | null;
        isAcp: boolean;
      }
    | undefined {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId) return undefined;
    return {
      toolCalls: managed.acpToolCalls,
      plan: managed.acpPlan,
      isAcp: managed.session.acpEnabled === true,
    };
  }

  private publishAcpState(managed: ManagedSession) {
    const { id: sessionId, state, completedAt, acpClosed, error } = managed.session;
    this.sendToSubscribers(managed, 'coding-agent:session:state', {
      sessionId,
      state,
      completedAt,
      acpClosed,
      error,
    });
  }

  private closeAcp(managed: ManagedSession) {
    const client = managed.acpClient;
    if (!client) return;
    managed.acpClient = null;
    managed.session.acpClosed = true;
    managed.approval?.finish();
    managed.abortAcp?.(new Error('ACP session terminated'));
    clearTimeout(managed.cancelTimer);
    managed.cancelTimer = undefined;
    managed.onAcpClosed?.();
    void client.close().catch((error) => log.debug('ACP cleanup failed', { error: String(error) }));
  }

  /** A single turn owns its deadline, result and terminal notification. An
   * observer timing out in waitForCompletion does not own the agent process. */
  private async runAcpPrompt(
    managed: ManagedSession,
    prompt: string,
    followUp = false
  ): Promise<{ stopReason: string; output: string }> {
    const client = managed.acpClient;
    if (!client) throw new Error('ACP session closed');
    const { session } = managed;
    const sessionId = session.id;
    const turnStartedAt = Date.now();
    session.state = 'running';
    session.completedAt = undefined;
    session.error = undefined;
    session.exitCode = undefined;
    managed.acpToolCalls = [];
    managed.acpPlan = null;
    this.recordMessage(managed, 'user', prompt);
    if (followUp) this.publishAcpState(managed);
    const timeout = managed.acpTimeout ?? SESSION_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const interrupt = new Promise<never>((_, reject) => {
      managed.abortAcp = reject;
      timer = setTimeout(() => reject(new Error(`ACP turn timed out after ${timeout}ms`)), timeout);
      timer.unref();
    });
    let output = '';
    let stopReason = 'cancelled';
    try {
      const result = await Promise.race([interrupt, client.prompt(prompt)]);
      if (this.isTerminalState(session.state)) return { stopReason, output };
      managed.acpToolCalls = result.toolCalls;
      managed.acpPlan = result.plan;
      output = result.output;
      stopReason = result.stopReason;
      if (stopReason === 'refusal') session.error = 'The coding agent declined this request.';
      if (stopReason === 'max_tokens')
        session.error = 'The coding agent reached its token limit before completing the task.';
      if (stopReason === 'max_turn_requests')
        session.error = 'The coding agent reached its request limit before completing the task.';
    } catch (error) {
      // Explicit termination already notified the subscribers and waiters.
      if (this.isTerminalState(session.state)) return { stopReason, output };
      output = client.output ?? '';
      if (!managed.cancelTimer) {
        session.error = error instanceof Error ? error.message : String(error);
        stopReason = 'error';
      }
    } finally {
      clearTimeout(timer);
      clearTimeout(managed.cancelTimer);
      managed.cancelTimer = undefined;
      managed.abortAcp = undefined;
      managed.approval?.finish();
    }

    if (output) {
      managed.outputBuffer = (
        managed.outputBuffer +
        (managed.outputBuffer ? '\n\n' : '') +
        output
      ).slice(-OUTPUT_BUFFER_MAX);
      this.sendToSubscribers(managed, 'coding-agent:session:output', { sessionId, data: output });
    }
    session.state = session.error
      ? 'failed'
      : stopReason === 'cancelled'
        ? 'terminated'
        : 'completed';
    session.exitCode = session.state === 'completed' ? 0 : 1;
    session.completedAt = new Date().toISOString();
    if (session.state !== 'completed') this.closeAcp(managed);
    if (session.error)
      this.sendToSubscribers(managed, 'coding-agent:session:error', {
        sessionId,
        error: session.error,
      });
    this.sendToSubscribers(managed, 'coding-agent:session:exit', {
      sessionId,
      exitCode: session.exitCode,
      stopReason,
    });
    this.publishAcpState(managed);
    if (!followUp || managed.saveFollowUps) {
      // The replay buffer includes earlier replies. Store only this turn's text.
      void this.persistResult(managed, session.exitCode, session.error, {
        prompt,
        output: output.slice(-OUTPUT_BUFFER_MAX),
        startedAt: turnStartedAt,
      });
    }
    this.fireCompletionCallbacks(managed);
    if (session.error) throw new Error(session.error);
    return { stopReason, output };
  }

  getSession(sessionId: string, userId: string): CodingAgentSession | undefined {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId) return undefined;
    return managed.session;
  }

  listSessions(userId: string): CodingAgentSession[] {
    const userSet = this.userSessions.get(userId);
    if (!userSet) return [];

    const result: CodingAgentSession[] = [];
    for (const sessionId of userSet) {
      const managed = this.sessions.get(sessionId);
      if (managed) result.push(managed.session);
    }
    return result;
  }

  respondToAcpPermission(
    sessionId: string,
    userId: string,
    requestId: string,
    optionId: string
  ): boolean {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId) return false;
    const approval = managed.approval;
    if (
      !approval ||
      approval.request.requestId !== requestId ||
      !approval.request.options.some((o) => o.optionId === optionId)
    )
      return false;
    approval.finish(optionId);
    return true;
  }

  writeToSession(sessionId: string, userId: string, data: string): boolean {
    const managed = this.sessions.get(sessionId);
    if (!managed) {
      log.debug(`writeToSession: session ${sessionId} not found`);
      return false;
    }
    if (managed.session.userId !== userId) {
      log.debug(`writeToSession: userId mismatch`, {
        expected: managed.session.userId,
        got: userId,
      });
      return false;
    }
    if (!managed.pty) {
      log.debug(`writeToSession: no PTY for session ${sessionId} (state=${managed.session.state})`);
      return false;
    }
    managed.pty.write(data);
    return true;
  }

  resizeSession(sessionId: string, userId: string, cols: number, rows: number): boolean {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId || !managed.pty) return false;
    managed.pty.resize(cols, rows);
    return true;
  }

  terminateSession(sessionId: string, userId: string): boolean {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId) return false;

    // Mark the terminal state BEFORE closing the ACP client or disposing the
    // PTY. acpClient.close() synchronously emits onStateChange('closed'), whose
    // handler would otherwise overwrite this with 'completed' and persist a
    // second, wrong result; setting 'terminated' first lets that handler's
    // terminal-state guard no-op.
    managed.session.state = 'terminated';
    managed.session.completedAt = new Date().toISOString();

    this.closeAcp(managed);

    if (managed.pty) {
      managed.pty.kill('SIGTERM');
      managed.pty.dispose();
      managed.pty = null;
    }

    this.sendToSubscribers(managed, 'coding-agent:session:state', {
      sessionId,
      state: 'terminated' as CodingAgentSessionState,
    });

    // Resolve any waitForCompletion() promises NOW. Termination is a terminal
    // transition, but disposing the PTY above detaches its onExit listener, so
    // the normal completion path never fires. Without this, a waiter (such as
    // run_coding_task) would block until its own timeout instead of unblocking on the cancel —
    // exactly the wait that terminating the session was meant to avoid.
    this.fireCompletionCallbacks(managed);

    log.info(`Coding agent session ${sessionId} terminated by user`);
    return true;
  }

  // ===========================================================================
  // WS Subscriber Management
  // ===========================================================================

  /**
   * Subscribe a WebSocket session to receive output from a coding agent session.
   * Also sends the output buffer as a replay for reconnection.
   */
  subscribe(codingSessionId: string, wsSessionId: string, userId: string): boolean {
    const managed = this.sessions.get(codingSessionId);
    if (!managed) {
      log.debug(`Subscribe failed: session ${codingSessionId} not found`);
      return false;
    }
    if (managed.session.userId !== userId) {
      log.debug(`Subscribe failed: userId mismatch for session ${codingSessionId}`, {
        expected: managed.session.userId,
        got: userId,
      });
      return false;
    }

    managed.subscribers.add(wsSessionId);
    log.debug(`WS ${wsSessionId} subscribed to session ${codingSessionId}`, {
      bufferSize: managed.outputBuffer.length,
      state: managed.session.state,
    });

    // Send current state first so UI knows context before output replay
    wsSessionManager.send(
      wsSessionId,
      'coding-agent:session:state' as never,
      {
        sessionId: codingSessionId,
        state: managed.session.state,
        ...(managed.session.acpEnabled && {
          acpClosed: managed.session.acpClosed,
          error: managed.session.error,
          completedAt: managed.session.completedAt,
        }),
      } as never
    );

    // Replay output buffer for reconnection
    if (managed.outputBuffer.length > 0) {
      wsSessionManager.send(
        wsSessionId,
        'coding-agent:session:output' as never,
        {
          sessionId: codingSessionId,
          data: managed.outputBuffer,
        } as never
      );
    }

    // A disconnected session still owns its transcript.
    if (managed.session.acpEnabled) {
      wsSessionManager.send(
        wsSessionId,
        'coding-agent:acp:snapshot' as never,
        {
          sessionId: codingSessionId,
          toolCalls: managed.acpToolCalls,
          plan: managed.acpPlan,
          output: managed.outputBuffer,
          messages: managed.messages,
          settings: managed.settings,
          permission: managed.approval?.request,
          acpEnabled: true,
        } as never
      );
    }

    return true;
  }

  /**
   * Unsubscribe a WebSocket session from a coding agent session.
   */
  unsubscribe(codingSessionId: string, wsSessionId: string): void {
    const managed = this.sessions.get(codingSessionId);
    if (managed) {
      managed.subscribers.delete(wsSessionId);
    }
  }

  /**
   * Remove a WS session from all coding agent session subscriptions
   * (called when a WS connection disconnects).
   */
  removeSubscriber(wsSessionId: string): void {
    for (const managed of this.sessions.values()) {
      managed.subscribers.delete(wsSessionId);
    }
  }

  /**
   * Get the output buffer for a session (for REST-based reconnection).
   */
  getOutputBuffer(sessionId: string, userId: string): string | undefined {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId) return undefined;
    return managed.outputBuffer;
  }

  // ===========================================================================
  // Cleanup
  // ===========================================================================

  /** Stop cleanup timer and terminate all sessions (for graceful shutdown) */
  stop(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    for (const managed of this.sessions.values()) {
      if (!managed.acpClient) continue;
      if (this.isTerminalState(managed.session.state)) this.closeAcp(managed);
      else this.terminateSession(managed.session.id, managed.session.userId);
    }

    // Terminate all active sessions with SIGTERM then SIGKILL fallback
    for (const managed of this.sessions.values()) {
      if (managed.pty) {
        try {
          managed.pty.kill('SIGTERM');
        } catch {
          // Process already dead
        }
        // Schedule a SIGKILL fallback if process doesn't exit in 5 seconds
        const pty = managed.pty;
        setTimeout(() => {
          try {
            pty.kill('SIGKILL');
          } catch {
            // Already dead
          }
          try {
            pty.dispose();
          } catch {
            // Best effort
          }
        }, 5000).unref();
        managed.pty = null;
      }
    }
  }

  // ===========================================================================
  // Completion & Persistence
  // ===========================================================================

  /**
   * Wait for a session to complete (exit or error).
   * Returns the session when done. Rejects on timeout.
   */
  waitForCompletion(
    sessionId: string,
    userId: string,
    timeoutMs = SESSION_TIMEOUT_MS
  ): Promise<CodingAgentSession> {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.session.userId !== userId) {
      return Promise.reject(new Error(`Session ${sessionId} not found`));
    }

    // Already completed?
    const { state } = managed.session;
    if (state === 'completed' || state === 'failed' || state === 'terminated') {
      return Promise.resolve(managed.session);
    }

    return new Promise<CodingAgentSession>((resolve, reject) => {
      const timer = setTimeout(() => {
        // Remove this callback
        const idx = managed.completionCallbacks.indexOf(onComplete);
        if (idx >= 0) managed.completionCallbacks.splice(idx, 1);
        reject(new Error(`Session ${sessionId} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const onComplete = (session: CodingAgentSession) => {
        clearTimeout(timer);
        resolve(session);
      };

      managed.completionCallbacks.push(onComplete);
    });
  }

  // ===========================================================================
  // Internal
  // ===========================================================================

  private isTerminalState(state: CodingAgentSessionState): boolean {
    return state === 'completed' || state === 'failed' || state === 'terminated';
  }

  private fireCompletionCallbacks(managed: ManagedSession): void {
    const callbacks = managed.completionCallbacks.splice(0);
    for (const cb of callbacks) {
      try {
        cb(managed.session);
      } catch (err) {
        log.warn('Completion callback error', { error: String(err) });
      }
    }
  }

  private persistResult(
    managed: ManagedSession,
    exitCode?: number,
    error?: string,
    turn?: { prompt: string; output: string; startedAt: number }
  ): Promise<void> {
    const { session } = managed;
    const startedAt = turn?.startedAt ?? Date.parse(session.startedAt);
    const completedAt = session.completedAt ? Date.parse(session.completedAt) : Date.now();
    // Snapshot mutable fields before waiting for a previous turn to commit.
    const record = {
      id: randomUUID(),
      userId: session.userId,
      sessionId: session.id,
      provider: session.provider,
      prompt: turn?.prompt ?? session.prompt,
      cwd: session.cwd,
      model: session.model,
      success: session.state === 'completed',
      output: stripAnsi(turn?.output ?? managed.outputBuffer),
      exitCode,
      error,
      durationMs: Math.max(0, completedAt - startedAt),
      mode: session.mode,
    };
    const save = async () => {
      try {
        await codingAgentResultsRepo.save(record);
        // No prompt, output or session metadata leaves the owner's results API.
        wsSessionManager.broadcast('coding-agent:results:changed', {});
      } catch (err) {
        log.warn(`Failed to persist result for session ${session.id}`, { error: String(err) });
      }
    };
    managed.pendingSave = managed.pendingSave ? managed.pendingSave.then(save) : save();
    return managed.pendingSave;
  }

  private sendToSubscribers(managed: ManagedSession, event: string, payload: unknown): void {
    for (const wsId of managed.subscribers) {
      wsSessionManager.send(wsId, event as never, payload as never);
    }
  }

  private countActiveSessions(userSet: Set<string>): number {
    let count = 0;
    for (const sessionId of userSet) {
      const managed = this.sessions.get(sessionId);
      if (
        managed &&
        (managed.session.state === 'starting' ||
          managed.session.state === 'running' ||
          managed.session.state === 'waiting')
      ) {
        count++;
      }
    }
    return count;
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [sessionId, managed] of this.sessions) {
      const { session } = managed;

      // Remove completed/failed/terminated sessions older than 5 minutes
      if (
        session.completedAt &&
        (session.state === 'completed' ||
          session.state === 'failed' ||
          session.state === 'terminated')
      ) {
        const completedAt = new Date(session.completedAt).getTime();
        if (
          !managed.configuring &&
          now - Math.max(completedAt, managed.lastActivity ?? 0) > 300_000
        ) {
          if (managed.acpClient) {
            this.closeAcp(managed);
            this.publishAcpState(managed);
          }
          this.sessions.delete(sessionId);
          const userSet = this.userSessions.get(session.userId);
          if (userSet) {
            userSet.delete(sessionId);
            if (userSet.size === 0) this.userSessions.delete(session.userId);
          }
        }
      }
    }
  }

  private buildDisplayName(provider: string, prompt: string): string {
    const builtinNames: Record<string, string> = {
      'claude-code': 'Claude Code',
      codex: 'Codex',
      wrongstack: 'WrongStack',
      antigravity: 'Antigravity CLI',
      'gemini-cli': 'Gemini CLI',
    };
    const name = isBuiltinProvider(provider)
      ? builtinNames[provider]
      : provider.startsWith('custom:')
        ? provider.slice(7)
        : provider;
    const truncated = prompt.length > 40 ? prompt.slice(0, 40) + '...' : prompt;
    return `${name}: ${truncated}`;
  }
}

// =============================================================================
// HELPERS
// =============================================================================

/** Strip ANSI escape codes from output text */
function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-9;]*[A-Za-z]/g, '').replace(/\x1B\][^\x07]*\x07/g, '');
}

// =============================================================================
// SINGLETON
// =============================================================================

let instance: CodingAgentSessionManager | null = null;

export function getCodingAgentSessionManager(): CodingAgentSessionManager {
  if (!instance) {
    instance = new CodingAgentSessionManager();
  }
  return instance;
}

export function resetCodingAgentSessionManager(): void {
  instance?.stop();
  instance = null;
}
