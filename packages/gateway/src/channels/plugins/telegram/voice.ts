/** Voice messages: from text, and from other kinds of audio. */

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ChannelAttachment } from '@ownpilot/core/channels';
import { getLog } from '../../../services/log.js';
import { getVoiceService } from '../../../services/voice-service.js';
import { getErrorMessage } from '../../../utils/common.js';
import { isVoiceNote } from './outgoing.js';

const log = getLog('Telegram');

/** Null when no voice service is set up. */
export async function synthesizeSpeech(
  text: string,
  { voice, speed }: { voice?: string; speed?: number }
): Promise<ChannelAttachment | null> {
  const service = getVoiceService();
  const config = await service.getConfig();
  if (!config.available || !(config.ttsSupported || config.ttsAvailable)) return null;

  const { audio, contentType, format } = await service.synthesize(text, {
    voice,
    speed,
    format: 'opus',
  });
  return {
    type: 'audio',
    mimeType: contentType,
    filename: `ownpilot_voice_${Date.now()}.${format}`,
    size: audio.length,
    data: audio,
  };
}

/** Convert audio so that Telegram plays it as a voice message; as it is when that fails. */
export async function toVoiceNote(attachment: ChannelAttachment): Promise<ChannelAttachment> {
  if (attachment.type !== 'audio' || isVoiceNote(attachment) || !attachment.data) return attachment;
  try {
    const data = await convertToOpus(Buffer.from(attachment.data));
    const name = (attachment.filename ?? 'voice').replace(/\.[^.\\/]+$/, '');
    return {
      ...attachment,
      data,
      mimeType: 'audio/ogg',
      filename: `${name}.ogg`,
      size: data.length,
    };
  } catch (error) {
    log.warn('[Telegram] Failed to convert audio to OGG/Opus voice format', {
      error: getErrorMessage(error),
    });
    return attachment;
  }
}

async function convertToOpus(audio: Buffer): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'ownpilot-voice-'));
  try {
    const input = join(directory, 'input');
    const output = join(directory, 'output.ogg');
    await writeFile(input, audio);
    await promisify(execFile)(
      'ffmpeg',
      ['-y', '-i', input, '-vn', '-acodec', 'libopus', '-b:a', '48k', '-vbr', 'on', output],
      { timeout: 30000 }
    );
    return await readFile(output);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
