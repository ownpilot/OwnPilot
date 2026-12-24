// @vitest-environment happy-dom
import { act } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, cleanup, flushAsyncUpdates } from '../test-harness';
import { AgentsPage } from './AgentsPage';
import { ScheduledProfilesRedirect } from './AgentsCenterPage';
import type { ProfileDirectoryItem, ProfileDirectoryPage } from '../api/endpoints/agents';

const mocks = vi.hoisted(() => ({
  listProfiles: vi.fn(),
  update: vi.fn(),
  runTest: vi.fn(),
  remove: vi.fn(),
  confirm: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../api/endpoints/agents', () => ({
  agentsApi: { listProfiles: mocks.listProfiles, delete: mocks.remove },
}));
vi.mock('../api/endpoints/souls', () => ({
  soulsApi: { update: mocks.update, runTest: mocks.runTest },
}));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error }),
}));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: mocks.confirm }) }));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const chat: ProfileDirectoryItem = {
  id: 'chat',
  name: 'Chat helper',
  provider: 'configured',
  model: 'model',
  tools: [],
  createdAt: '2026-10-26T12:00:00Z',
  hasChatProfile: true,
  scheduledProfile: null,
};
const scheduled = {
  ...chat,
  id: 'shared',
  name: 'Daily briefing',
  scheduledProfile: {
    agentId: 'shared',
    identity: { name: 'Daily briefing', emoji: 'D', role: 'Reviewer' },
    purpose: { mission: 'Review pending tasks' },
    heartbeat: { enabled: true, interval: '0 9 * * *', checklist: [{ id: 'task-1' }] },
    autonomy: { level: 2 },
    relationships: {},
  },
} as ProfileDirectoryItem;
const orphan = {
  ...scheduled,
  id: 'legacy',
  name: 'Legacy schedule',
  hasChatProfile: false,
  scheduledProfile: { ...scheduled.scheduledProfile!, agentId: 'legacy' },
};
const page = (
  items: ProfileDirectoryItem[],
  extra: Partial<ProfileDirectoryPage> = {}
): ProfileDirectoryPage => ({
  items,
  total: items.length,
  limit: 100,
  offset: 0,
  hasMore: false,
  ...extra,
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.confirm.mockResolvedValue(true);
  mocks.remove.mockResolvedValue(undefined);
  mocks.listProfiles.mockResolvedValue(page([chat, scheduled, orphan]));
});
afterEach(cleanup);
function Location() {
  const location = useLocation();
  return <output>{location.pathname + location.search + location.hash}</output>;
}
function mount(path = '/agents/profiles') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Location />
      <Routes>
        <Route path="/agents/profiles" element={<AgentsPage />} />
        <Route path="/agents/profiles/scheduled" element={<ScheduledProfilesRedirect />} />
        <Route path="/" element={<p>Chat opened</p>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Unified profile directory', () => {
  it('shows a shared identity once and preserves orphan schedules without inventing a chat runtime', async () => {
    const container = mount();
    await flushAsyncUpdates();
    expect(
      Array.from(container.querySelectorAll('h3')).filter(
        (item) => item.textContent === 'Daily briefing'
      )
    ).toHaveLength(1);
    expect(container.textContent).toContain('1–3 of 3 profiles');
    expect(container.textContent).toContain('Chat configuration missing');
    expect(
      Array.from(container.querySelectorAll('button')).filter(
        (button) => button.textContent === 'Chat'
      )
    ).toHaveLength(2);
    expect(container.textContent).not.toContain('Running');
    expect(container.textContent).not.toContain('Idle');
  });
  it('preserves saved schedule links, search parameters, and fragments', async () => {
    const container = mount('/agents/profiles/scheduled?search=brief#history');
    await flushAsyncUpdates();
    expect(container.querySelector('output')?.textContent).toBe(
      '/agents/profiles?search=brief&filter=scheduled#history'
    );
    expect(mocks.listProfiles).toHaveBeenCalledWith({
      kind: 'scheduled',
      search: 'brief',
      offset: 0,
    });
  });
  it('requests the next page from the directory instead of filtering only the first hundred rows', async () => {
    mocks.listProfiles
      .mockResolvedValueOnce(page([chat], { limit: 1, total: 2, hasMore: true }))
      .mockResolvedValueOnce(page([scheduled], { limit: 1, total: 2, offset: 1 }));
    const container = mount();
    await flushAsyncUpdates();
    await act(async () =>
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent === 'Next')!
        .click()
    );
    await flushAsyncUpdates();
    expect(mocks.listProfiles).toHaveBeenLastCalledWith({ kind: 'all', search: '', offset: 1 });
    expect(container.textContent).toContain('2–2 of 2 profiles');
    expect(container.textContent).toContain('Daily briefing');
    expect(container.textContent).not.toContain('Chat helper');
  });
  it('keeps the schedule visible and reports a failed pause without showing success', async () => {
    mocks.update.mockRejectedValue(new Error('Schedule storage unavailable'));
    const container = mount();
    await flushAsyncUpdates();
    await act(async () =>
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === 'Pause')!
        .click()
    );
    await flushAsyncUpdates();
    expect(mocks.update).toHaveBeenCalledWith('shared', {
      heartbeat: scheduled.scheduledProfile!.heartbeat && {
        ...scheduled.scheduledProfile!.heartbeat,
        enabled: false,
      },
    });
    expect(mocks.error).toHaveBeenCalledWith('Schedule storage unavailable');
    expect(mocks.success).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Scheduled');
  });
  it('does not turn a failed directory request into an empty directory', async () => {
    mocks.listProfiles.mockRejectedValue(new Error('Directory unavailable'));
    const container = mount();
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Directory unavailable');
    expect(container.textContent).not.toContain('No profiles yet');
  });
  it('does not overwrite a newer filter result with an older response', async () => {
    let finish!: (value: ProfileDirectoryPage) => void;
    mocks.listProfiles
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValueOnce(page([scheduled]));
    const container = mount();
    act(() => {
      const select = container.querySelector<HTMLSelectElement>('select')!;
      select.value = 'scheduled';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushAsyncUpdates();
    await act(async () => finish(page([chat])));
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Daily briefing');
    expect(container.textContent).not.toContain('Chat helper');
  });
  it('offers the first page when the current page becomes empty', async () => {
    mocks.listProfiles
      .mockResolvedValueOnce(page([], { total: 100, offset: 100 }))
      .mockResolvedValueOnce(page([chat]));
    const container = mount('/agents/profiles?offset=100');
    await flushAsyncUpdates();
    expect(container.textContent).toContain('No profiles on this page');
    await act(async () =>
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent === 'First page')!
        .click()
    );
    await flushAsyncUpdates();
    expect(mocks.listProfiles).toHaveBeenLastCalledWith({ kind: 'all', search: '', offset: 0 });
    expect(container.textContent).toContain('Chat helper');
  });
  it('closes the details of a deleted chat profile after the server accepts deletion', async () => {
    mocks.listProfiles.mockResolvedValueOnce(page([chat])).mockResolvedValueOnce(page([]));
    const container = mount();
    await flushAsyncUpdates();
    act(() =>
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === 'View')!
        .click()
    );
    expect(container.textContent).toContain('Agent Details');
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Delete agent"]')!.click()
    );
    await flushAsyncUpdates();
    expect(mocks.remove).toHaveBeenCalledWith('chat');
    expect(container.textContent).not.toContain('Agent Details');
  });
});
