import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  makeSocket: vi.fn(),
  loadAuth: vi.fn(),
  download: vi.fn(),
  clearSession: vi.fn(),
  createBatch: vi.fn(),
  emit: vi.fn(),
}));

vi.mock('@whiskeysockets/baileys', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: h.makeSocket,
  useMultiFileAuthState: h.loadAuth,
  makeCacheableSignalKeyStore: vi.fn(),
  fetchLatestBaileysVersion: async () => ({ version: [2, 0, 0] }),
  downloadMediaMessage: h.download,
}));
vi.mock('./session-store.js', () => ({ getSessionDir: () => 'x', clearSession: h.clearSession }));
vi.mock('../../../ws/server.js', () => ({ wsGateway: { broadcast: vi.fn() } }));
vi.mock('../../../services/channel-asset-store.js', () => ({
  channelAssetStore: {
    persistIncomingAttachments: async (input: { attachments: unknown[] }) => input.attachments,
  },
}));
vi.mock('../../../db/repositories/channels/messages.js', () => ({
  ChannelMessagesRepository: class {
    createBatch = h.createBatch;
  },
}));
vi.mock('@ownpilot/core/events', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getEventBus: () => ({ emit: h.emit }),
}));

import { WhatsAppChannelAPI } from './whatsapp-api.js';

const PHONE = '37253049737';
const OWN_CHAT = `${PHONE}@s.whatsapp.net`;
const OTHER_CHAT = '905551234567@s.whatsapp.net';

const linkedAuth = () => ({ state: { creds: { me: { id: OWN_CHAT } } }, saveCreds: vi.fn() });

function fakeSocket() {
  let sent = 0;
  return {
    ev: new EventEmitter(),
    user: { id: `${PHONE}:3@s.whatsapp.net`, lid: '2430609:3@lid', name: 'Me' },
    sendMessage: vi.fn(async (_jid: string, _content: { text: string }, _options?: object) => ({
      key: { id: `sent-${++sent}` },
    })),
    sendPresenceUpdate: vi.fn(async () => {}),
    presenceSubscribe: vi.fn(async () => {}),
    groupFetchAllParticipating: vi.fn(async () => ({
      g: { id: '1@g.us', subject: 'Team', participants: [{ id: `${PHONE}:1@s.whatsapp.net` }] },
    })),
    logout: vi.fn(async () => {}),
    end: vi.fn(),
  };
}

describe('WhatsAppChannelAPI', () => {
  let api: WhatsAppChannelAPI;
  let sockets: Array<ReturnType<typeof fakeSocket>>;
  const socket = () => sockets.at(-1)!;

  const open = async () => {
    await api.connect();
    socket().ev.emit('connection.update', { connection: 'open' });
  };
  const close = (statusCode?: number) =>
    socket().ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: statusCode && { output: { statusCode } } },
    });
  const received = () =>
    h.emit.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === 'channel.message.received')
      .map((event) => event.data.message);
  const deliver = async (message: object, key: object = {}, type = 'notify') => {
    socket().ev.emit('messages.upsert', {
      type,
      messages: [
        { key: { remoteJid: OWN_CHAT, id: 'm1', ...key }, message, messageTimestamp: 1700000000 },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    sockets = [];
    h.makeSocket.mockImplementation(() => {
      sockets.push(fakeSocket());
      return socket();
    });
    h.loadAuth.mockResolvedValue(linkedAuth());
    api = new WhatsAppChannelAPI({}, 'channel.whatsapp');
  });
  afterEach(async () => {
    await api.disconnect();
    vi.useRealTimers();
  });

  describe('receiving', () => {
    beforeEach(open);

    it('passes on a message of the owner to themselves', async () => {
      await deliver({ conversation: 'hello' });
      expect(received()).toMatchObject([
        {
          id: 'channel.whatsapp:m1',
          platformChatId: PHONE,
          sender: { platformUserId: PHONE },
          text: 'hello',
          timestamp: new Date(1700000000_000),
        },
      ]);
    });

    it('knows the own chat by its internal ID', async () => {
      await deliver({ conversation: 'hello' }, { remoteJid: '2430609@lid', fromMe: true });
      expect(received()).toHaveLength(1);
    });

    it.each([
      ['another person', { remoteJid: OTHER_CHAT }],
      ['another person by internal ID', { remoteJid: '999@lid', remoteJidAlt: OTHER_CHAT }],
      [
        'what the owner writes to another person',
        { remoteJid: '999@lid', remoteJidAlt: OWN_CHAT, fromMe: true },
      ],
      ['a group', { remoteJid: `${PHONE}@g.us`, participant: OWN_CHAT }],
    ])('ignores %s', async (_case, key) => {
      await deliver({ conversation: 'hello' }, key);
      expect(received()).toEqual([]);
    });

    it.each([
      ['a disappearing message', { ephemeralMessage: { message: { conversation: 'hi' } } }, 'hi'],
      [
        'a document with a caption',
        {
          documentWithCaptionMessage: {
            message: { documentMessage: { caption: 'read this', fileName: 'a.pdf' } },
          },
        },
        'read this',
      ],
    ])('reads %s', async (_case, message, text) => {
      h.download.mockResolvedValue(Readable.from([Buffer.from('x')]));
      await deliver(message);
      await vi.waitFor(() => expect(received()).toHaveLength(1));
      expect(received()[0].text).toBe(text);
    });

    it('answers neither a repeated message nor its own', async () => {
      await deliver({ conversation: 'hello' });
      await deliver({ conversation: 'hello' });
      const id = await api.sendMessage({ platformChatId: PHONE, text: 'answer' });
      await deliver({ conversation: 'answer' }, { id });
      expect(received()).toHaveLength(1);
    });

    it('does not load a file that is too large', async () => {
      await deliver({ documentMessage: { fileName: 'big.zip', fileLength: 1e9 } });
      expect(h.download).not.toHaveBeenCalled();
      expect(received()[0].attachments).toEqual([
        { type: 'file', mimeType: 'application/octet-stream', filename: 'big.zip' },
      ]);
    });

    it('stops loading a file that is larger than it says', async () => {
      const file = Readable.from(Array.from({ length: 30 }, () => Buffer.alloc(1024 * 1024)));
      h.download.mockResolvedValue(file);
      await deliver({ documentMessage: { fileName: 'big.zip', fileLength: 10 } });
      await vi.waitFor(() => expect(received()).toHaveLength(1));
      expect(received()[0].attachments[0]).not.toHaveProperty('data');
      expect(file.destroyed).toBe(true);
    });

    it('ignores what the owner writes to a friend while its own internal ID is unknown', async () => {
      socket().user.lid = undefined as never;
      await deliver(
        { conversation: 'hello' },
        { remoteJid: '999@lid', remoteJidAlt: OWN_CHAT, fromMe: true }
      );
      expect(received()).toEqual([]);
    });

    it('stores past messages of the own chat only, and does not answer them', async () => {
      const past = (id: string, remoteJid: string) => ({
        key: { id, remoteJid, fromMe: true },
        message: { conversation: id },
        messageTimestamp: 1700000000,
      });
      const messages = [past('mine', OWN_CHAT), past('other', OTHER_CHAT)];
      socket().ev.emit('messaging-history.set', { messages, syncType: 0 });
      await vi.waitFor(() => expect(h.createBatch).toHaveBeenCalled());
      expect(h.createBatch.mock.calls[0]![0]).toMatchObject([{ content: 'mine' }]);

      await deliver({ conversation: 'mine' }, { id: 'mine' });
      expect(received()).toEqual([]);
    });
  });

  describe('sending', () => {
    beforeEach(open);

    it('sends one message after the other, three seconds apart', async () => {
      const all = Promise.all(
        ['a', 'b'].map((text) => api.sendMessage({ platformChatId: PHONE, text }))
      );
      await vi.advanceTimersByTimeAsync(2_900);
      expect(socket().sendMessage).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(200);
      await all;
      expect(socket().sendMessage.mock.calls.map(([, content]) => content.text)).toEqual([
        'a',
        'b',
      ]);
    });

    it('sends at most twenty messages a minute', async () => {
      const all = Array.from({ length: 21 }, (_, i) =>
        api.sendMessage({ platformChatId: PHONE, text: `${i}` })
      );
      await vi.advanceTimersByTimeAsync(59_000);
      expect(socket().sendMessage.mock.calls.length).toBeLessThanOrEqual(20);
      await vi.advanceTimersByTimeAsync(10_000);
      await Promise.all(all);
    });

    it('goes on after a message that could not be sent', async () => {
      socket().sendMessage.mockRejectedValueOnce(new Error('timed out'));
      const failed = api.sendMessage({ platformChatId: PHONE, text: 'a' });
      const next = api.sendMessage({ platformChatId: PHONE, text: 'b' });
      await expect(failed).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(next).resolves.toBe('sent-1');
    });

    it('leaves three seconds between the parts of a long text to somebody else', async () => {
      const at: number[] = [];
      socket().sendMessage.mockImplementation(async () => {
        at.push(Date.now());
        return { key: { id: `part-${at.length}` } };
      });
      const text = `${'word '.repeat(800)}\n\n${'word '.repeat(300)}`;
      const sending = api.sendMessage({ platformChatId: OTHER_CHAT, text });
      await vi.advanceTimersByTimeAsync(30_000);
      await sending;
      expect(at).toHaveLength(2);
      // Three seconds, and then the typing, which takes at least 0.7.
      expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(3_700);
    });

    it('types before it writes to somebody else', async () => {
      const sending = api.sendMessage({ platformChatId: OTHER_CHAT, text: 'hi' });
      await vi.advanceTimersByTimeAsync(7_000);
      await sending;
      expect(socket().sendPresenceUpdate).toHaveBeenCalledWith('composing', OTHER_CHAT);
    });
  });

  describe('connection', () => {
    it('stays disconnected when the owner disconnects while it connects', async () => {
      let loaded!: (auth: object) => void;
      h.loadAuth.mockReturnValueOnce(new Promise((resolve) => (loaded = resolve)));
      const connecting = api.connect();
      await vi.advanceTimersByTimeAsync(0);
      await api.disconnect();
      loaded(linkedAuth());
      await connecting;
      expect(sockets).toHaveLength(0);
      expect(api.getStatus()).toBe('disconnected');
    });

    it('opens one socket for two connects at once', async () => {
      await Promise.all([api.connect(), api.connect()]);
      expect(sockets).toHaveLength(1);
    });

    it('connects again after a lost connection, also after a long outage', async () => {
      await open();
      for (let i = 0; i < 15; i++) {
        close(428);
        expect(api.getStatus()).toBe('reconnecting');
        await vi.advanceTimersByTimeAsync(12 * 60_000 + 1);
        expect(sockets).toHaveLength(i + 2);
      }
    });

    it('stops asking for QR codes that nobody scans', async () => {
      h.loadAuth.mockResolvedValue({ state: { creds: {} }, saveCreds: vi.fn() });
      await api.connect();
      for (let i = 0; i < 11; i++) {
        socket().ev.emit('connection.update', { qr: `qr-${i}` });
        expect(api.getQrCode()).toBe(`qr-${i}`);
        close(408);
        expect(api.getQrCode()).toBeNull();
        await vi.advanceTimersByTimeAsync(121_000);
      }
      expect(api.getStatus()).toBe('disconnected');
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(sockets).toHaveLength(11);
    });

    it('gives up when another client keeps taking the connection', async () => {
      await open();
      for (let i = 0; i < 2; i++) {
        close(440);
        await vi.advanceTimersByTimeAsync(31_000);
        socket().ev.emit('connection.update', { connection: 'open' });
      }
      close(440);
      expect(api.getStatus()).toBe('error');
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(sockets).toHaveLength(3);
    });

    it.each([401, 403])('ends the session on code %i and does not connect again', async (code) => {
      await open();
      close(code);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(api.getStatus()).toBe('disconnected');
      expect(h.clearSession).toHaveBeenCalledOnce();
      expect(sockets).toHaveLength(1);
    });

    it('deletes the session at logout before it connects again', async () => {
      await open();
      const first = socket();
      const logout = api.logout();
      const connect = api.connect();
      await Promise.all([logout, connect]);
      expect(first.logout).toHaveBeenCalledOnce();
      expect(h.clearSession.mock.invocationCallOrder[0]).toBeLessThan(
        h.makeSocket.mock.invocationCallOrder[1]!
      );
    });
  });

  it('lists groups with one request, with and without participants', async () => {
    await open();
    const [plain, full] = [await api.listGroups(), await api.listGroups(true)];
    expect(plain[0]).not.toHaveProperty('participants');
    expect(full[0]).toMatchObject({ participants: [{ phone: PHONE, isAdmin: false }] });
    expect(socket().groupFetchAllParticipating).toHaveBeenCalledOnce();
  });
});
