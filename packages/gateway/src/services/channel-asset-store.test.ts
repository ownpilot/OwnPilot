import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelAssetStore } from './channel-asset-store.js';

describe('ChannelAssetStore', () => {
  let baseDir: string;
  let repo: {
    create: ReturnType<typeof vi.fn>;
    linkConversation: ReturnType<typeof vi.fn>;
    listExpired: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'ownpilot-channel-assets-'));
    repo = {
      create: vi.fn(async (input) => input),
      linkConversation: vi.fn(async () => undefined),
      listExpired: vi.fn(async () => []),
      deleteMany: vi.fn(async () => undefined),
    };
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it('stores binary attachments on disk and returns asset references', async () => {
    const store = new ChannelAssetStore(repo as never, baseDir, 60_000);

    const attachments = await store.persistIncomingAttachments({
      messageId: 'channel.telegram:1',
      channelPluginId: 'channel.telegram',
      platform: 'telegram',
      platformChatId: 'chat-1',
      attachments: [
        {
          type: 'image',
          mimeType: 'image/png',
          filename: 'photo.png',
          data: Buffer.from('png-bytes'),
        },
      ],
    });

    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.assetId).toBeTruthy();
    expect(attachments[0]?.path).toBeTruthy();
    expect(repo.create).toHaveBeenCalledTimes(1);

    const saved = await readFile(attachments[0]!.path!, 'utf8');
    expect(saved).toBe('png-bytes');
  });

  it('passes through metadata-only attachments unchanged', async () => {
    const store = new ChannelAssetStore(repo as never, baseDir, 60_000);

    const attachments = await store.persistIncomingAttachments({
      messageId: 'channel.telegram:2',
      channelPluginId: 'channel.telegram',
      platform: 'telegram',
      platformChatId: 'chat-1',
      attachments: [{ type: 'file', mimeType: 'application/pdf', filename: 'doc.pdf' }],
    });

    expect(attachments).toEqual([
      { type: 'file', mimeType: 'application/pdf', filename: 'doc.pdf' },
    ]);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('purges expired assets from disk and repository', async () => {
    const filePath = join(baseDir, 'expired.bin');
    await writeFile(filePath, 'old-bytes');
    repo.listExpired.mockResolvedValueOnce([
      {
        id: 'asset-1',
        storagePath: filePath,
      },
    ]);

    const store = new ChannelAssetStore(repo as never, baseDir, 60_000);
    const purged = await store.purgeExpired();

    expect(purged).toBe(1);
    expect(repo.deleteMany).toHaveBeenCalledWith(['asset-1']);
    await expect(readFile(filePath)).rejects.toThrow();
  });

  it('drains an expired backlog larger than one repository page in a single pass', async () => {
    // Regression (F604): listExpired() is LIMIT 100 and passes run at most every
    // 15 minutes, so purging one page per pass let busy channels grow without bound.
    const pages = [
      Array.from({ length: 100 }, (_, i) => ({ id: `p1-${i}`, storagePath: null })),
      Array.from({ length: 100 }, (_, i) => ({ id: `p2-${i}`, storagePath: null })),
      Array.from({ length: 50 }, (_, i) => ({ id: `p3-${i}`, storagePath: null })),
    ];
    for (const page of pages) repo.listExpired.mockResolvedValueOnce(page);

    const store = new ChannelAssetStore(repo as never, baseDir, 60_000);
    const purged = await store.purgeExpired();

    expect(purged).toBe(250);
    expect(repo.deleteMany).toHaveBeenCalledTimes(3);
    expect(repo.listExpired).toHaveBeenCalledTimes(4);
  });

  it('never uses a sender-controlled unsafe extension in the stored file name', async () => {
    // Regression (F603): the raw extname() of the remote filename reached the
    // file system (ENAMETOOLONG / Windows reserved chars dropped the message,
    // ':' wrote an NTFS alternate data stream).
    const store = new ChannelAssetStore(repo as never, baseDir, 60_000);
    const longName = 'Dr. ' + 'Strange soundtrack '.repeat(15);

    const attachments = await store.persistIncomingAttachments({
      messageId: 'channel.telegram:3',
      channelPluginId: 'channel.telegram',
      platform: 'telegram',
      platformChatId: 'chat-1',
      attachments: [
        { type: 'audio', mimeType: 'audio/ogg', filename: longName, data: Buffer.from('a') },
        {
          type: 'file',
          mimeType: 'application/octet-stream',
          filename: 'Q3 results. Draft: v2',
          data: Buffer.from('b'),
        },
        {
          type: 'file',
          mimeType: 'application/pdf',
          filename: 'Report.PDF',
          data: Buffer.from('c'),
        },
      ],
    });

    const names = attachments.map((a) => basename(a.path!));
    expect(names[0]).toMatch(/^[0-9a-f-]{36}\.ogg$/);
    expect(names[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(names[2]).toMatch(/^[0-9a-f-]{36}\.PDF$/);
    expect(await readFile(attachments[1]!.path!, 'utf8')).toBe('b');
    // The original name is still recorded for display.
    expect(repo.create.mock.calls[0]![0]).toMatchObject({ filename: longName });
  });
});
