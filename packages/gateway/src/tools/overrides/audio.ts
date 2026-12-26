/** Connects the audio tools of core with the voice service and ffmpeg. */

import { execFile } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { resolveAllowedPath, type ToolContext, type ToolRegistry } from '@ownpilot/core/tools';
import { getVoiceService } from '../../services/voice-service.js';
import { AUDIO_EXTENSIONS } from '../../services/voice/formats.js';
import { replaceExecutors, type ExecutorTable } from './executors.js';
import { displayPath, readSource, resolveOutput, save } from './files.js';

const INPUT_FORMATS = ['mp3', 'mp4', 'mpeg', 'mpga', 'm4a', 'wav', 'webm', 'ogg', 'flac'];
const OUTPUT_FORMATS = ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'];
/** The speech services take no larger file. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_TEXT = 4096;

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);
const run = promisify(execFile);

async function readAudio(source: unknown, context: ToolContext) {
  const file = await readSource(source, MAX_AUDIO_BYTES, context).catch((error: Error) => {
    if (!error.message.startsWith('File too large')) throw error;
    throw new Error(`${error.message}. Use split_audio first.`);
  });
  if (INPUT_FORMATS.includes(extname(file.filename).slice(1).toLowerCase())) return file;
  // The address of a download need not end in a file name.
  const extension = file.mimeType && AUDIO_EXTENSIONS[file.mimeType];
  if (!extension) {
    throw new Error(`Unsupported audio format. Supported: ${INPUT_FORMATS.join(', ')}`);
  }
  return { ...file, filename: `audio.${extension}` };
}

/**
 * ffmpeg looks at the content, not at the name: a playlist that is called
 * "voice.mp3" could make it open the files that it lists.
 */
const AUDIO_ONLY = [
  ...['-protocol_whitelist', 'file'],
  ...['-format_whitelist', 'mp3,mov,wav,w64,matroska,ogg,flac,aac,mpeg'],
];

async function resolveAudioPath(source: unknown, context: ToolContext): Promise<string> {
  const path = text(source) && (await resolveAllowedPath(String(source), context.workspaceDir));
  if (!path) throw new Error(`Access denied to path: ${String(source)}`);
  await access(path).catch(() => {
    throw new Error(`File not found: ${String(source)}`);
  });
  return path;
}

async function runTool(
  command: 'ffmpeg' | 'ffprobe',
  args: string[],
  signal: AbortSignal | undefined
): Promise<string> {
  try {
    const { stdout } = await run(command, args, {
      timeout: 300_000,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
      signal,
    });
    return stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(
        'FFmpeg is not installed. Get it from https://ffmpeg.org or a package manager.'
      );
    }
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw stderr ? new Error(`${command}: ${stderr.slice(-500)}`) : error;
  }
}

export const AUDIO_EXECUTORS: ExecutorTable = {
  async text_to_speech(args, { workspaceDir, signal }) {
    const spoken = text(args.text);
    if (!spoken) throw new Error('Text is required for speech synthesis');
    if (spoken.length > MAX_TEXT) {
      throw new Error(`Text too long: ${spoken.length} characters (max ${MAX_TEXT})`);
    }
    const output = await resolveOutput(args.outputPath, workspaceDir, `tts_${Date.now()}`);
    const fromPath = extname(output).slice(1).toLowerCase();
    const wanted = text(args.format) ?? (OUTPUT_FORMATS.includes(fromPath) ? fromPath : 'mp3');
    if (!OUTPUT_FORMATS.includes(wanted)) {
      throw new Error(`Unsupported format: ${wanted}. Supported: ${OUTPUT_FORMATS.join(', ')}`);
    }

    const { audio, format } = await getVoiceService().synthesize(spoken, {
      voice: text(args.voice),
      speed: Number(args.speed) || undefined,
      format: wanted,
      signal,
    });
    // Some providers have one format only, and the name must say what is inside.
    const path =
      fromPath === format
        ? output
        : `${OUTPUT_FORMATS.includes(fromPath) ? output.slice(0, -fromPath.length - 1) : output}.${format}`;
    await save(path, audio, workspaceDir);
    return { path: displayPath(path, workspaceDir), format, size: audio.length };
  },

  async speech_to_text(args, context) {
    const { data, filename } = await readAudio(args.source, context);
    const result = await getVoiceService().transcribe(data, filename, {
      language: text(args.language),
      prompt: text(args.prompt),
      signal: context.signal,
    });
    return {
      text: result.text,
      language: result.language,
      duration: result.duration,
      ...(args.timestamps === true
        ? { segments: result.segments ?? 'The transcription model gives no timestamps' }
        : {}),
    };
  },

  async translate_audio(args, context) {
    const { data, filename } = await readAudio(args.source, context);
    const result = await getVoiceService().translate(data, filename, {
      prompt: text(args.prompt),
      signal: context.signal,
    });
    return { text: result.text, targetLanguage: 'English', duration: result.duration };
  },

  async get_audio_info(args, context) {
    const path = await resolveAudioPath(args.path, context);
    const { size, mtime } = await stat(path);
    const basics = {
      path: displayPath(path, context.workspaceDir),
      format: extname(path).slice(1).toLowerCase(),
      size,
      modified: mtime.toISOString(),
    };
    try {
      const json = await runTool(
        'ffprobe',
        ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', ...AUDIO_ONLY, path],
        context.signal
      );
      const { format, streams } = JSON.parse(json) as {
        format?: { duration?: string; bit_rate?: string; tags?: Record<string, string> };
        streams?: Array<Record<string, string | number>>;
      };
      const audio = streams?.find((stream) => stream.codec_type === 'audio');
      if (!audio) throw new Error('The file holds no audio');
      return {
        ...basics,
        durationSeconds: Number(format?.duration) || undefined,
        codec: audio.codec_name,
        sampleRate: Number(audio.sample_rate) || undefined,
        channels: audio.channels,
        bitrate: Number(format?.bit_rate) || undefined,
        tags: format?.tags,
      };
    } catch (error) {
      if (!(error as Error).message.startsWith('FFmpeg is not installed')) throw error;
      return { ...basics, note: `No duration or codec: ${(error as Error).message}` };
    }
  },

  async split_audio(args, context) {
    const source = await resolveAudioPath(args.source, context);
    const seconds = args.segmentDuration === undefined ? 600 : Number(args.segmentDuration);
    if (!(seconds >= 1)) throw new Error('segmentDuration must be at least 1 second');
    const sourceFormat = extname(source).slice(1).toLowerCase();
    const format = text(args.format)?.toLowerCase() ?? sourceFormat;
    if (!INPUT_FORMATS.includes(format)) {
      throw new Error(`Unsupported format: ${format}. Supported: ${INPUT_FORMATS.join(', ')}`);
    }
    const directory = await resolveOutput(args.outputDir, context.workspaceDir, 'audio_segments');

    // In a folder of its own: the other one can hold parts of an earlier run, or links.
    const temporary = await mkdtemp(join(tmpdir(), 'ownpilot-split-'));
    try {
      await runTool(
        'ffmpeg',
        [
          ...['-v', 'error', '-y', ...AUDIO_ONLY, '-i', source, '-map', '0:a:0'],
          ...['-f', 'segment', '-segment_time', String(seconds), '-reset_timestamps', '1'],
          // A copy keeps the encoding, so it only fits a file of the same format.
          ...(format === sourceFormat ? ['-c', 'copy'] : []),
          join(temporary, `%05d.${format}`),
        ],
        context.signal
      );
      const segments: string[] = [];
      const base = basename(source, extname(source));
      for (const [index, name] of (await readdir(temporary)).sort().entries()) {
        const number = String(index).padStart(3, '0');
        const path = join(directory, `${base}_segment_${number}.${format}`);
        await save(path, await readFile(join(temporary, name)), context.workspaceDir);
        segments.push(displayPath(path, context.workspaceDir));
      }
      return { segments, segmentDurationSeconds: seconds, format };
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  },
};

/** Call it after registerAllTools(), which registers the tools. */
export function registerAudioOverrides(tools: ToolRegistry): void {
  replaceExecutors(tools, AUDIO_EXECUTORS);
}
