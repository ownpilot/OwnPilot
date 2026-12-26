/** The files of a Telegram message: what they are, and their content for the model. */

import type { Bot } from 'grammy';
import type { Message } from 'grammy/types';
import type { ChannelAttachment } from '@ownpilot/core/channels';
import { silentCatch } from '@ownpilot/core/utils';
import { getLog } from '../../../services/log.js';

const log = getLog('TelegramFile');

/** Bots cannot download more (20 MB). */
const MAX_FILE_SIZE = 20 * 1024 * 1024;

/** Of a document, only these are of use to a model. */
const READABLE_DOCUMENT =
  /^(image\/(jpeg|png|gif|webp)|application\/pdf|audio\/(ogg|mpeg|mp4|wav|webm))$/;

interface TelegramFile {
  fileId: string;
  attachment: ChannelAttachment;
  download: boolean;
}

export function hasFiles(message: Message): boolean {
  return listFiles(message).length > 0;
}

/** What the files are, without their content. */
export function describeFiles(message: Message): ChannelAttachment[] {
  return listFiles(message).map((file) => file.attachment);
}

/** With the content. A file that cannot be downloaded stays in the list without it. */
export async function downloadFiles(bot: Bot, message: Message): Promise<ChannelAttachment[]> {
  return Promise.all(
    listFiles(message).map(async ({ fileId, attachment, download }) => {
      const data = download ? await downloadFile(bot, fileId, attachment.size) : null;
      return data ? { ...attachment, size: data.length, data } : attachment;
    })
  );
}

function listFiles(message: Message): TelegramFile[] {
  const files: TelegramFile[] = [];
  const add = (
    type: ChannelAttachment['type'],
    file: { file_id: string; file_size?: number; mime_type?: string; file_name?: string },
    mimeType: string,
    defaultName: string,
    download = true
  ) => {
    const attachment = {
      type,
      mimeType,
      filename: file.file_name ?? defaultName,
      size: file.file_size,
    };
    files.push({ fileId: file.file_id, attachment, download });
  };

  const { document, audio, voice, video } = message;
  const photo = message.photo?.at(-1); // the largest size is the last
  if (photo) add('image', photo, 'image/jpeg', `photo_${photo.file_id}.jpg`);
  if (document) {
    const mimeType = document.mime_type ?? 'application/octet-stream';
    const kind = /^(image|audio|video)\//.exec(mimeType)?.[1] as 'image' | 'audio' | 'video';
    const readable = READABLE_DOCUMENT.test(mimeType);
    add(kind ?? 'file', document, mimeType, `doc_${document.file_id}`, readable);
  }
  if (audio) add('audio', audio, audio.mime_type ?? 'audio/mpeg', `audio_${audio.file_id}`);
  if (voice) add('audio', voice, voice.mime_type ?? 'audio/ogg', `voice_${voice.file_id}.ogg`);
  if (video) add('video', video, video.mime_type ?? 'video/mp4', `video_${video.file_id}`);
  return files;
}

async function downloadFile(bot: Bot, fileId: string, size = 0): Promise<Buffer | null> {
  const tooLarge = (bytes: number) => {
    if (bytes <= MAX_FILE_SIZE) return false;
    log.warn('File exceeds size limit', { fileId, size: bytes, max: MAX_FILE_SIZE });
    return true;
  };

  try {
    if (tooLarge(size)) return null;
    const file = await bot.api.getFile(fileId);
    if (!file.file_path) {
      log.warn('Telegram getFile returned no file_path', { fileId });
      return null;
    }
    if (tooLarge(file.file_size ?? 0)) return null;

    const response = await fetch(
      `https://api.telegram.org/file/bot${bot.token}/${file.file_path}`,
      {
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (!response.ok || tooLarge(Number(response.headers.get('content-length')))) {
      if (!response.ok)
        log.warn('Telegram file download failed', { fileId, status: response.status });
      await response.body?.cancel().catch(silentCatch('telegram.fileDownload.cancel'));
      return null;
    }
    const data = Buffer.from(await response.arrayBuffer());
    return tooLarge(data.length) ? null : data;
  } catch (error) {
    log.warn('Failed to download file from Telegram', { fileId, error });
    return null;
  }
}
