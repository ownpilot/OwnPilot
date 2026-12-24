// @vitest-environment happy-dom

/**
 * PluginsPage smoke test + regressions.
 *
 * Mounts, fires its data calls, renders populated and empty states, survives a
 * failing list request. Regressions: the detail modal follows the live list
 * after a toggle (F990), and "Reset to Defaults" saves explicit defaults rather
 * than an empty object the merging settings endpoint ignores (F992).
 */

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { PluginInfo, PluginStats } from '../api';
import { PluginsPage } from './PluginsPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockList = vi.fn();
const mockStats = vi.fn();
const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPut = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    pluginsApi: {
      list: (...a: unknown[]) => mockList(...a),
      stats: (...a: unknown[]) => mockStats(...a),
    },
    apiClient: {
      ...actual.apiClient,
      get: (...a: unknown[]) => mockGet(...a),
      post: (...a: unknown[]) => mockPost(...a),
      put: (...a: unknown[]) => mockPut(...a),
    },
  };
});

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures ─────────────────────────────────────────────────────────────

function makePlugin(overrides: Partial<PluginInfo> = {}): PluginInfo {
  return {
    id: 'weather',
    name: 'Weather Plugin',
    version: '1.2.0',
    description: 'Forecasts on demand',
    status: 'enabled',
    capabilities: ['tools'],
    permissions: [],
    tools: ['get_weather'],
    toolCount: 1,
    handlerCount: 0,
    installedAt: '2026-09-01T00:00:00Z',
    ...overrides,
  };
}

const stats: PluginStats = {
  total: 1,
  enabled: 1,
  disabled: 0,
  error: 0,
  totalTools: 1,
  totalHandlers: 0,
  byCapability: { tools: 1 },
  byPermission: {},
};

// ─── Helpers ──────────────────────────────────────────────────────────────

let container: HTMLElement;

const buttons = () => Array.from(container.querySelectorAll('button'));
const byText = (text: string) => buttons().find((b) => (b.textContent ?? '').trim() === text);

async function click(el: Element | undefined) {
  if (!el) throw new Error('element not found');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flushAsyncUpdates();
}

async function mountOnInstalledTab() {
  container = render(<PluginsPage />);
  await flushAsyncUpdates();
  await click(byText('Installed'));
}

// ─── Tests ────────────────────────────────────────────────────────────────

describe('PluginsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockList.mockResolvedValue([makePlugin()]);
    mockStats.mockResolvedValue(stats);
    mockGet.mockResolvedValue([]);
    mockPost.mockResolvedValue(undefined);
    mockPut.mockResolvedValue({ settings: {} });
  });

  afterEach(cleanup);

  it('opens installed plugins directly without an introductory tab', async () => {
    container = render(<PluginsPage />);
    await flushAsyncUpdates();
    expect(hasText(container, 'Weather Plugin')).toBe(true);
    expect(byText('Home')).toBeUndefined();
  });

  it('fetches plugins and stats on mount', async () => {
    container = render(<PluginsPage />);
    await flushAsyncUpdates();
    expect(mockList).toHaveBeenCalled();
    expect(mockStats).toHaveBeenCalled();
  });

  it('renders installed plugins', async () => {
    await mountOnInstalledTab();
    expect(hasText(container, 'Weather Plugin')).toBe(true);
    expect(hasText(container, 'Forecasts on demand')).toBe(true);
  });

  it('renders the empty state', async () => {
    mockList.mockResolvedValue([]);
    await mountOnInstalledTab();
    expect(hasText(container, 'No plugins installed')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockList.mockRejectedValue(new Error('gateway down'));
    await mountOnInstalledTab();
    expect(hasText(container, 'Failed to load plugins')).toBe(true);
    expect(hasText(container, 'gateway down')).toBe(true);
  });

  it('F990: the detail modal reflects a toggle and the next click sends the opposite action', async () => {
    let status: PluginInfo['status'] = 'enabled';
    mockList.mockImplementation(async () => [makePlugin({ status })]);
    mockPost.mockImplementation(async (url: string) => {
      status = url.endsWith('/enable') ? 'enabled' : 'disabled';
    });

    await mountOnInstalledTab();
    await click(buttons().find((b) => (b.textContent ?? '').includes('Weather Plugin')));
    await click(byText('Disable'));
    expect(byText('Enable')).toBeTruthy();

    await click(byText('Enable'));
    expect(mockPost.mock.calls.map((c) => c[0])).toEqual([
      '/plugins/weather/disable',
      '/plugins/weather/enable',
    ]);
    expect(byText('Disable')).toBeTruthy();
  });

  it('F992: Reset to Defaults saves each schema default (null when none) instead of {}', async () => {
    mockList.mockResolvedValue([
      makePlugin({
        hasSettings: true,
        settings: { apiKey: 'sk-old', units: 'imperial' },
        pluginConfigSchema: [
          { name: 'apiKey', label: 'API Key', type: 'secret' },
          { name: 'units', label: 'Units', type: 'text', defaultValue: 'metric' },
        ],
      }),
    ]);

    await mountOnInstalledTab();
    await click(buttons().find((b) => (b.textContent ?? '').includes('Weather Plugin')));
    await click(byText('Settings'));
    await click(byText('Reset to Defaults'));
    await click(byText('Save Settings'));

    expect(mockPut).toHaveBeenCalledWith('/plugins/weather/settings', {
      settings: { apiKey: null, units: 'metric' },
    });
  });
  it('F1198: plugin-owned tables show the nested stats.recordCount', async () => {
    // GET /custom-data/tables/by-plugin/:id -> listTablesWithStats({ pluginId }): the count
    // is under `stats`, there is no top-level recordCount (the modal showed "0 records").
    mockGet.mockImplementation(async (url: string) =>
      url === '/custom-data/tables/by-plugin/weather'
        ? [
            {
              id: 'tbl-1',
              name: 'forecasts',
              displayName: 'Forecasts',
              columns: [{ name: 'city' }, { name: 'temp' }],
              stats: { recordCount: 42 },
            },
            {
              id: 'tbl-2',
              name: 'cities',
              displayName: 'Cities',
              columns: [],
              stats: { recordCount: 0 },
            },
          ]
        : []
    );

    await mountOnInstalledTab();
    await click(buttons().find((b) => (b.textContent ?? '').includes('Weather Plugin')));

    expect(container.textContent).toContain('42 records');
    expect(container.textContent).toContain('0 records');
    expect(container.textContent).toContain('2 cols');
  });
});
