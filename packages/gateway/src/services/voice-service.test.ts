/** What the tools do not use; the tools have their own test in tools/overrides/media.test.ts. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  connections: {} as Record<string, unknown>,
  fetch: vi.fn(),
}));

vi.mock('./provider/connection.js', () => ({
  getProviderConnection: async (id: string) => h.connections[id] ?? null,
}));
vi.mock('./app-settings.js', () => ({
  resolveDefaultProviderAndModel: async () => ({ provider: 'openai', model: 'm' }),
}));
vi.mock('./usage-tracking.js', () => ({ isFree: () => false }));
vi.mock('./provider/media-fetch.js', () => ({ fetchProviderEndpoint: h.fetch }));
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfigCenter: () => ({ getFieldValue: (_: string, field: string) => h.config[field] }),
}));

const { getVoiceService, resetVoiceService } = await import('./voice-service.js');

beforeEach(() => {
  h.fetch.mockReset().mockImplementation(async () => new Response('sound'));
  h.config = {};
  h.connections = { openai: { provider: 'openai', apiKey: 'k' } };
  resetVoiceService();
});

describe('VoiceService', () => {
  it('is one instance until it is reset', () => {
    const first = getVoiceService();
    expect(getVoiceService()).toBe(first);
    resetVoiceService();
    expect(getVoiceService()).not.toBe(first);
  });

  it.each([
    ['openai', true, 12],
    ['elevenlabs', false, 0],
    ['local', true, 0],
  ])('tells what %s can do', async (provider_type, sttSupported, voices) => {
    h.config = { provider_type, api_key: 'k' };
    const config = await getVoiceService().getConfig();
    expect(config).toMatchObject({
      available: true,
      provider: provider_type,
      sttSupported,
      ttsSupported: true,
    });
    expect(config.voices).toHaveLength(voices);
  });

  it('is not available without a key', async () => {
    h.connections = {};
    expect(await getVoiceService().isAvailable()).toBe(false);
    expect(await getVoiceService().getConfig()).toMatchObject({ available: false, voices: [] });
    expect(await getVoiceService().getDiagnostics()).toMatchObject({ configured: false });
    await expect(getVoiceService().synthesize('hi')).rejects.toThrow(/not configured/);
  });

  it('hands on the wishes and the signal, and names the content type', async () => {
    const { signal } = new AbortController();
    h.config = { api_key: 'k', base_url: 'https://speech.test' };
    const result = await getVoiceService().synthesize('hi', {
      voice: 'nova',
      model: 'tts-1-hd',
      speed: 0.1,
      format: 'opus',
      signal,
    });
    expect(result).toMatchObject({ format: 'opus', contentType: 'audio/opus' });
    const [, init] = h.fetch.mock.calls[0]!;
    expect(init.signal).toBe(signal);
    expect(JSON.parse(init.body)).toEqual({
      model: 'tts-1-hd',
      input: 'hi',
      voice: 'nova',
      speed: 0.25,
      response_format: 'opus',
    });
  });

  it('says what is missing for local speech', async () => {
    h.config = {
      provider_type: 'local',
      base_url: 'http://127.0.0.1:1',
      local_tts_command: 'no-such-piper',
      local_tts_model: 'no-such-model.onnx',
    };
    const { stt, tts, checks } = await getVoiceService().getDiagnostics();
    expect(stt.message).toMatch(/not reachable/);
    expect(tts.ok).toBe(false);
    expect(checks.map(({ name, ok }) => [name, ok])).toEqual([
      ['local_whisper_server', false],
      ['piper_model', false],
      ['piper_command', false],
      ['ffmpeg', expect.any(Boolean)],
    ]);
  });
});
