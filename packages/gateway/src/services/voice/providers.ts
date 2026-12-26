/** The requests to the speech services. */

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchProviderEndpoint } from '../provider/media-fetch.js';
import type { MediaUse } from '@ownpilot/core/costs';
import type { AudioConfig } from './config.js';

type RemoteConfig = Extract<AudioConfig, { apiKey: string }>;
type LocalConfig = Extract<AudioConfig, { providerType: 'local' }>;

export interface SpeechRequest {
  text: string;
  voice?: string;
  model: string;
  speed: number;
  signal?: AbortSignal;
}

export interface Transcript {
  text: string;
  language?: string;
  duration?: number;
  segments?: Array<{ start: number; end: number; text: string }>;
}

async function request(
  service: string,
  config: AudioConfig,
  path: string,
  init: RequestInit
): Promise<Response> {
  const response = await fetchProviderEndpoint(`${config.baseUrl}${path}`, init, {
    credentialed: Boolean(config.apiKey),
  });
  if (!response.ok) {
    throw new Error(`${service} ${response.status}: ${(await response.text()).slice(0, 500)}`);
  }
  return response;
}

const bearer = ({ apiKey }: AudioConfig): Record<string, string> =>
  apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

export async function speakWithOpenAI(
  config: RemoteConfig,
  { text, voice, model, speed, signal }: SpeechRequest,
  format: string
): Promise<Buffer> {
  const response = await request('Speech API', config, '/v1/audio/speech', {
    method: 'POST',
    headers: { ...bearer(config), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      input: text,
      voice: voice ?? config.ttsVoice ?? 'alloy',
      speed,
      response_format: format,
    }),
    signal,
  });
  return Buffer.from(await response.arrayBuffer());
}

/** ElevenLabs names voices by id. These are the names that OpenAI has. */
const OPENAI_VOICE = /^(alloy|ash|ballad|coral|echo|fable|onyx|nova|sage|shimmer|verse)$/i;
const ELEVENLABS_VOICE = '21m00Tcm4TlvDq8ikWAM';

/** Always MP3. */
export async function speakWithElevenLabs(
  config: RemoteConfig,
  { text, voice, model, speed, signal }: SpeechRequest
): Promise<Buffer> {
  const id = (voice && !OPENAI_VOICE.test(voice) && voice) || config.ttsVoice || ELEVENLABS_VOICE;
  const response = await request(
    'ElevenLabs API',
    config,
    `/v1/text-to-speech/${encodeURIComponent(id)}?output_format=mp3_44100_128`,
    {
      method: 'POST',
      headers: {
        'xi-api-key': config.apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text,
        model_id: model,
        ...(speed === 1 ? {} : { voice_settings: { speed: Math.min(Math.max(speed, 0.7), 1.2) } }),
      }),
      signal,
    }
  );
  return Buffer.from(await response.arrayBuffer());
}

const PIPER_TIMEOUT_MS = 300_000;

/** Always WAV. */
export async function speakWithPiper(
  config: LocalConfig,
  { text, speed, signal }: Omit<SpeechRequest, 'model'>
): Promise<Buffer> {
  if (!config.piperModel) {
    throw new Error('Local TTS model not configured. Set audio_service.local_tts_model.');
  }
  signal?.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), 'ownpilot-piper-'));
  try {
    const output = join(directory, 'speech.wav');
    const args = ['--model', config.piperModel, '--output_file', output];
    // Piper takes the length of the sounds, so faster is smaller.
    if (speed !== 1) args.push('--length_scale', String(1 / speed));
    await runPiper(config.piperCommand, args, text, signal);
    return await readFile(output);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

function runPiper(
  command: string,
  args: string[],
  text: string,
  signal: AbortSignal | undefined
): Promise<void> {
  const stop = AbortSignal.any([
    AbortSignal.timeout(PIPER_TIMEOUT_MS),
    ...(signal ? [signal] : []),
  ]);
  return new Promise((resolve, reject) => {
    // SIGKILL: one that ignores SIGTERM would keep this call waiting forever.
    const child = spawn(command, args, {
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
      signal: stop,
      killSignal: 'SIGKILL',
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-500);
    });
    // Piper may end before it has read everything. 'close' reports that;
    // without a listener the write error would stop the gateway.
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => {
      if (!stop.aborted) reject(error);
    });
    child.on('close', (code) => {
      if (signal?.aborted) reject(new Error('Local Piper TTS cancelled'));
      else if (stop.aborted) reject(new Error('Local Piper TTS timed out'));
      else if (code === 0) resolve();
      else reject(new Error(`Piper exited with code ${code}: ${stderr}`));
    });
    child.stdin.end(text);
  });
}

type Recognition = 'transcriptions' | 'translations';

export function recognitionModel(config: AudioConfig, kind: Recognition): string {
  // OpenAI translates with this model only.
  return kind === 'translations' ? 'whisper-1' : (config.sttModel ?? 'whisper-1');
}

interface RecognitionUsage {
  type?: 'tokens' | 'duration';
  seconds?: number;
  input_tokens?: number;
  output_tokens?: number;
  input_token_details?: { audio_tokens?: number; text_tokens?: number };
}

function usedFor(usage: RecognitionUsage | undefined, duration: number | undefined): MediaUse {
  if (usage?.type !== 'tokens') return { seconds: usage?.seconds ?? duration };
  const textTokens = usage.input_token_details?.text_tokens ?? 0;
  return {
    textTokens,
    audioTokens: (usage.input_tokens ?? 0) - textTokens,
    outputTextTokens: usage.output_tokens,
  };
}

/** `translations` answers in English, whatever the language of the audio. */
export async function recognize(
  config: AudioConfig,
  kind: Recognition,
  audio: Buffer,
  filename: string,
  options: { language?: string; prompt?: string; signal?: AbortSignal },
  answered?: (use: MediaUse) => void
): Promise<Transcript> {
  const model = recognitionModel(config, kind);
  // The models after Whisper answer with the text only.
  const detailed = /whisper/i.test(model);

  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)]), filename);
  form.append('model', model);
  form.append('response_format', detailed ? 'verbose_json' : 'json');
  if (options.language) form.append('language', options.language);
  if (options.prompt) form.append('prompt', options.prompt);

  const response = await request('Transcription API', config, `/v1/audio/${kind}`, {
    method: 'POST',
    headers: bearer(config),
    body: form,
    signal: options.signal,
  });
  const { text, language, duration, segments, usage } = (await response.json()) as Transcript & {
    usage?: RecognitionUsage;
  };
  answered?.(usedFor(usage, duration));
  return {
    text,
    language,
    duration,
    segments: segments?.map((segment) => ({
      start: segment.start,
      end: segment.end,
      text: segment.text,
    })),
  };
}
