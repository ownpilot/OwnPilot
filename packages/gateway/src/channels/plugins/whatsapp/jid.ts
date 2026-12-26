/**
 * WhatsApp addresses (JIDs):
 *   905551234567@s.whatsapp.net      a person, by phone number
 *   905551234567:3@s.whatsapp.net    one device of that person
 *   179203903344808@lid              the same person by an internal ID
 *   120363375272168801@g.us          a group
 */

export const isPersonJid = (jid: string): boolean => jid.endsWith('@s.whatsapp.net');
export const isGroupJid = (jid: string): boolean => jid.endsWith('@g.us');

/** The part before the @, without the device. */
export function jidUser(jid: string): string {
  return jid.split('@')[0]!.split(':')[0]!;
}

/** Without the device: "1555:3@s.whatsapp.net" becomes "1555@s.whatsapp.net". */
export function withoutDevice(jid: string): string {
  const [, domain] = jid.split('@');
  return domain ? `${jidUser(jid)}@${domain}` : jid;
}

/** The address for a phone number; an address stays as it is. */
export function toJid(chatId: string): string {
  return chatId.includes('@') ? chatId : `${chatId.replace(/\D/g, '')}@s.whatsapp.net`;
}

export interface OwnAccount {
  phone: string;
  /** The internal ID of the account, once connected. */
  lid?: string;
}

/**
 * The chat of a message when it is the owner's chat with themselves, else null.
 * This is the only chat the assistant reads.
 */
export function ownChatJid(
  key: { remoteJid?: string | null; remoteJidAlt?: string | null; fromMe?: boolean | null },
  own: OwnAccount
): string | null {
  const { remoteJid, remoteJidAlt, fromMe } = key;
  if (!remoteJid || !own.phone) return null;
  const isOwnPhone = (jid: string) => isPersonJid(jid) && jidUser(jid) === own.phone;
  let isOwn: boolean;
  if (!remoteJid.endsWith('@lid')) isOwn = isOwnPhone(remoteJid);
  else if (own.lid) isOwn = jidUser(own.lid) === jidUser(remoteJid);
  // The other address is that of the sender, not of the chat: for a message the
  // owner wrote to a friend it is the owner's.
  else isOwn = !fromMe && typeof remoteJidAlt === 'string' && isOwnPhone(remoteJidAlt);
  return isOwn ? toJid(own.phone) : null;
}
