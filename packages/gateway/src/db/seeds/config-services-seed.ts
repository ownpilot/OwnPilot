/**
 * Config Services Seed Data
 *
 * Pre-populates config services that are actively used by built-in tools,
 * media services, or channel adapters.
 *
 * Each service declares a `configSchema` — an array of typed field definitions
 * that drive the dynamic UI forms and runtime resolution (DB value → env var fallback).
 *
 * Services with no existing implementation are intentionally omitted —
 * they will be auto-registered on demand when a custom tool or plugin
 * declares them via `requiredServices`.
 */

import { configServicesRepo } from '../repositories/config-services.js';
import type { CreateConfigServiceInput } from '../repositories/config-services.js';
import type { ConfigFieldDefinition } from '@ownpilot/core/services';
import { getLog } from '../../services/log.js';

const log = getLog('ConfigSeed');

// =============================================================================
// HELPERS
// =============================================================================

/**
 * Standard schema for services that only need an API key and optional base URL.
 */
function apiKeySchema(envVar: string, defaultBaseUrl?: string): ConfigFieldDefinition[] {
  const fields: ConfigFieldDefinition[] = [
    {
      name: 'api_key',
      label: 'API Key',
      type: 'secret',
      required: true,
      envVar,
      order: 0,
    },
  ];
  if (defaultBaseUrl) {
    fields.push({
      name: 'base_url',
      label: 'Base URL',
      type: 'url',
      required: false,
      defaultValue: defaultBaseUrl,
      placeholder: defaultBaseUrl,
      order: 1,
    });
  }
  return fields;
}

// =============================================================================
// KNOWN SERVICES
// =============================================================================

export const KNOWN_CONFIG_SERVICES: CreateConfigServiceInput[] = [
  // ---------------------------------------------------------------------------
  // Weather
  // ---------------------------------------------------------------------------
  {
    name: 'openweathermap',
    displayName: 'OpenWeatherMap',
    category: 'weather',
    description: 'Weather data provider with current conditions and forecasts.',
    docsUrl: 'https://openweathermap.org/api',
    configSchema: apiKeySchema('OPENWEATHERMAP_API_KEY', 'https://api.openweathermap.org/data/2.5'),
  },
  {
    name: 'weatherapi',
    displayName: 'WeatherAPI',
    category: 'weather',
    description: 'Alternative weather data provider with forecasts and astronomy data.',
    docsUrl: 'https://www.weatherapi.com/docs/',
    configSchema: apiKeySchema('WEATHERAPI_KEY', 'https://api.weatherapi.com/v1'),
  },

  // ---------------------------------------------------------------------------
  // Email (multi-entry: multiple accounts)
  // ---------------------------------------------------------------------------
  {
    name: 'smtp',
    displayName: 'SMTP Email (Send)',
    category: 'email',
    description: 'Send emails via SMTP. Configure host, port, user, and password.',
    docsUrl: 'https://nodemailer.com/smtp/',
    multiEntry: true,
    configSchema: [
      {
        name: 'host',
        label: 'SMTP Host',
        type: 'string',
        required: true,
        placeholder: 'smtp.gmail.com',
        order: 0,
      },
      { name: 'port', label: 'Port', type: 'number', required: true, defaultValue: 587, order: 1 },
      {
        name: 'secure',
        label: 'Use TLS/SSL',
        type: 'boolean',
        defaultValue: false,
        description: 'Enable TLS (port 465) or STARTTLS (port 587)',
        order: 2,
      },
      {
        name: 'user',
        label: 'Username / Email',
        type: 'string',
        required: true,
        placeholder: 'you@gmail.com',
        order: 3,
      },
      {
        name: 'password',
        label: 'Password / App Password',
        type: 'secret',
        required: true,
        description: 'For Gmail, use an App Password',
        order: 4,
      },
      {
        name: 'from_name',
        label: 'From Name',
        type: 'string',
        required: false,
        placeholder: 'My Assistant',
        order: 5,
      },
    ],
  },
  {
    name: 'imap',
    displayName: 'IMAP Email (Read)',
    category: 'email',
    description: 'Read emails via IMAP. Configure host, port, user, and password.',
    multiEntry: true,
    configSchema: [
      {
        name: 'host',
        label: 'IMAP Host',
        type: 'string',
        required: true,
        placeholder: 'imap.gmail.com',
        order: 0,
      },
      { name: 'port', label: 'Port', type: 'number', required: true, defaultValue: 993, order: 1 },
      { name: 'secure', label: 'Use TLS', type: 'boolean', defaultValue: true, order: 2 },
      {
        name: 'user',
        label: 'Username / Email',
        type: 'string',
        required: true,
        placeholder: 'you@gmail.com',
        order: 3,
      },
      {
        name: 'password',
        label: 'Password / App Password',
        type: 'secret',
        required: true,
        description: 'For Gmail, use an App Password',
        order: 4,
      },
      {
        name: 'mailbox',
        label: 'Mailbox',
        type: 'string',
        defaultValue: 'INBOX',
        placeholder: 'INBOX',
        order: 5,
      },
    ],
  },

  // ---------------------------------------------------------------------------
  // Media (TTS / STT)
  // ---------------------------------------------------------------------------
  {
    name: 'audio_service',
    displayName: 'Audio Service',
    category: 'ai',
    description:
      'Speech-to-text and text-to-speech provider. Supports OpenAI, ElevenLabs, or local Whisper/Piper.',
    docsUrl: 'https://github.com/ggerganov/whisper.cpp',
    configSchema: [
      {
        name: 'provider_type',
        label: 'Provider',
        type: 'select',
        required: false,
        defaultValue: 'openai',
        options: [
          { value: 'openai', label: 'OpenAI' },
          { value: 'elevenlabs', label: 'ElevenLabs' },
          { value: 'local', label: 'Local Whisper/Piper' },
        ],
        order: 0,
      },
      {
        name: 'api_key',
        label: 'API Key',
        type: 'secret',
        required: false,
        description: 'Required for OpenAI or ElevenLabs. Leave empty for local provider.',
        order: 1,
      },
      {
        name: 'base_url',
        label: 'Base URL',
        type: 'url',
        required: false,
        placeholder: 'https://api.openai.com or http://127.0.0.1:2022',
        description: 'For local provider, point to a whisper.cpp OpenAI-compatible server.',
        order: 2,
      },
      {
        name: 'local_tts_command',
        label: 'Local TTS Command',
        type: 'string',
        required: false,
        defaultValue: 'piper',
        placeholder: 'piper',
        description: 'Piper executable path or command name.',
        order: 3,
      },
      {
        name: 'local_tts_model',
        label: 'Local TTS Model',
        type: 'string',
        required: false,
        placeholder: 'D:\\models\\piper\\tr_TR-voice.onnx',
        description: 'Path to a Piper .onnx voice model.',
        order: 4,
      },
    ],
  },
  {
    name: 'elevenlabs',
    displayName: 'ElevenLabs',
    category: 'media',
    description: 'Text-to-speech with natural, expressive voices.',
    docsUrl: 'https://elevenlabs.io/docs',
    configSchema: [
      {
        name: 'api_key',
        label: 'API Key',
        type: 'secret',
        required: true,
        envVar: 'ELEVENLABS_API_KEY',
        order: 0,
      },
      {
        name: 'base_url',
        label: 'Base URL',
        type: 'url',
        defaultValue: 'https://api.elevenlabs.io/v1',
        placeholder: 'https://api.elevenlabs.io/v1',
        order: 1,
      },
      {
        name: 'voice_id',
        label: 'Default Voice ID',
        type: 'string',
        required: false,
        placeholder: 'e.g. 21m00Tcm4TlvDq8ikWAM',
        description: 'Default voice for TTS requests',
        order: 2,
      },
      {
        name: 'model_id',
        label: 'Model',
        type: 'select',
        required: false,
        defaultValue: 'eleven_multilingual_v2',
        options: [
          { value: 'eleven_multilingual_v2', label: 'Multilingual v2' },
          { value: 'eleven_turbo_v2_5', label: 'Turbo v2.5' },
          { value: 'eleven_monolingual_v1', label: 'Monolingual v1' },
        ],
        order: 3,
      },
    ],
  },
  // NOTE: Deepgram, DeepL, Tavily, Serper, Perplexity were removed — no built-in consumer code.
  // They can be re-added when actual tools/plugins implement them, or registered
  // dynamically via `requiredServices` in custom tools / user extensions.

  // NOTE: Telegram config is handled by the Telegram channel plugin (service: telegram_bot)
  // No seed entry needed — plugin registers its own requiredServices with full schema.

  // ---------------------------------------------------------------------------
  // Network / Tunneling
  // ---------------------------------------------------------------------------
  {
    name: 'cloudflare_tunnel',
    displayName: 'Cloudflare Tunnel',
    category: 'network',
    description:
      'Expose your OwnPilot gateway to the internet without port forwarding using cloudflared. Supports password-protected tunnels via Basic Auth.',
    docsUrl: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/',
    multiEntry: false,
    configSchema: [
      {
        name: 'port',
        label: 'Local Port',
        type: 'number',
        defaultValue: '8080',
        description: 'The port your OwnPilot gateway is running on',
        required: false,
        order: 0,
      },
      {
        name: 'password',
        label: 'Basic Auth Password',
        type: 'secret',
        defaultValue: '',
        description:
          'Optional password to protect the tunnel. If set, visitors will be prompted for credentials (username: op)',
        required: false,
        order: 1,
      },
      {
        name: 'hostname',
        label: 'Custom Hostname',
        type: 'string',
        defaultValue: '',
        description:
          'Optional custom hostname for persistent tunnel URLs. Requires a Cloudflare account with a configured DNS zone.',
        required: false,
        order: 2,
      },
      {
        name: 'auto_start',
        label: 'Auto Start',
        type: 'boolean',
        defaultValue: false,
        description: 'Start the tunnel automatically when the gateway boots',
        required: false,
        order: 3,
      },
    ],
  },
];

// =============================================================================
// SEED FUNCTION
// =============================================================================

/**
 * Seed known config services into the database.
 * Uses idempotent upsert — metadata and schema are always refreshed
 * but user-set config entry values are never overwritten.
 */
export async function seedConfigServices(): Promise<number> {
  let seeded = 0;
  for (const service of KNOWN_CONFIG_SERVICES) {
    try {
      await configServicesRepo.upsert(service);
      seeded++;
    } catch (error) {
      log.error(`[Seed] Failed to seed config service '${service.name}':`, error);
    }
  }
  log.info(`[Seed] Seeded ${seeded} config services`);

  // Clean up stale services that are no longer in the seed, have no dependents and hold no
  // stored configuration. A service with entries was set up by the user (API keys, credentials);
  // deleting it would silently destroy that data on the next start.
  const knownNames = new Set(KNOWN_CONFIG_SERVICES.map((s) => s.name));
  const allServices = configServicesRepo.list();
  let removed = 0;
  for (const service of allServices) {
    if (
      !knownNames.has(service.name) &&
      (!service.requiredBy || service.requiredBy.length === 0) &&
      configServicesRepo.getEntries(service.name).length === 0
    ) {
      try {
        await configServicesRepo.delete(service.name);
        removed++;
      } catch (error) {
        log.error(`[Seed] Failed to remove stale service '${service.name}':`, error);
      }
    }
  }
  if (removed > 0) {
    log.info(`[Seed] Removed ${removed} stale config services`);
  }

  return seeded;
}
