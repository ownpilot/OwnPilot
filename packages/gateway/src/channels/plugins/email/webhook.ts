/**
 * Email Inbound Webhook Handler
 *
 * HTTP webhook for receiving inbound emails from services like
 * SendGrid Inbound Parse, Mailgun Routes, or a custom forwarder.
 *
 * Supports common formats:
 * - SendGrid Inbound Parse (multipart/form-data with 'from', 'to', 'subject', 'text', 'html')
 * - Mailgun (similar format)
 * - Generic JSON POST with { from, to, subject, text }
 */

import { randomUUID } from 'node:crypto';
import type { ChannelIncomingMessage } from '@ownpilot/core/channels';
import { getChannelService, hasChannelService } from '@ownpilot/core/channels';
import { getLog } from '../../../services/log.js';

const log = getLog('Email-Webhook');

/**
 * Extract email address from "Display Name <email@example.com>" format.
 * Returns { email, displayName }; email is '' when the header is ambiguous.
 */
function parseEmailAddress(raw: string): { email: string; displayName: string } {
  // Blank out quoted strings and comments (same length, so indices still map
  // onto `raw`): an angle-addr typed inside a display name or comment —
  // `"<owner@x.com>" <a@evil.test>` — must never be taken for the address.
  const masked = raw
    .replace(/"(?:[^"\\]|\\.)*"/g, (m) => ' '.repeat(m.length))
    .replace(/\((?:[^()\\]|\\.)*\)/g, (m) => ' '.repeat(m.length));
  // Leftover quote/paren = unbalanced or nested → ambiguous, fail closed.
  if (/["()]/.test(masked)) return { email: '', displayName: '' };
  const lt = masked.indexOf('<');
  if (lt !== -1) {
    const gt = masked.indexOf('>', lt);
    // Unterminated, or more than one angle-addr (mailbox list) → ambiguous.
    if (gt === -1 || masked.indexOf('<', lt + 1) !== -1) return { email: '', displayName: '' };
    const email = raw.slice(lt + 1, gt).trim();
    return { email, displayName: raw.slice(0, lt).trim() || email };
  }
  return { email: masked.trim(), displayName: raw.trim() };
}

/**
 * Sender-authentication verdicts the inbound provider reported for one mail.
 * - SendGrid Inbound Parse: `dkim` ("{@domain : pass, @other : fail}"),
 *   `SPF` ("pass"), `envelope` (JSON with the SMTP `from`).
 * - Custom JSON forwarder (it holds the webhook secret, so its verdicts are as
 *   trusted as a provider's): same fields, or `dmarc: "pass"`.
 */
export interface InboundEmailAuth {
  dkim?: string;
  spf?: string;
  envelopeFrom?: string;
  dmarc?: string;
}

/** Pull the provider's verdict fields out of a parsed webhook body. */
export function extractInboundEmailAuth(fields: Record<string, unknown>): InboundEmailAuth {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  let envelope: unknown = fields.envelope;
  if (typeof envelope === 'string') {
    try {
      envelope = JSON.parse(envelope);
    } catch {
      envelope = undefined;
    }
  }
  const envelopeFrom =
    typeof envelope === 'object' && envelope !== null
      ? str((envelope as Record<string, unknown>).from)
      : undefined;
  return {
    dkim: str(fields.dkim),
    spf: str(fields.SPF) ?? str(fields.spf) ?? str(fields['X-Mailgun-Spf']),
    envelopeFrom: envelopeFrom ?? str(fields.envelopeFrom) ?? str(fields.sender),
    dmarc: str(fields.dmarc),
  };
}

function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  return at > 0
    ? address
        .slice(at + 1)
        .trim()
        .toLowerCase()
        .replace(/\.$/, '')
    : '';
}

/** Relaxed (DMARC-style) alignment: same domain, or one is a subdomain of the other. */
function isAligned(authDomain: string, fromDomain: string): boolean {
  if (!authDomain || !fromDomain || !authDomain.includes('.') || !fromDomain.includes('.')) {
    return false;
  }
  return (
    authDomain === fromDomain ||
    fromDomain.endsWith(`.${authDomain}`) ||
    authDomain.endsWith(`.${fromDomain}`)
  );
}

/**
 * True when the provider vouches for the From address: DMARC pass, a DKIM pass
 * for a domain aligned with the From domain, or an SPF pass for an aligned
 * envelope sender. Absent or failing verdicts → false.
 */
export function isSenderAuthenticated(fromEmail: string, auth?: InboundEmailAuth): boolean {
  if (!auth) return false;
  const fromDomain = domainOf(fromEmail);
  if (!fromDomain) return false;
  if (auth.dmarc?.toLowerCase() === 'pass') return true;
  for (const m of (auth.dkim ?? '').matchAll(/@([^\s:{},]+)\s*:\s*([a-z]+)/gi)) {
    if (m[2]!.toLowerCase() === 'pass' && isAligned(m[1]!.toLowerCase(), fromDomain)) return true;
  }
  return (
    auth.spf?.toLowerCase() === 'pass' && isAligned(domainOf(auth.envelopeFrom ?? ''), fromDomain)
  );
}

/**
 * Process a parsed inbound email payload and forward it to the channel service.
 * Used by the webhook route handler.
 */
export async function processInboundEmail(payload: {
  from: string;
  to: string;
  subject: string;
  text: string;
  messageId?: string;
  inReplyTo?: string;
  auth?: InboundEmailAuth;
}): Promise<void> {
  const { email: senderEmail, displayName: senderName } = parseEmailAddress(payload.from);

  if (!payload.text.trim()) {
    log.debug('Empty email ignored', { from: payload.from });
    return;
  }

  if (!senderEmail) {
    log.warn('Inbound email ignored: ambiguous From header', { from: payload.from });
    return;
  }

  // The sender address IS the channel identity (owner gate compares it), and
  // From is sender-controlled. Fail closed unless the provider authenticated
  // it. EMAIL_WEBHOOK_TRUST_UNAUTHENTICATED_SENDER=true restores the legacy
  // behaviour for forwarders that verify senders themselves.
  if (
    process.env.EMAIL_WEBHOOK_TRUST_UNAUTHENTICATED_SENDER !== 'true' &&
    !isSenderAuthenticated(senderEmail, payload.auth)
  ) {
    log.warn('Inbound email dropped: sender not authenticated (no aligned DKIM/SPF/DMARC pass)', {
      from: senderEmail,
    });
    return;
  }

  const incomingMessage: ChannelIncomingMessage = {
    id: `channel.email:${payload.messageId || randomUUID()}`,
    channelPluginId: 'channel.email',
    platform: 'email',
    platformChatId: senderEmail, // email address is the chat ID
    sender: {
      platformUserId: senderEmail,
      platform: 'email',
      displayName: senderName,
    },
    text: payload.text.trim(),
    replyToId: payload.inReplyTo || undefined,
    timestamp: new Date(),
    metadata: {
      subject: payload.subject,
      to: payload.to,
      messageId: payload.messageId,
      inReplyTo: payload.inReplyTo || undefined,
    },
  };

  if (hasChannelService()) {
    await getChannelService().processIncomingMessage(incomingMessage);
  } else {
    log.error('ChannelService not available');
  }
}
