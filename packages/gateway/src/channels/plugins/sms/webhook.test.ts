import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockHasChannelService, mockGetChannelService } = vi.hoisted(() => ({
  mockHasChannelService: vi.fn(),
  mockGetChannelService: vi.fn(),
}));

vi.mock('@ownpilot/core/channels', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hasChannelService: mockHasChannelService,
  getChannelService: mockGetChannelService,
}));

import { handleSmsWebhook } from './webhook.js';

function makeFakeContext() {
  const headers = new Map<string, string>();
  return {
    req: {
      path: '/webhooks/sms',
      parseBody: async () => ({}),
      header: () => undefined,
    },
    header: (k: string, v: string) => {
      headers.set(k.toLowerCase(), v);
    },
    body: (data: string, status: number) =>
      new Response(data, { status, headers: Object.fromEntries(headers) }),
    text: (data: string, status: number) => new Response(data, { status }),
  };
}

describe('handleSmsWebhook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 503 without calling getChannelService when ChannelService is unavailable', async () => {
    mockHasChannelService.mockReturnValue(false);
    mockGetChannelService.mockImplementation(() => {
      throw new Error('ChannelService not initialized');
    });

    const res = await handleSmsWebhook(makeFakeContext() as never);

    expect(res.status).toBe(503);
    expect(mockGetChannelService).not.toHaveBeenCalled();
  });

  it('returns 200 empty TwiML when SMS channel is not connected', async () => {
    mockHasChannelService.mockReturnValue(true);
    mockGetChannelService.mockReturnValue({ getChannel: () => undefined });

    const res = await handleSmsWebhook(makeFakeContext() as never);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<Response/>');
  });
});
