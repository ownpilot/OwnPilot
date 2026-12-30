// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import { STORAGE_KEYS } from '../constants/storage-keys';
import type { AIBriefing } from '../api';
import { AIBriefingCard } from './AIBriefingCard';

const { listProviders, listModels, getBriefing, streamBriefing } = vi.hoisted(() => ({
  listProviders: vi.fn(),
  listModels: vi.fn(),
  getBriefing: vi.fn(),
  streamBriefing: vi.fn(),
}));
vi.mock('../api', () => ({
  providersApi: { list: listProviders },
  modelsApi: { list: listModels },
  dashboardApi: { briefing: getBriefing, briefingStream: streamBriefing },
}));

const modelA = {
  provider: 'openai',
  providerName: 'OpenAI',
  model: 'model-a',
  modelName: 'Model A',
};
const modelB = {
  provider: 'openai',
  providerName: 'OpenAI',
  model: 'model-b',
  modelName: 'Model B',
};
const configured = {
  providers: [{ id: 'openai', name: 'OpenAI', isConfigured: true, isEnabled: true }],
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function briefing(summary: string): AIBriefing {
  return {
    id: summary,
    summary,
    priorities: [],
    insights: [],
    suggestedFocusAreas: [],
    generatedAt: '2026-10-23T08:00:00Z',
    expiresAt: '2026-10-23T09:00:00Z',
    modelUsed: 'model-a',
    cached: false,
  };
}
function sse(...events: unknown[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events)
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      controller.close();
    },
  });
  return { body } as Response;
}
function click(container: HTMLElement, title: string) {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (candidate) => candidate.title === title || candidate.getAttribute('aria-label') === title
  );
  expect(button, title).toBeDefined();
  act(() => button!.click());
}
async function selectB(container: HTMLElement) {
  click(container, 'Change AI model');
  const choice = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
    button.textContent?.includes('Model B')
  );
  expect(choice).toBeDefined();
  act(() => choice!.click());
  await flushAsyncUpdates();
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  localStorage.setItem(STORAGE_KEYS.BRIEFING_MODEL, JSON.stringify(modelA));
  listProviders.mockResolvedValue({ providers: [] });
  listModels.mockResolvedValue({
    models: [
      { id: modelA.model, name: modelA.modelName, provider: 'openai' },
      { id: 'other', name: 'Of a provider without a key', provider: 'groq' },
      { id: modelB.model, name: modelB.modelName, provider: 'openai' },
    ],
  });
  getBriefing.mockResolvedValue({ aiBriefing: briefing('Cached briefing') });
  streamBriefing.mockResolvedValue(sse({ type: 'complete', briefing: briefing('Fresh briefing') }));
});
afterEach(cleanup);

describe('AIBriefingCard model selection ownership', () => {
  it('keeps ordinary refresh on the selected model working', async () => {
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Cached briefing');
    click(container, 'Regenerate briefing');
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Fresh briefing');
    expect(streamBriefing).toHaveBeenCalledTimes(1);
    expect(streamBriefing.mock.calls[0]![0].params).toEqual({
      provider: modelA.provider,
      model: modelA.model,
    });
  });

  it('starts one live regeneration when a different model is selected', async () => {
    listProviders.mockResolvedValue(configured);
    const pending = deferred<Response>();
    streamBriefing.mockReturnValue(pending.promise);
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    await selectB(container);
    expect(streamBriefing).toHaveBeenCalledTimes(1);
    expect(streamBriefing.mock.calls[0]![0].params).toEqual({
      provider: modelB.provider,
      model: modelB.model,
    });
    expect(streamBriefing.mock.calls[0]![0].signal.aborted).toBe(false);
    expect(getBriefing).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('generating...');
    await act(async () =>
      pending.resolve(sse({ type: 'complete', briefing: briefing('Model B result') }))
    );
    expect(container.textContent).toContain('Model B result');
  });

  it('regenerates the already selected model without a second cached request', async () => {
    listProviders.mockResolvedValue(configured);
    const pending = deferred<Response>();
    streamBriefing.mockReturnValue(pending.promise);
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    click(container, 'Change AI model');
    const choice = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('Model A')
    );
    act(() => choice!.click());
    await flushAsyncUpdates();
    expect(streamBriefing).toHaveBeenCalledTimes(1);
    expect(streamBriefing.mock.calls[0]![0].signal.aborted).toBe(false);
    expect(getBriefing).toHaveBeenCalledTimes(1);
    await act(async () =>
      pending.resolve(sse({ type: 'complete', briefing: briefing('Repeated model result') }))
    );
    expect(container.textContent).toContain('Repeated model result');
  });
});

describe('AIBriefingCard request ownership', () => {
  async function replaceInitialRequest() {
    localStorage.removeItem(STORAGE_KEYS.BRIEFING_MODEL);
    listProviders.mockResolvedValue(configured);
    const previous = deferred<{ aiBriefing: AIBriefing }>();
    getBriefing
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValue({ aiBriefing: briefing('Current provider result') });
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    expect(getBriefing.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(container.textContent).toContain('Current provider result');
    return { container, previous };
  }

  it('accepts the currently owned cached response', async () => {
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Cached briefing');
    expect(getBriefing.mock.calls[0]![0].signal.aborted).toBe(false);
  });

  it('ignores an old response that resolves after the provider has changed', async () => {
    const { container, previous } = await replaceInitialRequest();
    await act(async () => previous.resolve({ aiBriefing: briefing('Stale provider result') }));
    expect(container.textContent).toContain('Current provider result');
    expect(container.textContent).not.toContain('Stale provider result');
  });

  it('does not let an old abort end a newer streaming request', async () => {
    const { container, previous } = await replaceInitialRequest();
    const current = deferred<Response>();
    streamBriefing.mockReturnValue(current.promise);
    click(container, 'Regenerate briefing');
    const abort = new Error('Cancelled');
    abort.name = 'AbortError';
    await act(async () => previous.reject(abort));
    expect(container.textContent).toContain('generating...');
    await act(async () =>
      current.resolve(sse({ type: 'complete', briefing: briefing('New stream result') }))
    );
    expect(container.textContent).toContain('New stream result');
  });

  it('renders a current stream error and allows retry', async () => {
    streamBriefing.mockResolvedValueOnce(
      sse({ type: 'error', message: 'Provider rate limit reached' })
    );
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    click(container, 'Regenerate briefing');
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Provider rate limit reached');
    click(container, 'Refresh briefing');
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Fresh briefing');
  });

  it('aborts its pending request on unmount', async () => {
    getBriefing.mockReturnValue(new Promise(() => {}));
    render(<AIBriefingCard />);
    const signal = getBriefing.mock.calls[0]![0].signal;
    expect(signal.aborted).toBe(false);
    cleanup();
    expect(signal.aborted).toBe(true);
  });

  it('cancels and unlocks a replaced stream while keeping the new provider result', async () => {
    const providers = deferred<typeof configured>();
    listProviders.mockReturnValue(providers.promise);
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
    streamBriefing.mockResolvedValue({ body } as Response);
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    click(container, 'Regenerate briefing');
    await flushAsyncUpdates();
    expect(body.locked).toBe(true);
    // Switch the automatically chosen model while read() is explicitly pending.
    localStorage.removeItem(STORAGE_KEYS.BRIEFING_MODEL);
    getBriefing.mockResolvedValue({ aiBriefing: briefing('Replacement provider') });
    await act(async () => providers.resolve(configured));
    expect(container.textContent).toContain('Replacement provider');
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it('cancels a late stream response before acquiring its reader', async () => {
    const providers = deferred<typeof configured>();
    const response = deferred<Response>();
    listProviders.mockReturnValue(providers.promise);
    streamBriefing.mockReturnValue(response.promise);
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    click(container, 'Regenerate briefing');
    localStorage.removeItem(STORAGE_KEYS.BRIEFING_MODEL);
    getBriefing.mockResolvedValue({ aiBriefing: briefing('Current after late stream') });
    await act(async () => providers.resolve(configured));
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
    await act(async () => response.resolve({ body } as Response));
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
    expect(container.textContent).toContain('Current after late stream');
  });

  it('cancels and unlocks an active reader when unmounted', async () => {
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
    streamBriefing.mockResolvedValue({ body } as Response);
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    click(container, 'Regenerate briefing');
    await flushAsyncUpdates();
    expect(body.locked).toBe(true);
    cleanup();
    await flushAsyncUpdates();
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it('clears the previous stream state while loading a replacement cached response', async () => {
    const providers = deferred<typeof configured>();
    const replacement = deferred<{ aiBriefing: AIBriefing }>();
    listProviders.mockReturnValue(providers.promise);
    listModels.mockResolvedValue({
      models: [{ id: modelB.model, name: modelB.modelName, provider: 'openai' }],
    });
    getBriefing
      .mockResolvedValueOnce({ aiBriefing: briefing('Original cached response') })
      .mockReturnValueOnce(replacement.promise);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"type":"chunk","content":"Previous model partial"}\n\n')
        );
      },
    });
    streamBriefing.mockResolvedValue({ body } as Response);
    const container = render(<AIBriefingCard />);
    await flushAsyncUpdates();
    click(container, 'Regenerate briefing');
    await flushAsyncUpdates();
    expect(container.textContent).toContain('Previous model partial');
    await act(async () => providers.resolve(configured));
    expect(getBriefing.mock.calls[1]![0].params.model).toBe(modelB.model);
    expect(container.textContent).not.toContain('Previous model partial');
    expect(container.textContent).not.toContain('generating...');
    await act(async () =>
      replacement.resolve({ aiBriefing: briefing('Replacement cached response') })
    );
    expect(container.textContent).toContain('Replacement cached response');
  });
});
