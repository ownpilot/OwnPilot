/**
 * Binary Utilities Tests
 *
 * Tests for isBinaryInstalled, getBinaryVersion, validateCwd,
 * createSanitizedEnv, and spawnCliProcess.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

// ---------------------------------------------------------------------------
// Mock child_process
// ---------------------------------------------------------------------------

const { mockExecFileSync, mockSpawn } = vi.hoisted(() => {
  const mockExecFileSync = vi.fn();
  const mockSpawn = vi.fn();
  return { mockExecFileSync, mockSpawn };
});

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    execFileSync: mockExecFileSync,
    spawn: mockSpawn,
  };
});

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    isBuiltinProvider: vi.fn((p: string) => ['claude-code', 'codex', 'gemini-cli'].includes(p)),
  };
});

import {
  isBinaryInstalled,
  getBinaryVersion,
  validateCliBinaryPath,
  validateCwd,
  createSanitizedEnv,
  spawnCliProcess,
  MAX_OUTPUT_SIZE,
} from './binary-utils.js';

// ---------------------------------------------------------------------------
// Helper: create a mock child process
// ---------------------------------------------------------------------------

function createMockProc(options: {
  stdoutData?: string[];
  stderrData?: string[];
  exitCode?: number;
  error?: Error;
  killImmediate?: boolean; // proc.killed = true after kill()
}) {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
    killed: boolean;
    stdio: unknown[];
  };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.killed = false;
  proc.kill = vi.fn((signal?: string) => {
    if (options.killImmediate || signal === 'SIGKILL') {
      proc.killed = true;
    }
  });

  // Schedule events
  setImmediate(() => {
    for (const chunk of options.stdoutData ?? []) {
      proc.stdout.emit('data', Buffer.from(chunk));
    }
    for (const chunk of options.stderrData ?? []) {
      proc.stderr.emit('data', Buffer.from(chunk));
    }
    if (options.error) {
      proc.emit('error', options.error);
    } else {
      proc.emit('close', options.exitCode ?? 0);
    }
  });

  return proc;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
});

// ============================================================================
// validateCliBinaryPath
// ============================================================================

describe('validateCliBinaryPath', () => {
  it.each(['codex', 'my-tool.cmd', '/usr/local/bin/my-tool', 'C:\\Tools\\my-tool.exe'])(
    'accepts command names and paths: %s',
    (binary) => {
      expect(validateCliBinaryPath(binary)).toBe(binary);
    }
  );

  it('trims surrounding whitespace before returning', () => {
    expect(validateCliBinaryPath('  codex  ')).toBe('codex');
  });

  it.each([
    ['', 'Binary name is required'],
    ['   ', 'Binary name is required'],
    ['tool --flag', 'without whitespace'],
    ['my tool', 'without whitespace'],
    ['tool;whoami', 'shell metacharacters'],
    ['tool&&whoami', 'shell metacharacters'],
    ['tool|whoami', 'shell metacharacters'],
    ['$(whoami)', 'shell metacharacters'],
    ['`whoami`', 'shell metacharacters'],
    ['tool>out', 'shell metacharacters'],
    ['tool\nwhoami', 'shell metacharacters'],
  ])('rejects unsafe binary value %s', (binary, message) => {
    expect(() => validateCliBinaryPath(binary)).toThrow(message);
  });
});

// ============================================================================
// isBinaryInstalled
// ============================================================================

describe('isBinaryInstalled', () => {
  it('returns true when binary is found', () => {
    mockExecFileSync.mockReturnValue(Buffer.from('/usr/bin/node\n'));
    expect(isBinaryInstalled('node')).toBe(true);
  });

  it('returns false when binary is not found', () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error('not found');
    });
    expect(isBinaryInstalled('nonexistent-binary')).toBe(false);
  });

  it('calls execFileSync with where on windows or which on other platforms', () => {
    mockExecFileSync.mockReturnValue(Buffer.from(''));
    isBinaryInstalled('git');
    const cmd = mockExecFileSync.mock.calls[0]![0] as string;
    expect(['where', 'which']).toContain(cmd);
    expect(mockExecFileSync.mock.calls[0]![1]).toEqual(['git']);
  });
});

// ============================================================================
// getBinaryVersion
// ============================================================================

describe('getBinaryVersion', () => {
  it('returns first line of output trimmed', () => {
    mockExecFileSync.mockReturnValue('v20.0.0\nsome extra info\n');
    const version = getBinaryVersion('node');
    expect(version).toBe('v20.0.0');
  });

  it('returns undefined when binary fails', () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error('not found');
    });
    expect(getBinaryVersion('nonexistent')).toBeUndefined();
  });

  it('uses --version flag by default', () => {
    mockExecFileSync.mockReturnValue('1.0.0');
    getBinaryVersion('git');
    expect(mockExecFileSync.mock.calls[0]![1]).toEqual(['--version']);
  });

  it('accepts custom flag', () => {
    mockExecFileSync.mockReturnValue('2.0');
    getBinaryVersion('tool', '-v');
    expect(mockExecFileSync.mock.calls[0]![1]).toEqual(['-v']);
  });
});

// ============================================================================
// validateCwd
// ============================================================================

describe('validateCwd', () => {
  it('returns resolved absolute path for current directory', () => {
    const cwd = process.cwd();
    const result = validateCwd(cwd);
    expect(result).toBe(cwd);
  });

  it('resolves relative paths to absolute', () => {
    const result = validateCwd('.');
    expect(result).toBe(process.cwd());
  });

  it('handles path traversal that resolves to valid path (resolve cleans it)', () => {
    // resolve() normalizes away .., so /a/b/../c → /a/c (no .. remains)
    const cwd = process.cwd();
    const result = validateCwd(cwd + '/../..');
    // The result should be absolute
    expect(result).toBeTruthy();
    expect(require('node:path').isAbsolute(result)).toBe(true);
  });

  it('accepts a directory whose NAME contains ".." (not a traversal segment)', () => {
    // Regression: the old substring check rejected names like "a..b" even
    // though resolve() had already removed every real ".." segment.
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const os = require('node:os') as typeof import('node:os');
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cwd-dotdot-')));
    try {
      const dotted = path.join(root, 'a..b');
      fs.mkdirSync(dotted);
      expect(validateCwd(dotted)).toBe(dotted);
      expect(validateCwd(dotted, [root])).toBe(dotted);
      // A real escape out of the allowed root is still refused.
      expect(() => validateCwd(path.join(root, '..'), [root])).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('throws if directory does not exist', () => {
    expect(() => validateCwd('/nonexistent/path/that/does/not/exist/xyz123')).toThrow(
      'Working directory does not exist'
    );
  });

  it('allows cwd when no allowedDirs specified', () => {
    const result = validateCwd(process.cwd(), []);
    expect(result).toBe(process.cwd());
  });

  it('allows cwd within an allowed directory', () => {
    const cwd = process.cwd();
    const parent = require('node:path').dirname(cwd);
    const result = validateCwd(cwd, [parent]);
    expect(result).toBe(cwd);
  });

  it('allows cwd that exactly matches an allowed directory', () => {
    const cwd = process.cwd();
    const result = validateCwd(cwd, [cwd]);
    expect(result).toBe(cwd);
  });

  it('throws when cwd is outside all allowed directories', () => {
    const cwd = process.cwd();
    expect(() => validateCwd(cwd, ['/some/other/path/that/exists'])).toThrow(
      'is not within any allowed directory'
    );
  });

  describe('real-path containment (F660/F661)', () => {
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const os = require('node:os') as typeof import('node:os');
    // Junctions need no privilege on Windows; plain dir symlinks elsewhere.
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    let root = '';

    beforeEach(() => {
      root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'validate-cwd-')));
      fs.mkdirSync(path.join(root, 'allowed', 'repo'), { recursive: true });
      fs.mkdirSync(path.join(root, 'outside'), { recursive: true });
    });
    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    it('rejects a link inside an allowed directory that points outside it', () => {
      const escape = path.join(root, 'allowed', 'repo', 'escape');
      fs.symlinkSync(path.join(root, 'outside'), escape, linkType);

      expect(() => validateCwd(escape, [path.join(root, 'allowed')])).toThrow(
        'is not within any allowed directory'
      );
    });

    it('accepts a link that stays inside and returns the real path', () => {
      const inner = path.join(root, 'allowed', 'inner');
      fs.symlinkSync(path.join(root, 'allowed', 'repo'), inner, linkType);

      expect(validateCwd(inner, [path.join(root, 'allowed')])).toBe(
        path.join(root, 'allowed', 'repo')
      );
    });

    it('does not treat a case-variant sibling as allowed on a case-sensitive filesystem', () => {
      fs.mkdirSync(path.join(root, 'Work'));
      fs.mkdirSync(path.join(root, 'work'), { recursive: true });
      const distinct =
        fs.statSync(path.join(root, 'Work')).ino !== fs.statSync(path.join(root, 'work')).ino;
      if (!distinct) return; // case-insensitive filesystem (Windows/macOS default): same directory

      expect(() => validateCwd(path.join(root, 'work'), [path.join(root, 'Work')])).toThrow(
        'is not within any allowed directory'
      );
    });
  });
});

// ============================================================================
// createSanitizedEnv
// ============================================================================

describe('createSanitizedEnv', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      OWNPILOT_SECRET: 'secret',
      DATABASE_URL: 'postgres://...',
      JWT_SECRET: 'jwt',
      SESSION_SECRET: 'sess',
      ADMIN_KEY: 'admin',
      CLAUDECODE: '1',
      CLAUDE_CODE: '1',
      // Third-party secrets that must NOT leak to a spawned coding-agent CLI.
      OPENAI_API_KEY: 'sk-openai',
      ANTHROPIC_API_KEY: 'sk-anthropic-ambient',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      AWS_ACCESS_KEY_ID: 'aws-id',
      SMTP_PASS: 'smtp-pw',
      GITHUB_TOKEN: 'gh-token',
      ENCRYPTION_KEY: 'enc',
      REDIS_URL: 'redis://...',
      PATH: '/usr/bin',
      NODE_ENV: 'test',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('removes OWNPILOT_ variables', () => {
    const env = createSanitizedEnv('unknown');
    expect(env.OWNPILOT_SECRET).toBeUndefined();
  });

  it('removes DATABASE_ variables', () => {
    const env = createSanitizedEnv('unknown');
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it('removes JWT_SECRET', () => {
    const env = createSanitizedEnv('unknown');
    expect(env.JWT_SECRET).toBeUndefined();
  });

  it('removes SESSION_SECRET', () => {
    const env = createSanitizedEnv('unknown');
    expect(env.SESSION_SECRET).toBeUndefined();
  });

  it('removes ADMIN_KEY', () => {
    const env = createSanitizedEnv('unknown');
    expect(env.ADMIN_KEY).toBeUndefined();
  });

  it('removes CLAUDECODE and CLAUDE_CODE', () => {
    const env = createSanitizedEnv('unknown');
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CODE).toBeUndefined();
  });

  it('keeps non-sensitive variables', () => {
    const env = createSanitizedEnv('unknown');
    expect(env.PATH).toBe('/usr/bin');
    expect(env.NODE_ENV).toBe('test');
  });

  it('strips third-party provider keys, cloud creds, and other secrets', () => {
    const env = createSanitizedEnv('unknown');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(env.SMTP_PASS).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.ENCRYPTION_KEY).toBeUndefined();
    expect(env.REDIS_URL).toBeUndefined();
  });

  it('re-injects the target provider key even when an ambient one was stripped', () => {
    // ANTHROPIC_API_KEY is present in the ambient env and gets stripped, but the
    // explicitly-resolved key for this provider must still be injected.
    const env = createSanitizedEnv('claude-code', 'sk-anthropic-resolved');
    expect(env.ANTHROPIC_API_KEY).toBe('sk-anthropic-resolved');
  });

  it('injects API key for claude-code provider', () => {
    const env = createSanitizedEnv('claude-code', 'my-api-key');
    expect(env.ANTHROPIC_API_KEY).toBe('my-api-key');
  });

  it('injects API key for codex provider', () => {
    const env = createSanitizedEnv('codex', 'codex-key');
    expect(env.CODEX_API_KEY).toBe('codex-key');
  });

  it('injects API key for gemini-cli provider', () => {
    const env = createSanitizedEnv('gemini-cli', 'gemini-key');
    expect(env.GEMINI_API_KEY).toBe('gemini-key');
  });

  it('uses apiKeyEnvVar override when provided', () => {
    const env = createSanitizedEnv('custom-provider', 'key-value', 'CUSTOM_API_KEY');
    expect(env.CUSTOM_API_KEY).toBe('key-value');
  });

  it('does not inject key when no apiKey provided', () => {
    const env = createSanitizedEnv('claude-code');
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('does not inject key for unknown non-builtin provider without override', () => {
    const env = createSanitizedEnv('some-unknown-provider', 'key');
    // isBuiltinProvider returns false → no envVarName → key not injected
    expect(Object.values(env)).not.toContain('key');
  });
});

// ============================================================================
// spawnCliProcess
// ============================================================================

describe('spawnCliProcess', () => {
  const defaultOptions = {
    env: { PATH: '/usr/bin' },
    timeout: 5000,
  };

  it('resolves with stdout, stderr, and exitCode on success', async () => {
    const proc = createMockProc({ stdoutData: ['hello world'], exitCode: 0 });
    mockSpawn.mockReturnValue(proc);

    const result = await spawnCliProcess('echo', ['hello world'], defaultOptions);
    expect(result.stdout).toBe('hello world');
    expect(result.exitCode).toBe(0);
  });

  it('captures stderr output', async () => {
    const proc = createMockProc({ stderrData: ['error msg'], exitCode: 1 });
    mockSpawn.mockReturnValue(proc);

    const result = await spawnCliProcess('cmd', [], defaultOptions);
    expect(result.stderr).toBe('error msg');
    expect(result.exitCode).toBe(1);
  });

  it('uses exitCode 1 when process closes with null code', async () => {
    const proc = createMockProc({ exitCode: -1 });
    // Override to emit null code
    setImmediate(() => proc.emit('close', null));
    const realProc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: ReturnType<typeof vi.fn>;
      killed: boolean;
    };
    realProc.stdout = new EventEmitter();
    realProc.stderr = new EventEmitter();
    realProc.killed = false;
    realProc.kill = vi.fn();
    mockSpawn.mockReturnValue(realProc);
    setImmediate(() => realProc.emit('close', null));

    const result = await spawnCliProcess('cmd', [], defaultOptions);
    expect(result.exitCode).toBe(1);
  });

  it('rejects when process emits error event', async () => {
    const proc = createMockProc({ error: new Error('ENOENT: command not found') });
    mockSpawn.mockReturnValue(proc);

    await expect(spawnCliProcess('nonexistent', [], defaultOptions)).rejects.toThrow('ENOENT');
  });

  it('passes cwd and env to spawn', () => {
    const proc = createMockProc({ exitCode: 0 });
    mockSpawn.mockReturnValue(proc);

    spawnCliProcess('cmd', ['arg1'], {
      cwd: '/tmp/work',
      env: { MY_VAR: 'value' },
      timeout: 1000,
    });

    expect(mockSpawn).toHaveBeenCalledWith(
      'cmd',
      ['arg1'],
      expect.objectContaining({
        cwd: '/tmp/work',
        env: { MY_VAR: 'value' },
      })
    );
  });

  it('exports MAX_OUTPUT_SIZE constant', () => {
    expect(MAX_OUTPUT_SIZE).toBe(1_048_576);
  });

  // ── Timeout path ──────────────────────────────────────────────────────────

  it('rejects with timeout error when process exceeds timeout', async () => {
    vi.useFakeTimers();

    // Create proc that never auto-emits close
    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: ReturnType<typeof vi.fn>;
      killed: boolean;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = false;
    // SIGTERM kills immediately so close handler sees killed=true
    proc.kill = vi.fn((signal?: string) => {
      if (!signal || signal === 'SIGTERM') {
        proc.killed = true;
      }
    });
    mockSpawn.mockReturnValue(proc);

    const promise = spawnCliProcess('slow-cmd', [], { env: {}, timeout: 1000 });

    // Advance past the timeout to fire the timer
    await vi.advanceTimersByTimeAsync(1100);

    // Now process closes (after kill)
    proc.emit('close', 0);

    await expect(promise).rejects.toThrow('Process timed out after 1000ms');
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');

    vi.useRealTimers();
  });

  it('sends SIGKILL when proc.killed is still false after SIGTERM grace period', async () => {
    vi.useFakeTimers();

    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: ReturnType<typeof vi.fn>;
      killed: boolean;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = false; // Stays false even after SIGTERM
    proc.kill = vi.fn(); // Does NOT set proc.killed = true
    mockSpawn.mockReturnValue(proc);

    const promise = spawnCliProcess('stubborn', [], { env: {}, timeout: 500 });

    // Advance past the initial timeout (fires SIGTERM + schedules inner setTimeout)
    await vi.advanceTimersByTimeAsync(600);
    // Advance past the 5s SIGKILL grace period
    await vi.advanceTimersByTimeAsync(5100);

    // Now close
    proc.emit('close', null);

    await expect(promise).rejects.toThrow('timed out');
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');

    vi.useRealTimers();
  });

  it('sends SIGKILL to a child that traps SIGTERM even though proc.killed is true', async () => {
    // Regression (F602): Node sets `proc.killed = true` once SIGTERM is delivered,
    // even if the child ignores it. Checking `proc.killed` skipped the SIGKILL and
    // the promise never settled.
    vi.useFakeTimers();

    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: ReturnType<typeof vi.fn>;
      killed: boolean;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = false;
    proc.kill = vi.fn((signal?: string) => {
      proc.killed = true; // signal delivered; process still running unless SIGKILL
      if (signal === 'SIGKILL') {
        queueMicrotask(() => {
          proc.emit('exit', null, 'SIGKILL');
          proc.emit('close', null, 'SIGKILL');
        });
      }
      return true;
    });
    mockSpawn.mockReturnValue(proc);

    const promise = spawnCliProcess('traps-sigterm', [], { env: {}, timeout: 500 });
    const settled = promise.catch((e: Error) => e.message);

    await vi.advanceTimersByTimeAsync(600);
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(5000);

    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
    await expect(settled).resolves.toBe('Process timed out after 500ms');

    vi.useRealTimers();
  });

  it('does not SIGKILL a child that already exited during the grace period', async () => {
    vi.useFakeTimers();

    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: ReturnType<typeof vi.fn>;
      killed: boolean;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = false;
    proc.kill = vi.fn(() => {
      proc.killed = true;
      return true;
    });
    mockSpawn.mockReturnValue(proc);

    const settled = spawnCliProcess('slow-exit', [], { env: {}, timeout: 500 }).catch(
      (e: Error) => e.message
    );
    await vi.advanceTimersByTimeAsync(600);
    proc.emit('exit', 0, null); // exited; 'close' still pending on open stdio
    await vi.advanceTimersByTimeAsync(5000);

    expect(proc.kill).not.toHaveBeenCalledWith('SIGKILL');
    proc.emit('close', 0, null);
    await expect(settled).resolves.toBe('Process timed out after 500ms');

    vi.useRealTimers();
  });
});
