// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import type { ProcessRouting, ResolvedRouting } from '../api';
import { ModelRoutingPage } from './ModelRoutingPage';

const api = vi.hoisted(() => ({
  getAll: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  clear: vi.fn(),
  getChannels: vi.fn(),
  updateChannel: vi.fn(),
  getChannel: vi.fn(),
  clearChannel: vi.fn(),
}));
const models = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../api', () => ({ modelRoutingApi: api, modelsApi: { list: models } }));
vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }));
const empty: ProcessRouting = {
  provider: null,
  model: null,
  fallbackProvider: null,
  fallbackModel: null,
};
const initial: ProcessRouting = { ...empty, provider: 'openai', model: 'model-a' };
const processLabels = ['Web Chat', 'Channels', 'Channel Media', 'Pulse & Triggers'];
function result(routing: ProcessRouting, source: ResolvedRouting['source'] = 'process') {
  return { routing: { ...routing }, resolved: { ...routing, source } };
}
function allRoutes(routing = initial) {
  return {
    routing: Object.fromEntries(
      ['chat', 'channel', 'channel_media', 'pulse'].map((id) => [id, { ...routing }])
    ),
    resolved: Object.fromEntries(
      ['chat', 'channel', 'channel_media', 'pulse'].map((id) => [
        id,
        { ...routing, source: 'process' },
      ])
    ),
  };
}
function channelRoutes(routing = initial) {
  return {
    channels: [
      {
        pluginId: 'test-channel',
        name: 'Fixture channel',
        platform: 'telegram',
        status: 'connected',
        routing: { ...routing },
        resolved: { ...routing, source: 'channel' },
        mediaRouting: { ...routing },
        mediaResolved: { ...routing, source: 'channel' },
      },
    ],
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function processCard(container: HTMLElement, name = 'Web Chat') {
  return [...container.querySelectorAll('h2')]
    .find((heading) => heading.textContent === name)!
    .closest('.rounded-xl.border') as HTMLElement;
}
function channelCard(container: HTMLElement, kind: 'default' | 'media') {
  const outer = [...container.querySelectorAll('h3')]
    .find((heading) => heading.textContent === 'Fixture channel')!
    .closest('.rounded-xl.border')!;
  const name = kind === 'media' ? 'Media Messages' : 'Messages';
  return [...outer.querySelectorAll('div')]
    .find((element) => element.childElementCount === 0 && element.textContent === name)!
    .closest('.rounded-lg.border') as HTMLElement;
}
function button(card: HTMLElement, name: string) {
  const found = [...card.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => element.textContent?.trim() === name
  );
  expect(found, name).toBeDefined();
  return found!;
}
const modelField = (card: HTMLElement) => card.querySelectorAll<HTMLSelectElement>('select')[1]!;
function choose(field: HTMLSelectElement, value: string) {
  act(() => {
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function click(element: HTMLElement) {
  act(() => element.click());
  await flushAsyncUpdates();
}
async function mount() {
  const container = render(
    <MemoryRouter>
      <ModelRoutingPage />
    </MemoryRouter>
  );
  await flushAsyncUpdates();
  return container;
}
const resources = ['process', 'default', 'media'] as const;
const resourceCard = (container: HTMLElement, resource: (typeof resources)[number]) =>
  resource === 'process' ? processCard(container) : channelCard(container, resource);
const updateApi = (resource: (typeof resources)[number]) =>
  resource === 'process' ? api.update : api.updateChannel;
const clearApi = (resource: (typeof resources)[number]) =>
  resource === 'process' ? api.clear : api.clearChannel;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem('ownpilot:modelrouting:skipHome', 'true');
  api.getAll.mockResolvedValue(allRoutes());
  api.getChannels.mockResolvedValue(channelRoutes());
  models.mockResolvedValue({
    configuredProviders: ['openai', 'anthropic'],
    models: [
      ...['model-a', 'model-b', 'model-c'].map((id) => ({ id, name: id, provider: 'openai' })),
      { id: 'model-d', name: 'model-d', provider: 'anthropic' },
    ],
  });
  api.update.mockImplementation(async (_id: string, routing: ProcessRouting) => result(routing));
  api.updateChannel.mockImplementation(async (_id: string, routing: ProcessRouting) =>
    result(routing, 'channel')
  );
  api.clear.mockResolvedValue({ cleared: true });
  api.clearChannel.mockResolvedValue({ cleared: true });
  api.get.mockResolvedValue(result(empty, 'global'));
  api.getChannel.mockResolvedValue(result(empty, 'global'));
});
afterEach(cleanup);

describe('routing initial load ownership', () => {
  it('renders the current complete load', async () => {
    const container = await mount();
    expect(modelField(processCard(container)).value).toBe('model-a');
    expect(modelField(channelCard(container, 'media')).value).toBe('model-a');
  });

  it.each(resources)(
    'keeps a newer %s draft when a retired StrictMode load completes',
    async (resource) => {
      const old = deferred<ReturnType<typeof allRoutes>>();
      api.getAll.mockReturnValueOnce(old.promise).mockResolvedValueOnce(allRoutes());
      const container = render(
        <StrictMode>
          <MemoryRouter>
            <ModelRoutingPage />
          </MemoryRouter>
        </StrictMode>
      );
      await flushAsyncUpdates();
      expect(api.getAll).toHaveBeenCalledTimes(2);
      const card = resourceCard(container, resource);
      choose(modelField(card), 'model-c');
      await act(async () => old.resolve(allRoutes({ ...initial, model: 'model-b' })));
      expect(modelField(resourceCard(container, resource)).value).toBe('model-c');
      expect(button(resourceCard(container, resource), 'Save').disabled).toBe(false);
    }
  );

  it('ignores an old load error after the current form is ready', async () => {
    const old = deferred<ReturnType<typeof allRoutes>>();
    api.getAll.mockReturnValueOnce(old.promise).mockResolvedValueOnce(allRoutes());
    const container = render(
      <StrictMode>
        <MemoryRouter>
          <ModelRoutingPage />
        </MemoryRouter>
      </StrictMode>
    );
    await flushAsyncUpdates();
    await act(async () => old.reject(new Error('Retired load error')));
    expect(container.textContent).not.toContain('Retired load error');
    expect(modelField(processCard(container)).value).toBe('model-a');
  });

  it('does not expose a retired form while the replacement load is pending', async () => {
    const old = deferred<ReturnType<typeof allRoutes>>();
    const current = deferred<ReturnType<typeof allRoutes>>();
    api.getAll.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const container = render(
      <StrictMode>
        <MemoryRouter>
          <ModelRoutingPage />
        </MemoryRouter>
      </StrictMode>
    );
    await act(async () => old.resolve(allRoutes()));
    expect(
      [...container.querySelectorAll('h2')].some((heading) => heading.textContent === 'Web Chat')
    ).toBe(false);
    await act(async () => current.resolve(allRoutes()));
    expect(modelField(processCard(container)).value).toBe('model-a');
  });
});

describe('routing mutation ownership', () => {
  it.each(resources)('keeps ordinary %s Save and Clear working', async (resource) => {
    const container = await mount();
    const card = resourceCard(container, resource);
    choose(modelField(card), 'model-b');
    await click(button(card, 'Save'));
    expect(modelField(card).value).toBe('model-b');
    expect(button(card, 'Save').disabled).toBe(true);
    await click(button(card, 'Clear'));
    expect(modelField(card).value).toBe('');
    expect(button(card, 'Save').disabled).toBe(true);
  });

  it.each(resources)('preserves newer %s edits after Save completes', async (resource) => {
    const pending = deferred<ReturnType<typeof result>>();
    updateApi(resource).mockReturnValueOnce(pending.promise);
    const container = await mount();
    const card = resourceCard(container, resource);
    choose(modelField(card), 'model-b');
    await click(button(card, 'Save'));
    choose(modelField(card), 'model-c');
    await act(async () =>
      pending.resolve(
        result({ ...initial, model: 'model-b' }, resource === 'process' ? 'process' : 'channel')
      )
    );
    expect(modelField(card).value).toBe('model-c');
    expect(button(card, 'Save').disabled).toBe(false);
    expect(card.textContent).toContain('openai / model-b');
    await click(button(card, 'Save'));
    expect(updateApi(resource).mock.calls[1]![1].model).toBe('model-c');
    expect(button(card, 'Save').disabled).toBe(true);
  });

  it.each(resources)('preserves newer %s edits after Clear completes', async (resource) => {
    const pending = deferred<object>();
    clearApi(resource).mockReturnValueOnce(pending.promise);
    const container = await mount();
    const card = resourceCard(container, resource);
    await click(button(card, 'Clear'));
    choose(modelField(card), 'model-c');
    await act(async () => pending.resolve({ cleared: true }));
    expect(modelField(card).value).toBe('model-c');
    expect(button(card, 'Save').disabled).toBe(false);
  });

  it.each(resources)('blocks Clear while %s Save is pending', async (resource) => {
    const pending = deferred<ReturnType<typeof result>>();
    updateApi(resource).mockReturnValueOnce(pending.promise);
    const container = await mount();
    const card = resourceCard(container, resource);
    choose(modelField(card), 'model-b');
    await click(button(card, 'Save'));
    await click(button(card, 'Clear'));
    expect(clearApi(resource)).not.toHaveBeenCalled();
    expect(button(card, 'Clear').disabled).toBe(true);
    await act(async () => pending.resolve(result({ ...initial, model: 'model-b' })));
  });

  it.each(resources)('blocks Save while %s Clear is pending', async (resource) => {
    const pending = deferred<object>();
    clearApi(resource).mockReturnValueOnce(pending.promise);
    const container = await mount();
    const card = resourceCard(container, resource);
    await click(button(card, 'Clear'));
    choose(modelField(card), 'model-b');
    await click(button(card, 'Save'));
    expect(updateApi(resource)).not.toHaveBeenCalled();
    expect(button(card, 'Save').disabled).toBe(true);
    await act(async () => pending.resolve({ cleared: true }));
  });

  it.each(resources)(
    'releases a failed %s Save for retry without losing the draft',
    async (resource) => {
      updateApi(resource).mockRejectedValueOnce(new Error('fixture offline'));
      const container = await mount();
      const card = resourceCard(container, resource);
      choose(modelField(card), 'model-b');
      await click(button(card, 'Save'));
      expect(modelField(card).value).toBe('model-b');
      expect(button(card, 'Save').disabled).toBe(false);
      await click(button(card, 'Save'));
      expect(button(card, 'Save').disabled).toBe(true);
    }
  );

  it.each(resources)('releases a failed %s Clear for retry', async (resource) => {
    clearApi(resource).mockRejectedValueOnce(new Error('fixture offline'));
    const container = await mount();
    const card = resourceCard(container, resource);
    await click(button(card, 'Clear'));
    expect(modelField(card).value).toBe('model-a');
    expect(button(card, 'Clear').disabled).toBe(false);
    await click(button(card, 'Clear'));
    expect(modelField(card).value).toBe('');
  });

  it('keeps channel text and media operations independent', async () => {
    const text = deferred<ReturnType<typeof result>>();
    api.updateChannel.mockReturnValueOnce(text.promise);
    const container = await mount();
    const messages = channelCard(container, 'default');
    const media = channelCard(container, 'media');
    choose(modelField(messages), 'model-b');
    await click(button(messages, 'Save'));
    choose(modelField(media), 'model-c');
    await click(button(media, 'Save'));
    expect(api.updateChannel.mock.calls[1]![2]).toBe('media');
    expect(modelField(media).value).toBe('model-c');
    await act(async () => text.resolve(result({ ...initial, model: 'model-b' }, 'channel')));
    expect(modelField(media).value).toBe('model-c');
  });

  it('keeps independent process operations usable', async () => {
    const chat = deferred<ReturnType<typeof result>>();
    api.update.mockReturnValueOnce(chat.promise);
    const container = await mount();
    const primary = processCard(container);
    const pulse = processCard(container, 'Pulse & Triggers');
    choose(modelField(primary), 'model-b');
    await click(button(primary, 'Save'));
    choose(modelField(pulse), 'model-c');
    await click(button(pulse, 'Save'));
    expect(api.update.mock.calls[1]![0]).toBe('pulse');
    await act(async () => chat.resolve(result({ ...initial, model: 'model-b' })));
    expect(modelField(pulse).value).toBe('model-c');
  });
});

describe('fallback-only routing reset', () => {
  const fallback: ProcessRouting = {
    ...empty,
    fallbackProvider: 'anthropic',
    fallbackModel: 'model-d',
  };
  it.each(processLabels)('exposes and executes Clear for fallback-only %s', async (label) => {
    api.getAll.mockResolvedValue(allRoutes(fallback));
    const container = await mount();
    const card = processCard(container, label);
    expect(card.querySelectorAll<HTMLSelectElement>('select')[2]!.value).toBe('anthropic');
    await click(button(card, 'Clear'));
    expect(card.querySelectorAll<HTMLSelectElement>('select')[2]!.value).toBe('');
    expect(api.clear).toHaveBeenCalledTimes(1);
  });

  it('retains fallback-only channel Clear as an unaffected control', async () => {
    api.getChannels.mockResolvedValue(channelRoutes(fallback));
    const container = await mount();
    await click(button(channelCard(container, 'default'), 'Clear'));
    expect(api.clearChannel).toHaveBeenCalledWith('test-channel', 'default');
  });

  it('does not offer Clear for an entirely empty process override', async () => {
    api.getAll.mockResolvedValue(allRoutes(empty));
    const container = await mount();
    expect(
      [...processCard(container).querySelectorAll('button')].some(
        (item) => item.textContent?.trim() === 'Clear'
      )
    ).toBe(false);
  });
});
