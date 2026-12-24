import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { providerAuthApi } from './providerAuth';
const transport = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', transport);
  transport.mockReset();
  transport.mockImplementation(async (_url: string, options: RequestInit) => {
    if (options.signal?.aborted) throw new DOMException('fixture aborted', 'AbortError');
    return new Response(
      JSON.stringify({
        success: true,
        data: { provider: 'fixture-a', status: 'pending', intervalSec: 1 },
      }),
      {
        headers: { 'Content-Type': 'application/json' },
      }
    );
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('OAuth device flow ownership', () => {
  it('retains the existing default start and poll POST contract', async () => {
    await providerAuthApi.startDeviceFlow('fixture-a');
    await providerAuthApi.pollDeviceFlow('fixture-a');
    expect(transport.mock.calls.map((call) => call[0])).toEqual([
      '/api/v1/provider-auth/oauth/device/start',
      '/api/v1/provider-auth/oauth/device/poll',
    ]);
    for (const [, options] of transport.mock.calls) {
      expect(options.method).toBe('POST');
      expect(JSON.parse(options.body)).toEqual({ provider: 'fixture-a' });
    }
  });

  it.each(['startDeviceFlow', 'pollDeviceFlow'] as const)(
    'propagates %s cancellation through the real API client',
    async (method) => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        providerAuthApi[method]('fixture-a', { signal: controller.signal })
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(transport.mock.calls[0]![1].signal).toBe(controller.signal);
    }
  );
});
