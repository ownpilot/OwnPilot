/**
 * Files that come with a message. The model gets only images as such; the text of a
 * PDF or a text file goes into the message, between two marks. It is stored with the
 * message, so a conversation that is loaded again starts with the same text.
 */

import { readFile } from 'node:fs/promises';
import { displayPath, resolveOutput, save } from '../tools/overrides/files.js';
import { getErrorMessage } from '../utils/common.js';
import { getLog } from './log.js';

const log = getLog('Documents');

/** About 10,000 tokens: it stays in the conversation. */
const MAX_CHARS = 40_000;
/** All files of one message. */
const MAX_CHARS_TOTAL = 100_000;
const TEXT_FILE =
  /\.(txt|md|csv|tsv|json|xml|ya?ml|toml|ini|cfg|log|html?|css|ics|vcf|tsx?|jsx?|py|rb|go|rs|java|sql|sh)$/i;

const END = '[End of file]';
/** The web app hides the same in `utils/chat-content.ts`. */
const DOCUMENTS = /^\[File "[^\n]*\]\n[\s\S]*?\n\[End of file\]\n*/gm;

/** What the user wrote, without the files: for titles, searches and triggers. */
export function withoutDocuments(message: string): string {
  const own = message.replace(DOCUMENTS, '').trim();
  return own || message.trim().split('\n', 1)[0]!;
}

export interface DocumentFile {
  filename?: string;
  mimeType: string;
}

/** The text of a PDF or a text file; null for any other file. */
export async function readDocument(
  data: Uint8Array,
  { filename, mimeType }: DocumentFile,
  { maxChars = MAX_CHARS, savedAs }: { maxChars?: number; savedAs?: string } = {}
): Promise<string | null> {
  const name = nameOf(filename);
  const saved = savedAs ? `, saved as ${savedAs}` : '';
  const open = (content: string, facts: string) =>
    `[File "${name}"${facts}${saved}]\n${content.replaceAll(END, '[End of file ]')}\n${END}`;

  if (mimeType === 'application/pdf' || /\.pdf$/i.test(name)) {
    try {
      const { readPdf } = await import('./pdf/read.js');
      const { text, pageCount, nextPage, formFields, fieldsCut } = await readPdf(data, {
        maxChars,
      });
      const fields = formFields
        ? `\nForm fields${fieldsCut ? ' (not all)' : ''}: ${JSON.stringify(formFields)}`
        : '';
      if (!text && !fields) return `[File "${name}"${saved}: a PDF without text, maybe a scan]`;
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
    return content.length > maxChars
      ? open(content.slice(0, maxChars), ', cut after its first part')
      : open(content, '');
  }
  return null;
}

/**
 * The message with its files before it. They are saved in the workspace too, where
 * the tools find the rest of a long file and those that are not text.
 */
export async function addDocuments(
  message: string,
  files: ReadonlyArray<DocumentFile & { type: string; data?: string }> | undefined,
  workspaceDir: string
): Promise<string> {
  const documents = (files ?? []).filter((file) => file.type === 'file' && file.data);
  if (documents.length === 0) return message;
  const maxChars = Math.min(MAX_CHARS, Math.floor(MAX_CHARS_TOTAL / documents.length));

  const parts: string[] = [];
  // One after another: two files can have the same name.
  for (const file of documents) {
    const data = Buffer.from(file.data!.replace(/^data:[^,]*,/, ''), 'base64');
    const savedAs = await saveUpload(data, nameOf(file.filename), workspaceDir);
    parts.push(
      (await readDocument(data, file, { maxChars, savedAs })) ??
        `[File "${nameOf(file.filename)}" (${file.mimeType || 'unknown type'})${savedAs ? `, saved as ${savedAs}` : ''}: not a text file]`
    );
  }
  return [...parts, message].join('\n\n');
}

/** A name that cannot leave the folder, or end the line that it is in. */
function nameOf(filename: string | undefined): string {
  const name = (filename ?? '')
    .split(/[/\\]/)
    .pop()!
    .replace(/[\x00-\x1f"<>:|?*[\]]/g, '_')
    .replace(/^\.+|[. ]+$/g, '');
  return name || 'document';
}

async function saveUpload(
  data: Buffer,
  name: string,
  workspaceDir: string
): Promise<string | undefined> {
  try {
    const dot = name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length;
    for (let copy = 1; copy <= 100; copy++) {
      const free = copy === 1 ? name : `${name.slice(0, dot)}-${copy}${name.slice(dot)}`;
      const path = await resolveOutput(`uploads/${free}`, workspaceDir, '');
      const there = await readFile(path).catch(() => null);
      if (there && !there.equals(data)) continue;
      if (!there) await save(path, data, workspaceDir);
      return displayPath(path, workspaceDir);
    }
  } catch (error) {
    log.warn(`Upload not saved: ${getErrorMessage(error)}`);
  }
  return undefined;
}
