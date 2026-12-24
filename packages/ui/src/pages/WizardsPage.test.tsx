// @vitest-environment happy-dom

/**
 * WizardsPage smoke test + AI-readiness ordering regression.
 *
 * Mounts, fires its requirement probes, renders the wizard grid with and
 * without unmet requirements, and survives failing probes.
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { WizardsPage } from './WizardsPage';

const mockProvidersList = vi.fn();
const mockComposioStatus = vi.fn();
const mockMqttStatus = vi.fn();
const mockIsAiAvailable = vi.fn();

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  providersApi: { list: (...a: unknown[]) => mockProvidersList(...a) },
  composioApi: { status: (...a: unknown[]) => mockComposioStatus(...a) },
  edgeApi: { getMqttStatus: (...a: unknown[]) => mockMqttStatus(...a) },
}));

vi.mock('./wizards/ai-helper', () => ({
  isAiAvailableSync: () => undefined,
  isAiAvailable: (...a: unknown[]) => mockIsAiAvailable(...a),
}));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

/** GET /providers — AvailableProvider entries. */
const providers = (isConfigured: boolean) => ({
  providers: [
    {
      id: 'openai',
      name: 'OpenAI',
      type: 'builtin' as const,
      apiKeyEnv: 'OPENAI_API_KEY',
      modelCount: 10,
      isEnabled: true,
      isConfigured,
    },
  ],
  total: 1,
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/wizards?tab=wizards']}>
      <WizardsPage />
    </MemoryRouter>
  );
}

// "needs " and the label are separate text nodes, so check textContent.
const showsChip = (c: HTMLElement, label: string) =>
  (c.textContent ?? '').includes(`needs ${label}`);

describe('WizardsPage', () => {
  beforeEach(() => {
    localStorage.clear();
    mockProvidersList.mockResolvedValue(providers(true));
    mockComposioStatus.mockResolvedValue({ configured: true, message: '' });
    mockMqttStatus.mockResolvedValue({ connected: true });
    mockIsAiAvailable.mockResolvedValue(true);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('mounts, fires its probes and renders the wizard grid', async () => {
    const c = renderPage();
    await flushAsyncUpdates();
    expect(mockProvidersList).toHaveBeenCalled();
    expect(mockComposioStatus).toHaveBeenCalled();
    expect(mockMqttStatus).toHaveBeenCalled();
    expect(hasText(c, 'AI Provider Setup')).toBe(true);
    expect(hasText(c, 'Pair Edge Device')).toBe(true);
    expect(showsChip(c, 'AI provider')).toBe(false);
  });

  it('shows requirement chips when nothing is configured', async () => {
    mockProvidersList.mockResolvedValue(providers(false));
    mockIsAiAvailable.mockResolvedValue(false);
    mockComposioStatus.mockResolvedValue({ configured: false, message: '' });
    mockMqttStatus.mockResolvedValue({ connected: false });
    const c = renderPage();
    await flushAsyncUpdates();
    expect(showsChip(c, 'AI provider')).toBe(true);
    expect(showsChip(c, 'Composio')).toBe(true);
    expect(showsChip(c, 'MQTT')).toBe(true);
  });

  it('survives failing probes', async () => {
    mockProvidersList.mockRejectedValue(new Error('down'));
    mockComposioStatus.mockRejectedValue(new Error('down'));
    mockMqttStatus.mockRejectedValue(new Error('down'));
    mockIsAiAvailable.mockResolvedValue(false);
    const c = renderPage();
    await flushAsyncUpdates();
    expect(hasText(c, 'Setup Wizards')).toBe(true);
    expect(showsChip(c, 'Composio')).toBe(true);
  });

  it('a late "no default model" answer does not clobber a configured provider', async () => {
    const providersGate = deferred<ReturnType<typeof providers>>();
    const settingsGate = deferred<boolean>();
    mockProvidersList.mockReturnValue(providersGate.promise);
    mockIsAiAvailable.mockReturnValue(settingsGate.promise);
    const c = renderPage();
    await flushAsyncUpdates();
    await act(async () => providersGate.resolve(providers(true)));
    await act(async () => settingsGate.resolve(false));
    await flushAsyncUpdates();
    expect(showsChip(c, 'AI provider')).toBe(false);
  });
});
