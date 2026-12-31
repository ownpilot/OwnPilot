/**
 * ACP Client
 *
 * Spawns a CLI coding agent as a subprocess and communicates with it
 * via the Agent Client Protocol (JSON-RPC over stdio).
 *
 * Usage:
 *   const client = new AcpClient(options);
 *   await client.connect();              // spawn + initialize
 *   const sessionId = await client.createSession({ cwd, mcpServers });
 *   const result = await client.prompt(sessionId, 'Fix the tests');
 *   await client.close();
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findBinary } from '../utils/find-binary.js';
import { Readable, Writable } from 'node:stream';
import {
  client as createClient,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type ClientContext,
  type StopReason,
  type McpServer,
} from '@agentclientprotocol/sdk';
import { createAcpClientHandler } from './acp-handlers.js';
import type { MappedAcpEvent } from './acp-event-mapper.js';
import type {
  AcpConnectionState,
  AcpSession,
  AcpClientOptions,
  AcpMcpServerConfig,
  AcpToolCall,
  AcpPlan,
} from './types.js';
import { getDataPath } from '../paths/index.js';
import { getLog } from '../services/log.js';

const log = getLog('AcpClient');

// Runtime narrowing for event payloads.
function isAcpToolCall(v: unknown): v is AcpToolCall {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as { toolCallId?: unknown }).toolCallId === 'string'
  );
}

function isAcpPlan(v: unknown): v is AcpPlan {
  return typeof v === 'object' && v !== null && Array.isArray((v as { entries?: unknown }).entries);
}

// =============================================================================
// ACP CLIENT
// =============================================================================

export class AcpClient {
  private process: ChildProcess | null = null;
  private connection: ClientConnection | null = null;
  private agent: ClientContext | null = null;
  private clientHandler: ReturnType<typeof createAcpClientHandler> | null = null;
  private state: AcpConnectionState = 'connecting';
  private session: AcpSession | null = null;
  private supportsSessionClose = false;
  private mcpTransports = new Set(['stdio']);

  /** Accumulated tool calls for the current/last prompt turn */
  private toolCalls = new Map<string, AcpToolCall>();
  /** Current plan */
  private currentPlan: AcpPlan | null = null;
  /** Accumulated text output */
  private textOutput = '';

  private readonly options: AcpClientOptions;

  constructor(options: AcpClientOptions) {
    this.options = options;
  }

  // ===========================================================================
  // Public API
  // ===========================================================================

  /** Current connection state */
  get connectionState(): AcpConnectionState {
    return this.state;
  }

  /** Current ACP session info */
  get currentSession(): AcpSession | null {
    return this.session;
  }

  /** All tool calls from the current/last prompt turn */
  get currentToolCalls(): AcpToolCall[] {
    return Array.from(this.toolCalls.values());
  }

  /** Current execution plan */
  get plan(): AcpPlan | null {
    return this.currentPlan;
  }

  /** Accumulated text output from agent messages */
  get output(): string {
    return this.textOutput;
  }

  /** Child process PID */
  get pid(): number | undefined {
    return this.process?.pid;
  }

  /**
   * Spawn the CLI agent process and perform ACP initialization handshake.
   */
  async connect(): Promise<void> {
    this.setState('connecting');

    const { binary, args, cwd, env } = this.options;

    log.info(`Spawning ACP agent: ${binary}`, { cwd });
    // Windows npm installs npx.cmd. Launch its JS entry point directly so
    // registered arguments never need shell parsing.
    let command = binary;
    let argv = args;
    let processCwd = cwd;
    if (binary === 'npx') {
      // npx prefers the packages and the .npmrc of the folder it starts in, and the project may
      // be somebody else's. The agent gets the project with `session/new`.
      processCwd = getDataPath('cache');
      mkdirSync(processCwd, { recursive: true });
    }
    if (process.platform === 'win32' && binary === 'npx') {
      const shim = findBinary(binary);
      if (shim?.toLowerCase().endsWith('.cmd')) {
        const entry = join(dirname(shim), 'node_modules', 'npm', 'bin', 'npx-cli.js');
        if (!existsSync(entry)) throw new Error('Cannot locate npm npx-cli.js');
        command = process.execPath;
        argv = [entry, ...args];
      }
    }
    this.process = spawn(command, argv, {
      windowsHide: true,
      cwd: processCwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // Capture stderr for logging
    this.process.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        log.debug(`ACP agent stderr: ${text.slice(0, 500)}`);
      }
    });

    this.process.on('error', (err) => {
      log.error(`ACP agent process error: ${err.message}`);
      this.setState('error');
      this.options.onError?.(err);
    });

    this.process.on('exit', (code, signal) => {
      log.info(`ACP agent process exited`, { code, signal });
      if (this.state !== 'closed') {
        this.setState('closed');
      }
    });

    // Convert Node streams → Web Streams for ACP SDK
    const stdin = this.process.stdin!;
    const stdout = this.process.stdout!;

    const webWritable = Writable.toWeb(stdin) as WritableStream<Uint8Array>;
    const webReadable = Readable.toWeb(stdout) as ReadableStream<Uint8Array>;
    const stream = ndJsonStream(webWritable, webReadable);

    // Create client handler (implements Client interface)
    this.clientHandler = createAcpClientHandler({
      ownerSessionId: this.options.ownerSessionId,
      cwd,
      env: this.options.env,
      onEvent: (event) => this.handleEvent(event),
      onPermissionRequest: this.options.onPermissionRequest,
      onTextOutput: (text) => {
        this.textOutput += text;
      },
    });

    // ACP SDK 2 uses typed app handlers and an explicit connection context.
    const handler = this.clientHandler;
    this.connection = createClient()
      .onNotification('session/update', ({ params }) => {
        // An agent may change the model or mode itself, including between turns.
        if (this.session?.acpSessionId && params.sessionId !== this.session.acpSessionId) return;
        if (this.session && params.update.sessionUpdate === 'config_option_update') {
          this.session.configOptions = params.update.configOptions;
          this.syncMode();
        }
        if (this.session && params.update.sessionUpdate === 'current_mode_update') {
          this.session.currentMode = params.update.currentModeId;
        }
        return handler.sessionUpdate(params);
      })
      .onRequest('session/request_permission', ({ params }) => handler.requestPermission(params))
      .onRequest('fs/read_text_file', ({ params }) => handler.readTextFile(params))
      .onRequest('fs/write_text_file', ({ params }) => handler.writeTextFile(params))
      .onRequest('terminal/create', ({ params }) => handler.createTerminal(params))
      .onRequest('terminal/output', ({ params }) => handler.terminalOutput(params))
      .onRequest('terminal/wait_for_exit', ({ params }) => handler.waitForTerminalExit(params))
      .onRequest('terminal/kill', ({ params }) => handler.killTerminal(params))
      .onRequest('terminal/release', ({ params }) => handler.releaseTerminal(params))
      .connect(stream);
    this.agent = this.connection.agent;

    // Listen for connection close
    this.connection.closed
      .then(() => {
        if (this.state !== 'closed' && this.state !== 'error') {
          this.setState('closed');
        }
      })
      .catch((err) => {
        this.setState('error');
        log.warn('ACP connection closed with error', { error: String(err) });
      });

    // Perform initialization handshake
    await this.initialize();
  }

  /**
   * Create a new ACP session with the agent.
   * Optionally pass MCP servers (including OwnPilot's own MCP server).
   */
  async createSession(options?: {
    cwd?: string;
    mcpServers?: AcpMcpServerConfig[];
  }): Promise<string> {
    if (!this.agent) throw new Error('Not connected — call connect() first');

    const mcpServers: McpServer[] = (options?.mcpServers ?? this.options.mcpServers ?? [])
      .filter((s) => this.mcpTransports.has(s.transport))
      .map((s) => this.toAcpMcpServer(s));

    const response = await this.agent.request('session/new', {
      cwd: options?.cwd ?? this.options.cwd,
      // ACP 1.x: mcpServers is a required (possibly empty) array.
      mcpServers,
    });

    const sessionId = response.sessionId;
    this.session = {
      acpSessionId: sessionId,
      ownerSessionId: this.options.ownerSessionId,
      connectionState: 'ready',
      // ACP 1.x: mode state moved into NewSessionResponse.modes (SessionModeState).
      availableModes: response.modes?.availableModes,
      currentMode: response.modes?.currentModeId,
      // configOptions is now `| null` as well as optional; normalize for the session state.
      configOptions: response.configOptions ?? undefined,
      agentInfo: this.session?.agentInfo,
      protocolVersion: this.session?.protocolVersion,
    };

    this.syncMode();
    this.setState('ready');

    log.info(`ACP session created`, {
      acpSessionId: sessionId,
      ownerSessionId: this.options.ownerSessionId,
      modes: response.modes?.availableModes?.map((m: { id: string }) => m.id),
    });

    return sessionId;
  }

  /**
   * Send a prompt to the agent and wait for the turn to complete.
   * Returns the stop reason.
   */
  async prompt(
    prompt: string,
    context?: { files?: string[] }
  ): Promise<{
    stopReason: StopReason;
    output: string;
    toolCalls: AcpToolCall[];
    plan: AcpPlan | null;
  }> {
    if (!this.agent || !this.session) {
      throw new Error('No active session — call createSession() first');
    }

    this.setState('prompting');
    // Reset state for new turn
    this.toolCalls.clear();
    this.currentPlan = null;
    this.textOutput = '';
    this.clientHandler?.beginTurn();

    // Build prompt content blocks
    const promptBlocks: import('@agentclientprotocol/sdk').ContentBlock[] = [
      { type: 'text', text: prompt },
    ];

    // Attach file context as resource_link if provided
    if (context?.files) {
      for (const filePath of context.files) {
        promptBlocks.push({
          type: 'resource_link',
          uri: `file://${filePath}`,
          name: filePath.split('/').pop() ?? filePath,
        });
      }
    }

    const response = await this.agent.request('session/prompt', {
      sessionId: this.session.acpSessionId,
      prompt: promptBlocks,
    });

    const stopReason = response.stopReason;

    this.setState('ready');

    // Emit completion event
    this.handleEvent({
      type: 'coding-agent:acp:complete',
      payload: {
        sessionId: this.options.ownerSessionId,
        timestamp: new Date().toISOString(),
        stopReason,
      },
    });

    log.info(`Prompt turn completed`, {
      stopReason,
      toolCallCount: this.toolCalls.size,
      outputLength: this.textOutput.length,
    });

    return {
      stopReason,
      output: this.textOutput,
      toolCalls: Array.from(this.toolCalls.values()),
      plan: this.currentPlan,
    };
  }

  /**
   * Cancel the current prompt turn.
   */
  async cancel(): Promise<void> {
    if (!this.agent || !this.session) return;

    await this.agent.notify('session/cancel', {
      sessionId: this.session.acpSessionId,
    });
  }

  private syncMode() {
    const mode = this.session?.configOptions?.find(
      (option) => option.category === 'mode' || (!option.category && option.id === 'mode')
    );
    if (this.session && mode?.type === 'select') this.session.currentMode = mode.currentValue;
  }

  /** Normalize ACP's grouped and flat options, exposing only model controls. */
  getSelection(category: 'model' | 'thought_level') {
    const field = this.session?.configOptions?.find(
      (o) => o.category === category || (!o.category && o.id === category)
    );
    if (field?.type !== 'select') return undefined;
    const choices: Array<{ name: string; value: string; group?: string }> = [];
    for (const entry of field.options) {
      if ('options' in entry) {
        for (const item of entry.options)
          choices.push({ name: item.name, value: item.value, group: entry.name });
      } else {
        choices.push({ name: entry.name, value: entry.value });
      }
    }
    return { id: field.id, currentValue: field.currentValue, choices };
  }

  /** Applying a model may change the thought levels available for this session. */
  async configure(model?: string, effort?: string) {
    if (!this.agent || !this.session?.acpSessionId) throw new Error('No active ACP session');
    for (const category of ['model', 'thought_level'] as const) {
      const value = category === 'model' ? model : effort;
      if (!value) continue;
      const selection = this.getSelection(category);
      if (!selection || !selection.choices.some((item) => item.value === value)) {
        throw new Error('Unavailable ACP ' + category + ' selection. Reload agent options.');
      }
      if (selection.currentValue === value) continue;
      const updated = await this.agent.request('session/set_config_option', {
        sessionId: this.session.acpSessionId,
        configId: selection.id,
        value,
      });
      this.session.configOptions = updated.configOptions;
      this.syncMode();
      if (this.getSelection(category)?.currentValue !== value)
        throw new Error('Unavailable ACP ' + category + ' selection. The agent did not apply it.');
    }
  }

  /**
   * Set the agent's operating mode (e.g., 'ask', 'code', 'architect').
   */
  async setMode(modeId: string): Promise<void> {
    if (!this.agent || !this.session) return;

    await this.agent.request('session/set_mode', {
      sessionId: this.session.acpSessionId,
      modeId,
    });
  }

  /**
   * Close the connection and kill the agent process.
   */
  async close(): Promise<void> {
    const sessionId = this.state === 'ready' ? this.session?.acpSessionId : undefined;
    this.setState('closed');
    if (sessionId && this.supportsSessionClose && this.agent) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.agent.request('session/close', { sessionId }),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 1500);
          }),
        ]);
      } catch {
        // A disconnected agent still needs its local resources released.
      } finally {
        clearTimeout(timer);
      }
    }

    this.clientHandler?.dispose();
    this.clientHandler = null;

    if (this.process && !this.process.killed) {
      const proc = this.process;
      proc.kill('SIGTERM');

      // Force-kill after 5s if SIGTERM didn't terminate it. Two things this
      // must get right (both were previously wrong, so SIGKILL never fired):
      //   1. Capture `proc` in a local — `this.process` is nulled below, so a
      //      closure over the field would always see null when the timer runs.
      //   2. Guard on exitCode/signalCode, NOT `.killed`: Node sets `.killed`
      //      true the instant SIGTERM is *sent* (not when the process dies), so
      //      a `!killed` check is always false here. exitCode === null &&
      //      signalCode === null means the process is genuinely still alive,
      //      which also avoids SIGKILL-ing a reused PID after a clean exit.
      const forceKillTimer = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) {
          try {
            proc.kill('SIGKILL');
          } catch {
            /* already gone */
          }
        }
      }, 5000);
      forceKillTimer.unref();

      this.process = null;
    }

    await this.connection?.close();
    this.connection = null;
    this.agent = null;
    this.session = null;
  }

  // ===========================================================================
  // Internals
  // ===========================================================================

  private async initialize(): Promise<void> {
    if (!this.agent) throw new Error('Agent not ready');

    this.setState('initializing');

    const response = await this.agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      // ACP 1.x: `capabilities` renamed to `clientCapabilities` on InitializeRequest.
      clientCapabilities: {
        fs: {
          readTextFile: true,
          writeTextFile: true,
        },
        terminal: true,
      },
      clientInfo: {
        name: this.options.clientName ?? 'ownpilot',
        version: this.options.clientVersion ?? '1.0.0',
        title: 'OwnPilot ACP Client',
      },
    });

    this.session = {
      acpSessionId: '',
      ownerSessionId: this.options.ownerSessionId,
      connectionState: 'ready',
      agentInfo: response.agentInfo
        ? {
            name: response.agentInfo.name,
            version: response.agentInfo.version,
            // ACP 1.x: Implementation.title is `string | null | undefined`; the
            // session state expects `string | undefined` — normalize null away.
            title: response.agentInfo.title ?? undefined,
          }
        : undefined,
      protocolVersion: response.protocolVersion,
    };

    this.supportsSessionClose = !!response.agentCapabilities?.sessionCapabilities?.close;
    this.mcpTransports = new Set(['stdio']);
    if (response.agentCapabilities?.mcpCapabilities?.http) this.mcpTransports.add('http');
    if (response.agentCapabilities?.mcpCapabilities?.sse) this.mcpTransports.add('sse');
    log.info(`ACP initialized`, {
      agentName: response.agentInfo?.name,
      agentVersion: response.agentInfo?.version,
      protocolVersion: response.protocolVersion,
      authMethods: response.authMethods?.length,
    });

    // Advertised methods are choices, not a request to start a login flow.
    // Reuse the agent's existing sign-in and let session/new report missing auth.
    this.setState('ready');
  }

  private handleEvent(event: MappedAcpEvent): void {
    // Track tool calls internally
    if (event.type === 'coding-agent:acp:tool-call') {
      const tc = event.payload.toolCall;
      if (isAcpToolCall(tc)) {
        this.toolCalls.set(tc.toolCallId, tc);
      }
    }

    // Update tool calls
    if (event.type === 'coding-agent:acp:tool-update') {
      const p = event.payload;
      const toolCallId = typeof p.toolCallId === 'string' ? p.toolCallId : null;
      if (toolCallId) {
        const existing = this.toolCalls.get(toolCallId);
        if (existing) {
          if (typeof p.status === 'string') {
            existing.status = p.status as AcpToolCall['status'];
            if (p.status === 'completed' || p.status === 'failed') {
              existing.completedAt = new Date().toISOString();
            }
          }
          if (typeof p.title === 'string') existing.title = p.title;
          if (Array.isArray(p.content)) {
            existing.content = p.content as AcpToolCall['content'];
          }
          if (Array.isArray(p.locations)) {
            existing.locations = p.locations as AcpToolCall['locations'];
          }
        }
      }
    }

    // Track plans
    if (event.type === 'coding-agent:acp:plan') {
      const plan = event.payload.plan;
      if (isAcpPlan(plan)) {
        this.currentPlan = plan;
      }
    }

    // Forward to subscriber callback with event type
    this.options.onUpdate?.(event.type, event.payload);
  }

  private setState(state: AcpConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    if (this.session) {
      this.session.connectionState = state;
    }
    this.options.onStateChange?.(state);
  }

  private toAcpMcpServer(config: AcpMcpServerConfig): McpServer {
    const mapHeaders = (h?: Record<string, string>) =>
      h ? Object.entries(h).map(([name, value]) => ({ name, value })) : [];

    switch (config.transport) {
      case 'stdio':
        return {
          name: config.name,
          command: config.command ?? '',
          args: config.args ?? [],
          env: [],
        };
      case 'http':
        return {
          type: 'http',
          name: config.name,
          url: config.url ?? '',
          headers: mapHeaders(config.headers),
        };
      case 'sse':
        return {
          type: 'sse',
          name: config.name,
          url: config.url ?? '',
          headers: mapHeaders(config.headers),
        };
    }
  }
}
