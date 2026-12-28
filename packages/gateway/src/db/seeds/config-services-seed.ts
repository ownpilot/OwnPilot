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

/** What `services/mail/` reads for both directions. */
function mailAccountSchema(protocol: 'SMTP' | 'IMAP', port: number): ConfigFieldDefinition[] {
  return [
    {
      name: 'host',
      label: `${protocol} Host`,
      type: 'string',
      required: true,
      envVar: `${protocol}_HOST`,
      placeholder: `${protocol.toLowerCase()}.gmail.com`,
      order: 0,
    },
    {
      name: 'port',
      label: 'Port',
      type: 'number',
      required: true,
      envVar: `${protocol}_PORT`,
      defaultValue: port,
      order: 1,
    },
    {
      name: 'user',
      label: 'Username / Email',
      type: 'string',
      required: true,
      envVar: `${protocol}_USER`,
      placeholder: 'you@gmail.com',
      order: 2,
    },
    {
      name: 'pass',
      label: 'Password / App Password',
      type: 'secret',
      required: true,
      envVar: `${protocol}_PASS`,
      description: 'For Gmail, use an App Password',
      order: 3,
    },
  ];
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
      ...mailAccountSchema('SMTP', 587),
      {
        name: 'from',
        label: 'From Address',
        type: 'string',
        required: false,
        envVar: 'SMTP_FROM',
        description: 'Sender address (default: the username)',
        order: 4,
      },
      {
        name: 'secure',
        label: 'Encrypt the Connection',
        type: 'boolean',
        defaultValue: true,
        description: 'TLS, or STARTTLS on the ports 25 and 587',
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
      ...mailAccountSchema('IMAP', 993),
      {
        name: 'tls',
        label: 'Encrypt the Connection',
        type: 'boolean',
        defaultValue: true,
        description: 'TLS, or STARTTLS on port 143',
        order: 4,
      },
    ],
  },

  // ---------------------------------------------------------------------------
  // Calendars of other services (services/calendar/subscriptions.ts)
  // ---------------------------------------------------------------------------
  {
    name: 'calendar_subscription',
    displayName: 'Subscribed Calendar',
    category: 'calendar',
    description: 'Shows the events of Google Calendar and others here. The Calendar page adds one.',
    docsUrl: 'https://support.google.com/calendar/answer/37648',
    multiEntry: true,
    configSchema: [
      {
        name: 'url',
        label: 'Secret Address in iCal Format',
        type: 'secret',
        required: true,
        description: 'Whoever has this address can read the calendar',
        order: 0,
      },
      {
        name: 'reminder_minutes',
        label: 'Reminder (minutes before)',
        type: 'number',
        description: 'Leave it empty for no reminders',
        order: 1,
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
        name: 'stt_model',
        label: 'Speech-to-Text Model',
        type: 'string',
        required: false,
        placeholder: 'gpt-transcribe',
        description: 'Empty: the default of the provider.',
        order: 3,
      },
      {
        name: 'tts_model',
        label: 'Text-to-Speech Model',
        type: 'string',
        required: false,
        placeholder: 'gpt-audio-1.5 or eleven_multilingual_v2',
        description: 'Empty: the default of the provider.',
        order: 4,
      },
      {
        name: 'tts_voice',
        label: 'Voice',
        type: 'string',
        required: false,
        placeholder: 'alloy, or the ID of an ElevenLabs voice',
        order: 5,
      },
      {
        name: 'local_tts_command',
        label: 'Local TTS Command',
        type: 'string',
        required: false,
        defaultValue: 'piper',
        placeholder: 'piper',
        description: 'Piper executable path or command name.',
        order: 6,
      },
      {
        name: 'local_tts_model',
        label: 'Local TTS Model',
        type: 'string',
        required: false,
        placeholder: 'D:\\models\\piper\\tr_TR-voice.onnx',
        description: 'Path to a Piper .onnx voice model.',
        order: 7,
      },
    ],
  },
  {
    name: 'image_generation',
    displayName: 'Image Generation',
    category: 'ai',
    description: 'Creates images from text for the generate_image tool.',
    configSchema: [
      {
        name: 'provider_type',
        label: 'Provider',
        type: 'select',
        required: true,
        options: [
          { value: 'openai', label: 'OpenAI' },
          { value: 'openai-compatible', label: 'OpenAI-compatible API' },
          { value: 'stability', label: 'Stability AI' },
          { value: 'fal', label: 'fal.ai' },
          { value: 'replicate', label: 'Replicate' },
        ],
        order: 0,
      },
      { name: 'api_key', label: 'API Key', type: 'secret', required: true, order: 1 },
      {
        name: 'base_url',
        label: 'Base URL',
        type: 'url',
        required: false,
        description: 'Only for an OpenAI-compatible API or a proxy.',
        order: 2,
      },
      {
        name: 'model',
        label: 'Model',
        type: 'string',
        required: false,
        placeholder: 'gpt-image-2.6-sunburst',
        description: 'Empty: the default of the provider.',
        order: 3,
      },
    ],
  },
  {
    name: 'openai',
    displayName: 'OpenAI (Embeddings)',
    category: 'ai',
    description:
      'Key for semantic memory search. Empty: the key of the OpenAI provider or OPENAI_API_KEY.',
    docsUrl: 'https://platform.openai.com/docs/api-reference/embeddings',
    configSchema: [
      ...apiKeySchema('OPENAI_API_KEY'),
      {
        name: 'base_url',
        label: 'Base URL',
        type: 'url',
        required: false,
        placeholder: 'https://api.openai.com/v1',
        order: 1,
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

/** Up to 0.8 these tools asked for services that they never read, such as `stability`. */
const MEDIA_TOOLS =
  /(^|\.)(text_to_speech|speech_to_text|translate_audio|analyze_image|generate_image)$/;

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
      (service.requiredBy ?? []).every((by) => by.type === 'tool' && MEDIA_TOOLS.test(by.name)) &&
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
