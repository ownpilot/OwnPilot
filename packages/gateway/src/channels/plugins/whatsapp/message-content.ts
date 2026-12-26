/** Read a Baileys message: its text, its attachment and its time. */

import { normalizeMessageContent, type WAMessage } from '@whiskeysockets/baileys';

interface Media {
  type: 'image' | 'file' | 'audio' | 'video';
  mimeType: string;
  filename?: string;
  size?: number;
}

export interface MessageContent {
  text: string;
  media?: Media;
}

/** Null for a message with nothing to read, such as a reaction or a protocol message. */
export function readContent(msg: WAMessage): MessageContent | null {
  // Disappearing messages, documents with a caption and others come in a wrapper.
  const m = normalizeMessageContent(msg.message);
  if (!m) return null;

  const text = m.conversation || m.extendedTextMessage?.text;
  if (text) return { text };
  if (m.imageMessage) {
    return withMedia('image', m.imageMessage, 'image/jpeg', m.imageMessage.caption);
  }
  if (m.videoMessage) {
    return withMedia('video', m.videoMessage, 'video/mp4', m.videoMessage.caption);
  }
  if (m.audioMessage) return withMedia('audio', m.audioMessage, 'audio/ogg');
  if (m.documentMessage) {
    const { caption, fileName } = m.documentMessage;
    const content = withMedia('file', m.documentMessage, 'application/octet-stream', caption);
    return { ...content, media: { ...content.media, filename: fileName ?? undefined } };
  }
  return null;
}

function withMedia(
  type: Media['type'],
  file: { mimetype?: string | null; fileLength?: unknown },
  defaultMimeType: string,
  caption?: string | null
) {
  return {
    text: caption ?? '',
    media: {
      type,
      mimeType: file.mimetype ?? defaultMimeType,
      size: toNumber(file.fileLength),
    },
  };
}

export function messageTime(msg: WAMessage): Date | null {
  const seconds = toNumber(msg.messageTimestamp);
  return seconds === undefined ? null : new Date(seconds * 1000);
}

/** Protobuf gives a number, a bigint or a Long. */
function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' || typeof value === 'bigint') return Number(value);
  if (typeof value === 'object' && value !== null && 'toNumber' in value) {
    return (value as { toNumber(): number }).toNumber();
  }
  return undefined;
}
