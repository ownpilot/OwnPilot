/**
 * Local Code Executor
 *
 * Executes code directly on the host machine without Docker.
 * Used as a fallback when Docker is not available.
 *
 * Security measures:
 * - Timeout enforcement
 * - Output size limits
 * - Workspace directory scoping
 * - Environment sanitization (strips sensitive vars)
 * - Dangerous command blocking (reuses isCommandBlocked)
 */

import { spawn } from 'child_process';
import * as os from 'os';
import type { SandboxResult } from './docker.js';
import { isCommandBlocked } from '../security/index.js';

// =============================================================================
// Types
// =============================================================================

export interface LocalExecOptions {
  /** Execution timeout in ms (default: 30000) */
  timeout?: number;
  /** Max output size in bytes (default: 1MB) */
  maxOutputSize?: number;
  /** Working directory for the process */
  workspaceDir?: string;
  /** Extra environment variables */
  env?: Record<string, string>;
}

// =============================================================================
// Defaults
// =============================================================================

const DEFAULT_TIMEOUT = 30000;
const DEFAULT_MAX_OUTPUT = 1024 * 1024; // 1MB

/**
 * Environment variables to strip from child processes.
 * Prevents leaking API keys and secrets.
 */
const SENSITIVE_ENV_PREFIXES = [
  'OPENAI_',
  'ANTHROPIC_',
  'GOOGLE_',
  'AZURE_',
  'AWS_',
  'DEEPSEEK_',
  'GROQ_',
  'API_KEY',
  'SECRET',
  'TOKEN',
  'PASSWORD',
  'CREDENTIAL',
  'SMTP_',
  'DATABASE_URL',
  'DB_',
  // Cover common auth schemes — the match is substring-based so AUTH covers
  // MYAUTH_TOKEN and AUTH_KEY, JWT covers JWT_SECRET, etc.
  'AUTH',
  'JWT',
  'OAUTH',
  'CUSTOMER',
  'SESSION',
];

/**
 * Create a sanitized environment for child processes.
 * Strips sensitive variables while preserving PATH and system essentials.
 */
function createSanitizedEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  const processEnv = process.env;

  for (const [key, value] of Object.entries(processEnv)) {
    if (!value) continue;
    const upperKey = key.toUpperCase();
    const isSensitive = SENSITIVE_ENV_PREFIXES.some((prefix) => upperKey.includes(prefix));
    if (!isSensitive) {
      env[key] = value;
    }
  }

  // Merge extra env vars
  if (extra) {
    Object.assign(env, extra);
  }

  return env;
}

/**
 * Truncate output if it exceeds max size.
 */
function truncateOutput(output: string, maxSize: number): string {
  if (output.length <= maxSize) return output;
  return output.slice(0, maxSize) + `\n\n... [Output truncated at ${maxSize} bytes]`;
}

/**
 * Collect a child's stdout/stderr into memory with an upper bound.
 *
 * `maxOutputSize` previously only truncated the RETURNED result — the buffers
 * themselves grew without limit while the process ran. A runaway writer (e.g.
 * `while (true) console.log()`) could therefore exhaust host memory before the
 * timeout SIGKILLs it. Once combined output exceeds `cap`, stop collecting and
 * SIGKILL the child so memory stays bounded to ~cap plus one in-flight chunk.
 * Mirrors the streaming-cap pattern used for plugin isolated-network responses.
 */
function collectCappedOutput(
  child: ReturnType<typeof spawn>,
  cap: number
): { getStdout: () => string; getStderr: () => string; exceeded: () => boolean } {
  let stdout = '';
  let stderr = '';
  let exceeded = false;

  const guard = (): void => {
    if (!exceeded && stdout.length + stderr.length > cap) {
      exceeded = true;
      child.kill('SIGKILL');
    }
  };

  child.stdout?.on('data', (data: Buffer) => {
    if (exceeded) return;
    stdout += data.toString();
    guard();
  });
  child.stderr?.on('data', (data: Buffer) => {
    if (exceeded) return;
    stderr += data.toString();
    guard();
  });

  return {
    getStdout: () => stdout,
    getStderr: () => stderr,
    exceeded: () => exceeded,
  };
}

// =============================================================================
// Executors
// =============================================================================

/**
 * Run one command and collect its result; every local executor goes through here.
 */
function runLocal(
  command: string,
  args: string[],
  notFoundError: string,
  options?: LocalExecOptions
): Promise<SandboxResult> {
  const timeout = options?.timeout ?? DEFAULT_TIMEOUT;
  const maxOutput = options?.maxOutputSize ?? DEFAULT_MAX_OUTPUT;
  const startTime = Date.now();

  return new Promise<SandboxResult>((resolve) => {
    // No `timeout` for spawn(): its timer could kill the process before ours
    // fires, and the result would not say that the time was up.
    const child = spawn(command, args, {
      cwd: options?.workspaceDir ?? process.cwd(),
      env: createSanitizedEnv(options?.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const output = collectCappedOutput(child, maxOutput);
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);

    child.on('close', (exitCode) => {
      clearTimeout(timer);
      const exceeded = output.exceeded();
      resolve({
        success: !timedOut && !exceeded && exitCode === 0,
        stdout: truncateOutput(output.getStdout(), maxOutput),
        stderr: truncateOutput(output.getStderr(), maxOutput),
        exitCode,
        executionTimeMs: Date.now() - startTime,
        timedOut,
        error: timedOut
          ? `Execution timed out after ${timeout}ms`
          : exceeded
            ? `Output exceeded ${maxOutput} bytes; execution terminated.`
            : undefined,
      });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      const isNotFound = (err as NodeJS.ErrnoException).code === 'ENOENT';
      resolve({
        success: false,
        stdout: truncateOutput(output.getStdout(), maxOutput),
        stderr: truncateOutput(output.getStderr(), maxOutput),
        exitCode: null,
        executionTimeMs: Date.now() - startTime,
        error: isNotFound ? notFoundError : `Failed to start process: ${err.message}`,
      });
    });

    child.stdin?.end();
  });
}

/**
 * Execute JavaScript code locally using Node.js.
 */
export async function executeJavaScriptLocal(
  code: string,
  options?: LocalExecOptions
): Promise<SandboxResult> {
  return runLocal(
    'node',
    ['-e', code],
    "Node.js not found. Install Node.js and ensure 'node' is on your PATH.",
    options
  );
}

/**
 * Execute Python code locally.
 */
export async function executePythonLocal(
  code: string,
  options?: LocalExecOptions
): Promise<SandboxResult> {
  // python3 on Unix, python on Windows
  const python = os.platform() === 'win32' ? 'python' : 'python3';
  return runLocal(
    python,
    ['-c', code],
    `Python not found. Install Python and ensure '${python}' is on your PATH.`,
    options
  );
}

/**
 * Execute a shell command locally.
 */
export async function executeShellLocal(
  command: string,
  options?: LocalExecOptions
): Promise<SandboxResult> {
  if (isCommandBlocked(command)) {
    return {
      success: false,
      stdout: '',
      stderr: '',
      exitCode: null,
      executionTimeMs: 0,
      error: 'This command is blocked for security reasons.',
    };
  }

  const [shell, flag] = os.platform() === 'win32' ? ['cmd', '/c'] : ['sh', '-c'];
  return runLocal(
    shell!,
    [flag!, command],
    `Shell '${shell}' not found. Ensure it is installed and on your PATH.`,
    options
  );
}
