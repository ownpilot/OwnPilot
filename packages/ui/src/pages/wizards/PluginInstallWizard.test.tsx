// @vitest-environment happy-dom

/**
 * PluginInstallWizard smoke test + Review-step regression (round 119, F1194).
 *
 * GET /plugins (gateway routes/plugins.ts toPluginInfo) sends `handlerCount`, never a
 * `handlers` array; the wizard rendered `selected.handlers.length` and crashed on the
 * Review step as soon as a plugin was picked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../../test-harness';
import { PluginInstallWizard } from './PluginInstallWizard';
import type { PluginInfo } from '../../api/types/plugins';

const mockList = vi.fn();
const mockPost = vi.fn();

vi.mock('../../api', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    pluginsApi: { list: () => mockList() },
    apiClient: {
      ...(orig.apiClient as Record<string, unknown>),
      post: (...a: unknown[]) => mockPost(...a),
    },
  };
});
vi.mock('../../components/wizard', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  WizardAIButton: () => null,
}));
vi.mock('../../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
vi.mock('../../components/icons', async () => {
  const { createIconStubs } = await import('../../test-harness');
  return createIconStubs();
});

// Matches one item of GET /plugins (toPluginInfo).
const plugin: PluginInfo = {
  id: 'weather',
  name: 'Weather',
  version: '1.2.0',
  description: 'Forecasts',
  status: 'disabled',
  capabilities: ['tools', 'handlers'],
  permissions: ['network'],
  grantedPermissions: [],
  tools: ['weather_get'],
  toolCount: 1,
  handlerCount: 2,
  installedAt: '2026-10-01T00:00:00.000Z',
  category: 'utilities',
  pluginConfigSchema: [],
  settings: {},
  hasSettings: false,
  requiredServices: [],
  hasUnconfiguredServices: false,
};

let container: HTMLElement;
const button = (text: string) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
async function click(text: string) {
  await act(async () => button(text)!.click());
  await flushAsyncUpdates();
}
/** Value shown under a stat label on the Review step. */
function stat(label: string): string | null {
  const labelEl = Array.from(container.querySelectorAll('p')).find((p) => p.textContent === label);
  return labelEl?.nextElementSibling?.textContent ?? null;
}

const mount = () =>
  render(
    <MemoryRouter>
      <PluginInstallWizard onComplete={vi.fn()} onCancel={vi.fn()} />
    </MemoryRouter>
  );

describe('PluginInstallWizard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockList.mockResolvedValue([plugin]);
    mockPost.mockResolvedValue({});
  });
  afterEach(cleanup);

  it('lists installed plugins', async () => {
    container = mount();
    await flushAsyncUpdates();
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(hasText(container, 'Weather')).toBe(true);
  });

  it('shows the empty/loading state when no plugins come back', async () => {
    mockList.mockResolvedValue([]);
    container = mount();
    await flushAsyncUpdates();
    expect(hasText(container, 'Loading plugins...')).toBe(true);
  });

  it('survives a failing list request', async () => {
    mockList.mockRejectedValue(new Error('down'));
    container = mount();
    await flushAsyncUpdates();
    expect(hasText(container, 'Activate a Plugin')).toBe(true);
  });

  it('reviews a plugin from the real list shape and finishes (F1194)', async () => {
    container = mount();
    await flushAsyncUpdates();

    await click('Weather');
    await click('Next'); // -> Review
    expect(stat('Tools')).toBe('1');
    expect(stat('Handlers')).toBe('2');

    await click('Next'); // -> Services
    await click('Next'); // -> Enable
    expect(mockPost).toHaveBeenCalledWith('/plugins/weather/enable');
    await click('Next'); // -> Complete
    expect(container.textContent).toContain('Handlers');
    expect(container.textContent).toContain('2');
  });
});
