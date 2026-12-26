/**
 * Mail tools: what the model sees. The gateway replaces the executors, because
 * it has the mail account.
 */

import type { ToolDefinition, ToolExecutor } from '../types.js';

type Properties = ToolDefinition['parameters']['properties'];

const SMTP = [{ name: 'smtp' }];
const IMAP = [{ name: 'imap' }];

const id = {
  type: 'string',
  description: 'The id from list_emails or search_emails. It is only valid in the same folder.',
} as const;

const folder = {
  type: 'string',
  description:
    'Mail folder (default: INBOX). "sent", "drafts", "archive", "spam" and "trash" find that folder in any language.',
} as const;

const BODY: Properties = {
  body: { type: 'string', description: 'Body of the mail' },
  html: { type: 'boolean', description: 'Whether body contains HTML (default: false)' },
  attachments: {
    type: 'array',
    description: 'File paths to attach',
    items: { type: 'string' },
  },
};

const addresses = (description: string) =>
  ({ type: 'array', description, items: { type: 'string' } }) as const;

const DEFINITIONS: ToolDefinition[] = [
  {
    name: 'send_email',
    brief: 'Send email via SMTP with HTML and attachments',
    description:
      'Send an email. Supports HTML, attachments, CC and BCC. To answer a mail, use reply_email.',
    parameters: {
      type: 'object',
      properties: {
        to: addresses('Recipient email addresses'),
        subject: { type: 'string', description: 'Email subject line' },
        ...BODY,
        cc: addresses('CC recipients'),
        bcc: addresses('BCC recipients'),
        replyTo: { type: 'string', description: 'Reply-To address' },
        priority: {
          type: 'string',
          description: 'Email priority',
          enum: ['high', 'normal', 'low'],
        },
      },
      required: ['to', 'subject', 'body'],
    },
    configRequirements: SMTP,
  },
  {
    name: 'list_emails',
    brief: 'List emails of a folder, with filters',
    description:
      'List the newest emails of a folder. All parameters are optional filters. Returns the id of each mail for read_email, reply_email and delete_email.',
    parameters: {
      type: 'object',
      properties: {
        folder,
        limit: { type: 'number', description: 'Maximum number of emails (default: 20, max: 50)' },
        unreadOnly: { type: 'boolean', description: 'Only unread emails (default: false)' },
        from: {
          type: 'string',
          description: 'Filter by sender email or name (partial match)',
        },
        subject: { type: 'string', description: 'Filter by subject (partial match)' },
        since: { type: 'string', description: 'Only emails from this date on (YYYY-MM-DD)' },
        before: { type: 'string', description: 'Only emails before this date (YYYY-MM-DD)' },
      },
      required: [],
    },
    configRequirements: IMAP,
  },
  {
    name: 'read_email',
    brief: 'Read an email and save its attachments',
    description: 'Read an email: its text, its addresses and the names of its attachments.',
    parameters: {
      type: 'object',
      properties: {
        id,
        folder,
        downloadAttachments: {
          type: 'boolean',
          description:
            'Save the attachments in the workspace and return their paths (default: false)',
        },
        markAsRead: { type: 'boolean', description: 'Mark the email as read (default: true)' },
      },
      required: ['id'],
    },
    configRequirements: IMAP,
  },
  {
    name: 'delete_email',
    brief: 'Delete or trash an email',
    description: 'Move an email to the trash, or delete it for good',
    parameters: {
      type: 'object',
      properties: {
        id,
        folder,
        permanent: {
          type: 'boolean',
          description: 'Delete for good instead of moving to the trash (default: false)',
        },
      },
      required: ['id'],
    },
    configRequirements: IMAP,
  },
  {
    name: 'search_emails',
    brief: 'Search the text of the emails of a folder',
    description:
      'Search the emails of a folder for words in the headers and the text. Returns the newest matches.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to search for' },
        folder,
        hasAttachment: { type: 'boolean', description: 'Only emails with attachments' },
        isStarred: { type: 'boolean', description: 'Only starred/flagged emails' },
        limit: { type: 'number', description: 'Maximum results (default: 50, max: 100)' },
      },
      required: ['query'],
    },
    configRequirements: IMAP,
  },
  {
    name: 'reply_email',
    brief: 'Reply to an existing email',
    description: 'Reply to an existing email, in the same conversation',
    parameters: {
      type: 'object',
      properties: {
        id,
        folder,
        ...BODY,
        replyAll: { type: 'boolean', description: 'Reply to all recipients (default: false)' },
      },
      required: ['id', 'body'],
    },
    configRequirements: [...SMTP, ...IMAP],
  },
];

const needsGateway: ToolExecutor = async () => ({
  content: 'Mail is only available in the OwnPilot gateway.',
  isError: true,
});

export const EMAIL_TOOLS: Array<{ definition: ToolDefinition; executor: ToolExecutor }> =
  DEFINITIONS.map((definition) => ({ definition, executor: needsGateway }));

export const EMAIL_TOOL_NAMES = DEFINITIONS.map((definition) => definition.name);
