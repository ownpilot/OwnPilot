/** Speech to text and back, for the tools, the API and the channels. */

import { AUDIO_NOT_CONFIGURED, resolveAudioConfig, type AudioConfig } from './voice/config.js';
import { diagnoseAudioSetup, type AudioDiagnostics } from './voice/diagnostics.js';
import {
  recognize,
  speakWithElevenLabs,
  speakWithOpenAI,
  speakWithPiper,
  type Transcript,
} from './voice/providers.js';
import { getLog } from './log.js';

const log = getLog('VoiceService');

// =============================================================================
// Types
// =============================================================================

interface TranscribeOptions {
  language?: string;
  prompt?: string;
  signal?: AbortSignal;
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

async function requireConfig(): Promise<AudioConfig> {
  const config = await resolveAudioConfig();
  if (!config) throw new Error(AUDIO_NOT_CONFIGURED);
  return config;
}

async function recognizer(): Promise<AudioConfig> {
  const config = await requireConfig();
  if (config.providerType === 'elevenlabs') {
    throw new Error(
      'Speech-to-text is not supported by the ElevenLabs audio provider. Configure an OpenAI-compatible or local Audio Service for transcription.'
    );
  }
  return config;
}

export class VoiceService {
  async transcribe(
    audio: Buffer,
    filename: string,
    options: TranscribeOptions = {}
  ): Promise<Transcript> {
    const result = await recognize(await recognizer(), 'transcriptions', audio, filename, options);
    log.info(`Transcribed ${filename}: ${result.text.length} chars`);
    return result;
  }

  /** What was said, in English. */
  async translate(
    audio: Buffer,
    filename: string,
    options: Omit<TranscribeOptions, 'language'> = {}
  ): Promise<Transcript> {
    return recognize(await recognizer(), 'translations', audio, filename, options);
  }

  /** The format in the result follows the provider: only OpenAI's API has a choice. */
  async synthesize(text: string, options: SynthesizeOptions = {}): Promise<SynthesizeResult> {
    const config = await requireConfig();
    const speed = Math.min(Math.max(options.speed || 1, 0.25), 4);
    const speech = { ...options, text, speed };
    let format = options.format || 'mp3';
    let audio: Buffer;
    if (config.providerType === 'local') {
      format = 'wav';
      audio = await speakWithPiper(config, speech);
    } else if (config.providerType === 'elevenlabs') {
      format = 'mp3';
      audio = await speakWithElevenLabs(config, speech);
    } else {
      audio = await speakWithOpenAI(config, speech, format);
    }
    log.info(`Synthesized ${text.length} chars -> ${Math.round(audio.length / 1024)}KB ${format}`);
    return { audio, format, contentType: FORMAT_CONTENT_TYPE[format] || 'audio/mpeg' };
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
