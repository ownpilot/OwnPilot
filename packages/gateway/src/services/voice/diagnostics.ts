/** Checks the audio setup without sending any audio or text of the owner. */

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { promisify } from 'node:util';
import { getErrorMessage } from '../../utils/common.js';
import { AUDIO_NOT_CONFIGURED, resolveAudioConfig } from './config.js';

interface Check {
  name: string;
  ok: boolean;
  message: string;
  optional?: boolean;
}

interface Ability {
  supported: boolean;
  ok: boolean;
  message: string;
}

export interface AudioDiagnostics {
  configured: boolean;
  provider: string | null;
  stt: Ability;
  tts: Ability;
  checks: Check[];
}

export async function diagnoseAudioSetup(): Promise<AudioDiagnostics> {
  const config = await resolveAudioConfig();
  if (!config) {
    const missing = { supported: false, ok: false, message: AUDIO_NOT_CONFIGURED };
    return { configured: false, provider: null, stt: missing, tts: missing, checks: [] };
  }

  const ready = { supported: true, ok: true, message: 'Configured' };
  if (config.providerType !== 'local') {
    return {
      configured: true,
      provider: config.providerType,
      stt:
        config.providerType === 'elevenlabs'
          ? { supported: false, ok: false, message: 'ElevenLabs is configured for TTS only' }
          : ready,
      tts: ready,
      checks: [{ name: 'api_key', ok: true, message: 'API key is configured' }],
    };
  }

  const [whisper, model, piper, ffmpeg] = await Promise.all([
    checkServer(config.baseUrl),
    checkPiperModel(config.piperModel),
    checkCommand(config.piperCommand, ['--help']),
    checkCommand('ffmpeg', ['-version']),
  ]);
  const speaks = model.ok && piper.ok;
  return {
    configured: true,
    provider: 'local',
    stt: {
      supported: true,
      ok: whisper.ok,
      message: whisper.ok ? 'Local Whisper server is reachable' : whisper.message,
    },
    tts: {
      supported: true,
      ok: speaks,
      message: speaks ? 'Local Piper TTS looks ready' : 'Local Piper TTS needs attention',
    },
    checks: [
      { name: 'local_whisper_server', ...whisper },
      { name: 'piper_model', ...model },
      { name: 'piper_command', ...piper },
      {
        name: 'ffmpeg',
        optional: true,
        ok: ffmpeg.ok,
        message: ffmpeg.ok
          ? 'ffmpeg is available for Telegram voice conversion'
          : 'ffmpeg is unavailable; Telegram voice replies will fall back to audio files',
      },
    ],
  };
}

type Result = Pick<Check, 'ok' | 'message'>;

async function checkServer(baseUrl: string): Promise<Result> {
  try {
    const { status } = await fetch(baseUrl, { signal: AbortSignal.timeout(1500) });
    return { ok: status < 500, message: `Server responded with HTTP ${status}` };
  } catch (error) {
    return { ok: false, message: `Server is not reachable: ${getErrorMessage(error)}` };
  }
}

async function checkPiperModel(path: string | undefined): Promise<Result> {
  if (!path) return { ok: false, message: 'audio_service.local_tts_model is not configured' };
  return access(path).then(
    () => ({ ok: true, message: 'Piper model file exists' }),
    () => ({ ok: false, message: `Piper model file not found: ${path}` })
  );
}

async function checkCommand(command: string, args: string[]): Promise<Result> {
  try {
    await promisify(execFile)(command, args, { timeout: 3000 });
    return { ok: true, message: `${command} is available` };
  } catch (error) {
    return { ok: false, message: `${command} is unavailable: ${getErrorMessage(error)}` };
  }
}
