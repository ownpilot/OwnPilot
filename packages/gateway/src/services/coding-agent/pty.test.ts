/**
 * CodingAgentPty Tests
 *
 * Tests runWithPty and spawnStreamingPty using a mocked node-pty module.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockTryImport, mockLog, mockSpawn } = vi.hoisted(() => ({
  mockTryImport: vi.fn(),
  mockLog: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  mockSpawn: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: (...args: unknown[]) => mockSpawn(...args),
}));

vi.mock('@ownpilot/core/tools', () => ({
  tryImport: mockTryImport,
  getLog: vi.fn(() => mockLog),
}));

vi.mock('../log.js', () => ({
  getLog: vi.fn(() => mockLog),
}));

import { runWithPty, spawnStreamingPty, resolveCommand } from './pty.js';

// ---------------------------------------------------------------------------
// resolveCommand — Windows cmd.exe quoting (CODING-AGENT-WIN-INJECT)
// ---------------------------------------------------------------------------

describe('resolveCommand', () => {
  it('passes command/args through unchanged on non-Windows', () => {
    expect(resolveCommand('claude', ['-p', 'fix & calc'], false)).toEqual({
      file: 'claude',
      args: ['-p', 'fix & calc'],
    });
  });

  it('quotes every token on Windows so cmd metacharacters are literal (no injection)', () => {
    const r = resolveCommand('claude', ['-p', 'fix & calc.exe'], true);
    expect(r.file).toBe('cmd.exe');
    // Outer-wrapped + each token quoted → the `&` lives inside quotes and is inert.
    expect(r.args).toEqual(['/c', '""claude" "-p" "fix & calc.exe""']);
  });

  it('keeps a multi-word prompt as a single quoted token on Windows', () => {
    const r = resolveCommand('claude', ['-p', 'fix the bug'], true);
    expect(r.args[1]).toBe('""claude" "-p" "fix the bug""');
  });

  it('escapes embedded double quotes on Windows', () => {
    const r = resolveCommand('app', ['say "hi"'], true);
    expect(r.args[1]).toBe('""app" "say ""hi""""');
  });

  it('neutralizes pipe/redirect/chaining metacharacters on Windows', () => {
    const r = resolveCommand('tool', ['a | b > c & d'], true);
    expect(r.args[1]).toBe('""tool" "a | b > c & d""');
  });
});

// ---------------------------------------------------------------------------
// PTY Mock Helpers
// ---------------------------------------------------------------------------

function makeMockProc(
  _overrides: Partial<{
    onDataFn: (data: string) => void;
    onExitFn: (e: { exitCode: number; signal?: number }) => void;
    throwOnSpawn: boolean;
  }> = {}
) {
  let dataCallback: ((data: string) => void) | null = null;
  let exitCallback: ((e: { exitCode: number; signal?: number }) => void) | null = null;

  const proc = {
    pid: 12345,
    onData: vi.fn((cb: (data: string) => void) => {
      dataCallback = cb;
      return { dispose: vi.fn() };
    }),
    onExit: vi.fn((cb: (e: { exitCode: number; signal?: number }) => void) => {
      exitCallback = cb;
      return { dispose: vi.fn() };
    }),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    // Helpers to simulate output and exit from test
    _emitData: (data: string) => dataCallback?.(data),
    _emitExit: (exitCode: number, signal?: number) => exitCallback?.({ exitCode, signal }),
  };

  return proc;
}

function makePtyModule(proc: ReturnType<typeof makeMockProc>, throwOnSpawn = false) {
  return {
    spawn: vi.fn(() => {
      if (throwOnSpawn) throw new Error('spawn error');
      return proc;
    }),
  };
}

// ---------------------------------------------------------------------------
// runWithPty
// ---------------------------------------------------------------------------

describe('runWithPty', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('throws when node-pty is not available', async () => {
    mockTryImport.mockRejectedValue(new Error('Module not found'));
    await expect(runWithPty('echo', ['hello'])).rejects.toThrow('node-pty is not installed');
  });

  it('resolves with output and exit code 0', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));

    const resultPromise = runWithPty('echo', ['hello']);
    // Let runWithPty's async continuation run and register proc callbacks
    await Promise.resolve();

    proc._emitData('hello world\n');
    proc._emitExit(0);

    const result = await resultPromise;
    expect(result.output).toBe('hello world');
    expect(result.exitCode).toBe(0);
  });

  it('strips ANSI escape codes from output', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));

    const resultPromise = runWithPty('echo', ['hello']);
    await Promise.resolve();

    // ANSI color code + text
    proc._emitData('\u001B[32mgreen text\u001B[0m');
    proc._emitExit(0);

    const result = await resultPromise;
    expect(result.output).toBe('green text');
    expect(result.output).not.toContain('\u001B');
  });

  it('resolves with non-zero exit code', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));

    const resultPromise = runWithPty('failing-cmd', []);
    await Promise.resolve();

    proc._emitData('error output');
    proc._emitExit(1);

    const result = await resultPromise;
    expect(result.exitCode).toBe(1);
    expect(result.output).toBe('error output');
  });

  it('rejects when PTY spawn throws', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc, true));

    await expect(runWithPty('bad-cmd', [])).rejects.toThrow('Failed to spawn PTY process');
  });

  it('accumulates multiple data chunks', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));

    const resultPromise = runWithPty('echo', ['hello']);
    await Promise.resolve();

    proc._emitData('chunk1 ');
    proc._emitData('chunk2 ');
    proc._emitData('chunk3');
    proc._emitExit(0);

    const result = await resultPromise;
    expect(result.output).toBe('chunk1 chunk2 chunk3');
  });

  it('passes cwd and cols/rows to pty spawn', async () => {
    const proc = makeMockProc();
    const ptyMod = makePtyModule(proc);
    mockTryImport.mockResolvedValue(ptyMod);

    const resultPromise = runWithPty('echo', ['hello'], { cwd: '/workspace', cols: 80, rows: 24 });
    await Promise.resolve();
    proc._emitExit(0);
    await resultPromise;

    expect(ptyMod.spawn).toHaveBeenCalledWith(
      expect.any(String),
      // args form is platform-dependent (string on Windows); covered below
      expect.anything(),
      expect.objectContaining({ cwd: '/workspace', cols: 80, rows: 24 })
    );
  });

  it('uses default cols=120 and rows=40 when not specified', async () => {
    const proc = makeMockProc();
    const ptyMod = makePtyModule(proc);
    mockTryImport.mockResolvedValue(ptyMod);

    const resultPromise = runWithPty('echo', []);
    await Promise.resolve();
    proc._emitExit(0);
    await resultPromise;

    expect(ptyMod.spawn).toHaveBeenCalledWith(
      expect.any(String),
      // args form is platform-dependent (string on Windows); covered below
      expect.anything(),
      expect.objectContaining({ cols: 120, rows: 40 })
    );
  });
});

// ---------------------------------------------------------------------------
// spawnStreamingPty
// ---------------------------------------------------------------------------

describe('spawnStreamingPty', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('throws when node-pty is not available', async () => {
    mockTryImport.mockRejectedValue(new Error('Module not found'));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };
    await expect(spawnStreamingPty('cmd', [], {}, callbacks)).rejects.toThrow(
      'node-pty is not installed'
    );
  });

  it('returns a PtyHandle with pid, write, resize, kill, dispose', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };

    const handle = await spawnStreamingPty('cmd', ['arg1'], {}, callbacks);

    expect(handle.pid).toBe(12345);
    expect(typeof handle.write).toBe('function');
    expect(typeof handle.resize).toBe('function');
    expect(typeof handle.kill).toBe('function');
    expect(typeof handle.dispose).toBe('function');
  });

  it('calls onData callback when proc emits data', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };

    await spawnStreamingPty('cmd', [], {}, callbacks);
    proc._emitData('raw \u001B[32mdata\u001B[0m');

    expect(callbacks.onData).toHaveBeenCalledWith('raw \u001B[32mdata\u001B[0m');
  });

  it('does NOT strip ANSI in streaming mode', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };

    await spawnStreamingPty('cmd', [], {}, callbacks);
    proc._emitData('\u001B[32mgreen\u001B[0m');

    // ANSI should be preserved (not stripped)
    expect(callbacks.onData).toHaveBeenCalledWith(expect.stringContaining('\u001B'));
  });

  it('calls onExit when process exits', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };

    await spawnStreamingPty('cmd', [], {}, callbacks);
    proc._emitExit(0);

    expect(callbacks.onExit).toHaveBeenCalledWith(0, undefined);
  });

  it('handle.write() delegates to proc.write()', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };

    const handle = await spawnStreamingPty('cmd', [], {}, callbacks);
    handle.write('input data\r');

    expect(proc.write).toHaveBeenCalledWith('input data\r');
  });

  it('handle.resize() delegates to proc.resize()', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };

    const handle = await spawnStreamingPty('cmd', [], {}, callbacks);
    handle.resize(100, 30);

    expect(proc.resize).toHaveBeenCalledWith(100, 30);
  });

  it('handle.kill() delegates to proc.kill()', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };

    const handle = await spawnStreamingPty('cmd', [], {}, callbacks);
    handle.kill('SIGTERM');

    // node-pty on Windows rejects any signal argument (see platform tests below)
    if (process.platform === 'win32') expect(proc.kill).toHaveBeenCalledWith();
    else expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('throws when PTY spawn fails', async () => {
    const proc = makeMockProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc, true));
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };

    await expect(spawnStreamingPty('bad', [], {}, callbacks)).rejects.toThrow();
  });

  it('passes cwd and env to pty spawn', async () => {
    const proc = makeMockProc();
    const ptyMod = makePtyModule(proc);
    mockTryImport.mockResolvedValue(ptyMod);
    const callbacks = { onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() };
    const env = { PATH: '/usr/bin', HOME: '/home/user' };

    await spawnStreamingPty('cmd', [], { cwd: '/home', env }, callbacks);

    expect(ptyMod.spawn).toHaveBeenCalledWith(
      expect.any(String),
      // args form is platform-dependent (string on Windows); covered below
      expect.anything(),
      expect.objectContaining({ cwd: '/home', env })
    );
  });
});

// ---------------------------------------------------------------------------
// Platform-specific node-pty handling
// ---------------------------------------------------------------------------

/** Re-import pty.ts with process.platform stubbed (IS_WINDOWS is read at load). */
async function loadPtyFor(platform: NodeJS.Platform): Promise<typeof import('./pty.js')> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    vi.resetModules();
    return await import('./pty.js');
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
}

/** node-pty's WindowsTerminal.kill(): any signal argument throws. */
function makeWindowsPtyProc() {
  const proc = makeMockProc();
  proc.kill.mockImplementation((signal?: string) => {
    if (signal) throw new Error('Signals not supported on windows.');
  });
  return proc;
}

const noopCallbacks = () => ({ onData: vi.fn(), onExit: vi.fn(), onError: vi.fn() });

describe('node-pty on Windows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes the quoted cmd.exe command line as one string (node-pty re-escapes arrays)', async () => {
    const { spawnStreamingPty: spawnWin } = await loadPtyFor('win32');
    const proc = makeWindowsPtyProc();
    const ptyMod = makePtyModule(proc);
    mockTryImport.mockResolvedValue(ptyMod);

    await spawnWin('claude', ['-p', 'fix & calc'], {}, noopCallbacks());

    const [file, args, opts] = ptyMod.spawn.mock.calls[0] as unknown as [string, unknown, object];
    expect(file).toBe('cmd.exe');
    expect(args).toBe('/c ""claude" "-p" "fix & calc""');
    expect(opts).not.toHaveProperty('windowsVerbatimArguments');
  });

  it('runWithPty also passes the command line as one string', async () => {
    const { runWithPty: runWin } = await loadPtyFor('win32');
    const proc = makeWindowsPtyProc();
    const ptyMod = makePtyModule(proc);
    mockTryImport.mockResolvedValue(ptyMod);

    const done = runWin('codex', ['exec', 'a b']);
    await vi.waitFor(() => expect(ptyMod.spawn).toHaveBeenCalled());
    proc._emitExit(0);
    await done;

    expect((ptyMod.spawn.mock.calls[0] as unknown[])[1]).toBe('/c ""codex" "exec" "a b""');
  });

  it('handle.kill(signal) kills once, without a signal, so the CLI actually dies', async () => {
    const { spawnStreamingPty: spawnWin } = await loadPtyFor('win32');
    const proc = makeWindowsPtyProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));

    const handle = await spawnWin('cmd', [], {}, noopCallbacks());
    handle.kill('SIGTERM');
    // A second kill (stop()'s SIGKILL escalation) must not reach node-pty again.
    handle.kill('SIGKILL');

    expect(proc.kill.mock.calls).toEqual([[]]);
  });

  it('session timeout kills the process once without a signal (escalation is a no-op)', async () => {
    vi.useFakeTimers();
    const { spawnStreamingPty: spawnWin } = await loadPtyFor('win32');
    const proc = makeWindowsPtyProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));
    const callbacks = noopCallbacks();

    await spawnWin('cmd', [], { timeout: 1000 }, callbacks);
    vi.advanceTimersByTime(1000);
    expect(callbacks.onError).toHaveBeenCalledWith('Process timed out after 1000ms');
    vi.advanceTimersByTime(5000);

    expect(proc.kill.mock.calls).toEqual([[]]);
  });

  it('runWithPty timeout kills without a signal', async () => {
    vi.useFakeTimers();
    const { runWithPty: runWin } = await loadPtyFor('win32');
    const proc = makeWindowsPtyProc();
    mockTryImport.mockResolvedValue(makePtyModule(proc));

    const settled = runWin('cmd', [], { timeout: 1000 }).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(1000);
    proc._emitExit(1);

    expect(await settled).toBeInstanceOf(Error);
    expect(proc.kill.mock.calls).toEqual([[]]);
  });

  it('on POSIX keeps the args array and forwards the signal', async () => {
    const { spawnStreamingPty: spawnPosix } = await loadPtyFor('linux');
    const proc = makeMockProc();
    const ptyMod = makePtyModule(proc);
    mockTryImport.mockResolvedValue(ptyMod);

    const handle = await spawnPosix('claude', ['-p', 'x y'], {}, noopCallbacks());
    handle.kill('SIGTERM');

    expect((ptyMod.spawn.mock.calls[0] as unknown[])[1]).toEqual(['-p', 'x y']);
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
  });
});

// ---------------------------------------------------------------------------
// spawnStreamingProcess — timeout escalation
// ---------------------------------------------------------------------------

/** A child that ignores SIGTERM; kill() flips `killed` the way Node does. */
function makeStubbornChild() {
  const child = Object.assign(new EventEmitter(), {
    pid: 4242,
    killed: false,
    exitCode: null as number | null,
    signalCode: null as string | null,
    stdin: { write: vi.fn() },
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(),
  });
  child.kill.mockImplementation((signal: string) => {
    child.killed = true; // Node: set once the signal is SENT, not when the child dies
    if (signal === 'SIGKILL') child.signalCode = 'SIGKILL';
    return true;
  });
  return child;
}

describe('spawnStreamingProcess timeout escalation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('escalates to SIGKILL when the CLI ignores SIGTERM (child.killed is already true)', async () => {
    const { spawnStreamingProcess } = await loadPtyFor('linux');
    const child = makeStubbornChild();
    mockSpawn.mockReturnValue(child);
    const callbacks = noopCallbacks();

    spawnStreamingProcess('cli', [], { timeout: 1000 }, callbacks);
    vi.advanceTimersByTime(1000);
    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
    vi.advanceTimersByTime(5000);

    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
  });

  it('does not SIGKILL a child that already exited after SIGTERM', async () => {
    const { spawnStreamingProcess } = await loadPtyFor('linux');
    const child = makeStubbornChild();
    child.kill.mockImplementation(() => {
      child.killed = true;
      child.signalCode = 'SIGTERM'; // exited on SIGTERM
      return true;
    });
    mockSpawn.mockReturnValue(child);

    spawnStreamingProcess('cli', [], { timeout: 1000 }, noopCallbacks());
    vi.advanceTimersByTime(6000);

    expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
  });
});
