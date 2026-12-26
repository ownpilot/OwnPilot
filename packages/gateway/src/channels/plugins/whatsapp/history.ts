/** Past messages, which WhatsApp sends after a new login. */

import type { WAMessage } from '@whiskeysockets/baileys';
import type { ChannelMessagesRepository } from '../../../db/repositories/channels/messages.js';
import { ownChatJid, type OwnAccount } from './jid.js';
import { messageTime, readContent } from './message-content.js';

type HistoryRow = Parameters<ChannelMessagesRepository['createBatch']>[0][number];

/** The rows to store: only the owner's chat with themselves. */
export function toHistoryRows(
  messages: WAMessage[],
  pluginId: string,
  own: OwnAccount,
  syncType: string
): Array<HistoryRow & { externalId: string }> {
  return messages.flatMap((msg) => {
    const jid = ownChatJid(msg.key, own);
    const externalId = msg.key.id;
    const content = readContent(msg);
    const createdAt = messageTime(msg);
    if (!jid || !externalId || !content || !createdAt) return [];
    return [
      {
        id: `${pluginId}:${externalId}`,
        channelId: pluginId,
        externalId,
        direction: msg.key.fromMe ? ('outbound' as const) : ('inbound' as const),
        senderId: own.phone,
        senderName: msg.pushName || own.phone,
        content: content.text || '[Attachment]',
        contentType: content.media ? 'attachment' : 'text',
        metadata: {
          platformMessageId: externalId,
          jid,
          isGroup: false,
          pushName: msg.pushName || undefined,
          historySync: true,
          syncType,
        },
        createdAt,
      },
    ];
  });
}
