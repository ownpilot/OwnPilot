/**
 * Voice Service
 *
 * Lightweight gateway-only service wrapping the existing audio-overrides
 * (OpenAI Whisper STT, OpenAI/ElevenLabs TTS) for programmatic use by
 * REST routes and channel normalizers.
 *
 * No core ServiceToken — the existing audio tools handle LLM-callable
 * operations. This service provides a clean API for non-tool consumers.
 */

import {
  resolveAudioConfig,
  callWhisperTranscribe,
  callOpenAITTS,
  callElevenLabsTTS,
  callLocalPiperTTS,
  diagnoseAudioSetup,
  type WhisperResult,
  type AudioDiagnostics,
} from '../tools/overrides/audio.js';
import { getLog } from './log.js';

const log = getLog('VoiceService');

// =============================================================================
// Types
// =============================================================================

interface TranscribeOptions {
  language?: string;
  prompt?: string;
}

interface TranscribeResult {
  text: string;
  language?: string;
  duration?: number;
  segments?: Array<{ start: number; end: number; text: string }>;
}

interface SynthesizeOptions {
  voice?: string;
  model?: string;
  speed?: number;
  format?: string;
  /** Cancels the provider request (e.g. the HTTP client disconnected). */
  signal?: AbortSignal;
}

interface SynthesizeResult {
  audio: Buffer;
  format: string;
  contentType: string;
}

interface VoiceConfigInfo {
  available: boolean;
  provider: string | null;
  sttSupported: boolean;
  ttsSupported: boolean;
  sttAvailable: boolean;
  ttsAvailable: boolean;
  voices: Array<{ id: string; name: string }>;
}

const OPENAI_VOICES = [
  { id: 'alloy', name: 'Alloy' },
  { id: 'echo', name: 'Echo' },
  { id: 'fable', name: 'Fable' },
  { id: 'onyx', name: 'Onyx' },
  { id: 'nova', name: 'Nova' },
  { id: 'shimmer', name: 'Shimmer' },
];

const FORMAT_CONTENT_TYPE: Record<string, string> = {
  mp3: 'audio/mpeg',
  opus: 'audio/opus',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  pcm: 'audio/pcm',
};

// =============================================================================
// Service
// =============================================================================

export class VoiceService {
  /**
   * Transcribe audio to text using Whisper.
   */
  async transcribe(
    audioBuffer: Buffer,
    filename: string,
    opts?: TranscribeOptions
  ): Promise<TranscribeResult> {
    const config = await resolveAudioConfig();
    if (!config) {
      throw new Error(
        'Voice service not configured. Set up an AI provider or Audio Service in Config Center.'
      );
    }

    // ElevenLabs has no Whisper-compatible STT endpoint, and its stored key must
    // never be sent to another vendor's API (getConfig reports sttSupported=false).
    if (config.providerType === 'elevenlabs') {
      throw new Error(
        'Speech-to-text is not supported by the ElevenLabs audio provider. Configure an OpenAI-compatible or local Audio Service for transcription.'
      );
    }

    const result: WhisperResult = await callWhisperTranscribe(
      config.apiKey,
      config.baseUrl,
      audioBuffer,
      filename,
      {
        language: opts?.language,
        prompt: opts?.prompt,
        responseFormat: 'verbose_json',
      }
    );

    log.info(`Transcribed ${filename}: ${result.text.length} chars`);
    return result;
  }

  /**
   * Synthesize text to audio using TTS.
   */
  async synthesize(text: string, opts?: SynthesizeOptions): Promise<SynthesizeResult> {
    const config = await resolveAudioConfig();
    if (!config) {
      throw new Error(
        'Voice service not configured. Set up an AI provider or Audio Service in Config Center.'
      );
    }

    const voice = opts?.voice || 'alloy';
    const model = opts?.model || 'tts-1';
    const speed = Math.min(Math.max(opts?.speed || 1.0, 0.25), 4.0);
    // Local Piper always emits WAV and callElevenLabsTTS always requests MP3
    // (Accept: audio/mpeg), so the label must follow the provider, not the request.
    const format =
      config.providerType === 'local'
        ? 'wav'
        : config.providerType === 'elevenlabs'
          ? 'mp3'
          : opts?.format || 'mp3';

    let audio: Buffer;

    if (config.providerType === 'local') {
      audio = await callLocalPiperTTS(config, text, voice, speed, opts?.signal);
    } else if (config.providerType === 'elevenlabs') {
      audio = await callElevenLabsTTS(config.apiKey, config.baseUrl, text, voice, opts?.signal);
    } else {
      audio = await callOpenAITTS(
        config.apiKey,
        config.baseUrl,
        text,
        voice,
        model,
        speed,
        format,
        opts?.signal
      );
    }

    const contentType = FORMAT_CONTENT_TYPE[format] || 'audio/mpeg';
    log.info(`Synthesized ${text.length} chars -> ${Math.round(audio.length / 1024)}KB ${format}`);

    return { audio, format, contentType };
  }

  /**
   * Check if voice services are available.
   */
  async isAvailable(): Promise<boolean> {
    const config = await resolveAudioConfig();
    return config !== null;
  }

  /**
   * Get voice configuration info.
   */
  async getConfig(): Promise<VoiceConfigInfo> {
    const config = await resolveAudioConfig();
    if (!config) {
      return {
        available: false,
        provider: null,
        sttSupported: false,
        ttsSupported: false,
        sttAvailable: false,
        ttsAvailable: false,
        voices: [],
      };
    }

    const sttSupported = config.providerType !== 'elevenlabs';
    const ttsSupported = true;

    return {
      available: true,
      provider: config.providerType,
      sttSupported,
      ttsSupported,
      sttAvailable: sttSupported,
      ttsAvailable: ttsSupported,
      voices: config.providerType === 'openai' ? OPENAI_VOICES : [],
    };
  }

  /**
   * Diagnose configured audio provider readiness without sending user audio/text.
   */
  async getDiagnostics(): Promise<AudioDiagnostics> {
    return diagnoseAudioSetup();
  }
}

// =============================================================================
// Singleton
// =============================================================================

let instance: VoiceService | null = null;

export function getVoiceService(): VoiceService {
  if (!instance) {
    instance = new VoiceService();
  }
  return instance;
}

/**
 * Reset the singleton (used on shutdown / in tests) so a fresh instance is
 * built on the next getVoiceService() call.
 */
export function resetVoiceService(): void {
  instance = null;
}
