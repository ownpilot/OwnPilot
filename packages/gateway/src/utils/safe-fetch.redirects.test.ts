/**
 * safeFetch redirect semantics (F1269): credentials do not follow a cross-origin redirect and
 * 303 / POST-302 redirects become bodyless GETs. DNS is mocked so the test is hermetic.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

const { safeFetch } = await import('./safe-fetch.js');

interface Call {
  url: string;
  method?: string;
  body?: unknown;
  headers: Record<string, string>;
}
const calls: Call[] = [];

function script(hops: Array<{ status: number; location?: string }>) {
  let i = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const requestInit = init as RequestInit | undefined;
    const headers: Record<string, string> = {};
    new Headers(requestInit?.headers).forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    calls.push({
      url: String(input),
      method: requestInit?.method,
      body: requestInit?.body,
      headers,
    });
    const hop = hops[i++] ?? { status: 200 };
    const redirect = hop.status >= 300 && hop.status < 400;
    return new Response(redirect ? null : 'ok', {
      status: hop.status,
      headers: hop.location ? { location: hop.location } : {},
    });
  });
}

const CREDENTIALS = {
  Authorization: 'Bearer SECRET',
  Cookie: 'sid=1',
  'Proxy-Authorization': 'Basic x',
  'X-Trace': 't',
};

describe('safeFetch redirect semantics', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.restoreAllMocks();
  });

  it('keeps method, body and credentials on a same-origin 307', async () => {
    script([{ status: 307, location: '/next' }, { status: 200 }]);
    await safeFetch('https://api.example.com/start', {
      method: 'POST',
      body: 'payload',
      headers: CREDENTIALS,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url).toBe('https://api.example.com/next');
    expect(calls[1]!.method).toBe('POST');
    expect(calls[1]!.body).toBe('payload');
    expect(calls[1]!.headers['authorization']).toBe('Bearer SECRET');
  });

  it('F1269: does not forward credentials to a different origin', async () => {
    script([{ status: 302, location: 'https://evil.example.net/steal' }, { status: 200 }]);
    await safeFetch('https://api.example.com/start', { headers: CREDENTIALS });
    const hop = calls[1]!;
    expect(hop.headers['authorization']).toBeUndefined();
    expect(hop.headers['cookie']).toBeUndefined();
    expect(hop.headers['proxy-authorization']).toBeUndefined();
    // Its name does not tell whether it holds a key.
    expect(hop.headers['x-trace']).toBeUndefined();
  });

  it('keeps the headers that hold no secret', async () => {
    script([{ status: 302, location: 'https://cdn.example.net/file' }, { status: 200 }]);
    await safeFetch('https://api.example.com/start', { headers: { Accept: 'image/png' } });
    expect(calls[1]!.headers['accept']).toBe('image/png');
  });

  it('F1269: a 303 after POST becomes a GET without body or entity headers', async () => {
    script([{ status: 303, location: '/done' }, { status: 200 }]);
    await safeFetch('https://api.example.com/submit', {
      method: 'POST',
      body: 'a=1',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    const hop = calls[1]!;
    expect(hop.method).toBe('GET');
    expect(hop.body).toBeUndefined();
    expect(hop.headers['content-type']).toBeUndefined();
  });

  it('F1269: a 302 after POST also becomes a GET, but a 302 after PUT keeps its method', async () => {
    script([{ status: 302, location: '/a' }, { status: 200 }]);
    await safeFetch('https://api.example.com/x', { method: 'POST', body: 'b' });
    expect(calls[1]!.method).toBe('GET');

    calls.length = 0;
    vi.restoreAllMocks();
    script([{ status: 302, location: '/a' }, { status: 200 }]);
    await safeFetch('https://api.example.com/x', { method: 'PUT', body: 'b' });
    expect(calls[1]!.method).toBe('PUT');
    expect(calls[1]!.body).toBe('b');
  });
});
