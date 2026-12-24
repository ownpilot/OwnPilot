// @vitest-environment happy-dom
import { act } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../../test-harness';
import { OverviewTab } from './profile-tabs';
import { AgentProfilePage } from './AgentProfilePage';
import type { AgentSoul } from '../../api/endpoints/souls';
import type { AgentDetail } from '../../types';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  chatUpdate: vi.fn(),
  chatGet: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../../api/endpoints/souls', () => ({
  soulsApi: { get: mocks.get, update: mocks.update },
  heartbeatLogsApi: { getStats: async () => null, listByAgent: async () => [] },
  agentMessagesApi: { listByAgent: async () => [] },
  crewsApi: { list: async () => ({ items: [] }) },
}));
vi.mock('../../api/endpoints/agents', () => ({
  agentsApi: { get: mocks.chatGet, update: mocks.chatUpdate },
}));
vi.mock('../../api/endpoints/providers', () => ({
  providersApi: {
    list: async () => ({
      providers: [
        { id: 'primary', name: 'Primary' },
        { id: 'backup', name: 'Backup' },
      ],
    }),
    models: async () => ({ models: [{ id: 'model', name: 'Model' }] }),
  },
}));
vi.mock('../../components/ToastProvider', () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error, warning: vi.fn() }),
}));
vi.mock('../../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('../../components/icons', async () => {
  const { createIconStubs } = await import('../../test-harness');
  return createIconStubs();
});

const fixture: AgentSoul = {
  id: 'soul-1',
  agentId: 'profile-1',
  identity: {
    name: 'Original',
    emoji: 'P',
    role: 'Reviewer',
    personality: 'Precise',
    voice: { tone: 'neutral', language: 'en', quirks: [] },
    boundaries: [],
  },
  purpose: { mission: 'Review tasks', goals: [], expertise: [], toolPreferences: [] },
  autonomy: {
    level: 2,
    allowedActions: [],
    blockedActions: [],
    requiresApproval: [],
    maxCostPerCycle: 1,
    maxCostPerDay: 5,
    maxCostPerMonth: 100,
    pauseOnConsecutiveErrors: 5,
    pauseOnBudgetExceeded: true,
    notifyUserOnPause: true,
  },
  heartbeat: {
    enabled: false,
    interval: '0 9 * * *',
    checklist: [],
    selfHealingEnabled: false,
    maxDurationMs: 120000,
  },
  relationships: { delegates: [], peers: [], channels: [] },
  evolution: {
    version: 1,
    evolutionMode: 'supervised',
    coreTraits: [],
    mutableTraits: [],
    learnings: [],
    feedbackLog: [],
  },
  bootSequence: { onStart: [], onHeartbeat: [], onMessage: [] },
  provider: {
    providerId: 'primary',
    modelId: 'model',
    fallbackProviderId: 'backup',
    fallbackModelId: 'model',
  },
  createdAt: '2026-10-27T00:00:00Z',
  updatedAt: '2026-10-27T00:00:00Z',
};
const chat: AgentDetail = {
  id: 'profile-1',
  name: 'Original',
  provider: 'primary',
  model: 'model',
  tools: [],
  systemPrompt: '',
  createdAt: fixture.createdAt,
  config: { temperature: 0, maxTokens: 8192, maxTurns: 25, maxToolCalls: 200 },
};
let saved: AgentSoul;
beforeEach(() => {
  vi.resetAllMocks();
  saved = structuredClone(fixture);
  mocks.get.mockImplementation(async () => saved);
  mocks.chatGet.mockResolvedValue(chat);
  mocks.chatUpdate.mockResolvedValue(chat);
  mocks.update.mockImplementation(async (_id, patch) => {
    saved = { ...saved, ...patch };
    return saved;
  });
});
afterEach(cleanup);
function button(container: HTMLElement, text: string) {
  const target = Array.from(container.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === text
  );
  expect(target, text).toBeTruthy();
  return target!;
}
function overview(
  stats: {
    totalCycles: number;
    totalCost: number;
    avgDurationMs: number;
    failureRate: number;
  } | null = null
) {
  const refreshed = vi.fn();
  return {
    refreshed,
    container: render(
      <OverviewTab
        agentId="profile-1"
        soul={saved}
        agentData={chat}
        stats={stats}
        heartbeats={[]}
        messages={[]}
        onUpdate={refreshed}
      />
    ),
  };
}
function profile() {
  return render(
    <MemoryRouter initialEntries={['/agents/profiles/profile-1']}>
      <Routes>
        <Route path="/agents/profiles/:id" element={<AgentProfilePage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Profile configuration UI', () => {
  it('saves the primary and fallback choices through one shared update request', async () => {
    const { container, refreshed } = overview();
    await flushAsyncUpdates();
    act(() => button(container, 'Edit').click());
    await flushAsyncUpdates();
    act(() => {
      const select = container.querySelectorAll('select')[2]!;
      select.value = '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => button(container, 'Save').click());
    expect(mocks.chatUpdate).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith('profile-1', {
      provider: {
        providerId: 'primary',
        modelId: 'model',
        fallbackProviderId: null,
        fallbackModelId: null,
      },
    });
    expect(refreshed).toHaveBeenCalledTimes(1);
  });
  it('keeps missing cost statistics unknown instead of showing a measured zero', async () => {
    const { container } = overview();
    await flushAsyncUpdates();
    expect(container.textContent).not.toContain('$0.00');
  });
  it('preserves a measured zero cost when statistics are available', async () => {
    const { container } = overview({
      totalCycles: 0,
      totalCost: 0,
      avgDurationMs: 0,
      failureRate: 0,
    });
    await flushAsyncUpdates();
    expect(container.textContent).toContain('$0.00');
  });
  it('refreshes the profile header after an identity edit is saved', async () => {
    const container = profile();
    await flushAsyncUpdates();
    act(() => button(container, 'Identity').click());
    await flushAsyncUpdates();
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'Renamed'
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button(container, 'Save').click());
    await flushAsyncUpdates();
    expect(container.querySelector('h2')?.textContent).toContain('Renamed');
    expect(container.textContent).not.toContain('Unsaved changes');
  });
  it('keeps the model editor open and displays the actual storage or configuration failure', async () => {
    mocks.update.mockRejectedValueOnce(
      new Error('API key not configured for provider: selected-provider')
    );
    const { container, refreshed } = overview();
    await flushAsyncUpdates();
    act(() => button(container, 'Edit').click());
    await flushAsyncUpdates();
    await act(async () => button(container, 'Save').click());
    expect(mocks.error).toHaveBeenCalledWith(
      'API key not configured for provider: selected-provider'
    );
    expect(mocks.chatUpdate).not.toHaveBeenCalled();
    expect(refreshed).not.toHaveBeenCalled();
    expect(button(container, 'Save')).toBeTruthy();
  });
});
