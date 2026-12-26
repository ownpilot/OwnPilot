import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ safeFetch: vi.fn(), checkModelCall: vi.fn() }));

vi.mock('@ownpilot/core/costs', () => ({ checkModelCall: h.checkModelCall }));
vi.mock('../../utils/safe-fetch.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  safeFetch: h.safeFetch,
}));

const { SafeFetchError } = await import('../../utils/safe-fetch.js');
const { fetchProviderEndpoint } = await import('./media-fetch.js');

describe('fetchProviderEndpoint', () => {
  const plainFetch = vi.fn(async () => new Response('plain'));
  const init = { method: 'POST', headers: { Authorization: 'Bearer k' }, body: '{}' };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', plainFetch);
    vi.stubEnv('OWNPILOT_ALLOW_LOCAL_LLM_URL', '');
    h.safeFetch.mockResolvedValue(new Response('safe'));
    h.checkModelCall.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('sends a key only through the guard against private addresses', async () => {
    await fetchProviderEndpoint('https://api.test/v1', init, { credentialed: true });
    expect(h.safeFetch).toHaveBeenCalledWith('https://api.test/v1', expect.objectContaining(init));
    expect(plainFetch).not.toHaveBeenCalled();

    h.safeFetch.mockRejectedValue(new SafeFetchError('blocked', 'SSRF_BLOCKED'));
    await expect(
      fetchProviderEndpoint('http://10.0.0.1', init, { credentialed: true })
    ).rejects.toThrow(/OWNPILOT_ALLOW_LOCAL_LLM_URL=true/);
  });

  it('reaches a local server without a key, or when the owner allows it', async () => {
    await fetchProviderEndpoint('http://127.0.0.1:2022', {}, { credentialed: false });
    vi.stubEnv('OWNPILOT_ALLOW_LOCAL_LLM_URL', 'true');
    await fetchProviderEndpoint('http://127.0.0.1:8080', init, { credentialed: true });
    expect(plainFetch).toHaveBeenCalledTimes(2);
    expect(h.checkModelCall).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the budget is used up', async () => {
    h.checkModelCall.mockResolvedValue(new Error('Budget used up'));
    await expect(
      fetchProviderEndpoint('https://api.test', init, { credentialed: true })
    ).rejects.toThrow('Budget used up');
    expect(h.safeFetch).not.toHaveBeenCalled();
  });

  it('encodes a form, because the guard does not know it', async () => {
    const body = new FormData();
    body.append('model', 'whisper-1');
    await fetchProviderEndpoint(
      'https://api.test',
      { method: 'POST', headers: { Authorization: 'Bearer k' }, body },
      { credentialed: true }
    );
    const sent = h.safeFetch.mock.calls[0]![1];
    expect(sent.headers).toMatchObject({
      Authorization: 'Bearer k',
      'Content-Type': expect.stringContaining('boundary='),
    });
    expect(new TextDecoder().decode(sent.body)).toContain('whisper-1');
  });
});
