import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChannelNotConfiguredError } from '../../not-configured.js';
import { SmsChannelAPI } from './sms-api.js';

describe('SmsChannelAPI', () => {
  const originalFetch = globalThis.fetch;
  let capturedUrls: string[] = [];

  beforeEach(() => {
    capturedUrls = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      capturedUrls.push(String(input));
      return new Response(JSON.stringify({ sid: 'SM123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('URL-encodes account_sid in connect and sendMessage Twilio requests', async () => {
    const rawSid = 'AC123/../../other?x=1';
    const encoded = encodeURIComponent(rawSid);
    const api = new SmsChannelAPI(
      { account_sid: rawSid, auth_token: 'tok', from_number: '+15550001111' },
      'channel.sms'
    );

    await api.connect();
    await api.sendMessage({ platformChatId: '+15550002222', text: 'hello' } as never);

    expect(capturedUrls[0]).toBe(`https://api.twilio.com/2010-04-01/Accounts/${encoded}.json`);
    expect(capturedUrls[1]).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${encoded}/Messages.json`
    );
  });

  it('does not report a connection without settings or with refused ones', async () => {
    await expect(new SmsChannelAPI({}, 'channel.sms').connect()).rejects.toThrow(
      ChannelNotConfiguredError
    );
    expect(fetch).not.toHaveBeenCalled();

    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 401 }));
    const api = new SmsChannelAPI(
      { account_sid: 'AC1', auth_token: 'bad', from_number: '+15550001111' },
      'channel.sms'
    );
    await expect(api.connect()).rejects.toThrow('HTTP 401');
    expect(api.getStatus()).toBe('error');
  });

  it('sends a long text in several messages', async () => {
    const api = new SmsChannelAPI(
      { account_sid: 'AC1', auth_token: 'tok', from_number: '+15550001111' },
      'channel.sms'
    );
    await api.connect();
    vi.mocked(fetch).mockClear();
    const text = `${'a'.repeat(1590)}\n${'b'.repeat(1590)}`;
    await api.sendMessage({ platformChatId: '+15550002222', text } as never);
    const bodies = vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => (init!.body as URLSearchParams).get('Body'));
    expect(bodies.join('\n')).toBe(text);
  });
});
