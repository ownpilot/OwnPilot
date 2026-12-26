/**
 * How a message of a channel becomes one for the model, and the answer becomes text
 * for the channel. A platform adds only what is special about its own texts; what
 * is too long for one message is split by the channel that sends it.
 */

import { AUDIO_EXTENSIONS } from '../../services/voice/formats.js';
import type { ChannelAttachment, ChannelIncomingMessage } from '@ownpilot/core/channels';
import type { NormalizedAttachment } from '@ownpilot/core/services';
import { getErrorMessage } from '../../utils/common.js';
import { flattenChatWidgetsToText } from '../../utils/chat-widgets.js';
import type { ChannelNormalizer } from './types.js';

interface PlatformText {
  /** From the text of the platform to plain text or Markdown. */
  read?: (text: string) => string;
  /** From the Markdown of the model to what the platform shows. */
  write?: (markdown: string) => string;
}

export function createNormalizer(
  platform: string,
  { read = (text) => text, write = (markdown) => markdown }: PlatformText = {}
): ChannelNormalizer {
  return {
    platform,

    async normalizeIncoming(message: ChannelIncomingMessage) {
      const files = message.attachments ?? [];
      const notes = await Promise.all(files.map(describeFile));
      const text = [...notes.filter(Boolean), read(message.text ?? '').trim()]
        .filter(Boolean)
        .join('\n\n');
      const attachments = files.filter((file) => file.data).map(toDataUri);
      return {
        text: text || (attachments.length > 0 ? '[Attachment]' : ''),
        attachments: attachments.length > 0 ? attachments : undefined,
      };
    },

    normalizeOutgoing(response: string) {
      const text = stripInternalTags(response);
      // Before `write`, so that the Markdown of a flattened widget is converted too.
      return text && write(flattenChatWidgetsToText(text));
    },
  };
}

/** For a platform without rules of its own. */
export const baseNormalizer: ChannelNormalizer = createNormalizer('default');

/** What the text has to say about a file, because the model gets only images as such. */
async function describeFile(file: ChannelAttachment): Promise<string | null> {
  if (file.type === 'image' && file.data) return null;
  if (file.type === 'audio' && file.data) {
    const spoken = await transcribeAudioAttachment(file.data, file.mimeType);
    if (spoken) return `[Voice message]: ${spoken}`;
  }
  if (file.data) {
    const content = await readDocument(file.data, file);
    if (content !== null) return content;
  }
  return `[Attachment you cannot open: ${file.filename ?? file.type} (${file.mimeType})]`;
}

/** About 10,000 tokens: it stays in the conversation. */
const MAX_DOCUMENT_CHARS = 40_000;
const TEXT_FILE = /\.(txt|md|csv|tsv|json|xml|ya?ml|log|html?|ics|vcf)$/i;

/** The text of a PDF or a text file; null for any other file. */
async function readDocument(
  data: Uint8Array,
  { filename, mimeType }: Pick<ChannelAttachment, 'filename' | 'mimeType'>
): Promise<string | null> {
  const name = filename ?? 'document';
  const open = (content: string, facts: string) =>
    `[File "${name}"${facts}]\n${content}\n[End of file]`;
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(name)) {
    try {
      const { readPdf } = await import('../../services/pdf/read.js');
      const { text, pageCount, nextPage, formFields, fieldsCut } = await readPdf(data, {
        maxChars: MAX_DOCUMENT_CHARS,
      });
      const fields = formFields
        ? `\nForm fields${fieldsCut ? ' (not all)' : ''}: ${JSON.stringify(formFields)}`
        : '';
      if (!text && !fields) return `[File "${name}": a PDF without text, maybe a scan]`;
      const facts = `, ${pageCount} page${pageCount === 1 ? '' : 's'}`;
      return open(text + fields, nextPage ? `${facts}, cut before page ${nextPage}` : facts);
    } catch (error) {
      return `[File "${name}" could not be read: ${getErrorMessage(error)}]`;
    }
  }
  if (mimeType.startsWith('text/') || mimeType === 'application/json' || TEXT_FILE.test(name)) {
    const content = new TextDecoder().decode(data);
    // A binary file with a wrong name.
    if (content.includes('\0')) return null;
    return content.length > MAX_DOCUMENT_CHARS
      ? open(content.slice(0, MAX_DOCUMENT_CHARS), ', cut after its first part')
      : open(content, '');
  }
  return null;
}

function toDataUri({
  type,
  mimeType,
  data,
  filename,
  size,
}: ChannelAttachment): NormalizedAttachment {
  const base64 = Buffer.from(data!).toString('base64');
  return { type, mimeType, filename, size, data: `data:${mimeType};base64,${base64}` };
}

const INTERNAL_TAGS = ['think(?:ing)?', 'memories', 'suggestions', 'system', 'context'];
/** Whole elements first, then one that was never closed. */
const INTERNAL_TAG_PATTERNS = INTERNAL_TAGS.flatMap((tag) => [
  new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'gi'),
  new RegExp(`<${tag}>[\\s\\S]*$`, 'gi'),
]);

/** Remove what a model writes for the application, not for the user. */
export function stripInternalTags(text: string): string {
  return INTERNAL_TAG_PATTERNS.reduce((rest, pattern) => rest.replace(pattern, ''), text).trim();
}

/** Null when no voice service is set up, or when it fails. */
export async function transcribeAudioAttachment(
  data: Uint8Array,
  mimeType: string
): Promise<string | null> {
  try {
    const { getVoiceService } = await import('../../services/voice-service.js');
    const service = getVoiceService();
    const config = await service.getConfig();
    if (!config.available || !(config.sttSupported || config.sttAvailable)) return null;

    const extension = AUDIO_EXTENSIONS[mimeType] ?? 'ogg';
    const { text } = await service.transcribe(Buffer.from(data), `voice.${extension}`);
    return text?.trim() || null;
  } catch {
    return null;
  }
}
