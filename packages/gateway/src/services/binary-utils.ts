/**
 * Binary Utilities
 *
 * Shared helpers for detecting, validating, and spawning CLI binaries.
 * Used by both the coding agent service and the CLI tool service.
 *
 * All spawn functions use explicit args arrays — no shell injection possible.
 * Environment is sanitized to strip OwnPilot secrets before spawning.
 */

import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import { isBuiltinProvider } from '@ownpilot/core/services/coding-agent';

// =============================================================================
// CONSTANTS
// =============================================================================

/** Maximum output size (stdout or stderr) captured from a child process */
export const MAX_OUTPUT_SIZE = 1_048_576; // 1 MB
const CLI_BINARY_FORBIDDEN_PATTERN = /[\0\r\n\t\s;&|<>`$()"'%!^]/;

/** Built-in provider env var names (needed by createSanitizedEnv) */
const API_KEY_ENV_VARS: Record<string, string> = {
  'claude-code': 'ANTHROPIC_API_KEY',
  codex: 'CODEX_API_KEY',
  'gemini-cli': 'GEMINI_API_KEY',
};

// =============================================================================
// BINARY DETECTION
// =============================================================================

/**
 * Validate a user-configured CLI binary command/path.
 *
 * The value is executed through spawn/execFile in most code paths, but
 * interactive coding-agent sessions use node-pty and wrap Windows launches with
 * `cmd.exe /c` for .cmd/.bat support. Keep this field to an executable name or
 * path only; flags belong in defaultArgs.
 */
export function validateCliBinaryPath(binary: string): string {
  const trimmed = binary.trim();
  if (!trimmed) {
    throw new Error('Binary name is required');
  }
  if (trimmed.length > 512) {
    throw new Error('Binary name is too long');
  }
  if (CLI_BINARY_FORBIDDEN_PATTERN.test(trimmed)) {
    throw new Error(
      'Binary must be a command name or path without whitespace, quotes, or shell metacharacters'
    );
  }
  return trimmed;
}

/**
 * Check if a CLI binary is installed using execFileSync (safe, no shell injection).
 */
export function isBinaryInstalled(binary: string): boolean {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    execFileSync(cmd, [binary], { stdio: 'pipe', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Get version of a CLI binary using execFileSync (safe, no shell injection).
 */
export function getBinaryVersion(binary: string, flag = '--version'): string | undefined {
  try {
    const output = execFileSync(binary, [flag], {
      stdio: 'pipe',
      timeout: 10000,
      encoding: 'utf8',
    });
    return output.trim().split('\n')[0];
  } catch {
    return undefined;
  }
}

// =============================================================================
// PATH VALIDATION
// =============================================================================

/**
 * Validate working directory: must be absolute, no path traversal, must exist.
 * If allowedDirs is provided and non-empty, cwd must be inside one of them.
 */
export function validateCwd(cwd: string, allowedDirs?: string[]): string {
  const resolved = resolve(cwd);
  if (!isAbsolute(resolved)) {
    throw new Error(`Working directory must be an absolute path: ${cwd}`);
  }
  // Segment check, not substring: resolve() already normalized real ".."
  // segments away, so a substring match only ever rejected legitimate names
  // such as "a..b" (real escapes are caught by the allowed-dirs check below).
  if (resolved.split(/[\\/]+/).includes('..')) {
    throw new Error(`Working directory must not contain path traversal: ${cwd}`);
  }
  if (!existsSync(resolved)) {
    throw new Error(`Working directory does not exist: ${resolved}`);
  }

  // Enforce allowed directories restriction
  if (allowedDirs && allowedDirs.length > 0) {
    // Compare REAL paths: a symlink/junction inside an allowed directory that
    // points outside it must not pass, and the caller gets the checked real
    // path back so the CLI runs where the check was made. Case is folded only
    // where the default filesystem is case-insensitive (Windows, macOS); on
    // Linux `/x/Work` and `/x/work` are different directories.
    const real = realpathSync.native(resolved);
    const normalizedCwd = normalizeForContainment(real);
    const isAllowed = allowedDirs.some((dir) => {
      const resolvedDir = resolve(dir);
      const realDir = existsSync(resolvedDir) ? realpathSync.native(resolvedDir) : resolvedDir;
      const normalizedDir = normalizeForContainment(realDir);
      return normalizedCwd === normalizedDir || normalizedCwd.startsWith(normalizedDir + '/');
    });
    if (!isAllowed) {
      throw new Error(
        `Working directory "${resolved}" is not within any allowed directory. ` +
          `Allowed: ${allowedDirs.join(', ')}. Configure in Settings → Coding Agents.`
      );
    }
    return real;
  }

  return resolved;
}

function normalizeForContainment(p: string): string {
  const slashed = p.replace(/\\/g, '/');
  return process.platform === 'win32' || process.platform === 'darwin'
    ? slashed.toLowerCase()
    : slashed;
}

// =============================================================================
// ENVIRONMENT SANITIZATION
// =============================================================================

/**
 * Create a sanitized environment for child processes.
 * Strips OwnPilot secrets, optionally injects the target API key.
 * API key is optional — CLIs support login-based auth.
 */
export function createSanitizedEnv(
  provider: string,
  apiKey?: string,
  apiKeyEnvVar?: string
): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;

  // Strip anything that looks like a secret. A spawned coding-agent CLI runs
  // arbitrary shell commands and is steered by the model, so it must not inherit
  // the gateway's ambient credentials (other providers' API keys, cloud creds,
  // SMTP passwords, DB URLs, …) — otherwise a prompt-injected or malicious task
  // can simply `env`/`echo $OPENAI_API_KEY` to exfiltrate them. The target
  // provider's own key is re-injected below. Mirrors the local-executor
  // sanitizer; coding-agent CLIs are at least as powerful, so the filter must be
  // at least as strict (the previous 5-pattern list leaked everything else).
  const SENSITIVE_FRAGMENTS = [
    'OWNPILOT_',
    'API_KEY',
    'APIKEY',
    'SECRET',
    'TOKEN',
    'PASSWORD',
    'PASSWD',
    'CREDENTIAL',
    'PRIVATE_KEY',
    'ACCESS_KEY',
    'OPENAI_',
    'ANTHROPIC_',
    'GOOGLE_',
    'GEMINI_',
    'AZURE_',
    'AWS_',
    'DEEPSEEK_',
    'GROQ_',
    'MISTRAL_',
    'COHERE_',
    'OPENROUTER_',
    'XAI_',
    'PERPLEXITY_',
    'SMTP_',
    'IMAP_',
    'DATABASE_',
    'DB_',
    'REDIS',
    'ENCRYPTION',
    'ADMIN_KEY',
  ];
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (SENSITIVE_FRAGMENTS.some((frag) => upper.includes(frag))) {
      delete env[key];
    }
  }

  // Remove nesting-detection env vars so child CLIs don't refuse to start
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE;

  // Inject the provider's API key if available
  if (apiKey) {
    // For built-in providers, use the known env var name
    const envVarName =
      apiKeyEnvVar ?? (isBuiltinProvider(provider) ? API_KEY_ENV_VARS[provider] : undefined);
    if (envVarName) {
      env[envVarName] = apiKey;
    }
  }

  return env;
}

// =============================================================================
// PROCESS SPAWNING
// =============================================================================

/**
 * Spawn a CLI as a child process and collect output.
 * Uses spawn() with explicit args array (no shell injection).
 */
export function spawnCliProcess(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env: Record<string, string>;
    timeout: number;
  }
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolvePromise, reject) => {
    let stdout = '';
    let stderr = '';
    let killed = false;
    let exited = false;

    const proc: ChildProcess = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    proc.on('exit', () => {
      exited = true;
    });

    const timer = setTimeout(() => {
      killed = true;
      proc.kill('SIGTERM');
      // Force kill after 5s grace period. `proc.killed` only says the signal was
      // delivered, not that the process exited — a CLI that traps SIGTERM would
      // otherwise run forever and this promise would never settle.
      setTimeout(() => {
        if (!exited) proc.kill('SIGKILL');
      }, 5000);
    }, options.timeout);

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_SIZE) {
        stdout += chunk.toString();
      }
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_SIZE) {
        stderr += chunk.toString();
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    proc.on('close', (code) => {
      exited = true;
      clearTimeout(timer);
      if (killed) {
        reject(new Error(`Process timed out after ${options.timeout}ms`));
      } else {
        resolvePromise({ stdout, stderr, exitCode: code ?? 1 });
      }
    });
  });
}
