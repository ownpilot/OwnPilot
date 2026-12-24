import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dashboardApi } from './misc';

const mockFetch = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(
    new Response('data: "[DONE]"\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('briefing stream wire contract', () => {
  it('keeps the default-provider empty POST body and raw response', async () => {
    const response = await dashboardApi.briefingStream();
    expect(response.ok).toBe(true);
    const [url, options] = mockFetch.mock.calls[0]!;
    expect(url).toBe('/api/v1/dashboard/briefing/stream');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({});
    expect(await response.text()).toContain('[DONE]');
  });

  it('sends provider and model in the JSON body consumed by the gateway', async () => {
    const controller = new AbortController();
    const selection = { provider: 'anthropic', model: 'selected-model' };
    await dashboardApi.briefingStream({
      signal: controller.signal,
      params: selection,
      headers: { Accept: 'text/event-stream' },
    });
    const [, options] = mockFetch.mock.calls[0]!;
    expect(JSON.parse(options.body)).toEqual(selection);
    expect(options.headers['Content-Type']).toBe('application/json');
    expect(options.headers.Accept).toBe('text/event-stream');
    expect(options.signal).toBe(controller.signal);
  });

  it.each([{ provider: 'anthropic' }, { model: 'selected-model' }])(
    'preserves a partial selection %j without forwarding unrelated query fields',
    async (selection) => {
      await dashboardApi.briefingStream({ params: { ...selection, preview: true } });
      expect(JSON.parse(mockFetch.mock.calls[0]![1].body)).toEqual(selection);
    }
  );
});
