/** Connects the mail tools of core with the owner's mail server. */

import { join } from 'node:path';
import type { ToolContext, ToolExecutionResult, ToolRegistry } from '@ownpilot/core/tools';
import { getLog } from '../../services/log.js';
import { withFolder } from '../../services/mail/mailbox.js';
import { getSmtpConfig, resolveAttachments, sendMail } from '../../services/mail/smtp.js';
import { getErrorMessage } from '../../utils/common.js';

const log = getLog('EmailTools');

type Args = Record<string, unknown>;

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);

/** Models send one address as a plain string now and then. */
function list(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  return Array.isArray(value) ? value.map((item) => String(item).trim()) : [];
}

function limitOf(value: unknown, fallback: number, max: number): number {
  return Math.min(Math.max(Math.trunc(Number(value)) || fallback, 1), max);
}

function dateOf(value: unknown, name: string): Date | undefined {
  if (!text(value)) return undefined;
  const date = new Date(value as string);
  if (Number.isNaN(date.getTime())) throw new Error(`${name} is not a date: ${String(value)}`);
  return date;
}

function checkAddresses(addresses: string[]): string[] {
  for (const address of addresses) {
    // A comma or an angle bracket would add recipients that nobody approved.
    if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(address)) {
      throw new Error(`Invalid email address: ${address}`);
    }
  }
  return addresses;
}

const bodyOf = (args: Args) => ({ [args.html === true ? 'html' : 'text']: String(args.body) });

export const EMAIL_EXECUTORS: Record<
  string,
  (args: Args, context: ToolContext) => Promise<unknown>
> = {
  async send_email(args, { workspaceDir }) {
    const to = checkAddresses(list(args.to));
    const cc = checkAddresses(list(args.cc));
    const bcc = checkAddresses(list(args.bcc));
    const [replyTo] = checkAddresses(list(args.replyTo));
    if (to.length === 0) throw new Error('At least one recipient is required');
    const attachments = await resolveAttachments(list(args.attachments), workspaceDir);
    const priority = args.priority === 'high' || args.priority === 'low' ? args.priority : 'normal';
    const subject = String(args.subject ?? '').replace(/[\r\n]+/g, ' ');

    const messageId = await sendMail({
      to,
      cc,
      bcc,
      replyTo,
      subject,
      priority,
      attachments,
      ...bodyOf(args),
    });
    log.info(`Email sent: ${messageId}`);
    return { messageId, to, cc, bcc, subject, attachmentCount: attachments.length };
  },

  async list_emails(args, { signal }) {
    const from = text(args.from);
    const subject = text(args.subject);
    const since = dateOf(args.since, 'since');
    const before = dateOf(args.before, 'before');
    return withFolder(text(args.folder), signal, async (folder) => {
      const { mails, total } = await folder.find(
        {
          ...(args.unreadOnly === true ? { seen: false } : {}),
          ...(from ? { from } : {}),
          ...(subject ? { subject } : {}),
          ...(since ? { since } : {}),
          ...(before ? { before } : {}),
        },
        limitOf(args.limit, 20, 50)
      );
      return { folder: folder.path, total, emails: mails };
    });
  },

  async search_emails(args, { signal }) {
    const query = text(args.query);
    if (!query) throw new Error('Search query is required');
    return withFolder(text(args.folder), signal, async (folder) => {
      const { mails, total, scanned } = await folder.find(
        { text: query, ...(args.isStarred === true ? { flagged: true } : {}) },
        limitOf(args.limit, 50, 100),
        args.hasAttachment === true
      );
      return {
        folder: folder.path,
        total,
        ...(scanned ? { note: `Only the newest ${scanned} matches were checked` } : {}),
        emails: mails,
      };
    });
  },

  async read_email(args, { signal, workspaceDir }) {
    const save = args.downloadAttachments === true;
    if (save && !workspaceDir) throw new Error('There is no workspace to save attachments in');
    return withFolder(text(args.folder), signal, async (folder) => ({
      folder: folder.path,
      ...(await folder.read(
        args.id,
        args.markAsRead !== false,
        save
          ? join(
              workspaceDir!,
              'email_attachments',
              `${folder.path.replace(/[^\p{L}\p{N}]+/gu, '_')}-${String(args.id).trim()}`
            )
          : undefined
      )),
    }));
  },

  async reply_email(args, { signal, workspaceDir }) {
    if (!text(args.body)) throw new Error('The reply needs a body');
    // Before the mail is looked up: this needs no connection.
    const { from, user } = getSmtpConfig();
    const attachments = await resolveAttachments(list(args.attachments), workspaceDir);
    const original = await withFolder(text(args.folder), signal, (folder) =>
      folder.origin(args.id)
    );

    // `from` may be "Name <address>".
    const own = new Set(
      [from, user].map((address) => (/<([^>]+)>/.exec(address)?.[1] ?? address).toLowerCase())
    );
    const others = (addresses: string[]) => addresses.filter((a) => !own.has(a.toLowerCase()));
    const sender = original.replyTo.length > 0 ? original.replyTo : original.from;
    // An answer to a mail that the owner sent goes to those who got it.
    const to = others(sender).length > 0 ? others(sender) : others(original.to);
    if (to.length === 0) throw new Error('The original mail has no address to reply to');
    const cc =
      args.replyAll === true
        ? [...new Set(others([...original.to, ...original.cc]))].filter((a) => !to.includes(a))
        : [];
    const subject = /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`;

    const messageId = await sendMail({
      to: checkAddresses(to),
      cc: checkAddresses(cc),
      subject: subject.replace(/[\r\n]+/g, ' '),
      attachments,
      ...bodyOf(args),
      ...(original.messageId
        ? {
            inReplyTo: original.messageId,
            references: [original.references, original.messageId].filter(Boolean).join(' '),
          }
        : {}),
    });
    log.info(`Reply sent: ${messageId}`);
    return { messageId, to, cc, subject, attachmentCount: attachments.length };
  },

  async delete_email(args, { signal }) {
    return withFolder(text(args.folder), signal, async (folder) => {
      if (args.permanent === true) {
        await folder.delete(args.id);
        return { action: 'permanently_deleted' };
      }
      return { action: 'moved_to_trash', movedTo: await folder.moveToTrash(args.id) };
    });
  },
};

/** Call it after registerAllTools(), which registers the tools. */
export function registerEmailOverrides(tools: ToolRegistry): void {
  for (const [name, execute] of Object.entries(EMAIL_EXECUTORS)) {
    tools.updateExecutor(name, async (args, context): Promise<ToolExecutionResult> => {
      try {
        const result = await execute(args, context);
        return { content: { success: true, ...(result as object) }, isError: false };
      } catch (error) {
        return { content: { error: getErrorMessage(error) }, isError: true };
      }
    });
  }
}
