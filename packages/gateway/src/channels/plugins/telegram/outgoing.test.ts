import { GrammyError, type Bot } from 'grammy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendAttachment, sendText, splitMarkdown, toMessageId } from './outgoing.js';

const api = {
  sendMessage: vi.fn(),
  editMessageText: vi.fn(),
  sendVoice: vi.fn(),
  sendAudio: vi.fn(),
  sendPhoto: vi.fn(),
  sendDocument: vi.fn(),
};
const bot = { api } as unknown as Bot;
const refuse = (description: string, retry_after?: number) =>
  new GrammyError(
    'failed',
    { ok: false, error_code: retry_after ? 429 : 400, description, parameters: { retry_after } },
    'sendMessage',
    {}
  );

beforeEach(() => {
  vi.resetAllMocks();
  let id = 10;
  for (const method of Object.values(api))
    method.mockImplementation(async () => ({ message_id: id++ }));
});
afterEach(() => vi.useRealTimers());

describe('sendText', () => {
  it('sends Markdown as HTML, in answer to a message that may be deleted', async () => {
    expect(await sendText(bot, 'c', '**hi** <b>', { replyTo: 5 })).toBe('10');
    expect(api.sendMessage).toHaveBeenCalledWith('c', '<b>hi</b> &lt;b&gt;', {
      parse_mode: 'HTML',
      reply_parameters: { message_id: 5, allow_sending_without_reply: true },
    });
  });

  it('makes the first part of an existing message, and answers only once', async () => {
    const text = `${'a'.repeat(3990)}\n${'b'.repeat(3990)}\nc`;
    await sendText(bot, 'c', text, { edit: 3, replyTo: 5 });
    expect(api.editMessageText).toHaveBeenCalledWith('c', 3, 'a'.repeat(3990), {
      parse_mode: 'HTML',
    });
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith('c', `${'b'.repeat(3990)}\nc`, {
      parse_mode: 'HTML',
    });
  });

  it('sends every part as plain text when Telegram refuses the format', async () => {
    api.sendMessage.mockImplementation(async (_chat, text, options) => {
      if (options.parse_mode) throw refuse("Bad Request: can't parse entities: tag");
      return { message_id: text.length };
    });
    await sendText(bot, 'c', `**x**\n${'a'.repeat(3990)}\n**y**`);
    const plain = api.sendMessage.mock.calls.filter(([, , options]) => !options.parse_mode);
    // Only the refused parts; every mock call here refuses the format.
    expect(plain.map(([, text]) => text).join('\n')).toBe(`**x**\n${'a'.repeat(3990)}\n**y**`);
  });

  it('waits as long as Telegram asks, and sends again', async () => {
    vi.useFakeTimers();
    api.sendMessage.mockRejectedValueOnce(refuse('Too Many Requests', 7));
    const sent = sendText(bot, 'c', 'hi');
    await vi.advanceTimersByTimeAsync(6_900);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(await sent).toBe('10');
  });

  it('throws when the first part fails, and goes on when a later one does', async () => {
    api.sendMessage.mockRejectedValueOnce(refuse('chat not found'));
    await expect(sendText(bot, 'c', 'hi')).rejects.toThrow('chat not found');

    api.sendMessage
      .mockResolvedValueOnce({ message_id: 1 })
      .mockRejectedValueOnce(refuse('some error'))
      .mockResolvedValueOnce({ message_id: 3 });
    expect(await sendText(bot, 'c', ['a', 'b', 'c'].map((x) => x.repeat(3990)).join('\n'))).toBe(
      '3'
    );
  });
});

describe('splitMarkdown', () => {
  it('closes a code block at the end of a part and opens it again in the next', () => {
    const code = Array.from({ length: 900 }, (_, i) => `line ${i}`).join('\n');
    const parts = splitMarkdown(`before\n\`\`\`ts\n${code}\n\`\`\`\nafter`);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.match(/^```/gm)).toHaveLength(2);
      expect(part.length).toBeLessThanOrEqual(4096);
    }
    expect(parts[1]).toMatch(/^```ts\nline \d+\n/);
    expect(parts.at(-1)).toMatch(/```\nafter$/);
  });
});

describe('sendAttachment', () => {
  const data = Buffer.from('x');
  it.each([
    ['audio', 'audio/ogg', 'sendVoice'],
    ['audio', 'audio/opus', 'sendVoice'],
    ['audio', 'audio/mpeg', 'sendAudio'],
    ['image', 'image/png', 'sendPhoto'],
    ['file', 'application/pdf', 'sendDocument'],
  ] as const)('sends %s %s with %s', async (type, mimeType, method) => {
    expect(await sendAttachment(bot, 'c', { type, mimeType, data })).toBe('10');
    expect(api[method]).toHaveBeenCalledOnce();
  });

  it('skips one without content', async () => {
    expect(await sendAttachment(bot, 'c', { type: 'file', mimeType: 'text/plain' })).toBeNull();
  });
});

it.each([
  ['channel.telegram:12', 12],
  ['12', 12],
  ['channel.telegram:x', undefined],
  ['', undefined],
  [undefined, undefined],
])('toMessageId(%s) is %s', (id, expected) => expect(toMessageId(id)).toBe(expected));
