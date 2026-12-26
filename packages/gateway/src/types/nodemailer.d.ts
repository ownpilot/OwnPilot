declare module 'nodemailer' {
  interface TransportOptions {
    host: string;
    port: number;
    secure: boolean;
    requireTLS?: boolean;
    auth: { user: string; pass: string };
  }

  interface SendMailOptions {
    from: string;
    to: string | string[];
    subject: string;
    text?: string;
    html?: string;
    cc?: string | string[];
    bcc?: string | string[];
    replyTo?: string;
    inReplyTo?: string;
    references?: string;
    priority?: 'high' | 'normal' | 'low';
    attachments?: Array<{ filename: string; path: string }>;
  }

  interface SentMessageInfo {
    messageId: string;
    accepted: string[];
    rejected: string[];
  }

  interface Transporter {
    sendMail(options: SendMailOptions): Promise<SentMessageInfo>;
  }

  function createTransport(options: TransportOptions): Transporter;

  const nodemailer: { createTransport: typeof createTransport };
  export default nodemailer;
  export { createTransport, SendMailOptions, SentMessageInfo, Transporter, TransportOptions };
}
