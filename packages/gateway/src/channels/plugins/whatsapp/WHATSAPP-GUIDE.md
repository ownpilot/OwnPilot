# WhatsApp channel

The channel uses [Baileys](https://github.com/WhiskeySockets/Baileys), which speaks the protocol of
WhatsApp Web. The owner links their own account with a QR code; no Meta business account is needed.

## Who can talk to the assistant

Only the owner, in the chat with their own number. Messages of other people and of groups are
dropped as they arrive (`ownChatJid()` in `jid.ts`), and there is no way to let others in. The
assistant can send to other people and to groups.

## Files

| File                 | What it does                                                        |
| -------------------- | ------------------------------------------------------------------- |
| `whatsapp-api.ts`    | Connection, receiving and sending                                   |
| `jid.ts`             | WhatsApp addresses, and which chat is the owner's own               |
| `message-content.ts` | Text, attachment and time of a message                              |
| `history.ts`         | Past messages, which WhatsApp sends after a new login               |
| `send-pacer.ts`      | Order and pace of sent messages                                     |
| `groups.ts`          | The groups of the account, for `GET /channels/:id/groups`           |
| `session-store.ts`   | The session files, in `<data folder>/whatsapp-sessions/<plugin id>` |
| `index.ts`           | The plugin: its settings and its tool                               |

After a message has been received, the path is the same for all channels: `channels/inbound.ts`.

## Addresses

| Address            | Meaning                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `…@s.whatsapp.net` | A person, by phone number; `1555:3@…` is one of their devices                                                                                           |
| `…@lid`            | A person by an internal ID. `remoteJidAlt` is the number of the **sender**, not of the chat: never decide by it which chat a message of the owner is in |
| `…@g.us`           | A group                                                                                                                                                 |

## Connection

- **Lost connection:** connect again after 3 s, doubling up to 2 minutes, with some randomness.
  After 10 attempts, once every 10 minutes: the computer is probably offline. While nobody has scanned
  the QR code, it stops there.
- **440, another client took the connection:** starts at 10 s, and the third in a row stops it. A
  connection that lasts 2 minutes ends the count.
- **401, 402, 403, 406:** the session is over. It is deleted, and nothing connects until the owner
  asks for a new QR code.
- **Disconnect** keeps the session; **log out** unlinks the device and deletes it.

## Avoiding a ban

WhatsApp bans accounts that behave like a bot. Keep these:

- At most 20 messages a minute and one every 3 seconds per chat, one after the other.
- Before writing to somebody else: come online, type for 1 to 5 seconds, then go offline again.
- Not online after connecting (`markOnlineOnConnect: false`).
- Never try again after a permanent error, nor fight another client for the connection.
- `getMessage` returns `undefined` for an unknown message, never an empty one.
- Baileys logs nothing in production: its log has addresses and texts.
