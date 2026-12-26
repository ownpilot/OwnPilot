import type { Bot } from 'grammy';
import type { Message } from 'grammy/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeFiles, downloadFiles, hasFiles } from './file-handler.js';

const MB = 1024 * 1024;
const getFile = vi.fn();
const bot = { token: 'TOKEN', api: { getFile } } as unknown as Bot;
const message = (body: Record<string, unknown>) => body as unknown as Message;
const file = (extra: Record<string, unknown> = {}) => ({ file_id: 'id', file_size: 4, ...extra });

beforeEach(() => {
  getFile.mockReset().mockResolvedValue({ file_path: 'some/file', file_size: 4 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('data'))
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('the files of a message', () => {
  it.each([
    [{ photo: [file({ file_id: 'small' }), file()] }, 'image', 'image/jpeg', 'photo_id.jpg'],
    [
      { document: file({ mime_type: 'application/pdf', file_name: 'a.pdf' }) },
      'file',
      'application/pdf',
      'a.pdf',
    ],
    [{ document: file({ mime_type: 'image/png' }) }, 'image', 'image/png', 'doc_id'],
    [{ document: file({ mime_type: 'audio/mpeg' }) }, 'audio', 'audio/mpeg', 'doc_id'],
    [{ audio: file() }, 'audio', 'audio/mpeg', 'audio_id'],
    [{ voice: file() }, 'audio', 'audio/ogg', 'voice_id.ogg'],
    [{ video: file({ file_name: 'v.mp4' }) }, 'video', 'video/mp4', 'v.mp4'],
  ])('reads %j', async (body, type, mimeType, filename) => {
    expect(hasFiles(message(body))).toBe(true);
    expect(describeFiles(message(body))).toEqual([{ type, mimeType, filename, size: 4 }]);
    expect(await downloadFiles(bot, message(body))).toEqual([
      { type, mimeType, filename, size: 4, data: Buffer.from('data') },
    ]);
    expect(getFile).toHaveBeenCalledExactlyOnceWith('id');
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe(
      'https://api.telegram.org/file/botTOKEN/some/file'
    );
  });

  it('is empty for a text', () => {
    expect(hasFiles(message({ text: 'hi', photo: [] }))).toBe(false);
  });

  it('keeps the order of several files', async () => {
    const files = await downloadFiles(
      bot,
      message({ photo: [file()], document: file(), video: file() })
    );
    expect(files.map((f) => f.type)).toEqual(['image', 'file', 'video']);
  });
});

describe('a file without content stays in the list', () => {
  const pdf = (size = 4) =>
    message({ document: file({ mime_type: 'application/pdf', file_size: size }) });
  const expectNoContent = async (body: Message) => {
    const [attachment] = await downloadFiles(bot, body);
    expect(attachment).toMatchObject({ type: 'file', filename: 'doc_id' });
    expect(attachment).not.toHaveProperty('data');
  };

  it('when no model can read the document', async () => {
    await expectNoContent(message({ document: file({ mime_type: 'application/zip' }) }));
    expect(getFile).not.toHaveBeenCalled();
  });

  it('when it is too large, however that turns out', async () => {
    await expectNoContent(pdf(21 * MB));
    expect(getFile).not.toHaveBeenCalled();

    getFile.mockResolvedValueOnce({ file_path: 'f', file_size: 21 * MB });
    await expectNoContent(pdf());
    expect(fetch).not.toHaveBeenCalled();

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('x', { headers: { 'content-length': String(21 * MB) } })
    );
    await expectNoContent(pdf());
    vi.mocked(fetch).mockResolvedValueOnce(new Response(Buffer.alloc(21 * MB)));
    await expectNoContent(pdf());
  });

  it('when the download fails', async () => {
    getFile.mockRejectedValueOnce(new Error('offline'));
    await expectNoContent(pdf());
    getFile.mockResolvedValueOnce({});
    await expectNoContent(pdf());
    vi.mocked(fetch).mockResolvedValueOnce(new Response('no', { status: 404 }));
    await expectNoContent(pdf());
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    await expectNoContent(pdf());
  });
});
