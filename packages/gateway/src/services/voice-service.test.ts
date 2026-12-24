/**
 * Voice Service Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  mockResolveAudioConfig,
  mockCallWhisperTranscribe,
  mockCallOpenAITTS,
  mockCallElevenLabsTTS,
  mockCallLocalPiperTTS,
  mockDiagnoseAudioSetup,
} = vi.hoisted(() => ({
  mockResolveAudioConfig: vi.fn(),
  mockCallWhisperTranscribe: vi.fn(),
  mockCallOpenAITTS: vi.fn(),
  mockCallElevenLabsTTS: vi.fn(),
  mockCallLocalPiperTTS: vi.fn(),
  mockDiagnoseAudioSetup: vi.fn(),
}));

vi.mock('../tools/overrides/audio.js', () => ({
  resolveAudioConfig: mockResolveAudioConfig,
  callWhisperTranscribe: mockCallWhisperTranscribe,
  callOpenAITTS: mockCallOpenAITTS,
  callElevenLabsTTS: mockCallElevenLabsTTS,
  callLocalPiperTTS: mockCallLocalPiperTTS,
  diagnoseAudioSetup: mockDiagnoseAudioSetup,
}));

vi.mock('./log.js', () => ({
  getLog: vi.fn(() => ({ info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() })),
}));

import { VoiceService, getVoiceService } from './voice-service.js';

// ---------------------------------------------------------------------------
// Sample data
// ---------------------------------------------------------------------------

const openaiConfig = {
  apiKey: 'sk-test',
  baseUrl: 'https://api.openai.com',
  providerType: 'openai',
};

const elevenLabsConfig = {
  apiKey: 'el-key',
  baseUrl: 'https://api.elevenlabs.io',
  providerType: 'elevenlabs',
};

const localConfig = {
  baseUrl: 'http://127.0.0.1:2022',
  providerType: 'local',
  localTtsCommand: 'piper',
  localTtsModel: 'voices/tr_TR.onnx',
};

const whisperResult = {
  text: 'Hello world',
  language: 'en',
  duration: 2.5,
  segments: [{ start: 0, end: 2.5, text: 'Hello world' }],
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('VoiceService', () => {
  let service: VoiceService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new VoiceService();
  });

  // ---- transcribe ----

  describe('transcribe', () => {
    it('throws when audio config is not configured', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(null);
      await expect(service.transcribe(Buffer.from('audio'), 'test.wav')).rejects.toThrow(
        'Voice service not configured'
      );
    });

    it('transcribes audio using Whisper with OpenAI config', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallWhisperTranscribe.mockResolvedValueOnce(whisperResult);

      const result = await service.transcribe(Buffer.from('audio'), 'test.wav');
      expect(result).toBe(whisperResult);
      expect(mockCallWhisperTranscribe).toHaveBeenCalledWith(
        'sk-test',
        'https://api.openai.com',
        expect.any(Buffer),
        'test.wav',
        expect.objectContaining({ responseFormat: 'verbose_json' })
      );
    });

    it('refuses STT for ElevenLabs instead of sending its key to another vendor', async () => {
      // Regression (F600): the ElevenLabs key used to be sent as a Bearer token
      // to https://api.openai.com.
      mockResolveAudioConfig.mockResolvedValueOnce(elevenLabsConfig);

      await expect(service.transcribe(Buffer.from('audio'), 'test.mp3')).rejects.toThrow(
        'Speech-to-text is not supported by the ElevenLabs audio provider'
      );
      expect(mockCallWhisperTranscribe).not.toHaveBeenCalled();
    });

    it('passes language and prompt options', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallWhisperTranscribe.mockResolvedValueOnce(whisperResult);

      await service.transcribe(Buffer.from('audio'), 'test.wav', {
        language: 'fr',
        prompt: 'French speech',
      });

      expect(mockCallWhisperTranscribe).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ language: 'fr', prompt: 'French speech' })
      );
    });

    it('transcribes local audio without requiring an API key', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(localConfig);
      mockCallWhisperTranscribe.mockResolvedValueOnce(whisperResult);

      await service.transcribe(Buffer.from('audio'), 'voice.ogg');

      expect(mockCallWhisperTranscribe).toHaveBeenCalledWith(
        undefined,
        'http://127.0.0.1:2022',
        expect.any(Buffer),
        'voice.ogg',
        expect.any(Object)
      );
    });
  });

  // ---- synthesize ----

  describe('synthesize', () => {
    it('throws when audio config is not configured', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(null);
      await expect(service.synthesize('Hello world')).rejects.toThrow(
        'Voice service not configured'
      );
    });

    it('synthesizes using OpenAI TTS by default', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      const audioBuffer = Buffer.from('mp3-data');
      mockCallOpenAITTS.mockResolvedValueOnce(audioBuffer);

      const result = await service.synthesize('Hello world');
      expect(result.audio).toBe(audioBuffer);
      expect(result.format).toBe('mp3');
      expect(result.contentType).toBe('audio/mpeg');
      expect(mockCallOpenAITTS).toHaveBeenCalledWith(
        'sk-test',
        'https://api.openai.com',
        'Hello world',
        'alloy', // default voice
        'tts-1', // default model
        1.0, // default speed
        'mp3', // default format
        undefined // no cancellation signal
      );
    });

    it('synthesizes using ElevenLabs when providerType is elevenlabs', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(elevenLabsConfig);
      const audioBuffer = Buffer.from('el-audio');
      mockCallElevenLabsTTS.mockResolvedValueOnce(audioBuffer);

      const result = await service.synthesize('Hello ElevenLabs');
      expect(result.audio).toBe(audioBuffer);
      expect(mockCallElevenLabsTTS).toHaveBeenCalledWith(
        'el-key',
        'https://api.elevenlabs.io',
        'Hello ElevenLabs',
        'alloy', // default voice
        undefined // no cancellation signal
      );
      expect(mockCallOpenAITTS).not.toHaveBeenCalled();
    });

    it('labels ElevenLabs output as MP3 whatever format was requested', async () => {
      // Regression (F601): callElevenLabsTTS always returns MP3; an 'opus' label made
      // the Telegram voice path skip its OGG/Opus conversion.
      mockResolveAudioConfig.mockResolvedValueOnce(elevenLabsConfig);
      mockCallElevenLabsTTS.mockResolvedValueOnce(Buffer.from('ID3-mp3'));

      const result = await service.synthesize('Hello', { format: 'opus' });

      expect(result.format).toBe('mp3');
      expect(result.contentType).toBe('audio/mpeg');
    });

    it('synthesizes using local Piper when providerType is local', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(localConfig);
      const audioBuffer = Buffer.from('wav-data');
      mockCallLocalPiperTTS.mockResolvedValueOnce(audioBuffer);

      const result = await service.synthesize('Merhaba', { format: 'opus' });

      expect(result.audio).toBe(audioBuffer);
      expect(result.format).toBe('wav');
      expect(result.contentType).toBe('audio/wav');
      expect(mockCallLocalPiperTTS).toHaveBeenCalledWith(
        localConfig,
        'Merhaba',
        'alloy',
        1,
        undefined // no cancellation signal
      );
      expect(mockCallOpenAITTS).not.toHaveBeenCalled();
      expect(mockCallElevenLabsTTS).not.toHaveBeenCalled();
    });

    it('uses provided voice, model, speed, and format options', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallOpenAITTS.mockResolvedValueOnce(Buffer.from('audio'));

      await service.synthesize('test', {
        voice: 'nova',
        model: 'tts-1-hd',
        speed: 1.5,
        format: 'opus',
      });

      expect(mockCallOpenAITTS).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'test',
        'nova',
        'tts-1-hd',
        1.5,
        'opus',
        undefined
      );
    });

    it('clamps speed to min 0.25', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallOpenAITTS.mockResolvedValueOnce(Buffer.from('audio'));

      await service.synthesize('test', { speed: 0.1 });
      expect(mockCallOpenAITTS).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        0.25,
        expect.anything(),
        undefined
      );
    });

    it('clamps speed to max 4.0', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallOpenAITTS.mockResolvedValueOnce(Buffer.from('audio'));

      await service.synthesize('test', { speed: 10 });
      expect(mockCallOpenAITTS).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        4.0,
        expect.anything(),
        undefined
      );
    });

    it('forwards the cancellation signal to the TTS provider call', async () => {
      // Regression (F662): POST /voice/synthesize passes the request's abort signal
      // so a client disconnect cancels the provider request.
      const signal = new AbortController().signal;
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallOpenAITTS.mockResolvedValueOnce(Buffer.from('audio'));
      await service.synthesize('a', { signal });
      expect(mockCallOpenAITTS.mock.calls[0]![7]).toBe(signal);

      mockResolveAudioConfig.mockResolvedValueOnce(elevenLabsConfig);
      mockCallElevenLabsTTS.mockResolvedValueOnce(Buffer.from('audio'));
      await service.synthesize('b', { signal });
      expect(mockCallElevenLabsTTS.mock.calls[0]![4]).toBe(signal);

      // F711: local Piper is cancellable too (the process is killed on abort).
      mockResolveAudioConfig.mockResolvedValueOnce(localConfig);
      mockCallLocalPiperTTS.mockResolvedValueOnce(Buffer.from('wav'));
      await service.synthesize('c', { signal });
      expect(mockCallLocalPiperTTS.mock.calls[0]![4]).toBe(signal);
    });

    it('uses audio/mpeg for unknown format', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallOpenAITTS.mockResolvedValueOnce(Buffer.from('audio'));

      const result = await service.synthesize('test', { format: 'unknown-format' });
      expect(result.contentType).toBe('audio/mpeg');
    });

    it('returns correct contentType for opus format', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallOpenAITTS.mockResolvedValueOnce(Buffer.from('audio'));

      const result = await service.synthesize('test', { format: 'opus' });
      expect(result.contentType).toBe('audio/opus');
    });

    it('returns correct contentType for wav format', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      mockCallOpenAITTS.mockResolvedValueOnce(Buffer.from('audio'));

      const result = await service.synthesize('test', { format: 'wav' });
      expect(result.contentType).toBe('audio/wav');
    });
  });

  // ---- isAvailable ----

  describe('isAvailable', () => {
    it('returns true when config is available', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      expect(await service.isAvailable()).toBe(true);
    });

    it('returns false when config is null', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(null);
      expect(await service.isAvailable()).toBe(false);
    });
  });

  // ---- getConfig ----

  describe('getConfig', () => {
    it('returns unavailable config when not configured', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(null);
      const config = await service.getConfig();
      expect(config).toEqual({
        available: false,
        provider: null,
        sttSupported: false,
        ttsSupported: false,
        sttAvailable: false,
        ttsAvailable: false,
        voices: [],
      });
    });

    it('returns openai config with voices', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(openaiConfig);
      const config = await service.getConfig();
      expect(config.available).toBe(true);
      expect(config.provider).toBe('openai');
      expect(config.sttSupported).toBe(true);
      expect(config.ttsSupported).toBe(true);
      expect(config.sttAvailable).toBe(true);
      expect(config.ttsAvailable).toBe(true);
      expect(config.voices.length).toBeGreaterThan(0);
      expect(config.voices[0]).toHaveProperty('id');
      expect(config.voices[0]).toHaveProperty('name');
    });

    it('returns elevenlabs config without voices and sttSupported=false', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(elevenLabsConfig);
      const config = await service.getConfig();
      expect(config.available).toBe(true);
      expect(config.provider).toBe('elevenlabs');
      expect(config.sttSupported).toBe(false); // ElevenLabs is TTS-only
      expect(config.ttsSupported).toBe(true);
      expect(config.sttAvailable).toBe(false);
      expect(config.ttsAvailable).toBe(true);
      expect(config.voices).toEqual([]);
    });

    it('returns local config with STT and TTS support but no cloud voices', async () => {
      mockResolveAudioConfig.mockResolvedValueOnce(localConfig);
      const config = await service.getConfig();
      expect(config.available).toBe(true);
      expect(config.provider).toBe('local');
      expect(config.sttSupported).toBe(true);
      expect(config.ttsSupported).toBe(true);
      expect(config.voices).toEqual([]);
    });
  });

  // ---- getDiagnostics ----

  describe('getDiagnostics', () => {
    it('returns audio diagnostics from audio overrides', async () => {
      const diagnostics = {
        configured: true,
        provider: 'local',
        stt: { supported: true, ok: true, message: 'ready' },
        tts: { supported: true, ok: true, message: 'ready' },
        checks: [],
      };
      mockDiagnoseAudioSetup.mockResolvedValueOnce(diagnostics);

      await expect(service.getDiagnostics()).resolves.toBe(diagnostics);
      expect(mockDiagnoseAudioSetup).toHaveBeenCalledOnce();
    });
  });
});

// ---- Singleton ----

describe('getVoiceService', () => {
  it('returns a VoiceService instance', () => {
    const svc = getVoiceService();
    expect(svc).toBeInstanceOf(VoiceService);
  });
});
