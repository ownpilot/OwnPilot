/**
 * Coding Agent Service
 *
 * Manages external AI coding CLI agents (Claude Code, Codex, Gemini CLI).
 * Each provider has an adapter:
 *   - Claude Code: Native SDK (@anthropic-ai/claude-agent-sdk) — requires API key
 *   - Codex: child_process.spawn with --json — supports ChatGPT login OR API key
 *   - Gemini CLI: child_process.spawn with --output-format json — supports Google login OR API key
 *
 * API keys are OPTIONAL for CLI-based providers. They support login-based auth
 * (OAuth, Google account, ChatGPT account) when no API key is provided.
 *
 * PTY fallback is available when node-pty is installed (optional dependency).
 *
 * Implementation split:
 * - coding-agent-providers.ts: Constants, helpers, provider adapters
 * - coding-agent-service.ts:   CodingAgentService class (this file)
 */

import { execFile } from 'node:child_process';
import {
  type ICodingAgentService,
  type CodingAgentTask,
  type CodingAgentResult,
  type CodingAgentStatus,
  type CodingAgentProvider,
  type BuiltinCodingAgentProvider,
  type CodingAgentSession,
  type CreateCodingSessionInput,
  isBuiltinProvider,
  getCustomProviderName,
} from '@ownpilot/core/services/coding-agent';
import { getErrorMessage } from '@ownpilot/core/services';
import { tryImport } from '@ownpilot/core/tools';
import { cliProvidersRepo, type CliProviderRecord } from '../../db/repositories/cli/providers.js';
import {
  isBinaryInstalled,
  validateCliBinaryPath,
  validateCwd,
  createSanitizedEnv,
} from '../binary-utils.js';
import { getLog } from '../log.js';
import { getEffectiveAllowedDirs } from '../app-settings.js';
import {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  DISPLAY_NAMES,
  CLI_BINARIES,
  INSTALL_COMMANDS,
  AUTH_METHODS,
  resolveBuiltinApiKey,
  resolveCustomApiKey,
  resolvePermissions,
  buildClaudeCodePermissionArgs,
  runClaudeCode,
  runCodex,
  runPromptCli,
} from './providers.js';
import {
  isAcpSupported,
  buildAcpArgs,
  getAcpBinary,
  getAcpMode,
} from '../../acp/acp-provider-support.js';
import type { AcpMcpServerConfig } from '../../acp/types.js';

const log = getLog('CodingAgent');

// =============================================================================
// SERVICE
// =============================================================================

class CodingAgentService implements ICodingAgentService {
  private ptyAvailable: boolean | null = null;

  async runTask(task: CodingAgentTask, _userId?: string): Promise<CodingAgentResult> {
    const { provider, prompt } = task;

    if (!prompt || prompt.trim().length === 0) {
      return {
        success: false,
        output: '',
        provider,
        durationMs: 0,
        error: 'Prompt is required',
      };
    }

    // Only built-in providers are supported in legacy runTask mode
    if (!isBuiltinProvider(provider)) {
      return {
        success: false,
        output: '',
        provider,
        durationMs: 0,
        error: `Custom providers must use session-based execution (run_coding_task tool). Provider: ${provider}`,
      };
    }

    // Resolve API key (optional for CLI providers — they support login-based auth)
    const apiKey = resolveBuiltinApiKey(provider);

    // Check binary availability (for CLI-based providers)
    if (provider !== 'claude-code' || task.mode === 'pty') {
      const binary = CLI_BINARIES[provider];
      if (!isBinaryInstalled(binary)) {
        return {
          success: false,
          output: '',
          provider,
          durationMs: 0,
          error: `${DISPLAY_NAMES[provider]} CLI not found. Install '${binary}' and ensure it's on your PATH.`,
        };
      }
    }

    log.info(`Running coding task with ${DISPLAY_NAMES[provider]}`, {
      provider,
      cwd: task.cwd,
      model: task.model,
      mode: task.mode ?? 'auto',
      hasApiKey: !!apiKey,
    });

    // PTY fallback: if mode is 'pty', use PTY adapter
    if (task.mode === 'pty') {
      return this.runWithPtyFallback(task, apiKey);
    }

    // Primary execution: SDK or CLI spawn
    switch (provider) {
      case 'claude-code':
        return runClaudeCode(task, apiKey);
      case 'codex':
        return runCodex(task, apiKey);
      case 'wrongstack':
      case 'antigravity':
      case 'gemini-cli':
        return runPromptCli(task, apiKey);
      default:
        return {
          success: false,
          output: '',
          provider,
          durationMs: 0,
          error: `Unknown provider: ${provider}`,
        };
    }
  }

  // Share the actual probe between concurrent views. Installation and account
  // checks still run on every request, independently of the version cache.
  private readonly versions = new Map<
    string,
    { expires: number; value: Promise<string | undefined> }
  >();

  private readVersion(binary: string): Promise<string | undefined> {
    const now = Date.now();
    const cached = this.versions.get(binary);
    if (cached && cached.expires > now) return cached.value;
    for (const [name, entry] of this.versions) if (entry.expires <= now) this.versions.delete(name);
    const value = new Promise<string | undefined>((resolve) => {
      const child = execFile(
        binary,
        ['--version'],
        {
          windowsHide: true,
          encoding: 'utf8',
          timeout: 4000,
          maxBuffer: 65536,
          env: createSanitizedEnv('version'),
        },
        (error, stdout) => {
          resolve(error ? undefined : stdout.trim().split(/\r?\n/, 1)[0] || undefined);
        }
      );
      child.stdin?.end();
    }).catch(() => undefined);
    this.versions.set(binary, { expires: now + 60000, value });
    return value;
  }

  async getStatus(): Promise<CodingAgentStatus[]> {
    const builtinProviders: BuiltinCodingAgentProvider[] = [
      'claude-code',
      'codex',
      'antigravity',
      'wrongstack',
    ];
    if (isBinaryInstalled('gemini')) builtinProviders.push('gemini-cli');
    const ptyAvailable = await this.checkPtyAvailable();

    const builtinStatuses = await Promise.all(
      builtinProviders.map(async (provider) => {
        const binary = CLI_BINARIES[provider];
        const installed =
          provider === 'claude-code'
            ? this.isClaudeCodeSdkInstalled() || isBinaryInstalled(binary)
            : isBinaryInstalled(binary);

        const hasApiKey = !!resolveBuiltinApiKey(provider);
        return {
          provider: provider as CodingAgentProvider,
          displayName: DISPLAY_NAMES[provider],
          installed,
          hasApiKey,
          configured: hasApiKey,
          acpMode: getAcpMode(provider) ?? undefined,
          authMethod: AUTH_METHODS[provider],
          version: installed ? await this.readVersion(binary) : undefined,
          installCommand: INSTALL_COMMANDS[provider],
          ptyAvailable,
        };
      })
    );

    // Load custom providers
    try {
      const customProviders = await cliProvidersRepo.listActive();
      const customStatuses: CodingAgentStatus[] = [];
      // A custom ACP command may start a server even for --version. Only
      // launch it on explicit discovery, test or session creation.
      for (const cp of customProviders) {
        const installed = isBinaryInstalled(cp.binary);
        const hasApiKey = !!resolveCustomApiKey(cp);
        customStatuses.push({
          provider: `custom:${cp.name}` as CodingAgentProvider,
          displayName: cp.displayName,
          ...(cp.category === 'acp-stdio'
            ? { acpMode: 'custom' as const, registrationId: cp.id }
            : {}),
          installed,
          hasApiKey,
          configured: hasApiKey,
          authMethod: cp.authMethod === 'none' ? ('login' as const) : ('both' as const),
          version:
            installed && cp.category !== 'acp-stdio'
              ? await this.readVersion(cp.binary)
              : undefined,
          ptyAvailable,
        });
      }
      return [...builtinStatuses, ...customStatuses];
    } catch {
      // DB not ready — return only built-in
      return builtinStatuses;
    }
  }

  async isAvailable(provider: CodingAgentProvider): Promise<boolean> {
    if (isBuiltinProvider(provider)) {
      if (provider === 'claude-code') {
        return this.isClaudeCodeSdkInstalled() || isBinaryInstalled(CLI_BINARIES[provider]);
      }
      return isBinaryInstalled(CLI_BINARIES[provider]);
    }

    // Custom provider: check binary
    const customName = getCustomProviderName(provider);
    if (customName) {
      const cp = await cliProvidersRepo.getByName(customName);
      return cp && cp.isActive !== false ? isBinaryInstalled(cp.binary) : false;
    }
    return false;
  }

  // ===========================================================================
  // PTY Fallback
  // ===========================================================================

  private async runWithPtyFallback(
    task: CodingAgentTask,
    apiKey?: string
  ): Promise<CodingAgentResult> {
    const start = Date.now();

    let runWithPty: typeof import('./pty.js').runWithPty;
    try {
      const ptyModule = await import('./pty.js');
      runWithPty = ptyModule.runWithPty;
    } catch {
      return {
        success: false,
        output: '',
        provider: task.provider,
        durationMs: Date.now() - start,
        error: 'PTY fallback not available. Install node-pty: pnpm add node-pty',
      };
    }

    // PTY fallback only supports built-in providers
    if (!isBuiltinProvider(task.provider)) {
      return {
        success: false,
        output: '',
        provider: task.provider,
        durationMs: Date.now() - start,
        error: 'PTY fallback is only available for built-in providers',
        mode: 'pty',
      };
    }

    const binary = CLI_BINARIES[task.provider];
    const cwd = task.cwd ? validateCwd(task.cwd, await getEffectiveAllowedDirs()) : process.cwd();
    const timeout = Math.min(task.timeout ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);

    // Build CLI args based on provider
    // "default" is a sentinel — let the CLI pick its own model
    const ptyModel = task.model && task.model !== 'default' ? task.model : undefined;
    const settingsFile = task.settingsFile;
    let args: string[];
    switch (task.provider) {
      case 'claude-code':
        args = ['-p', task.prompt];
        if (ptyModel) args.push('--model', ptyModel);
        if (settingsFile) args.push('--settings', settingsFile);
        break;
      case 'codex':
        args = ['exec', '--full-auto', '--skip-git-repo-check', task.prompt];
        if (ptyModel) args.push('--model', ptyModel);
        break;
      case 'wrongstack':
        args = ['--skip', '--prompt', task.prompt];
        if (ptyModel) args.push('--model', ptyModel);
        break;
      case 'antigravity':
        args = ['-p', task.prompt];
        if (ptyModel) args.push('--model', ptyModel);
        break;
      case 'gemini-cli':
        args = ['-p', task.prompt, '--yolo'];
        if (ptyModel) args.push('--model', ptyModel);
        break;
      default:
        args = [task.prompt];
    }

    try {
      const result = await runWithPty(binary, args, {
        cwd,
        env: createSanitizedEnv(task.provider, apiKey),
        timeout,
      });

      return {
        success: result.exitCode === 0,
        output: result.output,
        provider: task.provider,
        durationMs: Date.now() - start,
        exitCode: result.exitCode,
        mode: 'pty',
        error: result.exitCode !== 0 ? `Exited with code ${result.exitCode}` : undefined,
      };
    } catch (err) {
      return {
        success: false,
        output: '',
        provider: task.provider,
        durationMs: Date.now() - start,
        error: getErrorMessage(err),
        mode: 'pty',
      };
    }
  }

  // ===========================================================================
  // Session-based API (interactive PTY terminals)
  // ===========================================================================

  private async resolveLauncher(provider: CodingAgentProvider, userId: string) {
    let apiKey: string | undefined;
    let binary: string;
    let apiKeyEnvVar: string | undefined;
    let customProvider: CliProviderRecord | undefined;

    const customName = getCustomProviderName(provider);
    if (customName) {
      // Custom provider: load from DB. A deactivated provider is hidden from
      // getStatus() (listActive) and must not be launchable either.
      const cp = await cliProvidersRepo.getByName(customName, userId);
      if (!cp || cp.isActive === false) {
        throw new Error(
          `Custom CLI provider '${customName}' not found. Register it first via Settings.`
        );
      }
      customProvider = cp;
      binary = validateCliBinaryPath(cp.binary);
      apiKeyEnvVar = cp.apiKeyEnvVar;
      apiKey = resolveCustomApiKey(cp);
    } else if (isBuiltinProvider(provider)) {
      binary = CLI_BINARIES[provider];
      apiKey = resolveBuiltinApiKey(provider);
    } else {
      throw new Error(`Unknown provider: ${provider}`);
    }

    if (customProvider?.category === 'acp-stdio') {
      const args = customProvider.defaultArgs;
      if (
        !Array.isArray(args) ||
        args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))
      ) {
        throw new Error('Invalid ACP arguments');
      }
    }
    return { binary, customProvider, customName, apiKey, apiKeyEnvVar };
  }

  /** Option discovery opens an empty ACP session. Neither check sends a prompt. */
  async testAcp(
    provider: CodingAgentProvider,
    userId: string,
    loadOptions = false,
    model?: string
  ) {
    const { binary, customProvider, apiKey, apiKeyEnvVar } = await this.resolveLauncher(
      provider,
      userId
    );
    const args =
      customProvider?.category === 'acp-stdio'
        ? customProvider.defaultArgs
        : buildAcpArgs(provider);
    if (!args) throw new Error('This provider has no ACP command');
    const { AcpClient } = await import('../../acp/acp-client.js');
    const { tmpdir } = await import('node:os');
    const { mkdtemp, rmdir } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const cwd = await mkdtemp(join(tmpdir(), 'ownpilot-acp-'));
    const client = new AcpClient({
      ownerSessionId: 'installation-check',
      binary: isBuiltinProvider(provider) ? getAcpBinary(provider) : binary,
      args,
      cwd,
      env: createSanitizedEnv(provider, apiKey, apiKeyEnvVar),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          await client.connect();
          if (loadOptions) {
            await client.createSession({ cwd, mcpServers: [] });
            // Only the agent knows which thought levels the selected model accepts.
            if (model) await client.configure(model);
          }
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('ACP initialization timed out')), 45000);
        }),
      ]);
      return {
        ...(loadOptions && {
          model: client.getSelection('model'),
          effort: client.getSelection('thought_level'),
        }),
        protocolVersion: client.currentSession?.protocolVersion,
        agent: client.currentSession?.agentInfo?.name,
        version: client.currentSession?.agentInfo?.version,
      };
    } finally {
      clearTimeout(timer);
      try {
        await client.close();
      } finally {
        // Remove only an empty probe directory. Never recurse into agent output.
        await rmdir(cwd).catch(() => undefined);
      }
    }
  }

  async createSession(
    input: CreateCodingSessionInput,
    userId: string
  ): Promise<CodingAgentSession> {
    const provider = input.provider;
    const { binary, customProvider, customName, apiKey, apiKeyEnvVar } = await this.resolveLauncher(
      provider,
      userId
    );
    const displayName = customName
      ? customName
      : isBuiltinProvider(provider)
        ? DISPLAY_NAMES[provider]
        : provider;

    // Check ACP mode early — bridge mode uses 'npx' instead of provider binary
    const useAcp =
      input.mode !== 'interactive' && isBuiltinProvider(provider) && isAcpSupported(provider);
    const acpMode = useAcp && isBuiltinProvider(provider) ? getAcpMode(provider) : null;

    // For bridge-mode ACP, validate 'npx'; otherwise validate the provider binary
    const binaryToCheck = acpMode === 'bridge' ? 'npx' : binary;
    if (!isBinaryInstalled(binaryToCheck)) {
      const installHint = INSTALL_COMMANDS[provider as BuiltinCodingAgentProvider];
      throw new Error(
        `${displayName} CLI ('${binaryToCheck}') not found on PATH.` +
          (installHint ? ` Install: ${installHint}` : ' Ensure the binary is on your PATH.')
      );
    }

    const allowedDirs = await getEffectiveAllowedDirs();
    const cwd = input.cwd ? validateCwd(input.cwd, allowedDirs) : process.cwd();
    const env = createSanitizedEnv(provider, apiKey, apiKeyEnvVar);

    const { getCodingAgentSessionManager } = await import('./sessions.js');
    const mgr = getCodingAgentSessionManager();
    this.sessionManager = mgr; // Cache for sync methods (listSessions, getSession, etc.)

    // ACP commands speak JSON-RPC on stdio. Never interpolate a prompt into argv
    // or forward OwnPilot's authenticated MCP configuration to a custom agent.
    if (customProvider?.category === 'acp-stdio') {
      if (input.mode === 'interactive') throw new Error('ACP agents require Auto mode');
      return mgr.createAcpSession(
        { ...input, cwd },
        userId,
        env,
        binary,
        customProvider.defaultArgs,
        []
      );
    }

    const acpModel = input.model && input.model !== 'default' ? input.model : undefined;
    const acpArgs = useAcp
      ? buildAcpArgs(provider, { model: provider === 'gemini-cli' ? acpModel : undefined, cwd })
      : null;

    if (acpArgs && isBuiltinProvider(provider)) {
      const acpBinary = getAcpBinary(provider);

      log.info(`Creating ACP session with ${displayName}`, {
        provider,
        acpMode,
        acpBinary,
        cwd,
        hasApiKey: !!apiKey,
        acpArgs,
      });

      // Build MCP server config to inject OwnPilot's tools into the agent
      const mcp = provider === 'wrongstack' ? undefined : await this.buildOwnPilotMcpConfig();

      try {
        return await mgr.createAcpSession(
          { ...input, cwd },
          userId,
          env,
          acpBinary,
          acpArgs,
          mcp?.servers ?? [],
          mcp?.revoke
        );
      } catch (error) {
        mcp?.revoke();
        throw error;
      }
    }

    if (!acpArgs && input.mode !== 'interactive' && isBuiltinProvider(provider)) {
      log.debug(`ACP not available for ${displayName}, falling back to PTY mode`);
    }

    // Build CLI args: custom providers get their own template, built-in use existing logic
    let cliArgs: string[];
    if (customProvider) {
      // Same record the binary/env came from — re-reading after the awaits
      // above could see a deleted (null) or edited provider.
      cliArgs = this.buildCustomSessionArgs(input, customProvider);
    } else {
      cliArgs = this.buildSessionArgs(input);
    }

    log.info(`Creating coding agent session with ${displayName}`, {
      provider,
      mode: input.mode ?? 'auto',
      cwd,
      hasApiKey: !!apiKey,
      skillIds: input.skillIds,
      permissions: input.permissions,
    });

    return mgr.createSession(input, userId, env, binary, cliArgs);
  }

  getSession(sessionId: string, userId: string): CodingAgentSession | undefined {
    return this.getSessionManager()?.getSession(sessionId, userId);
  }

  listSessions(userId: string): CodingAgentSession[] {
    return this.getSessionManager()?.listSessions(userId) ?? [];
  }

  writeToSession(sessionId: string, userId: string, data: string): boolean {
    return this.getSessionManager()?.writeToSession(sessionId, userId, data) ?? false;
  }

  resizeSession(sessionId: string, userId: string, cols: number, rows: number): boolean {
    return this.getSessionManager()?.resizeSession(sessionId, userId, cols, rows) ?? false;
  }

  terminateSession(sessionId: string, userId: string): boolean {
    return this.getSessionManager()?.terminateSession(sessionId, userId) ?? false;
  }

  getOutputBuffer(sessionId: string, userId: string): string | undefined {
    return this.getSessionManager()?.getOutputBuffer(sessionId, userId);
  }

  waitForCompletion(
    sessionId: string,
    userId: string,
    timeoutMs?: number
  ): Promise<import('@ownpilot/core').CodingAgentSession> {
    const mgr = this.getSessionManager();
    if (!mgr) return Promise.reject(new Error('Session manager not available'));
    return mgr.waitForCompletion(sessionId, userId, timeoutMs);
  }

  // ===========================================================================
  // ACP Session Methods
  // ===========================================================================

  async configureAcpSession(
    sessionId: string,
    userId: string,
    field: 'model' | 'effort',
    value: string
  ) {
    return this.getSessionManager()?.configureAcpSession(sessionId, userId, field, value);
  }

  respondToAcpPermission(sessionId: string, userId: string, requestId: string, optionId: string) {
    return (
      this.getSessionManager()?.respondToAcpPermission(sessionId, userId, requestId, optionId) ??
      false
    );
  }

  /**
   * Send a follow-up prompt to an ACP session.
   */
  async promptAcpSession(
    sessionId: string,
    userId: string,
    prompt: string
  ): Promise<{ stopReason: string; output: string }> {
    const mgr = this.getSessionManager();
    if (!mgr) throw new Error('Session manager not available');
    return mgr.promptAcpSession(sessionId, userId, prompt);
  }

  /**
   * Cancel an ongoing ACP prompt turn.
   */
  async cancelAcpSession(sessionId: string, userId: string): Promise<boolean> {
    const mgr = this.getSessionManager();
    if (!mgr) return false;
    return mgr.cancelAcpSession(sessionId, userId);
  }

  /**
   * Get structured ACP data (tool calls, plan) for a session.
   */
  getAcpData(
    sessionId: string,
    userId: string
  ): { toolCalls: unknown[]; plan: unknown; isAcp: boolean } | undefined {
    return this.getSessionManager()?.getAcpData(sessionId, userId);
  }

  /**
   * Build MCP server config so the ACP agent can call OwnPilot's tools.
   * The agent gets a token that is good for this endpoint only. With an API key it
   * could use the whole API, and answer its own permission requests.
   * `revoke` ends the token; it has to be called when the agent is gone.
   */
  private async buildOwnPilotMcpConfig(): Promise<{
    servers: AcpMcpServerConfig[];
    revoke: () => void;
  }> {
    const baseUrl = process.env.OWNPILOT_URL ?? 'http://localhost:8080';
    const { createMcpSession, invalidateSession } = await import('../ui-session.js');
    const { token } = await createMcpSession();

    let revoked = false;
    return {
      servers: [
        {
          name: 'ownpilot',
          transport: 'http',
          url: `${baseUrl}/api/v1/mcp/serve`,
          headers: { 'X-Session-Token': token },
        },
      ],
      revoke: () => {
        if (revoked) return;
        revoked = true;
        invalidateSession(token).catch((error) =>
          log.warn('The MCP token of a coding agent was not revoked', {
            error: getErrorMessage(error),
          })
        );
      },
    };
  }

  /** Build CLI args for a session based on provider and mode */
  private buildSessionArgs(input: CreateCodingSessionInput): string[] {
    const isInteractive = input.mode === 'interactive';
    const perms = resolvePermissions(input.permissions);
    const prompt = input.prompt;
    // "default" is a sentinel meaning "let the CLI pick its own model"
    const model = input.model && input.model !== 'default' ? input.model : undefined;

    switch (input.provider) {
      case 'claude-code': {
        if (isInteractive) return [];
        const settingsFile = input.settingsFile;
        const args = [
          '-p',
          prompt,
          '--output-format',
          'stream-json',
          '--verbose',
          ...(model ? ['--model', model] : []),
        ];

        if (settingsFile) args.push('--settings', settingsFile);

        if (perms.autonomy === 'full-auto') {
          args.push('--dangerously-skip-permissions');
        } else if (perms.autonomy === 'semi-auto') {
          args.push('--dangerously-skip-permissions');
        }

        args.push(...buildClaudeCodePermissionArgs(perms));

        if (input.maxBudgetUsd) {
          args.push('--max-cost', String(input.maxBudgetUsd));
        }

        return args;
      }
      case 'codex':
        if (isInteractive) return [];
        return [
          'exec',
          '--full-auto',
          '--skip-git-repo-check',
          prompt,
          ...(model ? ['--model', model] : []),
        ];
      case 'wrongstack':
        return isInteractive
          ? []
          : ['--skip', '--prompt', prompt, ...(model ? ['--model', model] : [])];
      case 'antigravity':
        return isInteractive ? [] : ['-p', prompt, ...(model ? ['--model', model] : [])];
      case 'gemini-cli':
        if (isInteractive) return [];
        return ['-p', prompt, '--yolo', ...(model ? ['--model', model] : [])];
      default:
        return [prompt];
    }
  }

  /**
   * Build CLI args for a custom provider session.
   * Uses the provider's defaultArgs and optional promptTemplate.
   */
  private buildCustomSessionArgs(input: CreateCodingSessionInput, cp: CliProviderRecord): string[] {
    const args = [...cp.defaultArgs];

    if (cp.promptTemplate) {
      // Single pass with a replacer function: a string replacement would
      // interpret `$&` / `$'` / `$$` in the prompt as patterns, and chained
      // passes would also expand a literal `{cwd}` / `{model}` typed in it.
      const values: Record<string, string> = {
        prompt: input.prompt,
        cwd: input.cwd ?? process.cwd(),
        model: input.model && input.model !== 'default' ? input.model : '',
      };
      const expanded = cp.promptTemplate.replace(
        /\{(prompt|cwd|model)\}/g,
        (_match, key: string) => values[key] ?? ''
      );
      args.push(expanded);
    } else {
      args.push(input.prompt);
    }

    return args;
  }

  private sessionManager: import('./sessions.js').CodingAgentSessionManager | null = null;
  private sessionManagerInitPromise: Promise<void> | null = null;

  private getSessionManager(): import('./sessions.js').CodingAgentSessionManager | null {
    return this.sessionManager;
  }

  /** Eagerly load the session manager module (async, best-effort). */
  initSessionManager(): void {
    if (this.sessionManagerInitPromise) return;
    this.sessionManagerInitPromise = import('./sessions.js')
      .then(({ getCodingAgentSessionManager }) => {
        this.sessionManager = getCodingAgentSessionManager();
        log.info('CodingAgentSessionManager initialized');
      })
      .catch((err) => {
        log.debug(`Session manager init deferred: ${err instanceof Error ? err.message : err}`);
        this.sessionManagerInitPromise = null; // Allow retry
      });
  }

  // ===========================================================================
  // Internal helpers
  // ===========================================================================

  private isClaudeCodeSdkInstalled(): boolean {
    try {
      require.resolve('@anthropic-ai/claude-agent-sdk');
      return true;
    } catch {
      return false;
    }
  }

  private async checkPtyAvailable(): Promise<boolean> {
    if (this.ptyAvailable !== null) return this.ptyAvailable;
    try {
      await tryImport('node-pty');
      this.ptyAvailable = true;
    } catch {
      this.ptyAvailable = false;
    }
    return this.ptyAvailable;
  }
}

// =============================================================================
// SINGLETON
// =============================================================================

let instance: CodingAgentService | null = null;

export function getCodingAgentService(): CodingAgentService {
  if (!instance) {
    instance = new CodingAgentService();
    instance.initSessionManager();
  }
  return instance;
}

export function resetCodingAgentService(): void {
  instance = null;
}

export { CodingAgentService };
