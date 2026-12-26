/**
 * Audio Tool Overrides
 *
 * Replaces placeholder executors in core/audio-tools with real implementations:
 *   - text_to_speech:  OpenAI TTS API (or ElevenLabs)
 *   - speech_to_text:  OpenAI Whisper API
 *   - translate_audio: OpenAI Whisper translation API
 *   - split_audio:     FFmpeg-based splitting
 *
 * get_audio_info already works via music-metadata (not a stub).
 */

import { randomBytes } from 'node:crypto';
import type { ToolRegistry, ToolExecutor, ToolExecutionResult } from '@ownpilot/core/tools';
import { getConfigCenter } from '@ownpilot/core/services';
import { configServicesRepo } from '../../db/repositories/config-services.js';
import { resolveDefaultProviderAndModel } from '../../services/app-settings.js';
import { getProviderConnection } from '../../services/provider/connection.js';
import { getLog } from '../../services/log.js';
import { getErrorMessage } from '../../utils/common.js';
import { isWithinDirectory } from '../../utils/file-safety.js';
import { fetchProviderEndpoint } from './provider-fetch.js';

const log = getLog('AudioOverrides');

// ============================================================================
// Constants
// ============================================================================

const AUDIO_SERVICE = 'audio_service';
const SUPPORTED_OUTPUT_FORMATS = ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'];
const SUPPORTED_INPUT_FORMATS = ['mp3', 'mp4', 'mpeg', 'mpga', 'm4a', 'wav', 'webm', 'ogg', 'flac'];
const MAX_AUDIO_SIZE = 25 * 1024 * 1024; // 25MB (Whisper limit)

// ============================================================================
// Config Center Registration
// ============================================================================

async function ensureAudioService(): Promise<void> {
  try {
    await configServicesRepo.upsert({
      name: AUDIO_SERVICE,
      displayName: 'Audio Service',
      category: 'ai',
      description:
        'Audio service for text-to-speech and speech-to-text (OpenAI, ElevenLabs, or local Whisper/Piper). Falls back to default AI provider if not configured.',
      configSchema: [
        {
          name: 'provider_type',
          label: 'Provider',
          type: 'string' as const,
          required: false,
          description: 'openai (default), elevenlabs, or local',
        },
        {
          name: 'api_key',
          label: 'API Key',
          type: 'secret' as const,
          required: false,
          description:
            'Leave empty to use default AI provider key. Not required for local provider.',
        },
        {
          name: 'base_url',
          label: 'Base URL',
          type: 'string' as const,
          required: false,
          description:
            'Custom API endpoint. For local provider, use whisper.cpp server URL (default http://127.0.0.1:2022).',
        },
        {
          name: 'local_tts_command',
          label: 'Local TTS Command',
          type: 'string' as const,
          required: false,
          description: 'Piper executable path or command name (default: piper)',
        },
        {
          name: 'local_tts_model',
          label: 'Local TTS Model',
          type: 'string' as const,
          required: false,
          description: 'Path to a Piper .onnx voice model',
        },
      ],
    });
  } catch (error) {
    log.debug('Config upsert for audio_service:', getErrorMessage(error));
  }
}

// ============================================================================
// API Key Resolution
// ============================================================================

interface AudioApiConfig {
  apiKey?: string;
  baseUrl: string;
  providerType: string;
  localTtsCommand?: string;
  localTtsModel?: string;
}

export interface AudioDiagnosticCheck {
  name: string;
  ok: boolean;
  message: string;
  optional?: boolean;
}

export interface AudioDiagnostics {
  configured: boolean;
  provider: string | null;
  stt: { supported: boolean; ok: boolean; message: string };
  tts: { supported: boolean; ok: boolean; message: string };
  checks: AudioDiagnosticCheck[];
}

export async function resolveAudioConfig(): Promise<AudioApiConfig | null> {
  const configCenter = getConfigCenter();
  // Check dedicated audio service first
  const providerType =
    (configCenter.getFieldValue(AUDIO_SERVICE, 'provider_type') as string | undefined) || undefined;
  if (providerType === 'local') {
    const baseUrl =
      (configCenter.getFieldValue(AUDIO_SERVICE, 'base_url') as string) ||
      getDefaultAudioBaseUrl(providerType);
    const localTtsCommand =
      (configCenter.getFieldValue(AUDIO_SERVICE, 'local_tts_command') as string) || 'piper';
    const localTtsModel =
      (configCenter.getFieldValue(AUDIO_SERVICE, 'local_tts_model') as string) || undefined;
    return { baseUrl, providerType, localTtsCommand, localTtsModel };
  }

  const audioKey = configCenter.getFieldValue(AUDIO_SERVICE, 'api_key') as string | undefined;
  if (audioKey) {
    const resolvedProviderType = providerType || 'openai';
    const baseUrl =
      (configCenter.getFieldValue(AUDIO_SERVICE, 'base_url') as string) ||
      getDefaultAudioBaseUrl(resolvedProviderType);
    return { apiKey: audioKey, baseUrl, providerType: resolvedProviderType };
  }

  // Fall back to default AI provider (if OpenAI-compatible)
  const { provider } = await resolveDefaultProviderAndModel('default', 'default');
  if (!provider) return null;

  const connection = await getProviderConnection(provider);
  if (!connection) return null;

  // The audio calls add `/v1/...` themselves.
  const baseUrl = connection.baseUrl?.replace(/\/v1$/, '') || 'https://api.openai.com';
  return { apiKey: connection.apiKey, baseUrl, providerType: 'openai' };
}

export async function diagnoseAudioSetup(): Promise<AudioDiagnostics> {
  const config = await resolveAudioConfig();
  if (!config) {
    return {
      configured: false,
      provider: null,
      stt: { supported: false, ok: false, message: AUDIO_NOT_CONFIGURED },
      tts: { supported: false, ok: false, message: AUDIO_NOT_CONFIGURED },
      checks: [],
    };
  }

  if (config.providerType !== 'local') {
    const sttSupported = config.providerType !== 'elevenlabs';
    return {
      configured: true,
      provider: config.providerType,
      stt: {
        supported: sttSupported,
        ok: sttSupported,
        message: sttSupported ? 'Configured' : 'ElevenLabs is configured for TTS only',
      },
      tts: { supported: true, ok: true, message: 'Configured' },
      checks: [
        {
          name: 'api_key',
          ok: Boolean(config.apiKey),
          message: config.apiKey ? 'API key is configured' : 'API key is missing',
        },
      ],
    };
  }

  const checks: AudioDiagnosticCheck[] = [];

  const whisperReachable = await checkHttpReachable(config.baseUrl);
  checks.push({
    name: 'local_whisper_server',
    ok: whisperReachable.ok,
    message: whisperReachable.message,
  });

  const modelConfigured = Boolean(config.localTtsModel);
  const modelExists = modelConfigured ? await fileExists(config.localTtsModel!) : false;
  checks.push({
    name: 'piper_model',
    ok: modelExists,
    message: !modelConfigured
      ? 'audio_service.local_tts_model is not configured'
      : modelExists
        ? 'Piper model file exists'
        : `Piper model file not found: ${config.localTtsModel}`,
  });

  const piper = await commandRuns(config.localTtsCommand || 'piper', ['--help']);
  checks.push({
    name: 'piper_command',
    ok: piper.ok,
    message: piper.message,
  });

  const ffmpeg = await commandRuns('ffmpeg', ['-version']);
  checks.push({
    name: 'ffmpeg',
    ok: ffmpeg.ok,
    optional: true,
    message: ffmpeg.ok
      ? 'ffmpeg is available for Telegram voice conversion'
      : 'ffmpeg is unavailable; Telegram voice replies will fall back to audio files',
  });

  const ttsRequired = checks.filter(
    (check) => !check.optional && check.name !== 'local_whisper_server'
  );
  return {
    configured: true,
    provider: config.providerType,
    stt: {
      supported: true,
      ok: whisperReachable.ok,
      message: whisperReachable.ok ? 'Local Whisper server is reachable' : whisperReachable.message,
    },
    tts: {
      supported: true,
      ok: ttsRequired.every((check) => check.ok),
      message: ttsRequired.every((check) => check.ok)
        ? 'Local Piper TTS looks ready'
        : 'Local Piper TTS needs attention',
    },
    checks,
  };
}

async function checkHttpReachable(baseUrl: string): Promise<{ ok: boolean; message: string }> {
  try {
    const response = await fetch(baseUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(1500),
    });
    return {
      ok: response.status < 500,
      message: `Server responded with HTTP ${response.status}`,
    };
  } catch (error) {
    return { ok: false, message: `Server is not reachable: ${getErrorMessage(error)}` };
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const fs = await import('node:fs/promises');
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function commandRuns(
  command: string,
  args: string[]
): Promise<{ ok: boolean; message: string }> {
  try {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);
    await execFileAsync(command, args, { timeout: 3000 });
    return { ok: true, message: `${command} is available` };
  } catch (error) {
    return { ok: false, message: `${command} is unavailable: ${getErrorMessage(error)}` };
  }
}

function getDefaultAudioBaseUrl(providerType: string): string {
  switch (providerType) {
    case 'elevenlabs':
      return 'https://api.elevenlabs.io';
    case 'local':
      return 'http://127.0.0.1:2022';
    default:
      return 'https://api.openai.com';
  }
}

const AUDIO_NOT_CONFIGURED =
  'Audio service not configured. Either configure an AI provider in Settings, or set up a dedicated Audio Service in Config Center.';

// ============================================================================
// text_to_speech Override
// ============================================================================

const textToSpeechOverride: ToolExecutor = async (
  params,
  context
): Promise<ToolExecutionResult> => {
  const text = params.text as string;
  const voice = (params.voice as string) || 'alloy';
  const model = (params.model as string) || 'tts-1';
  const speed = Math.min(Math.max((params.speed as number) || 1.0, 0.25), 4.0);
  const requestedFormat = params.format as string | undefined;
  let format = requestedFormat || 'mp3';
  const outputPath = params.outputPath as string | undefined;

  if (!text?.trim()) {
    return { content: { error: 'Text is required for speech synthesis' }, isError: true };
  }
  if (text.length > 4096) {
    return {
      content: { error: `Text too long: ${text.length} characters (max 4096)` },
      isError: true,
    };
  }
  if (!SUPPORTED_OUTPUT_FORMATS.includes(format)) {
    return {
      content: {
        error: `Unsupported format: ${format}`,
        supportedFormats: SUPPORTED_OUTPUT_FORMATS,
      },
      isError: true,
    };
  }

  const config = await resolveAudioConfig();
  if (!config) {
    return { content: { error: AUDIO_NOT_CONFIGURED }, isError: true };
  }
  if (!requestedFormat && config.providerType === 'local') {
    format = 'wav';
  }

  try {
    let audioBuffer: Buffer;

    if (config.providerType === 'local') {
      if (format !== 'wav') {
        return {
          content: {
            error: 'Local Piper TTS currently supports wav output only',
            supportedFormats: ['wav'],
          },
          isError: true,
        };
      }
      audioBuffer = await callLocalPiperTTS(config, text, voice, speed, context.signal);
    } else if (config.providerType === 'elevenlabs') {
      audioBuffer = await callElevenLabsTTS(
        config.apiKey,
        config.baseUrl,
        text,
        voice,
        context.signal
      );
    } else {
      // Forward the agent's cancellation signal so a cancelled run stops the
      // (billed) provider request instead of letting it run to the timeout.
      audioBuffer = await callOpenAITTS(
        config.apiKey,
        config.baseUrl,
        text,
        voice,
        model,
        speed,
        format,
        context.signal
      );
    }

    // Save to file
    const fs = await import('node:fs/promises');
    const pathModule = await import('node:path');
    const workDir = context.workspaceDir || '.';

    // PT-001: Validate outputPath is within workspace
    const filePath = outputPath
      ? pathModule.resolve(outputPath)
      : pathModule.join(workDir, `tts_${Date.now()}.${format}`);
    const dir = pathModule.dirname(filePath);

    if (outputPath && !isWithinDirectory(workDir, filePath)) {
      return {
        content: { error: 'Output path must be within the workspace directory' },
        isError: true,
      };
    }

    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, audioBuffer);

    const stats = await fs.stat(filePath);
    log.info(`TTS generated: ${filePath} (${Math.round(stats.size / 1024)}KB)`);

    return {
      content: {
        success: true,
        path: filePath,
        format,
        size: stats.size,
        voice,
        model:
          config.providerType === 'local'
            ? 'piper'
            : config.providerType === 'elevenlabs'
              ? 'elevenlabs'
              : model,
        textLength: text.length,
      },
      isError: false,
    };
  } catch (error) {
    return {
      content: { error: `Failed to generate speech: ${getErrorMessage(error)}` },
      isError: true,
    };
  }
};

export async function callOpenAITTS(
  apiKey: string | undefined,
  baseUrl: string,
  text: string,
  voice: string,
  model: string,
  speed: number,
  format: string,
  signal?: AbortSignal
): Promise<Buffer> {
  const url = `${baseUrl}/v1/audio/speech`;
  const response = await fetchProviderEndpoint(
    url,
    {
      method: 'POST',
      headers: {
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model, input: text, voice, speed, response_format: format }),
      signal,
    },
    { credentialed: Boolean(apiKey) }
  );
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenAI TTS API ${response.status}: ${errText.slice(0, 500)}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

export async function callElevenLabsTTS(
  apiKey: string | undefined,
  baseUrl: string,
  text: string,
  voiceId: string,
  signal?: AbortSignal
): Promise<Buffer> {
  if (!apiKey) throw new Error('ElevenLabs API key not configured');
  // ElevenLabs uses voice IDs, default to a well-known voice
  const id = voiceId === 'alloy' ? '21m00Tcm4TlvDq8ikWAM' : voiceId;
  const url = `${baseUrl}/v1/text-to-speech/${id}`;
  const response = await fetchProviderEndpoint(
    url,
    {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: 'eleven_monolingual_v1' }),
      signal,
    },
    { credentialed: Boolean(apiKey) }
  );
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`ElevenLabs TTS API ${response.status}: ${errText.slice(0, 500)}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/** Ceiling for one local Piper run (same as the remote TTS provider timeout). */
const LOCAL_TTS_TIMEOUT_MS = 300_000;

export async function callLocalPiperTTS(
  config: AudioApiConfig,
  text: string,
  _voice: string,
  _speed: number,
  signal?: AbortSignal
): Promise<Buffer> {
  if (!config.localTtsModel) {
    throw new Error('Local TTS model not configured. Set audio_service.local_tts_model.');
  }
  signal?.throwIfAborted();

  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { spawn } = await import('node:child_process');

  const outputPath = path.join(
    os.tmpdir(),
    // randomBytes (CSPRNG) for the temp-file suffix — non-cryptographic PRNGs are
    // non-cryptographic PRNG and the suffix is part of a filesystem path
    // an attacker could try to predict.
    `ownpilot_piper_${Date.now()}_${randomBytes(8).toString('hex')}.wav`
  );
  const command = config.localTtsCommand || 'piper';
  const args = ['--model', config.localTtsModel, '--output_file', outputPath];

  // The temp WAV is removed on every outcome — a failed or killed piper can
  // leave a partial file behind.
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
      let stderr = '';
      let stopReason: Error | undefined;

      // A hung piper is killed on timeout or caller cancellation. SIGKILL: piper
      // has nothing to clean up, and one that ignores SIGTERM would otherwise
      // keep this call pending forever.
      const stop = (reason: Error) => {
        if (stopReason) return;
        stopReason = reason;
        child.kill('SIGKILL');
      };
      const timer = setTimeout(
        () => stop(new Error(`Local Piper TTS timed out after ${LOCAL_TTS_TIMEOUT_MS / 1000}s`)),
        LOCAL_TTS_TIMEOUT_MS
      );
      const onAbort = () =>
        stop(
          signal?.reason instanceof Error ? signal.reason : new Error('Local Piper TTS cancelled')
        );
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };

      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      // piper can exit (or be killed) before draining stdin. The EPIPE/EOF write
      // error is reported through 'close' below; left unhandled it would be an
      // uncaughtException, which shuts the gateway down.
      child.stdin.on('error', () => undefined);
      child.on('error', (err) => {
        cleanup();
        reject(err);
      });
      child.on('close', (code) => {
        cleanup();
        if (stopReason) reject(stopReason);
        else if (code === 0) resolve();
        else reject(new Error(`Piper exited with code ${code}: ${stderr.slice(0, 500)}`));
      });

      child.stdin.end(text);
    });

    return await fs.readFile(outputPath);
  } finally {
    await fs.unlink(outputPath).catch(() => undefined);
  }
}

// ============================================================================
// speech_to_text Override (Whisper)
// ============================================================================

const speechToTextOverride: ToolExecutor = async (
  params,
  _context
): Promise<ToolExecutionResult> => {
  const source = params.source as string;
  const language = params.language as string | undefined;
  const prompt = params.prompt as string | undefined;
  const responseFormat = (params.responseFormat as string) || 'json';

  if (!source) {
    return { content: { error: 'Audio source path is required' }, isError: true };
  }

  const config = await resolveAudioConfig();
  if (!config) {
    return { content: { error: AUDIO_NOT_CONFIGURED }, isError: true };
  }

  try {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const workDir = _context?.workspaceDir || '.';

    let audioBuffer: Buffer;
    let filename: string;

    if (source.startsWith('http://') || source.startsWith('https://')) {
      // SSRF validation before fetching (SSRF-003).
      // The sync `isBlockedUrl` rejects obvious cases up-front; `safeFetch`
      // then re-checks `isPrivateUrlAsync` on every redirect hop and times
      // out at 30s, so a 302 to a private host can't bypass the check.
      const { isBlockedUrl } = await import('../../utils/ssrf.js');
      if (isBlockedUrl(source)) {
        return { content: { error: 'Invalid or blocked audio URL' }, isError: true };
      }

      const { safeFetch, SafeFetchError } = await import('../../utils/safe-fetch.js');
      let resp: Response;
      try {
        resp = await safeFetch(source);
      } catch (err) {
        if (err instanceof SafeFetchError && err.code === 'SSRF_BLOCKED') {
          return { content: { error: 'Private or loopback URLs are not allowed' }, isError: true };
        }
        throw err;
      }
      if (!resp.ok) throw new Error(`Failed to download: ${resp.status}`);
      audioBuffer = Buffer.from(await resp.arrayBuffer());
      filename = path.basename(new URL(source).pathname) || 'audio.mp3';
    } else {
      // Local file — validate workspace containment (PT-002)
      const resolvedSource = path.resolve(source);
      if (!isWithinDirectory(workDir, resolvedSource)) {
        return {
          content: { error: 'Source path must be within the workspace directory' },
          isError: true,
        };
      }

      const ext = path.extname(source).slice(1).toLowerCase();
      if (!SUPPORTED_INPUT_FORMATS.includes(ext)) {
        return {
          content: {
            error: `Unsupported format: ${ext}`,
            supportedFormats: SUPPORTED_INPUT_FORMATS,
          },
          isError: true,
        };
      }

      const stats = await fs.stat(source);
      if (stats.size > MAX_AUDIO_SIZE) {
        return {
          content: {
            error: `File too large: ${Math.round(stats.size / 1024 / 1024)}MB (max 25MB). Use split_audio to split it first.`,
          },
          isError: true,
        };
      }

      audioBuffer = await fs.readFile(source);
      filename = path.basename(source);
    }

    // Call Whisper API
    const result = await callWhisperTranscribe(
      config.apiKey,
      config.baseUrl,
      audioBuffer,
      filename,
      {
        language,
        prompt,
        responseFormat,
      }
    );

    return {
      content: {
        success: true,
        text: result.text,
        language: result.language ?? language ?? 'auto-detected',
        duration: result.duration,
        segments: result.segments,
        source,
      },
      isError: false,
    };
  } catch (error) {
    return { content: { error: `Failed to transcribe: ${getErrorMessage(error)}` }, isError: true };
  }
};

export interface WhisperResult {
  text: string;
  language?: string;
  duration?: number;
  segments?: Array<{ start: number; end: number; text: string }>;
}

export async function callWhisperTranscribe(
  apiKey: string | undefined,
  baseUrl: string,
  audioBuffer: Buffer,
  filename: string,
  opts: { language?: string; prompt?: string; responseFormat?: string }
): Promise<WhisperResult> {
  const url = `${baseUrl}/v1/audio/transcriptions`;

  const formData = new FormData();
  formData.append('file', new Blob([new Uint8Array(audioBuffer)]), filename);
  formData.append('model', 'whisper-1');
  if (opts.language) formData.append('language', opts.language);
  if (opts.prompt) formData.append('prompt', opts.prompt);

  // Use verbose_json to get segments/timestamps
  const format = opts.responseFormat === 'text' ? 'text' : 'verbose_json';
  formData.append('response_format', format);

  const response = await fetchProviderEndpoint(
    url,
    {
      method: 'POST',
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      body: formData,
    },
    { credentialed: Boolean(apiKey) }
  );

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Whisper API ${response.status}: ${errText.slice(0, 500)}`);
  }

  if (format === 'text') {
    return { text: await response.text() };
  }

  const data = (await response.json()) as {
    text: string;
    language?: string;
    duration?: number;
    segments?: Array<{ start: number; end: number; text: string }>;
  };

  return {
    text: data.text,
    language: data.language,
    duration: data.duration,
    segments: data.segments?.map((s) => ({ start: s.start, end: s.end, text: s.text })),
  };
}

// ============================================================================
// translate_audio Override
// ============================================================================

const translateAudioOverride: ToolExecutor = async (
  params,
  _context
): Promise<ToolExecutionResult> => {
  const source = params.source as string;
  const prompt = params.prompt as string | undefined;
  const responseFormat = (params.responseFormat as string) || 'json';

  if (!source) {
    return { content: { error: 'Audio source path is required' }, isError: true };
  }

  const config = await resolveAudioConfig();
  if (!config) {
    return { content: { error: AUDIO_NOT_CONFIGURED }, isError: true };
  }

  try {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    const ext = path.extname(source).slice(1).toLowerCase();
    if (!SUPPORTED_INPUT_FORMATS.includes(ext)) {
      return {
        content: { error: `Unsupported format: ${ext}`, supportedFormats: SUPPORTED_INPUT_FORMATS },
        isError: true,
      };
    }

    const stats = await fs.stat(source);
    if (stats.size > MAX_AUDIO_SIZE) {
      return {
        content: { error: `File too large: ${Math.round(stats.size / 1024 / 1024)}MB (max 25MB)` },
        isError: true,
      };
    }

    const audioBuffer = await fs.readFile(source);
    const filename = path.basename(source);

    // Call Whisper Translation API
    const url = `${config.baseUrl}/v1/audio/translations`;

    const formData = new FormData();
    formData.append('file', new Blob([new Uint8Array(audioBuffer)]), filename);
    formData.append('model', 'whisper-1');
    if (prompt) formData.append('prompt', prompt);

    const format = responseFormat === 'text' ? 'text' : 'verbose_json';
    formData.append('response_format', format);

    const response = await fetchProviderEndpoint(
      url,
      {
        method: 'POST',
        headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
        body: formData,
      },
      { credentialed: Boolean(config.apiKey) }
    );

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Whisper Translation API ${response.status}: ${errText.slice(0, 500)}`);
    }

    if (format === 'text') {
      return {
        content: { success: true, text: await response.text(), targetLanguage: 'English', source },
        isError: false,
      };
    }

    const data = (await response.json()) as { text: string; duration?: number };
    return {
      content: {
        success: true,
        text: data.text,
        targetLanguage: 'English',
        duration: data.duration,
        source,
      },
      isError: false,
    };
  } catch (error) {
    return {
      content: { error: `Failed to translate audio: ${getErrorMessage(error)}` },
      isError: true,
    };
  }
};

// ============================================================================
// split_audio Override (FFmpeg)
// ============================================================================

const splitAudioOverride: ToolExecutor = async (params, context): Promise<ToolExecutionResult> => {
  const source = params.source as string;
  const segmentDuration = (params.segmentDuration as number) || 600;
  const outputDir = params.outputDir as string | undefined;
  const format = (params.format as string) || 'mp3';

  if (!source) {
    return { content: { error: 'Audio source path is required' }, isError: true };
  }

  try {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);

    // Check source exists
    await fs.access(source);

    // Determine output directory — PT-001: validate outputDir is within workspace
    const workDir = context.workspaceDir || '.';
    const outDir =
      outputDir || path.join(context.workspaceDir || path.dirname(source), 'audio_segments');
    const resolvedOutDir = path.resolve(outDir);
    if (outputDir && !isWithinDirectory(workDir, resolvedOutDir)) {
      return {
        content: { error: 'Output directory must be within the workspace directory' },
        isError: true,
      };
    }

    // PT-002: validate source is within workspace (prevents arbitrary file read via ffmpeg concat:)
    const resolvedSource = path.resolve(source);
    if (!isWithinDirectory(workDir, resolvedSource)) {
      return {
        content: { error: 'Source path must be within the workspace directory' },
        isError: true,
      };
    }

    // Reject source paths starting with dash (would be interpreted as ffmpeg flag)
    if (path.basename(source).startsWith('-')) {
      return {
        content: { error: 'Source filename cannot start with "-"' },
        isError: true,
      };
    }

    // Validate format parameter — must be alphanumeric (ffmpeg codec names don't contain dashes)
    if (!/^[a-zA-Z0-9]+$/.test(format)) {
      return {
        content: { error: 'Invalid format: must be alphanumeric (e.g., mp3, wav, flac)' },
        isError: true,
      };
    }

    await fs.mkdir(outDir, { recursive: true });

    const baseName = path.basename(source, path.extname(source));
    const outputPattern = path.join(outDir, `${baseName}_segment_%03d.${format}`);

    // Run ffmpeg
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-i',
          source,
          '-f',
          'segment',
          '-segment_time',
          segmentDuration.toString(),
          '-c',
          'copy',
          '-y',
          outputPattern,
        ],
        { timeout: 300000 }
      ); // 5 min timeout
    } catch (ffmpegError) {
      const msg = getErrorMessage(ffmpegError);
      if (msg.includes('ENOENT') || msg.includes('not found') || msg.includes('not recognized')) {
        return {
          content: {
            error: 'FFmpeg not installed. Install FFmpeg to split audio files.',
            suggestion: 'Download from https://ffmpeg.org or install via package manager',
          },
          isError: true,
        };
      }
      throw ffmpegError;
    }

    // List generated segments
    const files = await fs.readdir(outDir);
    const segments = files
      .filter((f) => f.startsWith(`${baseName}_segment_`) && f.endsWith(`.${format}`))
      .sort()
      .map((f) => path.join(outDir, f));

    log.info(`Audio split: ${segments.length} segments from ${source}`);

    return {
      content: {
        success: true,
        segments: segments.map((s) => ({ path: s })),
        segmentCount: segments.length,
        segmentDuration: `${segmentDuration} seconds`,
        format,
        outputDir: outDir,
      },
      isError: false,
    };
  } catch (error) {
    return {
      content: { error: `Failed to split audio: ${getErrorMessage(error)}` },
      isError: true,
    };
  }
};

// ============================================================================
// Registration
// ============================================================================

function tryUpdateExecutor(registry: ToolRegistry, name: string, executor: ToolExecutor): void {
  if (registry.updateExecutor(name, executor)) {
    log.debug(`Overrode ${name}`);
  } else if (registry.updateExecutor(`core.${name}`, executor)) {
    log.debug(`Overrode core.${name}`);
  }
}

export async function registerAudioOverrides(
  registry: ToolRegistry,
  ensureServices = true
): Promise<void> {
  tryUpdateExecutor(registry, 'text_to_speech', textToSpeechOverride);
  tryUpdateExecutor(registry, 'speech_to_text', speechToTextOverride);
  tryUpdateExecutor(registry, 'translate_audio', translateAudioOverride);
  tryUpdateExecutor(registry, 'split_audio', splitAudioOverride);

  // Register Config Center service (async, non-blocking)
  if (!ensureServices) return;
  ensureAudioService().catch((err) => log.debug('ensureAudioService:', getErrorMessage(err)));
}
