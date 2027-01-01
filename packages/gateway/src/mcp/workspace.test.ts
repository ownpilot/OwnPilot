/**
 * CLI Workspace Manager Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

vi.mock('node:fs/promises', () => ({
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue('{}'),
}));

vi.mock('node:fs', () => ({
  existsSync: vi.fn().mockReturnValue(false),
}));

import { ensureWorkspace } from './workspace.js';

describe('ensureWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readFile).mockResolvedValue('{}');
  });

  it('should create workspace directory', async () => {
    const result = await ensureWorkspace({ baseDir: '/tmp/test-ws' });

    expect(mkdir).toHaveBeenCalledWith('/tmp/test-ws', { recursive: true });
    expect(result.dir).toBe('/tmp/test-ws');
  });

  it('names the tools, but neither the token nor the turn of a chat', async () => {
    await ensureWorkspace({ baseDir: '/tmp/test-ws' });

    const written = Object.fromEntries(
      vi.mocked(writeFile).mock.calls.map(([path, text]) => [String(path), String(text)])
    );
    const file = (name: string) =>
      Object.entries(written).find(([path]) => path.replaceAll('\\', '/').endsWith(name))![1];
    const headers = {
      'X-Session-Token': '${OWNPILOT_MCP_TOKEN}',
      'X-OwnPilot-Turn': '${OWNPILOT_MCP_TURN}',
    };
    expect(JSON.parse(file('/.mcp.json')).mcpServers.ownpilot).toEqual({
      type: 'http',
      url: '${OWNPILOT_MCP_URL}',
      headers,
    });
    expect(JSON.parse(file('/.gemini/settings.json')).mcpServers.ownpilot).toMatchObject({
      httpUrl: '${OWNPILOT_MCP_URL}',
      headers,
    });
    expect(Object.keys(written)).toHaveLength(5);
  });

  it('should write CLAUDE.md', async () => {
    await ensureWorkspace({ baseDir: '/tmp/test-ws' });

    const claudeCall = vi
      .mocked(writeFile)
      .mock.calls.find((c) => (c[0] as string).includes('CLAUDE.md'));
    expect(claudeCall).toBeDefined();
    expect(claudeCall![1] as string).toContain('OwnPilot');
    expect(claudeCall![1] as string).toContain('MCP');
  });

  it('should write GEMINI.md', async () => {
    await ensureWorkspace({ baseDir: '/tmp/test-ws' });

    const geminiCall = vi
      .mocked(writeFile)
      .mock.calls.find((c) => (c[0] as string).includes('GEMINI.md'));
    expect(geminiCall).toBeDefined();
  });

  it('should write AGENTS.md with minimal tool guide', async () => {
    await ensureWorkspace({ baseDir: '/tmp/test-ws' });

    const agentsCall = vi
      .mocked(writeFile)
      .mock.calls.find((c) => (c[0] as string).includes('AGENTS.md'));
    expect(agentsCall).toBeDefined();
    const content = agentsCall![1] as string;
    expect(content).toContain('OwnPilot');
    expect(content).toContain('MCP');
    expect(content).toContain('add_task');
    expect(content).toContain('list_tasks');
  });

  it('should remove stale ownpilot entries from global gemini/codex configs', async () => {
    vi.mocked(existsSync).mockImplementation((path) => {
      const value = String(path);
      return value.includes('.gemini') || value.includes('.codex') ? true : false;
    });
    vi.mocked(readFile).mockResolvedValue(
      JSON.stringify({
        mcpServers: { ownpilot: { url: 'http://old' }, other: { url: 'http://keep' } },
      })
    );

    await ensureWorkspace({ baseDir: '/tmp/test-ws' });

    const writes = vi.mocked(writeFile).mock.calls.map((call) => String(call[0]));
    expect(writes.some((p) => p.includes('.gemini') && p.includes('settings.json'))).toBe(true);
    expect(writes.some((p) => p.includes('.codex') && p.includes('mcp.json'))).toBe(true);
  });
});
