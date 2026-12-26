/** Send texts and files to Telegram. The texts are the Markdown that models write. */

import { GrammyError, InputFile, type Bot } from 'grammy';
import type { ChannelAttachment } from '@ownpilot/core/channels';
import { getLog } from '../../../services/log.js';
import { getErrorMessage } from '../../../utils/common.js';
import { markdownToTelegramHtml } from '../../utils/markdown-telegram.js';
import { splitMessage, toPlatformMessageId } from '../../utils/message-utils.js';

const log = getLog('Telegram');

/** Telegram takes 4096 characters; this leaves room for list indents and code fences. */
const MAX_PART_LENGTH = 4000;
/** Telegram says how long to wait; above this, give up. */
const MAX_RETRY_AFTER_S = 60;

interface TextOptions {
  /** The message that the first part answers. */
  replyTo?: number;
  /** The message that becomes the first part. */
  edit?: number;
}

/**
 * Send a text, in several messages when it is long. Returns the id of the last one.
 * Throws when the first part cannot be sent: after that, the rest is still worth sending.
 */
export async function sendText(
  bot: Bot,
  chatId: string,
  markdown: string,
  { replyTo, edit }: TextOptions = {}
): Promise<string> {
  const [first, ...rest] = splitMarkdown(markdown);
  let lastId = await sendPart(bot, chatId, first!, { replyTo, edit });
  for (const part of rest) {
    try {
      lastId = await sendPart(bot, chatId, part);
    } catch (error) {
      log.error('[Telegram] A part of a long message was not sent', {
        error: getErrorMessage(error),
      });
    }
  }
  return String(lastId);
}

/** Splits before the conversion to HTML, so that no tag is cut; an open code block goes on. */
export function splitMarkdown(text: string): string[] {
  let fence = '';
  return splitMessage(text, MAX_PART_LENGTH).map((part) => {
    const start = fence;
    for (const [, language] of part.matchAll(/^```(\w*)/gm)) {
      fence = fence ? '' : `\`\`\`${language}\n`;
    }
    return start + part + (fence ? '\n```' : '');
  });
}

async function sendPart(
  bot: Bot,
  chatId: string,
  markdown: string,
  { replyTo, edit }: TextOptions = {}
): Promise<number> {
  const send = (text: string, format: { parse_mode?: 'HTML' }) =>
    withRetry(async () => {
      if (edit !== undefined) {
        await bot.api.editMessageText(chatId, edit, text, format);
        return edit;
      }
      const sent = await bot.api.sendMessage(chatId, text, { ...format, ...replyOptions(replyTo) });
      return sent.message_id;
    });

  try {
    return await send(markdownToTelegramHtml(markdown), { parse_mode: 'HTML' });
  } catch (error) {
    if (!isFormatError(error)) throw error;
    log.warn('[Telegram] Formatting refused, sending plain text', {
      error: getErrorMessage(error),
    });
    return send(markdown, {});
  }
}

/** Returns the id of the message, or null for an attachment without content. */
export async function sendAttachment(
  bot: Bot,
  chatId: string,
  attachment: ChannelAttachment,
  replyTo?: number
): Promise<string | null> {
  const input = toInputFile(attachment);
  if (!input) return null;
  const options = replyOptions(replyTo);
  const sent = await withRetry<{ message_id: number }>(() => {
    if (isVoiceNote(attachment)) return bot.api.sendVoice(chatId, input, options);
    if (attachment.type === 'audio') return bot.api.sendAudio(chatId, input, options);
    if (attachment.type === 'image') return bot.api.sendPhoto(chatId, input, options);
    return bot.api.sendDocument(chatId, input, options);
  });
  return String(sent.message_id);
}

/** Telegram plays only OGG/Opus as a voice message. */
export function isVoiceNote({ type, mimeType }: ChannelAttachment): boolean {
  return type === 'audio' && /^audio\/(ogg|opus)\b/i.test(mimeType);
}

/** The message id in `channel.telegram:123` or `123`. */
export function toMessageId(id: string | undefined): number | undefined {
  const number = Number((id && toPlatformMessageId(id)) || NaN);
  return Number.isNaN(number) ? undefined : number;
}

function replyOptions(replyTo: number | undefined) {
  if (replyTo === undefined) return {};
  // The message may be deleted by now.
  return { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } };
}

function toInputFile({ data, path, url, filename }: ChannelAttachment): InputFile | string | null {
  if (data) return new InputFile(Buffer.from(data), filename ?? 'attachment');
  if (path) return new InputFile(path, filename);
  return url ?? null;
}

function isFormatError(error: unknown): boolean {
  return /can't parse entities|can't find end of the entity|message is too long/i.test(
    getErrorMessage(error)
  );
}

/** Once more when Telegram asks to slow down. */
async function withRetry<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const seconds = error instanceof GrammyError ? error.parameters.retry_after : undefined;
    if (!seconds || seconds > MAX_RETRY_AFTER_S) throw error;
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    return call();
  }
}
