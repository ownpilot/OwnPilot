/** Which service turns speech into text and back. */

import { getConfigCenter } from '@ownpilot/core/services';
import { resolveDefaultProviderAndModel } from '../app-settings.js';
import { getProviderConnection } from '../provider/connection.js';

export const AUDIO_NOT_CONFIGURED =
  'Audio service not configured. Either configure an OpenAI-compatible AI provider in Settings, or set up the Audio Service in Config Center.';

interface CommonConfig {
  baseUrl: string;
  /** What the owner chose; each provider has its own defaults. */
  ttsModel?: string;
  ttsVoice?: string;
  sttModel?: string;
  /** The AI provider whose key this is; none when the service has its own. */
  account?: string;
}

export type AudioConfig = CommonConfig &
  (
    | { providerType: 'openai' | 'elevenlabs'; apiKey: string }
    | { providerType: 'local'; apiKey?: undefined; piperCommand: string; piperModel?: string }
  );

const DEFAULT_URLS = {
  openai: 'https://api.openai.com',
  elevenlabs: 'https://api.elevenlabs.io',
  local: 'http://127.0.0.1:2022',
};

/** The calls add `/v1/...` themselves. */
const trimBaseUrl = (url: string) => url.replace(/\/+$/, '').replace(/\/v1$/, '');

export async function resolveAudioConfig(): Promise<AudioConfig | null> {
  const field = (name: string) => {
    const value = getConfigCenter().getFieldValue('audio_service', name);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const type = field('provider_type');
  const providerType = type === 'local' || type === 'elevenlabs' ? type : 'openai';
  const common = {
    baseUrl: trimBaseUrl(field('base_url') ?? DEFAULT_URLS[providerType]),
    ttsModel: field('tts_model'),
    ttsVoice: field('tts_voice'),
    sttModel: field('stt_model'),
  };

  if (providerType === 'local') {
    return {
      ...common,
      providerType,
      piperCommand: field('local_tts_command') ?? 'piper',
      piperModel: field('local_tts_model'),
    };
  }
  const apiKey = field('api_key');
  if (apiKey) return { ...common, providerType, apiKey };
  // The key of the AI provider belongs to OpenAI's API, not to ElevenLabs.
  if (providerType === 'elevenlabs') return null;

  const { provider } = await resolveDefaultProviderAndModel('default', 'default');
  const connection =
    (provider ? await speechCapable(provider) : null) ??
    (provider !== 'openai' ? await speechCapable('openai') : null);
  if (!connection) return null;
  return {
    ...common,
    providerType,
    apiKey: connection.apiKey,
    account: connection.id,
    baseUrl: trimBaseUrl(connection.baseUrl ?? DEFAULT_URLS.openai),
  };
}

/** Anthropic and Google have no such API, so a request to them could only fail. */
async function speechCapable(providerId: string) {
  const connection = await getProviderConnection(providerId);
  return !connection ||
    connection.createClient ||
    connection.provider === 'anthropic' ||
    connection.provider === 'google'
    ? null
    : { ...connection, id: providerId };
}
