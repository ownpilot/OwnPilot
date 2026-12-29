// @vitest-environment happy-dom

/** The tabs of a claw with the real client, against answers in the shape of the gateway. */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../api/client';
import type { ClawConfig } from '../../api/endpoints/claws';
import { cleanup, flushAsyncUpdates, hasText, render } from '../../test-harness';
import { ClawManagementPanel, type DetailTab } from './ClawManagementPanel';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../../hooks/useWebSocket', () => ({ useGateway: () => ({ subscribe: () => () => {} }) }));

const claw = {
  id: 'c1',
  name: 'Scout',
  mission: 'Look around',
  workspaceId: 'ws1',
  mode: 'continuous',
  allowedTools: [],
  skills: [],
  session: null,
} as unknown as ClawConfig;

const answers = new Map<string, unknown>();
const requests: Array<{ method: string; path: string; body: unknown }> = [];
const heard = vi.fn();
let stop: () => void;

async function mount(tab: DetailTab) {
  const container = render(
    <MemoryRouter>
      <ClawManagementPanel claw={claw} onClose={() => {}} onUpdate={() => {}} initialTab={tab} />
    </MemoryRouter>
  );
  await flushAsyncUpdates();
  await flushAsyncUpdates();
  return container;
}

describe('ClawManagementPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    answers.clear();
    requests.length = 0;
    stop = apiClient.addOnError(heard);
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://localhost').pathname.replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      requests.push({ method, path, body: init?.body && JSON.parse(init.body as string) });
      const data = method === 'PUT' ? { written: true } : answers.get(path);
      return data
        ? Response.json({ success: true, data })
        : Response.json(
            { success: false, error: { code: 'NOT_FOUND', message: 'not found' } },
            { status: 404 }
          );
    });
  });
  afterEach(() => {
    cleanup();
    stop();
    vi.unstubAllGlobals();
  });

  it('shows the conversation of the claw', async () => {
    answers.set('/chat/history/claw-c1', {
      conversation: { id: 'claw-c1' },
      messages: [{ id: 'm1', role: 'assistant', content: 'I looked around' }],
    });
    expect(hasText(await mount('conversation'), 'I looked around')).toBe(true);
  });

  it('is quiet about what is not there before the first cycle', async () => {
    await mount('conversation');
    cleanup();
    await mount('memory');
    const urls = requests.map(({ path }) => path);
    expect(urls).toContain('/chat/history/claw-c1');
    expect(urls).toContain('/file-workspaces/ws1/file/.claw/TASKS.md');
    const about = heard.mock.calls.map(([error]) => (error as Error).message);
    expect(about).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reads a .claw file and saves it', async () => {
    answers.set('/file-workspaces/ws1/file/.claw/TASKS.md', { content: '- [ ] first', size: 11 });
    const container = await mount('memory');
    expect(container.textContent).toContain('- [ ] first');

    const press = async (label: string) => {
      const button = [...container.querySelectorAll('button')].find(
        (b) => b.title === label || b.textContent?.trim() === label
      )!;
      await act(async () => button.click());
      await flushAsyncUpdates();
    };
    // The files are in a fixed order, and the edit buttons with them.
    const edits = [...container.querySelectorAll<HTMLButtonElement>('button[title="Edit"]')];
    const at = edits.findIndex((b) => b.closest('div')?.textContent?.includes('TASKS.md'));
    await act(async () => edits[at]!.click());
    const field = container.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field,
        '- [x] first'
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Save');
    expect(requests.at(-1)).toEqual({
      method: 'PUT',
      path: '/file-workspaces/ws1/file/.claw/TASKS.md',
      body: { content: '- [x] first' },
    });
    expect(toast.success).toHaveBeenCalledWith('TASKS.md saved');
  });
});
