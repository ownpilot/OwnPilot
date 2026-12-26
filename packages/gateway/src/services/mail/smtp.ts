/** Sends mail over the owner's SMTP server. */

import { access } from 'node:fs/promises';
import { basename } from 'node:path';
import type { SendMailOptions } from 'nodemailer';
import { getConfigCenter } from '@ownpilot/core/services';
import { resolveAllowedPath } from '@ownpilot/core/tools';

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  encrypted: boolean;
}

export function getSmtpConfig(): SmtpConfig {
  const field = (name: string) => getConfigCenter().getFieldValue('smtp', name);
  const host = field('host');
  const user = field('user');
  // `password` is the name in a form of an earlier version.
  const pass = field('pass') || field('password');
  if (!host || !user || !pass) {
    throw new Error(
      'SMTP not configured. Go to Settings → Config Center → SMTP and enter host, username and password.'
    );
  }
  const from = String(field('from') || user);
  // With some providers the user name is not an address.
  if (!from.includes('@')) {
    throw new Error(
      `"${from}" is not an email address to send from. Enter one in Settings → Config Center → SMTP.`
    );
  }
  return {
    host: String(host),
    port: Number(field('port') ?? 587) || 587,
    user: String(user),
    pass: String(pass),
    from,
    encrypted: String(field('secure') ?? true) !== 'false',
  };
}

/** These ports start in plain text and are encrypted by STARTTLS. */
const STARTTLS_PORTS = new Set([25, 587, 2525, 2587]);

export function smtpEncryption({ port, encrypted }: Pick<SmtpConfig, 'port' | 'encrypted'>): {
  secure: boolean;
  requireTLS: boolean;
} {
  const secure = port === 465 || (encrypted && !STARTTLS_PORTS.has(port));
  return { secure, requireTLS: encrypted && !secure };
}

export async function sendMail(mail: Omit<SendMailOptions, 'from'>): Promise<{
  messageId: string;
  /** The server took the mail, but not for these addresses. */
  notSentTo?: string[];
}> {
  const config = getSmtpConfig();
  const { default: nodemailer } = await import('nodemailer');
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    ...smtpEncryption(config),
    auth: { user: config.user, pass: config.pass },
  });
  const { messageId, rejected } = await transport.sendMail({ from: config.from, ...mail });
  return { messageId, ...(rejected?.length ? { notSentTo: rejected } : {}) };
}

/** The files to attach. Without the check, any file could be mailed away. */
export async function resolveAttachments(
  paths: string[] | undefined,
  workspaceDir: string | undefined
): Promise<Array<{ filename: string; path: string }>> {
  const files = [];
  for (const requested of paths ?? []) {
    const path = await resolveAllowedPath(requested, workspaceDir);
    if (!path) throw new Error(`Attachment path not allowed: ${requested}`);
    await access(path).catch(() => {
      throw new Error(`Attachment not found: ${requested}`);
    });
    files.push({ filename: basename(path), path });
  }
  return files;
}
