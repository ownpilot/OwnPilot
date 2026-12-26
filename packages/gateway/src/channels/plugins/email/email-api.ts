/**
 * Email Channel API (nodemailer SMTP)
 *
 * Implements ChannelPluginAPI using nodemailer for outbound SMTP.
 * Inbound emails are received via the webhook endpoint (webhook.ts).
 */

import type {
  ChannelPluginAPI,
  ChannelConnectionStatus,
  ChannelOutgoingMessage,
  ChannelPlatform,
} from '@ownpilot/core/channels';
import { getLog } from '../../../services/log.js';
import { escapeHtml } from '../../utils/markdown-telegram.js';
import { toPlatformMessageId } from '../../utils/message-utils.js';

const log = getLog('Email');

// Minimal interface for nodemailer's transporter — avoids hard dependency on @types/nodemailer
interface SmtpTransporter {
  sendMail(options: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
    inReplyTo?: string;
    references?: string;
  }): Promise<{ messageId: string }>;
  verify(): Promise<boolean>;
  close(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function toSmtpTransporter(rawTransporter: unknown): SmtpTransporter {
  if (!isRecord(rawTransporter)) {
    throw new Error('nodemailer createTransport returned an invalid transporter');
  }

  const sendMail = Reflect.get(rawTransporter, 'sendMail');
  const verify = Reflect.get(rawTransporter, 'verify');
  const close = Reflect.get(rawTransporter, 'close');

  if (
    typeof sendMail !== 'function' ||
    typeof verify !== 'function' ||
    typeof close !== 'function'
  ) {
    throw new Error('nodemailer transporter is missing required methods');
  }

  return {
    async sendMail(options) {
      const result = await Reflect.apply(sendMail, rawTransporter, [options]);
      return {
        messageId: isRecord(result) && typeof result.messageId === 'string' ? result.messageId : '',
      };
    },
    async verify() {
      return (await Reflect.apply(verify, rawTransporter, [])) === true;
    },
    close() {
      Reflect.apply(close, rawTransporter, []);
    },
  };
}

export class EmailChannelAPI implements ChannelPluginAPI {
  private status: ChannelConnectionStatus = 'disconnected';
  private transporter: SmtpTransporter | null = null;
  private fromAddress = '';
  private readonly pluginId: string;

  constructor(
    private readonly config: Record<string, unknown>,
    pluginId: string
  ) {
    this.pluginId = pluginId;
  }

  async connect(): Promise<void> {
    const smtpHost = String(this.config.smtp_host ?? '');
    const smtpPort = Number(this.config.smtp_port ?? 587);
    const smtpUser = String(this.config.smtp_user ?? '');
    const smtpPass = String(this.config.smtp_pass ?? '');
    this.fromAddress = String(this.config.from_address ?? '');

    if (!smtpHost || !smtpUser || !smtpPass || !this.fromAddress) {
      this.status = 'error';
      log.warn('Email channel missing SMTP credentials — configure in Config Center');
      return;
    }

    try {
      // Dynamic import of nodemailer (may not be installed)
      const nodemailer = await import('nodemailer');
      const transporter = toSmtpTransporter(
        nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          auth: { user: smtpUser, pass: smtpPass },
        })
      );

      // Verify connection
      await transporter.verify();
      this.transporter = transporter;
      this.status = 'connected';
      log.info('Email channel connected via SMTP', { host: smtpHost, from: this.fromAddress });
    } catch (error) {
      this.status = 'error';
      log.error('Failed to connect email channel', { error: String(error) });
      // If nodemailer not installed, provide helpful message
      if (
        String(error).includes('Cannot find module') ||
        String(error).includes('MODULE_NOT_FOUND')
      ) {
        log.error('nodemailer not installed. Run: pnpm add nodemailer');
      }
    }
  }

  async disconnect(): Promise<void> {
    if (this.transporter) {
      this.transporter.close();
      this.transporter = null;
    }
    this.status = 'disconnected';
    log.info('Email channel disconnected');
  }

  async sendMessage(message: ChannelOutgoingMessage): Promise<string> {
    if (this.status !== 'connected' || !this.transporter) {
      throw new Error('Email channel not connected');
    }

    const toAddress = message.platformChatId; // email address is the chat ID
    const subject = (message.options?.subject as string) ?? 'Re: OwnPilot';
    const text = message.text;
    const messageId = message.replyToId && toPlatformMessageId(message.replyToId);
    // Not the id that we made up for an email without one
    const replyTo = messageId?.includes('@') ? messageId : undefined;

    try {
      const result = await this.transporter.sendMail({
        from: this.fromAddress,
        to: toAddress,
        subject,
        text,
        html: `<div style="font-family: sans-serif; line-height: 1.5;">${escapeHtml(text).replace(/\n/g, '<br>')}</div>`,
        inReplyTo: replyTo,
        references: replyTo,
      });

      log.info('Email sent', { to: toAddress, messageId: result.messageId });
      return result.messageId;
    } catch (error) {
      log.error('Failed to send email', { error: String(error), to: toAddress });
      throw error;
    }
  }

  getStatus(): ChannelConnectionStatus {
    return this.status;
  }

  getPlatform(): ChannelPlatform {
    return 'email';
  }

  async sendTyping(_platformChatId: string): Promise<void> {
    // Email doesn't support typing indicators — no-op
  }

  /** Get from address for webhook processing */
  getFromAddress(): string {
    return this.fromAddress;
  }

  /** Get plugin ID */
  getPluginId(): string {
    return this.pluginId;
  }
}
