// @vitest-environment happy-dom

import { act } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, hasText, render } from '../test-harness';
import { GlobalSearchOverlay } from './GlobalSearchOverlay';

const api = vi.hoisted(() => ({ listWorkflows: vi.fn(), listHistory: vi.fn() }));
vi.mock('../api/endpoints/workflows', () => ({ workflowsApi: { list: api.listWorkflows } }));
vi.mock('../api/endpoints/chat', () => ({ chatApi: { listHistory: api.listHistory } }));

const conversation = (id: string, title: string) => ({
  id,
  title,
  messageCount: 2,
  isArchived: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
});
const onClose = vi.fn();

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function Address() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

async function open() {
  const container = render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <GlobalSearchOverlay onClose={onClose} />
      <Address />
    </MemoryRouter>
  );
  await wait(0);
  return container;
}

async function search(container: HTMLElement, text: string) {
  const input = container.querySelector('input')!;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setValue.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function choose(container: HTMLElement, label: string) {
  const button = [...container.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(label)
  );
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  api.listWorkflows.mockReset().mockResolvedValue({
    workflows: [{ id: 'wf-1', name: 'Morning report', description: null }],
  });
  api.listHistory.mockReset().mockResolvedValue({ conversations: [] });
  onClose.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('GlobalSearchOverlay', () => {
  it('opens a found workflow in the editor', async () => {
    const container = await open();
    await search(container, 'morning');
    await choose(container, 'Morning report');
    expect(container.querySelector('output')?.textContent).toBe('/workflows/wf-1');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('opens a found conversation in the chat', async () => {
    api.listHistory.mockResolvedValue({ conversations: [conversation('conv-1', 'Trip to Izmir')] });
    const container = await open();
    await search(container, 'izmir');
    await wait(300);
    await choose(container, 'Trip to Izmir');
    expect(container.querySelector('output')?.textContent).toBe('/?conversationId=conv-1');
  });

  it('drops the answer to an older query', async () => {
    let answerOld!: (value: unknown) => void;
    api.listHistory
      .mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)))
      .mockResolvedValueOnce({ conversations: [conversation('new', 'New answer')] });
    const container = await open();
    await search(container, 'first');
    await wait(300);
    await search(container, 'second');
    await wait(300);
    await act(async () => answerOld({ conversations: [conversation('old', 'Old answer')] }));
    expect(hasText(container, 'New answer')).toBe(true);
    expect(hasText(container, 'Old answer')).toBe(false);
  });

  it('says so when nothing matches, also when the requests fail', async () => {
    api.listWorkflows.mockRejectedValue(new Error('down'));
    api.listHistory.mockRejectedValue(new Error('down'));
    const container = await open();
    expect(hasText(container, 'Start typing to search')).toBe(true);
    await search(container, 'zzzz-nothing');
    await wait(300);
    expect(hasText(container, 'No results for')).toBe(true);
  });
});
