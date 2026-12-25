import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getPlatform,
  isKeychainAvailable,
  storeSecret,
  retrieveSecret,
  deleteSecret,
  hasSecret,
} from './keychain.js';

// ---------------------------------------------------------------------------
// Hoisted mock (available before vi.mock factories run)
// ---------------------------------------------------------------------------
const { asyncMock } = vi.hoisted(() => ({
  asyncMock: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
}));

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('node:os', () => ({
  platform: vi.fn().mockReturnValue('darwin'),
}));

vi.mock('node:child_process', () => ({
  exec: vi.fn(),
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

// promisify is called at module load for exec and execFile
vi.mock('node:util', () => ({
  promisify: () => asyncMock,
}));

vi.mock('./derive.js', () => ({
  toBase64: vi.fn().mockImplementation((data: Uint8Array) => Buffer.from(data).toString('base64')),
  fromBase64: vi
    .fn()
    .mockImplementation((b64: string) => new Uint8Array(Buffer.from(b64, 'base64'))),
}));

// Mock node:fs for win32 tests
const mockReadFileSync = vi.fn();
const mockWriteFileSync = vi.fn();
const mockMkdirSync = vi.fn();
const mockExistsSync = vi.fn().mockReturnValue(false);
const mockUnlinkSync = vi.fn();

vi.mock('node:fs', () => ({
  readFileSync: (...args: unknown[]) => mockReadFileSync(...args),
  writeFileSync: (...args: unknown[]) => mockWriteFileSync(...args),
  mkdirSync: (...args: unknown[]) => mockMkdirSync(...args),
  existsSync: (...args: unknown[]) => mockExistsSync(...args),
  unlinkSync: (...args: unknown[]) => mockUnlinkSync(...args),
}));

// Helper to create a mock child process for spawnAsync tests
function createMockProcess(exitCode: number, stdoutData: string = '', stderrData: string = '') {
  const { EventEmitter } = require('events');
  const proc = new EventEmitter();
  const stdinEmitter = new EventEmitter();
  (stdinEmitter as any).write = vi.fn();
  (stdinEmitter as any).end = vi.fn();
  const stdoutEmitter = new EventEmitter();
  const stderrEmitter = new EventEmitter();
  (proc as any).stdin = stdinEmitter;
  (proc as any).stdout = stdoutEmitter;
  (proc as any).stderr = stderrEmitter;
  // Emit data and close on next tick
  process.nextTick(() => {
    if (stdoutData) stdoutEmitter.emit('data', Buffer.from(stdoutData));
    if (stderrData) stderrEmitter.emit('data', Buffer.from(stderrData));
    proc.emit('close', exitCode);
  });
  return proc;
}

// ---------------------------------------------------------------------------
// getPlatform
// ---------------------------------------------------------------------------
describe('getPlatform', () => {
  let osMock: typeof import('node:os');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
  });

  it('returns darwin on macOS', () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    expect(getPlatform()).toBe('darwin');
  });

  it('returns linux on Linux', () => {
    vi.mocked(osMock.platform).mockReturnValue('linux');
    expect(getPlatform()).toBe('linux');
  });

  it('returns win32 on Windows', () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    expect(getPlatform()).toBe('win32');
  });

  it('returns unsupported for other platforms', () => {
    vi.mocked(osMock.platform).mockReturnValue('freebsd' as NodeJS.Platform);
    expect(getPlatform()).toBe('unsupported');
  });

  it('returns unsupported for aix', () => {
    vi.mocked(osMock.platform).mockReturnValue('aix');
    expect(getPlatform()).toBe('unsupported');
  });
});

// ---------------------------------------------------------------------------
// isKeychainAvailable
// ---------------------------------------------------------------------------
describe('isKeychainAvailable', () => {
  let osMock: typeof import('node:os');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
  });

  it('returns true on darwin when security exists', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    expect(await isKeychainAvailable()).toBe(true);
  });

  it('returns true on win32', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    expect(await isKeychainAvailable()).toBe(true);
  });

  it('returns false for unsupported platform', async () => {
    vi.mocked(osMock.platform).mockReturnValue('freebsd' as NodeJS.Platform);
    expect(await isKeychainAvailable()).toBe(false);
  });

  it('returns false when command not found', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    asyncMock.mockRejectedValueOnce(new Error('not found'));
    expect(await isKeychainAvailable()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// storeSecret
// ---------------------------------------------------------------------------
describe('storeSecret', () => {
  let osMock: typeof import('node:os');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
  });

  it('returns ok on darwin', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    const secret = new Uint8Array([1, 2, 3]);
    const result = await storeSecret(secret, { service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
  });

  it('returns error on unsupported platform', async () => {
    vi.mocked(osMock.platform).mockReturnValue('freebsd' as NodeJS.Platform);
    const secret = new Uint8Array([1, 2, 3]);
    const result = await storeSecret(secret, { service: 'test', account: 'test' });
    expect(result.ok).toBe(false);
  });

  it('uses default config when no config provided', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    const secret = new Uint8Array([1, 2, 3]);
    const result = await storeSecret(secret);
    expect(result.ok).toBe(true);
  });

  it('handles command failure on darwin', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    // First call (delete-generic-password) can fail, second (add) fails
    asyncMock
      .mockRejectedValueOnce(new Error('not found')) // delete ok to fail
      .mockRejectedValueOnce(new Error('command failed')); // add fails
    const result = await storeSecret(new Uint8Array([1]));
    expect(result.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// retrieveSecret
// ---------------------------------------------------------------------------
describe('retrieveSecret', () => {
  let osMock: typeof import('node:os');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
  });

  it('returns null when stdout is empty on darwin', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    asyncMock.mockResolvedValueOnce({ stdout: '', stderr: '' });
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBeNull();
    }
  });

  it('returns decoded secret when found on darwin', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    const encoded = Buffer.from(new Uint8Array([1, 2, 3])).toString('base64');
    asyncMock.mockResolvedValueOnce({ stdout: encoded + '\n', stderr: '' });
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).not.toBeNull();
    }
  });

  it('returns error on unsupported platform', async () => {
    vi.mocked(osMock.platform).mockReturnValue('freebsd' as NodeJS.Platform);
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(false);
  });

  it('returns null when secret not found (command error)', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    asyncMock.mockRejectedValueOnce(new Error('could not be found'));
    const result = await retrieveSecret();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBeNull();
    }
  });

  it('uses default config when no config provided', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    const result = await retrieveSecret();
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// deleteSecret
// ---------------------------------------------------------------------------
describe('deleteSecret', () => {
  let osMock: typeof import('node:os');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
  });

  it('returns ok on darwin', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    const result = await deleteSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
  });

  it('returns error on unsupported platform', async () => {
    vi.mocked(osMock.platform).mockReturnValue('freebsd' as NodeJS.Platform);
    const result = await deleteSecret({ service: 'test', account: 'test' });
    // default case returns err(), which is NOT thrown, so catch doesn't apply
    expect(result.ok).toBe(false);
  });

  it('catches command failure and returns ok', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    asyncMock.mockRejectedValueOnce(new Error('not found'));
    const result = await deleteSecret({ service: 'test', account: 'test' });
    // The outer catch returns ok(undefined)
    expect(result.ok).toBe(true);
  });

  it('uses default config', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    const result = await deleteSecret();
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// hasSecret
// ---------------------------------------------------------------------------
describe('hasSecret', () => {
  let osMock: typeof import('node:os');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
  });

  it('returns false when retrieveSecret returns null', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    asyncMock.mockResolvedValueOnce({ stdout: '', stderr: '' });
    expect(await hasSecret({ service: 'test', account: 'test' })).toBe(false);
  });

  it('returns true when retrieveSecret returns a value', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    const encoded = Buffer.from(new Uint8Array([1, 2, 3])).toString('base64');
    asyncMock.mockResolvedValueOnce({ stdout: encoded, stderr: '' });
    expect(await hasSecret({ service: 'test', account: 'test' })).toBe(true);
  });

  it('returns false on unsupported platform', async () => {
    vi.mocked(osMock.platform).mockReturnValue('freebsd' as NodeJS.Platform);
    expect(await hasSecret()).toBe(false);
  });

  it('handles errors and returns false', async () => {
    vi.mocked(osMock.platform).mockReturnValue('darwin');
    asyncMock.mockRejectedValueOnce(new Error('keychain error'));
    expect(await hasSecret({ service: 'test', account: 'test' })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Platform-specific delete tests
// ---------------------------------------------------------------------------
describe('deleteSecret platform-specific', () => {
  let osMock: typeof import('node:os');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
  });

  it('deletes secret on linux', async () => {
    vi.mocked(osMock.platform).mockReturnValue('linux');
    const result = await deleteSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
  });

  it('deletes secret on win32', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    const result = await deleteSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
  });

  it('unlinks the win32 cred.dat file that storeSecret wrote', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    const result = await deleteSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    // deleteSecret must remove the DPAPI-protected file storeSecret writes —
    // `cmdkey /delete:` only clears a Credential Manager entry this module
    // never creates, which left the master key on disk after a "successful"
    // delete.
    expect(mockUnlinkSync).toHaveBeenCalledWith(
      `${process.env.LOCALAPPDATA ?? ''}\\OwnPilot\\cred.dat`
    );
  });

  it('handles linux delete failure gracefully', async () => {
    vi.mocked(osMock.platform).mockReturnValue('linux');
    asyncMock.mockRejectedValueOnce(new Error('secret not found'));
    const result = await deleteSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
  });

  it('handles win32 delete failure gracefully', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    // win32 deleteSecret is best-effort fs (unlinkSync) — it no longer shells
    // out via asyncMock, and an unlink failure must still resolve ok.
    mockUnlinkSync.mockImplementationOnce(() => {
      throw new Error('EPERM');
    });
    const result = await deleteSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    expect(mockUnlinkSync).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Platform-specific retrieve tests
// ---------------------------------------------------------------------------
describe('retrieveSecret platform-specific', () => {
  let osMock: typeof import('node:os');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    mockReadFileSync.mockReset();
    mockReadFileSync.mockReturnValue('');
    osMock = await import('node:os');
  });

  it('retrieves secret on linux', async () => {
    vi.mocked(osMock.platform).mockReturnValue('linux');
    const encoded = Buffer.from(new Uint8Array([1, 2, 3])).toString('base64');
    asyncMock.mockResolvedValueOnce({ stdout: encoded, stderr: '' });
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).not.toBeNull();
    }
  });

  it('returns null when secret not found on linux', async () => {
    vi.mocked(osMock.platform).mockReturnValue('linux');
    asyncMock.mockResolvedValueOnce({ stdout: '', stderr: '' });
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBeNull();
    }
  });

  it('handles linux retrieve failure', async () => {
    vi.mocked(osMock.platform).mockReturnValue('linux');
    asyncMock.mockRejectedValueOnce(new Error('command failed'));
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    // Generic errors return an error Result
    expect(result.ok).toBe(false);
  });

  it('handles win32 retrieve failure', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    mockReadFileSync.mockImplementationOnce(() => {
      throw new Error('file read error');
    });
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// storeSecret - Linux path
// ---------------------------------------------------------------------------
describe('storeSecret - Linux', () => {
  let osMock: typeof import('node:os');
  let cpMock: typeof import('node:child_process');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
    cpMock = await import('node:child_process');
  });

  it('stores secret on linux via spawnAsync', async () => {
    vi.mocked(osMock.platform).mockReturnValue('linux');
    // Mock spawn to return a mock process
    const mockProc = createMockProcess(0);
    vi.mocked(cpMock.spawn).mockReturnValue(mockProc as any);
    const result = await storeSecret(new Uint8Array([1, 2, 3]), {
      service: 'test',
      account: 'test',
    });
    expect(result.ok).toBe(true);
  });

  it('handles linux storeSecret spawn failure', async () => {
    vi.mocked(osMock.platform).mockReturnValue('linux');
    const mockProc = createMockProcess(1, 'error output');
    vi.mocked(cpMock.spawn).mockReturnValue(mockProc as any);
    const result = await storeSecret(new Uint8Array([1, 2, 3]), {
      service: 'test',
      account: 'test',
    });
    expect(result.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// storeSecret - Win32 path
// ---------------------------------------------------------------------------
describe('storeSecret - Win32', () => {
  let osMock: typeof import('node:os');
  let cpMock: typeof import('node:child_process');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
    cpMock = await import('node:child_process');
  });

  it('stores secret on win32 with DPAPI encryption', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    const mockProc = createMockProcess(0, 'encrypted-data');
    vi.mocked(cpMock.spawn).mockReturnValue(mockProc as any);
    const result = await storeSecret(new Uint8Array([1, 2, 3]), {
      service: 'test',
      account: 'test',
    });
    expect(result.ok).toBe(true);
  });

  it('falls back to plain base64 on win32 when DPAPI fails', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    const mockProc = createMockProcess(1, '', 'DPAPI error');
    vi.mocked(cpMock.spawn).mockReturnValue(mockProc as any);
    const result = await storeSecret(new Uint8Array([1, 2, 3]), {
      service: 'test',
      account: 'test',
    });
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// retrieveSecret - Win32 path
// ---------------------------------------------------------------------------
describe('retrieveSecret - Win32 DPAPI', () => {
  let osMock: typeof import('node:os');
  let cpMock: typeof import('node:child_process');

  beforeEach(async () => {
    vi.clearAllMocks();
    asyncMock.mockResolvedValue({ stdout: '', stderr: '' });
    osMock = await import('node:os');
    cpMock = await import('node:child_process');
  });

  it('retrieves secret on win32 with DPAPI decryption', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    const encoded = Buffer.from(new Uint8Array([1, 2, 3])).toString('base64');
    mockReadFileSync.mockReturnValueOnce('encrypted-content');
    const mockProc = createMockProcess(0, encoded);
    vi.mocked(cpMock.spawn).mockReturnValue(mockProc as any);
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).not.toBeNull();
    }
  });

  it('returns null when win32 DPAPI returns empty stdout', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    const mockProc = createMockProcess(0, '');
    vi.mocked(cpMock.spawn).mockReturnValue(mockProc as any);
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBeNull();
    }
  });

  it('falls back to plain base64 when DPAPI decryption fails on win32', async () => {
    vi.mocked(osMock.platform).mockReturnValue('win32');
    const encoded = Buffer.from(new Uint8Array([1, 2, 3])).toString('base64');
    mockReadFileSync.mockReturnValueOnce(encoded);
    const mockProc = createMockProcess(1, '', 'DPAPI error');
    vi.mocked(cpMock.spawn).mockReturnValue(mockProc as any);
    const result = await retrieveSecret({ service: 'test', account: 'test' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).not.toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// isKeychainAvailable - Linux
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Win32 DPAPI script contract (round 16 / F161)
// ---------------------------------------------------------------------------
// Windows PowerShell 5.1 does not load System.Security.dll by default, and
// `$input` is an automatic variable (assigning ReadToEnd() to it yields ""),
// so the previous scripts always failed and storeSecret silently wrote the
// master key to cred.dat in PLAINTEXT. Pin the parts that make DPAPI work.
describe('Win32 DPAPI PowerShell scripts', () => {
  let osMock: typeof import('node:os');
  let cpMock: typeof import('node:child_process');

  beforeEach(async () => {
    vi.clearAllMocks();
    osMock = await import('node:os');
    cpMock = await import('node:child_process');
    vi.mocked(osMock.platform).mockReturnValue('win32');
  });

  function expectWorkingDpapiScript(call: unknown[], method: 'Protect' | 'Unprotect'): void {
    const [cmd, args] = call as [string, string[]];
    expect(cmd).toBe('powershell');
    const script = args[args.length - 1]!;
    expect(script).toContain('Add-Type -AssemblyName System.Security');
    expect(script).toContain(`ProtectedData]::${method}(`);
    expect(script).not.toMatch(/\$input\s*=/i);
    expect(script.indexOf('Add-Type')).toBeLessThan(script.indexOf('ProtectedData'));
  }

  it('storeSecret loads System.Security and reads stdin into an ordinary variable', async () => {
    const proc = createMockProcess(0, 'protected-blob');
    vi.mocked(cpMock.spawn).mockReturnValue(proc as any);
    const secret = new Uint8Array([1, 2, 3]);

    const result = await storeSecret(secret);

    expect(result.ok).toBe(true);
    expectWorkingDpapiScript(vi.mocked(cpMock.spawn).mock.calls[0]!, 'Protect');
    expect((proc as any).stdin.write).toHaveBeenCalledWith(Buffer.from(secret).toString('base64'));
    expect(mockWriteFileSync).toHaveBeenCalledWith(
      expect.stringContaining('cred.dat'),
      'protected-blob',
      expect.anything()
    );
  });

  it('retrieveSecret loads System.Security and reads stdin into an ordinary variable', async () => {
    mockReadFileSync.mockReturnValueOnce('protected-blob');
    const encoded = Buffer.from(new Uint8Array([4, 5, 6])).toString('base64');
    const proc = createMockProcess(0, encoded);
    vi.mocked(cpMock.spawn).mockReturnValue(proc as any);

    const result = await retrieveSecret();

    expect(result.ok).toBe(true);
    if (result.ok) expect(Array.from(result.value!)).toEqual([4, 5, 6]);
    expectWorkingDpapiScript(vi.mocked(cpMock.spawn).mock.calls[0]!, 'Unprotect');
    expect((proc as any).stdin.write).toHaveBeenCalledWith('protected-blob');
  });
});
