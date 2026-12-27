/** Speech to text and back, for the tools, the API and the channels. */

import { extname } from 'node:path';
import { AUDIO_NOT_CONFIGURED, resolveAudioConfig, type AudioConfig } from './voice/config.js';
import { diagnoseAudioSetup, type AudioDiagnostics } from './voice/diagnostics.js';
import {
  OPENAI_VOICES,
  recognize,
  speakWithChatModel,
  speakWithElevenLabs,
  speakWithOpenAI,
  speakWithPiper,
  type Transcript,
} from './voice/providers.js';
import { recognitionModel, speechModel } from './voice/models.js';
import { getLog } from './log.js';
import { meterMedia } from './provider/media-meter.js';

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

/** Slow speech: rather too much than too little. */
const CHARACTERS_PER_SECOND = 12;
const AUDIO_TOKENS_PER_SECOND = 20;
/** What the model for speech can say at once. */
const MAX_SPEECH_TOKENS = 16_384;

/** Bytes of a second of speech at a low bit rate, so that the estimate is not too short. */
const BYTES_PER_SECOND: Record<string, number> = { '.wav': 16_000, '.flac': 12_000, '.mp3': 4000 };
const COMPRESSED_BYTES_PER_SECOND = 2000;

/** A local server has no key and costs nothing. */
async function hear(
  audio: Buffer,
  filename: string,
  options: TranscribeOptions
): Promise<Transcript> {
  const config = await recognizer();
  const model = recognitionModel(config);
  if (config.providerType === 'local') return recognize(config, model, audio, filename, options);
  const rate = BYTES_PER_SECOND[extname(filename).toLowerCase()] ?? COMPRESSED_BYTES_PER_SECOND;
  const expected = { seconds: audio.length / rate };
  return meterMedia(
    {
      baseUrl: config.baseUrl,
      model,
      provider: config.account ?? config.providerType,
      account: config.account,
      requestType: 'audio',
      expected,
    },
    (answered) =>
      recognize(config, model, audio, filename, options, (use) =>
        // Not every server says how long it was.
        answered(use.seconds || use.audioTokens ? use : expected)
      )
  );
}

export class VoiceService {
  async transcribe(
    audio: Buffer,
    filename: string,
    options: TranscribeOptions = {}
  ): Promise<Transcript> {
    const result = await hear(audio, filename, options);
    log.info(`Transcribed ${filename}: ${result.text.length} chars`);
    return result;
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
    } else {
      const eleven = config.providerType === 'elevenlabs';
      if (eleven) format = 'mp3';
      const model = speechModel(config, options.model);
      const chat = /^gpt-audio/.test(model);
      const seconds = text.length / CHARACTERS_PER_SECOND / speed;
      const audioTokens = Math.ceil(seconds * AUDIO_TOKENS_PER_SECOND);
      const expected = {
        characters: text.length,
        textTokens: Math.ceil(text.length / 4),
        ...(chat ? { outputAudioTokens: audioTokens } : { outputSeconds: seconds }),
      };
      const request = { ...speech, model };
      const speak = () =>
        meterMedia(
          {
            baseUrl: config.baseUrl,
            model,
            provider: config.account ?? config.providerType,
            account: config.account,
            requestType: 'audio',
            expected,
          },
          async (answered) => {
            if (chat) {
              // Room for languages with few letters for much sound.
              const maxTokens = Math.min(audioTokens * 4 + 500, MAX_SPEECH_TOKENS);
              return speakWithChatModel(config, request, format, maxTokens, answered);
            }
            const spoken = await (eleven
              ? speakWithElevenLabs(config, request)
              : speakWithOpenAI(config, request, format));
            answered(expected);
            return spoken;
          }
        );
      // The second try is a call of its own, so the budget is asked again.
      const spoken = (await speak()) ?? (await speak());
      if (!spoken) throw new Error('The speech model did not read the text as it is. Try again.');
      audio = spoken;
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
      voices:
        config.providerType === 'openai'
          ? OPENAI_VOICES.map((id) => ({ id, name: id[0]!.toUpperCase() + id.slice(1) }))
          : [],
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
