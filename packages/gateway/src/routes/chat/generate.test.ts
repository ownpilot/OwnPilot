import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

const mocks = vi.hoisted(() => ({
  pick: vi.fn(),
  create: vi.fn(),
  chat: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('@ownpilot/core/services', () => ({ getLLMRouter: () => ({ pick: mocks.pick }) }));
vi.mock('../../services/agent/runner-utils.js', () => ({ createConfiguredAgent: mocks.create }));
import { chatGenerationRoutes } from './generate.js';

function request(body: unknown, signal?: AbortSignal) {
  return new Hono().route('/chat/generate', chatGenerationRoutes).request('/chat/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.pick.mockResolvedValue({ provider: 'configured-provider', model: 'configured-model' });
  mocks.create.mockResolvedValue({ chat: mocks.chat, cancel: mocks.cancel });
  mocks.chat.mockResolvedValue({
    ok: true,
    value: { content: 'Generated answer', usage: { promptTokens: 10, completionTokens: 4 } },
  });
});

describe('Isolated AI generation', () => {
  it('uses the configured chat model and a fresh tool-free runtime for each request', async () => {
    const first = await request({
      message: 'Propose a profile.',
      systemPrompt: 'Design configuration only.',
    });
    const second = await request({ message: 'Propose another profile.' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((await first.json()).data).toMatchObject({
      message: 'Generated answer',
      provider: 'configured-provider',
      model: 'configured-model',
      usage: { promptTokens: 10 },
    });
    expect(mocks.pick).toHaveBeenCalledWith(
      expect.objectContaining({
        process: 'chat',
        explicitProvider: undefined,
        explicitModel: undefined,
      })
    );
    const configurations = mocks.create.mock.calls.map((call) => call[0]);
    expect(configurations[0]).toMatchObject({
      systemPrompt: 'Design configuration only.',
      toolFilter: [],
      maxTurns: 1,
    });
    expect(configurations[0].conversationId).not.toBe(configurations[1].conversationId);
    expect(mocks.chat).toHaveBeenCalledWith(
      'Propose a profile.',
      expect.objectContaining({ stream: false })
    );
  });

  it('forwards explicit model overrides through the canonical router', async () => {
    await request({ message: 'Write a prompt.', provider: 'custom', model: 'custom-model' });
    expect(mocks.pick).toHaveBeenCalledWith(
      expect.objectContaining({ explicitProvider: 'custom', explicitModel: 'custom-model' })
    );
  });

  it.each([
    { message: '' },
    { message: 'x', agentId: 'existing-agent' },
    { message: 'x', directTools: ['execute_code'] },
    { message: 1 },
  ])('rejects invalid generation input %j before resolving a model', async (body) => {
    const response = await request(body);
    expect(response.status).toBe(400);
    expect(mocks.pick).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('reports missing configuration instead of choosing a client fallback model', async () => {
    mocks.pick.mockRejectedValue(new HTTPException(400, { message: 'No AI provider configured' }));
    const response = await request({ message: 'Write a prompt.' });
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toBe('No AI provider configured');
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('returns provider failures as failed requests', async () => {
    mocks.chat.mockResolvedValue({ ok: false, error: new Error('Provider unavailable') });
    const response = await request({ message: 'Write a prompt.' });
    expect(response.status).toBe(500);
    expect((await response.json()).error.message).toBe('Provider unavailable');
  });

  it('reports the API-only generation boundary before initializing a CLI runtime', async () => {
    mocks.pick.mockResolvedValue({ provider: 'cli-codex', model: 'default' });
    const response = await request({ message: 'Write a prompt.' });
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain('API-backed chat model');
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('streams actual provider deltas followed by one final completion', async () => {
    mocks.chat.mockImplementation(async (_message, options) => {
      options.onChunk({ id: '1', content: 'Generated ', done: false });
      options.onChunk({ id: '2', content: 'answer', done: false });
      return { ok: true, value: { content: 'Generated answer' } };
    });
    const response = await request({ message: 'Write a prompt.', stream: true });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events = (await response.text())
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)));
    expect(events).toEqual([
      { delta: 'Generated ' },
      { delta: 'answer' },
      {
        done: true,
        content: 'Generated answer',
        provider: 'configured-provider',
        model: 'configured-model',
      },
    ]);
  });

  it('streams provider failures without a successful completion', async () => {
    mocks.chat.mockResolvedValue({ ok: false, error: new Error('Provider unavailable') });
    const response = await request({ message: 'Write a prompt.', stream: true });
    const content = await response.text();
    expect(content).toContain('Provider unavailable');
    expect(content).not.toContain('"done":true');
  });

  it('cancels an in-flight runtime and removes the request abort listener', async () => {
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    mocks.chat.mockImplementation(
      () =>
        new Promise((resolve) => {
          mocks.cancel.mockImplementation(() =>
            resolve({ ok: false, error: new Error('Aborted') })
          );
          started();
        })
    );
    const pending = request({ message: 'Write a prompt.' }, controller.signal);
    await ready;
    controller.abort();
    expect((await pending).status).toBe(408);
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('does not initialize a runtime for an already cancelled request', async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await request({ message: 'Write a prompt.' }, controller.signal)).status).toBe(408);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
