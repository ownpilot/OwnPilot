/** Connecting, losing the connection, and the commands: the real grammY bot, without the network. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeBot {
  options: { onStart(): void };
  crash(error: unknown): void;
  stopped: boolean;
  handleUpdate(update: unknown): Promise<void>;
}
const h = vi.hoisted(() => ({
  bots: [] as unknown[],
  calls: [] as { method: string; payload: Record<string, unknown> }[],
  events: [] as string[],
  webhookFails: false,
  users: { findByPlatform: vi.fn() },
  sessions: { findActive: vi.fn(), deactivate: vi.fn(), updateContext: vi.fn() },
}));

vi.mock('grammy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('grammy')>();
  class OfflineBot extends actual.Bot {
    options: unknown;
    stopped = false;
    crash: (error: unknown) => void = () => {};
    constructor(token: string) {
      super(token, {
        botInfo: { id: 1, is_bot: true, first_name: 'bot', username: 'test_bot' } as never,
      });
      this.api.config.use(async (_previous, method, payload) => {
        h.calls.push({ method, payload: payload as Record<string, unknown> });
        if (h.webhookFails && method === 'setWebhook') throw new Error('bad webhook');
        return { ok: true, result: { message_id: 1 } } as never;
      });
      h.bots.push(this);
    }
    override start(options: unknown) {
      this.options = options;
      return new Promise<void>((_resolve, reject) => (this.crash = reject));
    }
    override async stop() {
      this.stopped = true;
    }
  }
  return { ...actual, Bot: OfflineBot };
});
vi.mock('../../../services/pairing-service.js', () => ({
  getOwnerUserId: async () => '7',
  isOwner: async () => true,
}));
vi.mock('../../../db/repositories/channels/users.js', () => ({ channelUsersRepo: h.users }));
vi.mock('../../../db/repositories/channels/sessions.js', () => ({
  channelSessionsRepo: h.sessions,
}));
vi.mock('@ownpilot/core/events', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEventBus: () => ({
    emit: ({ data }: { data: { status: string } }) => h.events.push(data.status),
  }),
}));

import { GrammyError } from 'grammy';
import { TelegramChannelAPI } from './telegram-api.js';
import { getWebhookHandler } from './webhook.js';

const create = (config = {}) =>
  new TelegramChannelAPI({ bot_token: 'token', ...config }, 'channel.telegram');
const bots = () => h.bots as FakeBot[];
const failure = (error_code: number) =>
  new GrammyError('x', { ok: false, error_code, description: 'x' }, 'getUpdates', {});
const crash = async (error: unknown) => {
  bots().at(-1)!.crash(error);
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers();
  h.bots.length = h.calls.length = h.events.length = 0;
  h.webhookFails = false;
  h.users.findByPlatform.mockReset().mockResolvedValue({ id: 'u', isVerified: true });
  h.sessions.findActive.mockReset();
  h.sessions.deactivate.mockReset();
  h.sessions.updateContext.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('polling', () => {
  it('connects once and says when it is connected', async () => {
    const api = create();
    await api.connect();
    await api.connect();
    expect(bots()).toHaveLength(1);
    expect(api.getStatus()).toBe('connecting');
    bots()[0]!.options.onStart();
    expect(api.getStatus()).toBe('connected');
    expect(api.getBotInfo()).toEqual({ username: 'test_bot', firstName: 'bot' });
    expect(h.events).toEqual(['connecting', 'connected']);
  });

  it('needs a token', async () => {
    await expect(create({ bot_token: ' ' }).connect()).rejects.toThrow('bot_token is required');
  });

  it('keeps the messages that arrive while it is not connected', async () => {
    const api = create();
    await api.connect();
    await api.disconnect();
    expect(bots()[0]!.stopped).toBe(true);
    expect(h.calls).toEqual([]); // above all no deleteWebhook with drop_pending_updates
    expect(api.getStatus()).toBe('disconnected');
  });

  it('comes back after a conflict, later each time', async () => {
    await create().connect();
    await crash(failure(409));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(bots()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(bots()).toHaveLength(2);

    bots()[1]!.options.onStart(); // connected for a moment only
    await crash(failure(409));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(bots()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(bots()).toHaveLength(3);
  });

  it('gives up after ten attempts, unless a connection was stable', async () => {
    await create().connect();
    for (let i = 0; i < 15; i++) {
      await crash(new Error('broken'));
      await vi.advanceTimersByTimeAsync(130_000);
    }
    expect(bots()).toHaveLength(11);

    h.bots.length = 0;
    await create().connect();
    for (let i = 0; i < 15; i++) {
      bots().at(-1)!.options.onStart();
      await vi.advanceTimersByTimeAsync(120_000);
      await crash(new Error('broken'));
      await vi.advanceTimersByTimeAsync(130_000);
    }
    expect(bots()).toHaveLength(16);
  });

  it('does not come back with a wrong token', async () => {
    const api = create();
    await api.connect();
    await crash(failure(401));
    await vi.advanceTimersByTimeAsync(200_000);
    expect(bots()).toHaveLength(1);
    expect(api.getStatus()).toBe('error');
  });

  it('stays disconnected when it is told to while it waits to come back', async () => {
    const api = create();
    await api.connect();
    await crash(failure(409));
    await api.disconnect();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(bots()).toHaveLength(1);
    expect(api.getStatus()).toBe('disconnected');
  });

  it('ignores the end of a bot that it has left', async () => {
    const api = create();
    await api.connect();
    await api.disconnect();
    await crash(failure(409));
    expect(api.getStatus()).toBe('disconnected');
  });
});

describe('webhook', () => {
  const config = { webhook_url: 'https://me.example/', webhook_secret: 'secret' };

  it('registers the address and removes it again', async () => {
    const api = create(config);
    await api.connect();
    expect(h.calls).toEqual([
      { method: 'setWebhook', payload: { url: 'https://me.example/webhooks/telegram/secret' } },
    ]);
    expect(getWebhookHandler()?.secret).toBe('secret');
    expect(api.getStatus()).toBe('connected');

    await api.disconnect();
    expect(h.calls.at(-1)).toEqual({ method: 'deleteWebhook', payload: {} });
    expect(getWebhookHandler()).toBeNull();
  });

  it('makes a secret when there is none', async () => {
    const api = create({ ...config, webhook_secret: '' });
    await api.connect();
    expect(getWebhookHandler()?.secret).toMatch(/^[0-9a-f]{64}$/);
    await api.disconnect();
  });

  it('reports a failure to the caller', async () => {
    h.webhookFails = true;
    const api = create(config);
    await expect(api.connect()).rejects.toThrow('bad webhook');
    expect(api.getStatus()).toBe('error');
  });
});

describe('commands', () => {
  const run = async (text: string) => {
    await create().connect();
    h.calls.length = 0;
    const length = text.split(' ')[0]!.length;
    await bots()
      .at(-1)!
      .handleUpdate({
        update_id: 1,
        message: {
          message_id: 1,
          date: 1,
          from: { id: 7, is_bot: false, first_name: 'Me' },
          chat: { id: 7, type: 'private' },
          text,
          entities: [{ type: 'bot_command', offset: 0, length }],
        },
      });
    expect(h.calls.map((call) => call.method)).toEqual(['sendMessage']);
    return h.calls[0]!.payload.text as string;
  };
  const session = (context = {}) => ({
    id: 's',
    context,
    createdAt: new Date(),
    lastMessageAt: null,
  });

  it('/model shows, sets and resets the model', async () => {
    h.sessions.findActive.mockResolvedValue(session({ preferredModel: 'a<b' }));
    expect(await run('/model')).toContain('Current model: <code>a&lt;b</code>');
    expect(await run('/model x<y')).toContain('<code>x&lt;y</code>');
    expect(h.sessions.updateContext).toHaveBeenLastCalledWith('s', { preferredModel: 'x<y' });
    expect(await run('/model default')).toContain('reset');
    expect(h.sessions.updateContext).toHaveBeenLastCalledWith('s', { preferredModel: null });
  });

  it.each(['/new', '/clear'])('%s ends the session', async (command) => {
    h.sessions.findActive.mockResolvedValue(session());
    expect(await run(command)).toContain('New conversation');
    expect(h.sessions.deactivate).toHaveBeenCalledWith('s');
  });

  it.each(['/status', '/history'])('%s works without a session too', async (command) => {
    expect(await run(command)).toContain('Session: None');
    h.sessions.findActive.mockResolvedValue(session());
    expect(await run(command)).toContain('started 0m ago');
  });

  it('asks to pair the chat first', async () => {
    h.users.findByPlatform.mockResolvedValue(null);
    expect(await run('/status')).toContain('/connect');
  });

  it('answers when it fails', async () => {
    h.sessions.findActive.mockRejectedValue(new Error('database'));
    expect(await run('/new')).toContain('failed');
  });
});
