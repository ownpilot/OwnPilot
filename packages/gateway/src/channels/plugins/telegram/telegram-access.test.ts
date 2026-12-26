/** Only the owner reaches the Telegram bot: messages, commands, files, buttons. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  owner: null as string | null,
  bots: [] as { handleUpdate(update: unknown): Promise<void> }[],
  sent: [] as string[],
  emitted: [] as { text: string }[],
  download: vi.fn(async () => []),
  persist: vi.fn(async (input: { attachments: unknown[] }) => input.attachments),
}));

// The real grammY bot, without the network.
vi.mock('grammy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('grammy')>();
  class OfflineBot extends actual.Bot {
    constructor(token: string) {
      super(token, {
        botInfo: { id: 1, is_bot: true, first_name: 'bot', username: 'test_bot' } as never,
      });
      this.api.config.use(async (_previous, method) => {
        h.sent.push(method);
        return { ok: true, result: { message_id: 1 } } as never;
      });
      h.bots.push(this as never);
    }
    override async start() {}
  }
  return { ...actual, Bot: OfflineBot };
});
vi.mock('../../../services/pairing-service.js', () => ({
  getOwnerUserId: async () => h.owner,
  isOwner: async (_platform: string, user: string) => h.owner !== null && h.owner === user,
}));
vi.mock('./file-handler.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  downloadFiles: h.download,
}));
vi.mock('../../../services/channel-asset-store.js', () => ({
  channelAssetStore: { persistIncomingAttachments: h.persist },
}));
vi.mock('@ownpilot/core/events', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEventBus: () => ({
    emit: (event: { type: string; data: { message?: { text: string } } }) => {
      if (event.data.message) h.emitted.push(event.data.message);
    },
  }),
}));

import { TelegramChannelAPI } from './telegram-api.js';

const OWNER = 7;
const STRANGER = 99;
let api: TelegramChannelAPI;
let id = 0;

const receive = async (from: number, body: Record<string, unknown>) => {
  await h.bots.at(-1)!.handleUpdate({
    update_id: ++id,
    message: {
      message_id: id,
      date: 1,
      from: { id: from, is_bot: false, first_name: 'Someone' },
      chat: { id: -5, type: 'group', title: 'Shared' },
      ...body,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
};
const command = (text: string) => ({
  text,
  entities: [{ type: 'bot_command', offset: 0, length: text.length }],
});
const photo = { photo: [{ file_id: 'f', file_unique_id: 'u', width: 1, height: 1 }] };

beforeEach(async () => {
  h.owner = String(OWNER);
  h.sent = [];
  h.emitted = [];
  h.download.mockClear();
  h.persist.mockClear();
  api = new TelegramChannelAPI({ bot_token: 'token' }, 'channel.telegram');
  await api.connect();
  h.sent = [];
});

describe('Telegram access', () => {
  it('ignores everything a stranger sends', async () => {
    await receive(STRANGER, { text: 'hello' });
    await receive(STRANGER, photo);
    for (const name of ['/start', '/status', '/model', '/new'])
      await receive(STRANGER, command(name));

    expect(h.sent).toEqual([]);
    expect(h.emitted).toEqual([]);
    expect(h.download).not.toHaveBeenCalled();
    expect(h.persist).not.toHaveBeenCalled();
  });

  it('serves the owner', async () => {
    await receive(OWNER, { text: 'hello' });
    await receive(OWNER, photo);
    await receive(OWNER, command('/start'));

    expect(h.emitted.map((m) => m.text)).toEqual(['hello', '']);
    expect(h.download).toHaveBeenCalledTimes(1);
    expect(h.sent).toContain('sendMessage');
  });

  it('lets text through before pairing, but does not store files', async () => {
    h.owner = null;
    await receive(STRANGER, { text: '/connect KEY' });
    await receive(STRANGER, photo);

    expect(h.emitted.map((m) => m.text)).toEqual(['/connect KEY', '']);
    expect(h.download).not.toHaveBeenCalled();
    expect(h.persist).not.toHaveBeenCalled();
  });

  it('does not let someone else press an approval button', async () => {
    const press = async (from: number) =>
      h.bots.at(-1)!.handleUpdate({
        update_id: ++id,
        callback_query: {
          id: String(id),
          from: { id: from, is_bot: false, first_name: 'Someone' },
          chat_instance: 'x',
          data: 'approve:any',
          message: { message_id: 1, date: 1, chat: { id: -5, type: 'group', title: 'Shared' } },
        },
      });
    await press(STRANGER);
    expect(h.sent).toEqual([]);
    await press(OWNER);
    expect(h.sent).toEqual(['answerCallbackQuery']);
  });
});
