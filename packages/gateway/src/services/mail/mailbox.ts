/**
 * The owner's mailbox over IMAP.
 *
 * A mail is named by its UID, which holds within one folder. Each call to
 * imapflow must say so with `{ uid: true }` as the last argument: without it
 * the number is a position in the folder, which is another mail.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  FetchMessageObject,
  ImapFlow,
  ListResponse,
  MessageAddressObject,
  MessageStructureObject,
  SearchObject,
} from 'imapflow';
import { getConfigCenter } from '@ownpilot/core/services';
import { htmlToText, resolveAllowedPath } from '@ownpilot/core/tools';
import { getLog } from '../log.js';
import { getErrorMessage } from '../../utils/common.js';

const log = getLog('Mailbox');

const UID = { uid: true } as const;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** IMAP cannot search for attachments, so this many matches are looked at. */
const ATTACHMENT_SCAN = 500;

export interface MailSummary {
  id: string;
  from: string;
  to: string;
  subject: string;
  date: string | null;
  isRead: boolean;
  isFlagged: boolean;
  hasAttachments: boolean;
}

export interface Mail extends MailSummary {
  cc: string;
  body: string;
  bodyTruncated?: boolean;
  attachments: Array<{ filename: string; type: string; path?: string; error?: string }>;
}

/** What an answer to a mail needs. */
export interface MailOrigin {
  from: string[];
  replyTo: string[];
  to: string[];
  cc: string[];
  subject: string;
  messageId?: string;
  references?: string;
}

function readConfig() {
  const field = (name: string) => getConfigCenter().getFieldValue('imap', name);
  const host = field('host');
  const user = field('user');
  // `password` is the name in a form of an earlier version.
  const pass = field('pass') || field('password');
  if (!host || !user || !pass) {
    throw new Error(
      'IMAP not configured. Go to Settings → Config Center → IMAP and enter host, username and password.'
    );
  }
  const port = Number(field('port') ?? 993) || 993;
  const encrypted = String(field('tls') ?? true) !== 'false';
  return {
    host: String(host),
    port,
    auth: { user: String(user), pass: String(pass) },
    // Port 143 starts in plain text and is encrypted by STARTTLS.
    secure: encrypted && port !== 143,
    ...(encrypted && port === 143 ? { doSTARTTLS: true } : {}),
  };
}

/** Runs `work` in a folder of the mailbox and closes the connection. */
export async function withFolder<T>(
  folder: string | undefined,
  signal: AbortSignal | undefined,
  work: (box: Folder) => Promise<T>
): Promise<T> {
  signal?.throwIfAborted();
  const config = readConfig();
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({ ...config, logger: false });
  // Without a listener, a connection that breaks would stop the gateway.
  client.on('error', (error: unknown) => log.warn('IMAP connection:', getErrorMessage(error)));
  const abort = () => client.close();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await client.connect();
    const path = await resolveFolder(client, folder?.trim() || 'INBOX');
    await client.mailboxOpen(path);
    const result = await work(new Folder(client, path));
    await client.logout().catch(() => undefined);
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    client.close();
  }
}

/** Mail servers name these folders as they like, so they are found by their use. */
const FOLDER_USES: Record<string, string> = {
  sent: '\\Sent',
  trash: '\\Trash',
  drafts: '\\Drafts',
  spam: '\\Junk',
  junk: '\\Junk',
  archive: '\\Archive',
  all: '\\All',
};

function findFolder(folders: ListResponse[], name: string): ListResponse | undefined {
  const wanted = name.toLowerCase();
  return (
    folders.find((f) => f.path === name) ??
    folders.find((f) => f.path.toLowerCase() === wanted) ??
    folders.find((f) => f.specialUse !== undefined && f.specialUse === FOLDER_USES[wanted])
  );
}

async function resolveFolder(client: ImapFlow, name: string): Promise<string> {
  if (name.toUpperCase() === 'INBOX') return 'INBOX';
  const folders = await client.list();
  const found = findFolder(folders, name);
  if (found) return found.path;
  throw new Error(`No folder "${name}". Folders: ${folders.map((f) => f.path).join(', ')}`);
}

export class Folder {
  constructor(
    private readonly client: ImapFlow,
    readonly path: string
  ) {}

  /** The newest mails that match, and how many there are. */
  async find(
    criteria: SearchObject,
    limit: number,
    withAttachments = false
  ): Promise<{ mails: MailSummary[]; total: number; scanned?: number }> {
    const mailbox = this.client.mailbox;
    const exists = mailbox ? mailbox.exists : 0;
    if (exists === 0) return { mails: [], total: 0 };

    const wanted = withAttachments ? ATTACHMENT_SCAN : limit;
    let total = exists;
    let messages: FetchMessageObject[];
    if (Object.keys(criteria).length === 0) {
      // By position: the last ones are the newest.
      messages = await this.fetch(`${Math.max(1, exists - wanted + 1)}:*`, false);
    } else {
      const uids = await this.client.search(criteria, UID);
      if (!uids) throw new Error('The mail server refused the search');
      total = uids.length;
      if (total === 0) return { mails: [], total };
      messages = await this.fetch(
        uids
          .sort((a, b) => b - a)
          .slice(0, wanted)
          .join(','),
        true
      );
    }

    const mails = messages.sort((a, b) => b.uid - a.uid).map(summarize);
    if (!withAttachments) return { mails, total };
    const matches = mails.filter((mail) => mail.hasAttachments);
    return {
      mails: matches.slice(0, limit),
      total: matches.length,
      ...(mails.length < total ? { scanned: mails.length } : {}),
    };
  }

  /** `attachmentsTo.folder`: where in the workspace to save the attachments. */
  async read(
    id: unknown,
    markAsRead: boolean,
    attachmentsTo?: { folder: string; workspaceDir: string }
  ): Promise<Mail> {
    const uid = parseId(id);
    const message = await this.get(uid);
    const parts = leaves(message.bodyStructure);
    const files = parts.filter(isAttachment);
    const inline = parts.filter((part) => !isAttachment(part));
    const plain = inline.filter((part) => part.type === 'text/plain');
    const html = inline.filter((part) => part.type === 'text/html');

    let body = '';
    let bodyTruncated = false;
    for (const part of plain.length > 0 ? plain : html) {
      const { content, truncated } = await this.download(uid, part, MAX_BODY_BYTES);
      const text = content.toString('utf8');
      body += (body && '\n\n') + (part.type === 'text/html' ? htmlToText(text) : text.trim());
      bodyTruncated ||= truncated;
    }

    const attachments: Mail['attachments'] = [];
    for (const [index, part] of files.entries()) {
      const filename = filenameOf(part) ?? `attachment-${index + 1}`;
      const entry: Mail['attachments'][number] = { filename, type: part.type };
      if (attachmentsTo) {
        const { content, truncated } = await this.download(uid, part, MAX_ATTACHMENT_BYTES);
        if (truncated) {
          entry.error = 'Larger than 25 MB, not saved';
        } else {
          // The number keeps two files with the same name apart.
          const target = join(attachmentsTo.folder, `${index + 1}-${safeFilename(filename)}`);
          // The folder or the file may be a link to a place outside the workspace.
          const path = await resolveAllowedPath(target, attachmentsTo.workspaceDir);
          if (!path) throw new Error(`Access denied to path: ${target}`);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, content);
          entry.path = path;
        }
      }
      attachments.push(entry);
    }

    const summary = summarize(message);
    if (markAsRead && !summary.isRead) {
      // Some folders are read-only; the mail was read all the same.
      summary.isRead = await this.client
        .messageFlagsAdd(String(uid), ['\\Seen'], UID)
        .catch(() => false);
    }
    return {
      ...summary,
      cc: formatAddresses(message.envelope?.cc),
      body,
      ...(bodyTruncated ? { bodyTruncated } : {}),
      attachments,
    };
  }

  async origin(id: unknown): Promise<MailOrigin> {
    const message = await this.get(parseId(id), ['references']);
    const { envelope } = message;
    const header = message.headers?.toString('utf8').replace(/\r?\n[ \t]+/g, ' ') ?? '';
    return {
      from: addresses(envelope?.from),
      replyTo: addresses(envelope?.replyTo),
      to: addresses(envelope?.to),
      cc: addresses(envelope?.cc),
      subject: envelope?.subject ?? '',
      messageId: envelope?.messageId,
      references: /^references:\s*(.+)$/im.exec(header)?.[1]?.trim(),
    };
  }

  async delete(id: unknown): Promise<void> {
    const uid = parseId(id);
    await this.get(uid);
    if (!(await this.client.messageDelete(String(uid), UID))) {
      throw new Error('The mail server did not delete the mail');
    }
  }

  /** Returns the folder that the mail is in now. */
  async moveToTrash(id: unknown): Promise<string> {
    const uid = parseId(id);
    await this.get(uid);
    const trash = findFolder(await this.client.list(), 'trash')?.path;
    if (!trash) {
      throw new Error('The mailbox has no trash folder. Use permanent to delete the mail.');
    }
    if (trash === this.path) throw new Error('The mail is in the trash already');
    if (!(await this.client.messageMove(String(uid), trash, UID))) {
      throw new Error(`The mail server did not move the mail to ${trash}`);
    }
    return trash;
  }

  private async fetch(range: string, byUid: boolean): Promise<FetchMessageObject[]> {
    return this.client.fetchAll(
      range,
      { envelope: true, flags: true, bodyStructure: true },
      { uid: byUid }
    );
  }

  private async get(uid: number, headers?: string[]): Promise<FetchMessageObject> {
    const message = await this.client.fetchOne(
      String(uid),
      { envelope: true, flags: true, bodyStructure: true, ...(headers ? { headers } : {}) },
      UID
    );
    if (!message) throw new Error(`No mail with the id ${uid} in ${this.path}`);
    return message;
  }

  /** Decoded by imapflow; text comes as UTF-8, whatever its charset was. */
  private async download(uid: number, part: MessageStructureObject, maxBytes: number) {
    // One byte more shows that there was more.
    const { content } = await this.client.download(String(uid), part.part ?? '1', {
      ...UID,
      maxBytes: maxBytes + 1,
    });
    const chunks: Buffer[] = [];
    if (content) for await (const chunk of content) chunks.push(Buffer.from(chunk));
    const all = Buffer.concat(chunks);
    return { content: all.subarray(0, maxBytes), truncated: all.length > maxBytes };
  }
}

function parseId(id: unknown): number {
  const text = String(id ?? '').trim();
  if (!/^[1-9]\d*$/.test(text)) {
    throw new Error('The id must be the number that list_emails or search_emails returned');
  }
  return Number(text);
}

function summarize(message: FetchMessageObject): MailSummary {
  const { envelope, flags } = message;
  const date = envelope?.date ? new Date(envelope.date) : null;
  return {
    id: String(message.uid),
    from: formatAddresses(envelope?.from),
    to: formatAddresses(envelope?.to),
    subject: envelope?.subject || '(no subject)',
    date: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
    isRead: flags?.has('\\Seen') ?? false,
    isFlagged: flags?.has('\\Flagged') ?? false,
    hasAttachments: leaves(message.bodyStructure).some(isAttachment),
  };
}

function leaves(node: MessageStructureObject | undefined): MessageStructureObject[] {
  if (!node) return [];
  // A forwarded mail is one attachment, not its parts.
  if (!node.childNodes?.length || node.type === 'message/rfc822') return [node];
  return node.childNodes.flatMap(leaves);
}

function filenameOf(part: MessageStructureObject): string | undefined {
  return part.dispositionParameters?.filename ?? part.parameters?.name;
}

function isAttachment(part: MessageStructureObject): boolean {
  if (part.disposition?.toLowerCase() === 'attachment') return true;
  // An image in the text has a name too, but is no file that somebody sent.
  if (part.disposition?.toLowerCase() === 'inline' && part.id) return false;
  return filenameOf(part) !== undefined || part.type === 'message/rfc822';
}

/** The sender chose the name, so it may hold anything, also "../". */
function safeFilename(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .slice(-120)
      .replace(/[. ]+$/, '') || 'attachment'
  );
}

function addresses(list: MessageAddressObject[] | undefined): string[] {
  return (list ?? []).flatMap((entry) => (entry.address ? [entry.address] : []));
}

function formatAddresses(list: MessageAddressObject[] | undefined): string {
  return (list ?? [])
    .map(({ name, address }) => (name && address ? `${name} <${address}>` : (address ?? name)))
    .filter(Boolean)
    .join(', ');
}
