/** Which model speaks and which one listens. */

import { getLog } from '../log.js';
import type { AudioConfig } from './config.js';

const log = getLog('VoiceService');

export const SPEECH_MODELS = { openai: 'gpt-audio-1.5', elevenlabs: 'eleven_multilingual_v2' };
export const RECOGNITION_MODEL = 'gpt-transcribe';

/** The names that servers with the same API as OpenAI usually take. */
const COMPATIBLE_SPEECH_MODEL = 'tts-1';
const COMPATIBLE_RECOGNITION_MODEL = 'whisper-1';

/** OpenAI turns these off on 2027-01-06 and 2027-02-26; settings can still name them. */
const ENDED = /^(tts-1|gpt-4o-mini-tts|whisper-1|gpt-4o(-mini)?-transcribe)/;

const isOpenAI = ({ baseUrl }: AudioConfig) => new URL(baseUrl).hostname === 'api.openai.com';

function current(wanted: string | undefined, model: string): string {
  if (!wanted) return model;
  if (!ENDED.test(wanted)) return wanted;
  log.warn(`OpenAI ends "${wanted}"; using "${model}". Change the Audio Service settings.`);
  return model;
}

export function speechModel(config: AudioConfig, wanted?: string): string {
  // A model in a request is one of OpenAI.
  if (config.providerType === 'elevenlabs') return config.ttsModel ?? SPEECH_MODELS.elevenlabs;
  const chosen = wanted ?? config.ttsModel;
  return isOpenAI(config)
    ? current(chosen, SPEECH_MODELS.openai)
    : (chosen ?? COMPATIBLE_SPEECH_MODEL);
}

export function recognitionModel(config: AudioConfig): string {
  return isOpenAI(config)
    ? current(config.sttModel, RECOGNITION_MODEL)
    : (config.sttModel ?? COMPATIBLE_RECOGNITION_MODEL);
}
