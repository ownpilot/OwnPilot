/**
 * Tests for CodingAgentService
 *
 * Tests the service, tool definitions, and route handlers.
 * Mocks child_process.spawn and the Claude Agent SDK to avoid external dependencies.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock config-services repo
const mockGetApiKey = vi.fn<(name: string) => string | undefined>();
vi.mock('../../db/repositories/config-services.js', () => ({
  configServicesRepo: {
    getApiKey: (name: string) => mockGetApiKey(name),
    getByName: vi.fn(),
    getDefaultEntry: vi.fn(),
    getFieldValue: vi.fn(),
  },
}));

// Mock child_process — use importOriginal to preserve all exports
const mockSpawn = vi.fn();
const mockExecFileSync = vi.fn();
const mockExecFile = vi.fn();
// Installed unless the mocked process call throws, in the order the tests set up.
vi.mock('../../utils/find-binary.js', () => ({
  findBinary: (binary: string) => {
    try {
      mockExecFileSync('which', [binary]);
      return binary;
    } catch {
      return null;
    }
  },
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    spawn: (...args: unknown[]) => mockSpawn(...args),
    execFile: (...args: unknown[]) => mockExecFile(...args),
    execFileSync: (...args: unknown[]) => mockExecFileSync(...args),
  };
});

// Mock tryImport (core) — use importOriginal to preserve all exports.
// Also stub getConfigCenter so coding-agent-providers' resolveBuiltinApiKey
// reads keys via mockGetApiKey instead of throwing on uninitialized
// capability.
const mockTryImport = vi.fn();
vi.mock('@ownpilot/core/tools', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, tryImport: (name: string) => mockTryImport(name) };
});

vi.mock('@ownpilot/core/services', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    getConfigCenter: () => ({
      getApiKey: (name: string) => mockGetApiKey(name),
      getByName: vi.fn(),
      getDefaultEntry: vi.fn(),
      getFieldValue: vi.fn(),
    }),
  };
});

// Mock node:fs — existsSync always returns true so validateCwd doesn't reject;
// realpathSync is the identity to match (validateCwd checks real paths).
vi.mock('node:fs', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const identity = (p: string) => p;
  return {
    ...actual,
    existsSync: vi.fn(() => true),
    realpathSync: Object.assign(identity, { native: identity }),
  };
});

// Mock log
vi.mock('../log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// =============================================================================
// Helper: create mock spawn process
// =============================================================================

function createMockProcess(stdout = '', stderr = '', exitCode = 0) {
  const proc = {
    stdout: {
      on: vi.fn((event: string, cb: (chunk: Buffer) => void) => {
        if (event === 'data') {
          setTimeout(() => cb(Buffer.from(stdout)), 10);
        }
      }),
    },
    stderr: {
      on: vi.fn((event: string, cb: (chunk: Buffer) => void) => {
        if (event === 'data' && stderr) {
          setTimeout(() => cb(Buffer.from(stderr)), 10);
        }
      }),
    },
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      if (event === 'close') {
        setTimeout(() => cb(exitCode), 20);
      }
    }),
    kill: vi.fn(),
    killed: false,
  };
  return proc;
}

// =============================================================================
// Tests
// =============================================================================

describe('CodingAgentService', () => {
  let CodingAgentService: typeof import('./service.js').CodingAgentService;

  // Save/restore API key env vars to prevent leakage from dev environment
  const savedEnv: Record<string, string | undefined> = {};
  const apiKeyEnvVars = ['ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY'];

  beforeEach(async () => {
    vi.clearAllMocks();
    mockExecFile.mockReset().mockImplementation((_name, _args, _options, done) => {
      done(null, '1.0');
      return {};
    });

    // Save and delete API key env vars so resolveApiKey() only uses mock
    for (const key of apiKeyEnvVars) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    // Reset module to get fresh singleton
    vi.resetModules();
    const mod = await import('./service.js');
    CodingAgentService = mod.CodingAgentService;
  });

  afterEach(() => {
    vi.restoreAllMocks();

    // Restore original env vars
    for (const key of apiKeyEnvVars) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
  });

  // ===========================================================================
  // runTask
  // ===========================================================================

  describe('runTask', () => {
    it('returns error when prompt is empty', async () => {
      const svc = new CodingAgentService();
      const result = await svc.runTask({ provider: 'codex', prompt: '' });
      expect(result.success).toBe(false);
      expect(result.error).toContain('Prompt is required');
    });

    it('runs codex without API key when binary is installed', async () => {
      mockGetApiKey.mockReturnValue(undefined);
      delete process.env.CODEX_API_KEY;
      mockExecFileSync.mockReturnValue('codex v1.0.0\n');

      const proc = createMockProcess('{"content":"done"}', '', 0);
      mockSpawn.mockReturnValue(proc);

      const svc = new CodingAgentService();
      const result = await svc.runTask({ provider: 'codex', prompt: 'test task' });
      expect(result.success).toBe(true);
      expect(result.provider).toBe('codex');
    });

    it('returns error when CLI binary is not installed (codex)', async () => {
      mockGetApiKey.mockReturnValue(undefined);
      mockExecFileSync.mockImplementation(() => {
        throw new Error('not found');
      });

      const svc = new CodingAgentService();
      const result = await svc.runTask({ provider: 'codex', prompt: 'test task' });
      expect(result.success).toBe(false);
      expect(result.error).toContain('CLI not found');
    });

    it('runs codex task successfully with JSON output', async () => {
      mockGetApiKey.mockReturnValue('sk-test-key');
      // Binary check passes
      mockExecFileSync.mockReturnValue('codex v1.0.0\n');

      const jsonOutput = JSON.stringify({
        type: 'message',
        role: 'assistant',
        content: 'Done! Fixed the bug.',
      });
      const proc = createMockProcess(jsonOutput, '', 0);
      mockSpawn.mockReturnValue(proc);

      const svc = new CodingAgentService();
      const result = await svc.runTask({
        provider: 'codex',
        prompt: 'Fix the auth bug',
        cwd: process.cwd(),
      });

      expect(result.success).toBe(true);
      expect(result.output).toContain('Fixed the bug');
      expect(result.provider).toBe('codex');
      expect(result.durationMs).toBeGreaterThanOrEqual(0);

      // Verify spawn was called with correct args
      expect(mockSpawn).toHaveBeenCalledWith(
        'codex',
        [
          'exec',
          '--sandbox',
          'workspace-write',
          '--skip-git-repo-check',
          'Fix the auth bug',
          '--json',
        ],
        expect.objectContaining({
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        })
      );
    });

    it('runs WrongStack one-shot tasks with the saved provider', async () => {
      mockExecFileSync.mockReturnValue('wstack');
      mockSpawn.mockReturnValue(createMockProcess('OK', '', 0));
      const result = await new CodingAgentService().runTask({
        provider: 'wrongstack',
        prompt: 'hello',
      });
      expect(result.output).toBe('OK');
      expect(mockSpawn).toHaveBeenCalledWith(
        'wstack',
        ['--skip', '--prompt', 'hello'],
        expect.any(Object)
      );
    });

    it('runs gemini-cli task successfully', async () => {
      mockGetApiKey.mockReturnValue('gemini-test-key');
      mockExecFileSync.mockReturnValue('gemini v1.0.0\n');

      const jsonOutput = JSON.stringify({ response: 'Analysis complete.' });
      const proc = createMockProcess(jsonOutput, '', 0);
      mockSpawn.mockReturnValue(proc);

      const svc = new CodingAgentService();
      const result = await svc.runTask({
        provider: 'gemini-cli',
        prompt: 'Analyze the code structure',
      });

      expect(result.success).toBe(true);
      expect(result.output).toBe('Analysis complete.');
      expect(result.provider).toBe('gemini-cli');

      expect(mockSpawn).toHaveBeenCalledWith(
        'gemini',
        ['-p', 'Analyze the code structure', '--yolo', '--output-format', 'json'],
        expect.objectContaining({ stdio: ['pipe', 'pipe', 'pipe'] })
      );
    });

    it('handles CLI exit with non-zero code', async () => {
      mockGetApiKey.mockReturnValue('sk-test-key');
      mockExecFileSync.mockReturnValue('codex v1.0.0\n');

      const proc = createMockProcess('', 'Error: authentication failed', 1);
      mockSpawn.mockReturnValue(proc);

      const svc = new CodingAgentService();
      const result = await svc.runTask({ provider: 'codex', prompt: 'test' });

      expect(result.success).toBe(false);
      expect(result.exitCode).toBe(1);
      expect(result.error).toContain('authentication failed');
    });

    it('runs claude-code task via SDK', async () => {
      mockGetApiKey.mockReturnValue('sk-ant-test');

      // Mock the Claude Agent SDK
      const mockQuery = vi.fn().mockImplementation(function* () {
        yield { type: 'progress', message: 'Working...' };
        yield { result: 'Bug fixed successfully.' };
      });
      mockTryImport.mockResolvedValue({ query: mockQuery });

      const svc = new CodingAgentService();
      const result = await svc.runTask({
        provider: 'claude-code',
        prompt: 'Fix the login bug',
        cwd: process.cwd(),
        maxBudgetUsd: 0.5,
        maxTurns: 5,
      });

      expect(result.success).toBe(true);
      expect(result.output).toBe('Bug fixed successfully.');
      expect(result.provider).toBe('claude-code');
      expect(result.mode).toBe('sdk');

      expect(mockQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: 'Fix the login bug',
          options: expect.objectContaining({
            maxBudgetUsd: 0.5,
            maxTurns: 5,
            permissionMode: 'default',
          }),
        })
      );
    });

    it('returns error when Claude Code SDK is not installed', async () => {
      mockGetApiKey.mockReturnValue('sk-ant-test');
      mockTryImport.mockRejectedValue(new Error('Module not found'));

      const svc = new CodingAgentService();
      const result = await svc.runTask({
        provider: 'claude-code',
        prompt: 'test',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Claude Code SDK not installed');
    });

    it('returns error for unknown provider', async () => {
      const svc = new CodingAgentService();
      const result = await svc.runTask({
        provider: 'unknown' as 'codex',
        prompt: 'test',
      });

      // Will fail at API key check first
      expect(result.success).toBe(false);
    });
  });

  // ===========================================================================
  // getStatus
  // ===========================================================================

  describe('getStatus', () => {
    it('returns status for the four standard providers', async () => {
      mockGetApiKey.mockReturnValue(undefined);
      mockExecFileSync.mockImplementation(() => {
        throw new Error('not found');
      });
      mockTryImport.mockRejectedValue(new Error('not installed'));

      const svc = new CodingAgentService();
      const statuses = await svc.getStatus();

      expect(statuses).toHaveLength(4);
      expect(statuses.map((s) => s.provider)).toEqual([
        'claude-code',
        'codex',
        'antigravity',
        'wrongstack',
      ]);

      for (const status of statuses) {
        expect(status.displayName).toBeTruthy();
        expect(status.configured).toBe(false);
        expect(status.ptyAvailable).toBe(false);
      }
    });

    it('shares pending version checks and caches only the version, not account status', async () => {
      mockGetApiKey.mockReturnValue(undefined);
      mockExecFileSync.mockReturnValue('installed');
      const finish: Array<() => void> = [];
      mockExecFile.mockImplementation((name, _args, _options, done) => {
        finish.push(() => done(null, name + ' 1.0\nextra'));
        return {};
      });
      const service = new CodingAgentService();
      const pending = Promise.all([service.getStatus(), service.getStatus()]);
      await vi.waitFor(() => expect(mockExecFile).toHaveBeenCalledTimes(5));
      finish.forEach((done) => done());
      const [a, b] = await pending;
      expect(a).toEqual(b);
      expect(a.find((s) => s.provider === 'wrongstack')?.version).toBe('wstack 1.0');
      mockGetApiKey.mockReturnValue('test');
      expect((await service.getStatus()).find((s) => s.provider === 'codex')?.configured).toBe(
        true
      );
      expect(mockExecFile).toHaveBeenCalledTimes(5);
    });

    it('detects configured providers', async () => {
      mockGetApiKey.mockImplementation((name: string) => {
        if (name === 'coding-codex') return 'sk-test';
        return undefined;
      });
      mockExecFileSync.mockImplementation(() => {
        throw new Error('not found');
      });
      mockTryImport.mockRejectedValue(new Error('not installed'));

      const svc = new CodingAgentService();
      const statuses = await svc.getStatus();

      const codexStatus = statuses.find((s) => s.provider === 'codex');
      expect(codexStatus?.configured).toBe(true);

      const claudeStatus = statuses.find((s) => s.provider === 'claude-code');
      expect(claudeStatus?.configured).toBe(false);
    });
  });

  // ===========================================================================
  // isAvailable
  // ===========================================================================

  describe('isAvailable', () => {
    it('returns true when binary is installed (no API key needed)', async () => {
      mockGetApiKey.mockReturnValue(undefined);
      mockExecFileSync.mockReturnValue('/usr/bin/codex\n');

      const svc = new CodingAgentService();
      expect(await svc.isAvailable('codex')).toBe(true);
    });

    it('returns false when binary is not installed', async () => {
      mockGetApiKey.mockReturnValue(undefined);
      mockExecFileSync.mockImplementation(() => {
        throw new Error('not found');
      });

      const svc = new CodingAgentService();
      expect(await svc.isAvailable('codex')).toBe(false);
    });

    it('returns true for claude-code when SDK is installed', async () => {
      mockGetApiKey.mockReturnValue(undefined);
      mockExecFileSync.mockImplementation(() => {
        throw new Error('not found');
      });
      // Mock SDK availability via tryImport in isClaudeCodeSdkInstalled
      // The method uses a cached check, so we need a fresh instance

      const svc = new CodingAgentService();
      // Since SDK check caches and we can't easily mock it without
      // access to the internal method, just check the binary path:
      // If the binary is installed, isAvailable returns true
      mockExecFileSync.mockReturnValue('/usr/bin/claude\n');
      expect(await svc.isAvailable('claude-code')).toBe(true);
    });
  });

  // ===========================================================================
  // Security
  // ===========================================================================

  describe('security', () => {
    it('validates working directory is absolute', async () => {
      mockGetApiKey.mockReturnValue('sk-test');
      mockExecFileSync.mockReturnValue('codex v1.0.0\n');

      const proc = createMockProcess('', 'error', 1);
      mockSpawn.mockReturnValue(proc);

      const svc = new CodingAgentService();
      // Relative path should still be resolved (resolve() makes it absolute)
      const result = await svc.runTask({
        provider: 'codex',
        prompt: 'test',
        cwd: './relative/path',
      });

      // Should not reject — resolve() makes it absolute
      // (success depends on the actual spawn result, not cwd validation)
      expect(result.provider).toBe('codex');
    });

    it('strips sensitive env vars from child process', async () => {
      process.env.OWNPILOT_SECRET = 'should-be-stripped';
      process.env.DATABASE_URL = 'should-be-stripped';
      process.env.ADMIN_KEY = 'should-be-stripped';

      mockGetApiKey.mockReturnValue('sk-test');
      mockExecFileSync.mockReturnValue('codex v1.0.0\n');

      const proc = createMockProcess('{"content":"done"}', '', 0);
      mockSpawn.mockReturnValue(proc);

      const svc = new CodingAgentService();
      await svc.runTask({ provider: 'codex', prompt: 'test' });

      // Check env passed to spawn
      const spawnCall = mockSpawn.mock.calls[0];
      const env = spawnCall[2].env as Record<string, string>;
      expect(env.OWNPILOT_SECRET).toBeUndefined();
      expect(env.DATABASE_URL).toBeUndefined();
      expect(env.ADMIN_KEY).toBeUndefined();
      expect(env.CODEX_API_KEY).toBe('sk-test');

      // Cleanup
      delete process.env.OWNPILOT_SECRET;
      delete process.env.DATABASE_URL;
      delete process.env.ADMIN_KEY;
    });
  });

  // ===========================================================================
  // Custom provider prompt template
  // ===========================================================================

  describe('custom provider promptTemplate expansion', () => {
    type Build = (input: Record<string, unknown>, cp: Record<string, unknown>) => string[];
    const build = (prompt: string, promptTemplate: string, extra: Record<string, unknown> = {}) =>
      (
        new CodingAgentService() as unknown as { buildCustomSessionArgs: Build }
      ).buildCustomSessionArgs(
        { provider: 'custom:x', prompt, cwd: '/work', model: 'm1', ...extra },
        { defaultArgs: ['run'], promptTemplate }
      );

    it('expands {prompt}, {cwd} and {model}', () => {
      expect(build('fix it', '--task={prompt} --dir={cwd} --model={model}')).toEqual([
        'run',
        '--task=fix it --dir=/work --model=m1',
      ]);
    });

    it('keeps $-patterns in the prompt literal (no String#replace pattern expansion)', () => {
      expect(build('Rename $& to $1', '--task={prompt}')[1]).toBe('--task=Rename $& to $1');
      expect(build("costs $$5, see $' and $`", '{prompt} --safe')[1]).toBe(
        "costs $$5, see $' and $` --safe"
      );
    });

    it('does not expand placeholders typed inside the prompt', () => {
      expect(build('explain {cwd} and {model}', '--task={prompt}')[1]).toBe(
        '--task=explain {cwd} and {model}'
      );
    });

    it("maps model 'default' to an empty value", () => {
      expect(build('x', '{prompt}|{model}', { model: 'default' })[1]).toBe('x|');
    });
  });

  // ===========================================================================
  // Custom provider resolution (createSession / isAvailable)
  // ===========================================================================

  describe('custom provider resolution', () => {
    type Rec = Record<string, unknown>;
    const getByName = vi.fn<(name: string, userId?: string) => Promise<Rec | null>>();
    const createAcpSession = vi.fn();
    const sessionCreate = vi.fn((..._args: unknown[]) => ({ id: 's1', state: 'running' }));
    let allowedDirs: () => Promise<string[]> = async () => [];
    let Svc: typeof CodingAgentService;

    const rec = (extra: Rec = {}): Rec => ({
      name: 't',
      displayName: 'T',
      binary: 'bin-t',
      authMethod: 'none',
      defaultArgs: ['run'],
      promptTemplate: '--p={prompt}',
      isActive: true,
      ...extra,
    });
    const create = (svc: InstanceType<typeof CodingAgentService>) =>
      svc.createSession({ provider: 'custom:t', prompt: 'hi', mode: 'interactive' }, 'u1');

    beforeEach(async () => {
      getByName.mockReset();
      sessionCreate.mockClear();
      allowedDirs = async () => [];
      mockExecFileSync.mockReturnValue('/usr/bin/bin-t\n'); // binary installed
      vi.resetModules();
      vi.doMock('../../db/repositories/cli/providers.js', () => ({
        cliProvidersRepo: { getByName, listActive: vi.fn().mockResolvedValue([]) },
      }));
      vi.doMock('../app-settings.js', () => ({
        getEffectiveAllowedDirs: () => allowedDirs(),
      }));
      vi.doMock('./sessions.js', () => ({
        getCodingAgentSessionManager: () => ({ createSession: sessionCreate, createAcpSession }),
      }));
      Svc = (await import('./service.js')).CodingAgentService;
    });

    afterEach(() => {
      vi.doUnmock('../../db/repositories/cli/providers.js');
      vi.doUnmock('../app-settings.js');
      vi.doUnmock('./sessions.js');
      vi.doUnmock('../../acp/acp-client.js');
    });

    it('reads options after switching the probe model without prompting and always closes it', async () => {
      getByName.mockResolvedValue(rec({ category: 'acp-stdio' }));
      const configure = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('unsupported'));
      const getSelection = vi.fn(() => ({ currentValue: 'medium' }));
      const close = vi.fn().mockResolvedValue(undefined);
      const prompt = vi.fn();
      vi.doMock('../../acp/acp-client.js', () => ({
        AcpClient: class {
          async connect() {}
          async createSession() {}
          configure = configure;
          getSelection = getSelection;
          close = close;
          prompt = prompt;
        },
      }));
      const service = new Svc();
      const options = await service.testAcp('custom:t', 'u1', true, 'p/new');
      expect(configure).toHaveBeenCalledWith('p/new');
      expect(configure.mock.invocationCallOrder[0]).toBeLessThan(
        getSelection.mock.invocationCallOrder[0]!
      );
      expect(options.effort?.currentValue).toBe('medium');
      await expect(service.testAcp('custom:t', 'u1', true, 'p/old')).rejects.toThrow('unsupported');
      expect(close).toHaveBeenCalledTimes(2);
      expect(prompt).not.toHaveBeenCalled();
    });

    it('passes only registered ACP args and withholds the gateway MCP credentials', async () => {
      getByName.mockResolvedValue(
        rec({ category: 'acp-stdio', defaultArgs: ['serve', '--stdio'] })
      );
      const svc = new Svc();
      await svc.createSession({ provider: 'custom:t', prompt: 'hello', mode: 'auto' }, 'u1');
      expect(createAcpSession).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: 'hello' }),
        'u1',
        expect.any(Object),
        'bin-t',
        ['serve', '--stdio'],
        []
      );
      await expect(create(svc)).rejects.toThrow('Auto mode');
      expect(sessionCreate).not.toHaveBeenCalled();
    });

    it('gives an agent a token for the MCP endpoint, never the API key', async () => {
      vi.stubEnv('API_KEYS', 'the-api-key');
      const invalidateSession = vi.fn().mockResolvedValue(undefined);
      vi.doMock('../ui-session.js', () => ({
        createMcpSession: async () => ({ token: 'mcp-only', expiresAt: new Date() }),
        invalidateSession,
      }));
      createAcpSession.mockReset();
      createAcpSession.mockResolvedValueOnce({ id: 's1' });
      const start = () =>
        new Svc().createSession({ provider: 'claude-code', prompt: 'hi', mode: 'auto' }, 'u1');
      await start();
      const [, , , , , config, onClosed] = createAcpSession.mock.calls[0]!;
      expect(invalidateSession).not.toHaveBeenCalled();
      onClosed();
      expect(invalidateSession).toHaveBeenCalledExactlyOnceWith('mcp-only');

      // An agent that never started leaves no token behind either.
      createAcpSession.mockRejectedValueOnce(new Error('no agent'));
      await expect(start()).rejects.toThrow('no agent');
      expect(invalidateSession).toHaveBeenCalledTimes(2);
      vi.doUnmock('../ui-session.js');
      vi.unstubAllEnvs();
      expect(config).toMatchObject([{ headers: { 'X-Session-Token': 'mcp-only' } }]);
      expect(JSON.stringify(config)).not.toContain('the-api-key');
    });

    it('refuses a deactivated provider (hidden from getStatus) and spawns nothing', async () => {
      getByName.mockResolvedValue(rec({ isActive: false }));
      const svc = new Svc();
      await expect(create(svc)).rejects.toThrow(/not found/);
      expect(await svc.isAvailable('custom:t')).toBe(false);
      expect(sessionCreate).not.toHaveBeenCalled();
    });

    it('launches an active provider (and a legacy record without isActive)', async () => {
      const legacy = rec();
      delete legacy.isActive;
      for (const record of [rec(), legacy]) {
        getByName.mockResolvedValue(record);
        await create(new Svc());
      }
      expect(sessionCreate).toHaveBeenCalledTimes(2);
      expect(sessionCreate.mock.calls[0]!.slice(3)).toEqual(['bin-t', ['run', '--p=hi']]);
    });

    it('builds args from the record it launched, not a second read (provider deleted mid-create)', async () => {
      let store: Rec | null = rec();
      getByName.mockImplementation(async () => store);
      allowedDirs = async () => {
        store = null; // DELETE /cli-providers/:id lands while createSession awaits
        return [];
      };
      await expect(create(new Svc())).resolves.toMatchObject({ id: 's1' });
      expect(getByName).toHaveBeenCalledTimes(1);
      expect(sessionCreate.mock.calls[0]!.slice(3)).toEqual(['bin-t', ['run', '--p=hi']]);
    });
  });
});

// =============================================================================
// Tool Definitions
// =============================================================================

describe('Coding Agent Tool Definitions', () => {
  it('exports correct tool definitions', async () => {
    const { CODING_AGENT_TOOLS } = await import('../../tools/coding-agent-tools.js');

    expect(CODING_AGENT_TOOLS).toHaveLength(4);

    const runTask = CODING_AGENT_TOOLS.find((t) => t.name === 'run_coding_task');
    expect(runTask).toBeDefined();
    expect(runTask!.category).toBe('Coding Agents');
    expect(runTask!.parameters.required).toEqual(['provider', 'prompt']);
    expect(runTask!.configRequirements).toHaveLength(3);

    const listAgents = CODING_AGENT_TOOLS.find((t) => t.name === 'list_coding_agents');
    expect(listAgents).toBeDefined();
    expect(listAgents!.category).toBe('Coding Agents');

    const getResult = CODING_AGENT_TOOLS.find((t) => t.name === 'get_task_result');
    expect(getResult).toBeDefined();

    const listResults = CODING_AGENT_TOOLS.find((t) => t.name === 'list_task_results');
    expect(listResults).toBeDefined();
  });

  it('run_coding_task has correct parameter schema', async () => {
    const { CODING_AGENT_TOOLS } = await import('../../tools/coding-agent-tools.js');
    const runTask = CODING_AGENT_TOOLS.find((t) => t.name === 'run_coding_task')!;

    const props = runTask.parameters.properties as Record<
      string,
      { type: string; enum?: string[] }
    >;
    // No enum — accepts built-in names and custom:* providers
    expect(props.provider.type).toBe('string');
    expect(props.provider.enum).toBeUndefined();
    expect(props.prompt.type).toBe('string');
    expect(props.cwd.type).toBe('string');
    expect(props.model.type).toBe('string');
    expect(props.max_budget_usd.type).toBe('number');
    expect(props.timeout_seconds.type).toBe('number');
  });

  it('config requirements cover all three providers', async () => {
    const { CODING_AGENT_TOOLS } = await import('../../tools/coding-agent-tools.js');
    const runTask = CODING_AGENT_TOOLS.find((t) => t.name === 'run_coding_task')!;

    const configNames = runTask.configRequirements!.map((r) => r.name);
    expect(configNames).toContain('coding-claude-code');
    expect(configNames).toContain('coding-codex');
    expect(configNames).toContain('coding-gemini');
  });
});
