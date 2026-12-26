import type { ChannelAttachment, ChannelIncomingMessage } from '@ownpilot/core/channels';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPdf } from '../../services/pdf/create.js';

const voice = vi.hoisted(() => ({ getConfig: vi.fn(), transcribe: vi.fn() }));
vi.mock('../../services/voice-service.js', () => ({ getVoiceService: () => voice }));

import { stripInternalTags } from './base.js';
import { getNormalizer } from './index.js';

const read = (platform: string, text: string, attachments?: ChannelAttachment[]) =>
  getNormalizer(platform).normalizeIncoming({ text, attachments } as ChannelIncomingMessage);
const write = (platform: string, text: string) => getNormalizer(platform).normalizeOutgoing(text);
const PLATFORMS = ['telegram', 'discord', 'slack', 'whatsapp', 'email'];

beforeEach(() => {
  vi.resetAllMocks();
  voice.getConfig.mockResolvedValue({ available: false });
});

describe('incoming text', () => {
  it.each([
    ['telegram', '/ask what time is it', 'what time is it'],
    ['telegram', '/ask', '/ask'],
    ['telegram', '/connect KEY', '/connect KEY'],
    ['telegram', 'a &lt;b&gt; &amp; c', 'a <b> & c'],
    [
      'discord',
      '<@1> <@!2> see <#3>, <@&4><:smile:5> <a:wave:6>',
      '@user @user see #channel, @role',
    ],
    ['slack', '<@U1> in <#C1|general> and <#C2>', '@user in #general and #channel'],
    ['slack', '<!here> <!channel> <!everyone>', '@here @channel @everyone'],
    ['slack', '<https://a.example|the page> <https://b.example>', 'the page https://b.example'],
    ['whatsapp', '*bold* _italic_', '*bold* _italic_'],
    ['email', '  hello <@1>\n', 'hello <@1>'],
  ])('%s: %s', async (platform, text, expected) => {
    expect(await read(platform, text)).toEqual({ text: expected, attachments: undefined });
  });
});

describe('outgoing text', () => {
  it.each([
    ['telegram', '**b** &lt;x&gt;', '**b** <x>'],
    ['discord', '**b** [a](https://a.example)', '**b** [a](https://a.example)'],
    ['slack', '**b** [a](https://a.example)', '*b* <https://a.example|a>'],
    ['whatsapp', '**b** __i__ ~~s~~', '*b* _i_ ~s~'],
    ['email', '**b**', '**b**'],
  ])('%s: %s', (platform, text, expected) => expect(write(platform, text)).toBe(expected));

  it.each(PLATFORMS)('%s gets no internal tags, no widgets and the whole text', (platform) => {
    expect(write(platform, '<think>hm</think>')).toBe('');
    const long = 'word '.repeat(2_000).trim();
    expect(write(platform, `<think>hm</think>${long}<memories>[]</memories>`)).toBe(long);

    const text = write(
      platform,
      'Here: <widget name="metric_grid" data=\'{"items":[{"label":"Total","value":"28"}]}\' />'
    );
    expect(text).toContain('Total');
    expect(text).not.toContain('<widget');
  });
});

describe('stripInternalTags', () => {
  it.each(['think', 'thinking', 'memories', 'suggestions', 'system', 'context'])('<%s>', (tag) => {
    expect(stripInternalTags(`a<${tag}>x\ny</${tag}>b<${tag.toUpperCase()}>z</${tag}>`)).toBe('ab');
    expect(stripInternalTags(`answer <${tag}>never closed`)).toBe('answer');
  });
});

describe.each(PLATFORMS)('files on %s', (platform) => {
  const data = Buffer.from('data');
  const image = { type: 'image', mimeType: 'image/png', filename: 'a.png', size: 4, data } as const;
  const audio = { type: 'audio', mimeType: 'audio/mpeg', filename: 'a.mp3', data } as const;

  it('gives an image to the model', async () => {
    const attachments = [{ ...image, data: `data:image/png;base64,${data.toString('base64')}` }];
    expect(await read(platform, '', [image])).toEqual({ text: '[Attachment]', attachments });
    expect(await read(platform, 'look', [image])).toEqual({ text: 'look', attachments });
  });

  it('tells the model of a file that it cannot see', async () => {
    const pdf = { type: 'file', mimeType: 'application/pdf', filename: 'a.pdf' } as const;
    expect(await read(platform, 'sum it up', [pdf])).toEqual({
      text: '[Attachment you cannot open: a.pdf (application/pdf)]\n\nsum it up',
      attachments: undefined,
    });
  });

  it('gives the text of a PDF and of a text file to the model', async () => {
    const content = await createPdf('# Fatura\n\nToplam: **ışğ 5**', { title: 'x' });
    const invoice = { type: 'file', mimeType: 'application/pdf', filename: 'f.pdf' } as const;
    expect((await read(platform, 'sum it up', [{ ...invoice, data: content }])).text).toBe(
      '[File "f.pdf", 1 page]\nFatura\nToplam: ışğ 5\n[End of file]\n\nsum it up'
    );
    expect((await read(platform, '', [{ ...invoice, data }])).text).toContain('could not be read');

    const csv = { type: 'file', mimeType: 'application/octet-stream', filename: 'a.csv' } as const;
    const long = Buffer.from('ş'.repeat(50_000));
    expect((await read(platform, '', [{ ...csv, data: Buffer.from('a;b') }])).text).toBe(
      '[File "a.csv"]\na;b\n[End of file]'
    );
    expect((await read(platform, '', [{ ...csv, data: long }])).text).toContain(', cut after');
    expect((await read(platform, '', [{ ...csv, data: Buffer.from('a\0b') }])).text).toContain(
      'cannot open: a.csv'
    );
  });

  it('writes down what was said', async () => {
    voice.getConfig.mockResolvedValue({ available: true, sttSupported: true });
    voice.transcribe.mockResolvedValue({ text: ' hello ' });
    expect((await read(platform, 'and this', [audio])).text).toBe(
      '[Voice message]: hello\n\nand this'
    );
    expect(voice.transcribe).toHaveBeenCalledWith(data, 'voice.mp3');
  });

  it.each([
    ['no voice service', () => voice.getConfig.mockResolvedValue({ available: false })],
    ['a failure', () => voice.getConfig.mockRejectedValue(new Error('offline'))],
  ])('names the recording with %s', async (_case, prepare) => {
    prepare();
    expect((await read(platform, '', [audio])).text).toContain('cannot open: a.mp3');
  });
});
