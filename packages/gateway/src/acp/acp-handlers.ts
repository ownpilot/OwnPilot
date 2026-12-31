/**
 * ACP Client Handlers
 *
 * Implements the ACP Client interface — the methods the ACP agent calls
 * back to OwnPilot for:
 *   - session/update: receive streaming output
 *   - session/request_permission: ask user before dangerous ops
 *   - fs/read_text_file, fs/write_text_file: controlled file access
 *   - terminal/*: sandboxed command execution
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type {
  ReadTextFileRequest,
  ReadTextFileResponse,
  WriteTextFileRequest,
  WriteTextFileResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  CreateTerminalRequest,
  CreateTerminalResponse,
  TerminalOutputRequest,
  TerminalOutputResponse,
  ReleaseTerminalRequest,
  ReleaseTerminalResponse,
  WaitForTerminalExitRequest,
  WaitForTerminalExitResponse,
  KillTerminalRequest,
  KillTerminalResponse,
  SessionNotification,
} from '@agentclientprotocol/sdk';
import { RequestError } from '@agentclientprotocol/sdk';
import type { AcpPermissionRequestEvent, AcpPermissionResponse } from './types.js';
import { mapSessionNotification, type MappedAcpEvent } from './acp-event-mapper.js';
import { getLog } from '../services/log.js';
import { isWithinDirectory } from '../utils/file-safety.js';
import { validateCwd } from '../services/binary-utils.js';

const log = getLog('AcpHandlers');

/** Like existsSync, but a dangling symlink/junction counts as existing. */
function pathEntryExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function toPlainRecord(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value));
}

// =============================================================================
// TYPES
// =============================================================================

interface AcpClientHandlerOptions {
  ownerSessionId: string;
  cwd: string;
  env?: Record<string, string>;
  allowedDirs?: string[];
  onEvent?: (event: MappedAcpEvent) => void;
  onPermissionRequest?: (request: AcpPermissionRequestEvent) => Promise<AcpPermissionResponse>;
  onTextOutput?: (text: string) => void;
}

// =============================================================================
// TERMINAL MANAGER
// =============================================================================

interface ManagedTerminal {
  id: string;
  process: ChildProcess;
  output: string;
  maxOutput: number;
  exitCode: number | null;
  signal: string | null;
  exited: boolean;
  exitPromise: Promise<{ exitCode: number | null; signal: string | null }>;
}

class TerminalManager {
  private terminals = new Map<string, ManagedTerminal>();
  private nextId = 1;

  create(params: CreateTerminalRequest, cwd: string, env: Record<string, string>): ManagedTerminal {
    const id = `acp-term-${this.nextId++}`;
    const maxOutput = params.outputByteLimit ?? 1_048_576;

    const child = spawn(params.command, params.args ?? [], {
      cwd: params.cwd ?? cwd,
      env: {
        ...env,
        ...(params.env ? Object.fromEntries(params.env.map((e) => [e.name, e.value])) : {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const terminal: ManagedTerminal = {
      id,
      process: child,
      output: '',
      maxOutput,
      exitCode: null,
      signal: null,
      exited: false,
      exitPromise: new Promise((res) => {
        child.on('exit', (code, signal) => {
          terminal.exitCode = code;
          terminal.signal = signal;
          terminal.exited = true;
          res({ exitCode: code, signal });
        });
        child.on('error', (err) => {
          terminal.exited = true;
          terminal.exitCode = 1;
          terminal.output += `\nError: ${err.message}`;
          res({ exitCode: 1, signal: null });
        });
      }),
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (terminal.output.length < maxOutput) {
        terminal.output += chunk.toString('utf8');
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (terminal.output.length < maxOutput) {
        terminal.output += chunk.toString('utf8');
      }
    });

    this.terminals.set(id, terminal);
    return terminal;
  }

  get(id: string): ManagedTerminal | undefined {
    return this.terminals.get(id);
  }

  /**
   * SIGTERM the process, then SIGKILL after a grace period if it didn't exit.
   * These terminals are children of the GATEWAY (not the ACP agent), so they
   * do NOT die when the agent process exits — without the SIGKILL escalation a
   * command that ignores SIGTERM (e.g. a trapped dev server) leaks as a zombie
   * gateway child after the session closes. Mirrors the force-kill in
   * AcpClient.close() and CodingAgentSessionManager.stop(). No-op if exited.
   */
  private hardKill(t: ManagedTerminal): void {
    if (t.exited) return;
    const proc = t.process;
    try {
      proc.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    const timer = setTimeout(() => {
      // exitCode/signalCode (not `.killed`, true the instant SIGTERM is sent)
      // tell us the process is genuinely still alive — also avoids SIGKILL-ing
      // a reused PID after a clean exit.
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          /* already gone */
        }
      }
    }, 5000);
    timer.unref?.();
  }

  kill(id: string): boolean {
    const t = this.terminals.get(id);
    if (!t || t.exited) return false;
    this.hardKill(t);
    return true;
  }

  release(id: string): void {
    const t = this.terminals.get(id);
    if (t) {
      this.hardKill(t);
      this.terminals.delete(id);
    }
  }

  dispose(): void {
    for (const [id] of this.terminals) this.release(id);
  }
}

// =============================================================================
// CLIENT HANDLER FACTORY
// =============================================================================

export function createAcpClientHandler(options: AcpClientHandlerOptions) {
  const {
    ownerSessionId,
    cwd,
    env = {},
    allowedDirs = [],
    onEvent,
    onPermissionRequest,
    onTextOutput,
  } = options;
  const terminalManager = new TerminalManager();
  let previousText: { messageId?: string; toolSinceText: boolean } | undefined;

  function validatePath(filePath: string): string {
    if (!isAbsolute(filePath)) filePath = resolve(cwd, filePath);
    const normalized = normalize(resolve(filePath));
    const allAllowed = [cwd, ...allowedDirs];
    const outside = () =>
      RequestError.invalidParams(undefined, `Path '${filePath}' is outside allowed directories`);
    if (!allAllowed.some((dir) => isWithinDirectory(dir, normalized))) {
      throw outside();
    }
    // The check above is lexical: a symlink/junction inside cwd that points
    // outside passed it, letting the agent read/write anywhere through it.
    // Re-check the REAL location of the deepest existing ancestor (the path
    // itself when it exists) with validateCwd, which resolves links on both
    // sides; a dangling link counts as existing and is rejected there.
    let existing = normalized;
    const missing: string[] = [];
    while (!pathEntryExists(existing)) {
      const parent = dirname(existing);
      if (parent === existing) break;
      missing.unshift(basename(existing));
      existing = parent;
    }
    let real: string;
    try {
      real = validateCwd(existing, allAllowed);
    } catch {
      throw outside();
    }
    return missing.length > 0 ? join(real, ...missing) : real;
  }

  return {
    beginTurn() {
      previousText = undefined;
    },

    // session/update
    async sessionUpdate(params: SessionNotification): Promise<void> {
      const events = mapSessionNotification(params, ownerSessionId);
      for (const event of events) {
        if (previousText && event.type === 'coding-agent:acp:tool-call')
          previousText.toolSinceText = true;
        if (event.type === 'coding-agent:acp:message') {
          const payload = event.payload;
          const content = payload.content as Record<string, unknown>;
          if (
            payload.role === 'assistant' &&
            content?.type === 'text' &&
            typeof content.text === 'string'
          ) {
            if (!content.text) continue;
            const messageId = typeof payload.messageId === 'string' ? payload.messageId : undefined;
            // A stable ID takes precedence. Some agents omit IDs and emit
            // progress text before a tool call, then a separate answer.
            const startsMessage =
              previousText &&
              (messageId !== undefined && previousText.messageId !== undefined
                ? messageId !== previousText.messageId
                : previousText.toolSinceText);
            if (startsMessage) payload.startsMessage = true;
            previousText = { messageId, toolSinceText: false };
            onTextOutput?.((startsMessage ? '\n\n' : '') + content.text);
          }
        }
        onEvent?.(event);
      }
    },

    // session/request_permission
    async requestPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
      const toolCallId = params.toolCall?.toolCallId ?? 'unknown';
      const title = params.toolCall?.title ?? 'Permission requested';

      log.info(`Permission request from agent`, {
        sessionId: ownerSessionId,
        toolCallId,
        title,
        optionCount: params.options?.length,
      });

      if (onPermissionRequest) {
        const request: AcpPermissionRequestEvent = {
          sessionId: ownerSessionId,
          timestamp: new Date().toISOString(),
          toolCallId,
          title,
          options: (params.options ?? []).map((opt) => ({
            optionId: opt.optionId,
            name: opt.name,
            kind: opt.kind,
          })),
        };

        onEvent?.({
          type: 'coding-agent:acp:permission-request',
          payload: toPlainRecord(request),
        });

        const response = await onPermissionRequest(request);
        if (response.outcome === 'cancelled') {
          return { outcome: { outcome: 'cancelled' } };
        }
        return {
          outcome: {
            outcome: 'selected',
            optionId: response.optionId ?? '',
          },
        };
      }

      const rejectOption = params.options?.find(
        (o) => o.kind === 'reject_once' || o.kind === 'reject_always'
      );
      if (rejectOption) {
        log.warn(`Rejecting permission without handler: ${title}`, {
          optionId: rejectOption.optionId,
        });
        return { outcome: { outcome: 'selected', optionId: rejectOption.optionId } };
      }

      return { outcome: { outcome: 'cancelled' } };
    },

    // fs/read_text_file
    async readTextFile(params: ReadTextFileRequest): Promise<ReadTextFileResponse> {
      const filePath = validatePath(params.path);
      log.debug(`Agent reading file: ${filePath}`, { sessionId: ownerSessionId });
      try {
        const fileContent = await readFile(filePath, 'utf8');
        return { content: fileContent };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          throw RequestError.resourceNotFound(filePath);
        }
        throw RequestError.internalError(
          undefined,
          `Failed to read file: ${(err as Error).message}`
        );
      }
    },

    // fs/write_text_file
    async writeTextFile(params: WriteTextFileRequest): Promise<WriteTextFileResponse> {
      const filePath = validatePath(params.path);
      log.info(`Agent writing file: ${filePath}`, { sessionId: ownerSessionId });
      try {
        const dir = dirname(filePath);
        if (!existsSync(dir)) await mkdir(dir, { recursive: true });
        await writeFile(filePath, params.content, 'utf8');
        return {};
      } catch (err) {
        throw RequestError.internalError(
          undefined,
          `Failed to write file: ${(err as Error).message}`
        );
      }
    },

    // terminal/create
    async createTerminal(params: CreateTerminalRequest): Promise<CreateTerminalResponse> {
      if (!params.command || typeof params.command !== 'string') {
        throw RequestError.invalidParams(undefined, 'Terminal command is required');
      }
      if (params.cwd) {
        params.cwd = validatePath(params.cwd);
      }
      log.info(`Agent creating terminal: ${params.command}`, {
        sessionId: ownerSessionId,
        args: params.args,
      });
      const terminal = terminalManager.create(params, cwd, env);
      return { terminalId: terminal.id };
    },

    // terminal/output
    async terminalOutput(params: TerminalOutputRequest): Promise<TerminalOutputResponse> {
      const terminal = terminalManager.get(params.terminalId);
      if (!terminal) throw RequestError.resourceNotFound(params.terminalId);
      return {
        output: terminal.output,
        truncated: terminal.output.length >= terminal.maxOutput,
        exitStatus: terminal.exited
          ? { exitCode: terminal.exitCode, signal: terminal.signal }
          : undefined,
      };
    },

    // terminal/wait_for_exit
    async waitForTerminalExit(
      params: WaitForTerminalExitRequest
    ): Promise<WaitForTerminalExitResponse> {
      const terminal = terminalManager.get(params.terminalId);
      if (!terminal) throw RequestError.resourceNotFound(params.terminalId);
      const result = await terminal.exitPromise;
      return { exitCode: result.exitCode, signal: result.signal };
    },

    // terminal/kill
    async killTerminal(params: KillTerminalRequest): Promise<KillTerminalResponse> {
      const terminal = terminalManager.get(params.terminalId);
      if (!terminal) throw RequestError.resourceNotFound(params.terminalId);
      terminalManager.kill(params.terminalId);
      return {};
    },

    // terminal/release
    async releaseTerminal(params: ReleaseTerminalRequest): Promise<ReleaseTerminalResponse> {
      terminalManager.release(params.terminalId);
      return {};
    },

    dispose() {
      terminalManager.dispose();
    },
  };
}
