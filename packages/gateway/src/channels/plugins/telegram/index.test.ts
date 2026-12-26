import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  created: [] as unknown[][],
  api: { getStatus: vi.fn(), sendMessage: vi.fn() },
  getChannel: vi.fn(),
  voice: { getConfig: vi.fn(), synthesize: vi.fn() },
}));

vi.mock('@ownpilot/core/channels', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getChannelService: () => ({ getChannel: h.getChannel }),
}));
vi.mock('./telegram-api.js', () => ({
  TelegramChannelAPI: class {
    constructor(...args: unknown[]) {
      h.created.push(args);
    }
  },
}));
vi.mock('../../../services/voice-service.js', () => ({ getVoiceService: () => h.voice }));

import { buildTelegramChannelPlugin } from './index.js';

type Executor = (params: Record<string, unknown>) => Promise<{ content: string }>;
const { manifest, implementation } = buildTelegramChannelPlugin();
const run = (tool: string, params: Record<string, unknown>) =>
  (implementation.tools as Map<string, { executor: Executor }>).get(tool)!.executor(params);

beforeEach(() => {
  vi.resetAllMocks();
  h.created.length = 0;
  h.getChannel.mockReturnValue(h.api);
  h.api.getStatus.mockReturnValue('connected');
  h.api.sendMessage.mockResolvedValue('77');
  h.voice.getConfig.mockResolvedValue({ available: true, ttsSupported: true });
  h.voice.synthesize.mockResolvedValue({
    audio: Buffer.from('voice'),
    format: 'opus',
    contentType: 'audio/opus',
  });
});

describe('Telegram plugin', () => {
  it('declares the channel and its settings', () => {
    expect(manifest).toMatchObject({
      id: 'channel.telegram',
      platform: 'telegram',
      category: 'channel',
    });
    const [service] = manifest.requiredServices!;
    expect(service!.name).toBe('telegram_bot');
    const fields = service!.configSchema as { name: string; type: string; order: number }[];
    expect(fields.map((field) => field.name)).toEqual([
      'bot_token',
      'allowed_users',
      'allowed_chats',
      'webhook_url',
      'webhook_secret',
      'voice_reply_mode',
      'voice_reply_voice',
      'voice_reply_speed',
    ]);
    expect(fields.filter((field) => field.type === 'secret').map((field) => field.name)).toEqual([
      'bot_token',
      'webhook_secret',
    ]);
  });

  it('gives the stored settings to the channel', () => {
    const settings = { bot_token: 'token', allowed_users: '1' };
    (implementation as unknown as { channelApiFactory(c: object): unknown }).channelApiFactory(
      settings
    );
    expect(h.created).toEqual([[settings, 'channel.telegram']]);
  });
});

describe.each(['channel_telegram_send', 'channel_telegram_send_voice'])('%s', (tool) => {
  it('sends nothing while the bot is not connected', async () => {
    h.api.getStatus.mockReturnValue('error');
    expect((await run(tool, { chat_id: '5', text: 'hi' })).content).toContain('not connected');
    h.getChannel.mockReturnValue(undefined);
    expect((await run(tool, { chat_id: '5', text: 'hi' })).content).toContain('not connected');
    expect(h.api.sendMessage).not.toHaveBeenCalled();
  });

  it('passes on what goes wrong', async () => {
    h.api.sendMessage.mockRejectedValue(new Error('chat not found'));
    await expect(run(tool, { chat_id: '5', text: 'hi' })).rejects.toThrow('chat not found');
  });
});

it('channel_telegram_send sends the text', async () => {
  const { content } = await run('channel_telegram_send', { chat_id: 5, text: 'hi' });
  expect(h.api.sendMessage).toHaveBeenCalledWith({ platformChatId: '5', text: 'hi' });
  expect(content).toContain('77');
});

describe('channel_telegram_send_voice', () => {
  const send = (extra = {}) =>
    run('channel_telegram_send_voice', { chat_id: 5, text: ' hi ', ...extra });

  it('sends the text as speech', async () => {
    expect((await send({ voice: 'nova', speed: 1.5 })).content).toContain('77');
    expect(h.voice.synthesize).toHaveBeenCalledWith('hi', {
      voice: 'nova',
      speed: 1.5,
      format: 'opus',
    });
    expect(h.api.sendMessage).toHaveBeenCalledWith({
      platformChatId: '5',
      text: '',
      options: { telegram: { asVoice: true } },
      attachments: [expect.objectContaining({ type: 'audio', mimeType: 'audio/opus', size: 5 })],
    });
  });

  it('needs a text and a voice service', async () => {
    expect((await send({ text: ' ' })).content).toContain('Text is required');
    h.voice.getConfig.mockResolvedValue({ available: false });
    expect((await send()).content).toContain('not configured');
    expect(h.api.sendMessage).not.toHaveBeenCalled();
  });
});
