// @vitest-environment happy-dom

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClawTaskRun } from '../api/endpoints/claws';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { AgentTasksPage } from './AgentTasksPage';

const api = vi.hoisted(() => ({
  tasks: vi.fn(),
  create: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  delete: vi.fn(),
}));
const providers = vi.hoisted(() => ({ list: vi.fn() }));
const models = vi.hoisted(() => ({ list: vi.fn() }));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));
const confirm = vi.hoisted(() => vi.fn());
const unsubscribe = vi.hoisted(() => vi.fn());
const subscribe = vi.hoisted(() => vi.fn());

vi.mock('../api/endpoints/claws', () => ({ clawsApi: api }));
vi.mock('../api/endpoints/providers', () => ({ providersApi: providers }));
vi.mock('../api/endpoints/models', () => ({ modelsApi: models }));
vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('../hooks/useWebSocket', () => ({ useGateway: () => ({ subscribe }) }));
vi.mock('react-router', async () => {
  const { createElement } = await import('react');
  return {
    Link: ({ children, to }: { children?: unknown; to?: string }) =>
      createElement('a', { href: to }, children as never),
  };
});

const task = (overrides: Partial<ClawTaskRun> = {}): ClawTaskRun => ({
  id: 'claw-1',
  name: 'Compare desks',
  mission: 'Compare three desks',
  provider: null,
  model: null,
  createdAt: '2026-12-25T10:00:00.000Z',
  state: 'completed',
  startedAt: '2026-12-25T10:00:01.000Z',
  stoppedAt: '2026-12-25T10:01:00.000Z',
  totalCostUsd: 0.0123,
  totalToolCalls: 4,
  result: 'Desk B is best.',
  error: null,
  ...overrides,
});
const listed = (tasks: ClawTaskRun[], total = tasks.length) =>
  api.tasks.mockResolvedValue({ tasks, total, limit: 20, offset: 0 });

function setValue(el: HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
const button = (scope: HTMLElement, label: string) =>
  scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

describe('AgentTasksPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listed([]);
    providers.list.mockResolvedValue({
      providers: [
        { id: 'local-1', name: 'My Ollama' },
        { id: 'other', name: 'Unconfigured' },
      ],
    });
    models.list.mockResolvedValue({
      models: [
        { id: 'm1', name: 'Model One', provider: 'local-1' },
        { id: 'm2', name: 'Model Two', provider: 'other' },
      ],
      configuredProviders: ['local-1'],
      availableProviders: ['local-1', 'other'],
    });
    api.create.mockResolvedValue({ id: 'claw-new' });
    api.start.mockResolvedValue({ state: 'running' });
    api.stop.mockResolvedValue({ stopped: true });
    api.delete.mockResolvedValue({});
    confirm.mockResolvedValue(true);
    subscribe.mockReturnValue(unsubscribe);
  });
  afterEach(cleanup);

  it('shows the empty state and only configured providers', async () => {
    const page = render(<AgentTasksPage />);
    await flushAsyncUpdates();
    expect(api.tasks).toHaveBeenCalledWith(20, 0);
    expect(hasText(page, 'No tasks yet')).toBe(true);
    expect(hasText(page, 'My Ollama')).toBe(true);
    expect(hasText(page, 'Unconfigured')).toBe(false);
  });

  it('creates a single-shot claw and starts it', async () => {
    const page = render(<AgentTasksPage />);
    await flushAsyncUpdates();
    act(() => setValue(page.querySelector('textarea')!, 'Compare three desks\nunder 400 EUR'));
    act(() => setValue(page.querySelector<HTMLSelectElement>('#task-provider')!, 'local-1'));
    expect(hasText(page, 'Model Two')).toBe(false);
    act(() => setValue(page.querySelector<HTMLSelectElement>('#task-model')!, 'm1'));
    await act(async () => {
      page
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushAsyncUpdates();

    expect(api.create).toHaveBeenCalledWith({
      name: 'Compare three desks',
      mission: 'Compare three desks\nunder 400 EUR',
      mode: 'single-shot',
      provider: 'local-1',
      model: 'm1',
    });
    expect(api.start).toHaveBeenCalledWith('claw-new');
    expect(api.tasks).toHaveBeenCalledTimes(2);
  });

  it('shows the start error and refreshes, so the created task is visible', async () => {
    api.start.mockRejectedValue(new Error('Maximum concurrent claws reached'));
    const page = render(<AgentTasksPage />);
    await flushAsyncUpdates();
    act(() => setValue(page.querySelector('textarea')!, 'Do it'));
    await act(async () => {
      page
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushAsyncUpdates();
    expect(toast.error).toHaveBeenCalledWith('Maximum concurrent claws reached');
    expect(api.tasks).toHaveBeenCalledTimes(2);
  });

  it('shows results and errors, and stops or deletes tasks', async () => {
    listed([
      task(),
      task({ id: 'claw-2', name: 'Broken', state: 'failed', result: null, error: 'No provider' }),
      task({ id: 'claw-3', name: 'Busy', state: 'running', result: null }),
    ]);
    const page = render(<AgentTasksPage />);
    await flushAsyncUpdates();
    expect(hasText(page, 'Desk B is best.')).toBe(true);
    expect(hasText(page, 'No provider')).toBe(true);
    expect(page.querySelector('a[href="/claws?claw=claw-1"]')).not.toBeNull();
    expect(button(page, 'Delete Busy')).toBeNull();

    await act(async () => button(page, 'Stop Busy').click());
    expect(api.stop).toHaveBeenCalledWith('claw-3');
    await act(async () => button(page, 'Delete Broken').click());
    await flushAsyncUpdates();
    expect(api.delete).toHaveBeenCalledWith('claw-2');

    confirm.mockResolvedValue(false);
    await act(async () => button(page, 'Delete Compare desks').click());
    await flushAsyncUpdates();
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('survives a failing API and unsubscribes on unmount', async () => {
    api.tasks.mockRejectedValue(new Error('down'));
    providers.list.mockRejectedValue(new Error('down'));
    models.list.mockRejectedValue(new Error('down'));
    const page = render(<AgentTasksPage />);
    await flushAsyncUpdates();
    expect(hasText(page, 'Failed to load tasks')).toBe(true);
    cleanup();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });
});
