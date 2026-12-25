// @vitest-environment happy-dom

/**
 * McpServersPage smoke test + regressions.
 *
 * Mounts on the Servers tab, fires its data calls, renders populated and empty
 * states, survives a failing list request. Regressions: an emptied env/headers
 * field clears the stored value on edit and invalid JSON is rejected instead of
 * silently dropped (F991); the edit dialog locks name/displayName, which the
 * update endpoint ignores (F993).
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { McpServer, McpServerInfo } from '../api/endpoints/mcp';
import { McpServersPage } from './McpServersPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockList = vi.fn();
const mockPresets = vi.fn();
const mockServerInfo = vi.fn();
const mockUpdate = vi.fn();
const mockCreate = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    mcpApi: {
      ...actual.mcpApi,
      list: (...a: unknown[]) => mockList(...a),
      presets: (...a: unknown[]) => mockPresets(...a),
      serverInfo: (...a: unknown[]) => mockServerInfo(...a),
      update: (...a: unknown[]) => mockUpdate(...a),
      create: (...a: unknown[]) => mockCreate(...a),
      tools: vi.fn().mockResolvedValue({ tools: [] }),
    },
  };
});

vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: () => {} }),
}));

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

vi.mock('../components/ConfirmDialog', () => ({
  useDialog: () => ({
    confirm: vi.fn().mockResolvedValue(true),
    alert: vi.fn(),
    prompt: vi.fn(),
  }),
}));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures ─────────────────────────────────────────────────────────────

const githubServer: McpServer = {
  id: 'mcp-1',
  userId: 'default',
  name: 'github',
  displayName: 'GitHub Tools',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-github'],
  env: { GITHUB_TOKEN: 'ghp_old' },
  headers: {},
  enabled: true,
  autoConnect: true,
  status: 'disconnected',
  toolCount: 0,
  metadata: {},
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
};

const serverInfo: McpServerInfo = {
  server: {
    name: 'ownpilot',
    version: '0.0.0',
    protocol: '2025-03-26',
    endpoint: 'http://localhost:8200/api/v1/mcp/serve',
    transport: 'streamable-http',
  },
  tools: { count: 0, items: [] },
  configSnippets: {},
};

// ─── Helpers ──────────────────────────────────────────────────────────────

let container: HTMLElement;
const ENV_INPUT = 'input[placeholder=\'{"NODE_ENV": "production"}\']';

const q = <T extends Element = HTMLInputElement>(sel: string) => container.querySelector(sel) as T;
const byText = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flushAsyncUpdates();
}

async function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flushAsyncUpdates();
}

async function mountServersTab() {
  container = render(
    <MemoryRouter initialEntries={['/mcp?tab=servers']}>
      <McpServersPage />
    </MemoryRouter>
  );
  await flushAsyncUpdates();
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe('McpServersPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockList.mockResolvedValue({ servers: [githubServer], count: 1 });
    mockPresets.mockResolvedValue({ presets: [], count: 0 });
    mockServerInfo.mockResolvedValue(serverInfo);
    mockUpdate.mockResolvedValue(githubServer);
    mockCreate.mockResolvedValue(githubServer);
  });

  afterEach(cleanup);

  it('fetches servers, presets and server info on mount', async () => {
    await mountServersTab();
    expect(mockList).toHaveBeenCalled();
    expect(mockPresets).toHaveBeenCalled();
    expect(mockServerInfo).toHaveBeenCalled();
  });

  it('renders configured servers', async () => {
    await mountServersTab();
    expect(hasText(container, 'GitHub Tools')).toBe(true);
    expect(hasText(container, 'OwnPilot MCP Server')).toBe(true);
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue({ servers: [], count: 0 });
    await mountServersTab();
    expect(hasText(container, 'No external MCP servers configured')).toBe(true);
  });

  it('survives failing requests', async () => {
    mockList.mockRejectedValue(new Error('gateway down'));
    mockServerInfo.mockRejectedValue(new Error('info down'));
    await mountServersTab();
    expect(mockToast.error).toHaveBeenCalledWith('Failed to load MCP servers');
    expect(hasText(container, 'Failed to load MCP server info')).toBe(true);
  });

  it('F991: clearing env on edit sends {} so the stored secret is removed', async () => {
    await mountServersTab();
    await click(q('button[title="Edit"]'));
    await type(q(ENV_INPUT), '');
    await click(byText('Save'));
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate.mock.calls[0]![1].env).toEqual({});
  });

  it('F991: invalid env JSON is rejected instead of saved without it', async () => {
    await mountServersTab();
    await click(q('button[title="Edit"]'));
    await type(q(ENV_INPUT), '{GITHUB_TOKEN: ghp_new');
    await click(byText('Save'));
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockToast.error).toHaveBeenCalledWith('Environment Variables must be valid JSON');
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  it('F993: the edit dialog locks name and display name; add mode does not', async () => {
    await mountServersTab();
    await click(q('button[title="Edit"]'));
    expect(q('input[placeholder="filesystem"]').disabled).toBe(true);
    expect(q('input[placeholder="Filesystem Server"]').disabled).toBe(true);
    await click(byText('Cancel'));
    await click(byText('Add Server'));
    expect(q('input[placeholder="filesystem"]').disabled).toBe(false);
    expect(q('input[placeholder="Filesystem Server"]').disabled).toBe(false);
  });
});
