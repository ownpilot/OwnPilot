import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fetch: vi.fn(), isOwner: vi.fn() }));
vi.mock('../../utils/safe-fetch.js', () => ({ safeFetch: h.fetch }));
vi.mock('../../services/pairing-service.js', () => ({ isOwner: h.isOwner }));

const { downloadAttachments } = await import('./attachments.js');

const pdf = {
  type: 'file',
  url: 'https://files.slack.com/a',
  mimeType: 'application/pdf',
  filename: 'a.pdf',
  size: 4,
} as const;
const auth = { domains: ['slack.com'], headers: { Authorization: 'Bearer t' } };
const from = { platform: 'slack', userId: 'U1', auth };

describe('downloadAttachments', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.isOwner.mockResolvedValue(true);
    h.fetch.mockImplementation(async () => new Response('data'));
  });

  it('adds the content, with the key of the platform', async () => {
    const [file] = await downloadAttachments([pdf], from);
    expect(Buffer.from(file!.data!).toString()).toBe('data');
    expect(h.fetch).toHaveBeenCalledWith(
      pdf.url,
      expect.objectContaining({ headers: auth.headers })
    );
  });

  it.each([
    'https://files.example.com/a',
    'https://evilslack.com/a',
    'https://slack.com.example.com/a',
    'http://files.slack.com/a',
  ])('does not show the key to %s', async (url) => {
    await downloadAttachments([{ ...pdf, url }], from);
    expect(h.fetch).toHaveBeenCalledWith(url, expect.objectContaining({ headers: undefined }));
  });

  it('fetches nothing for a stranger, or beyond 20 MB', async () => {
    expect(await downloadAttachments([{ ...pdf, size: 21 * 1024 * 1024 }], from)).toHaveLength(1);
    h.isOwner.mockResolvedValue(false);
    expect(await downloadAttachments([pdf], from)).toEqual([pdf]);
    expect(h.isOwner).toHaveBeenLastCalledWith('slack', 'U1');
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['an error', () => new Response('no', { status: 403 })],
    ['a sign-in page', () => new Response('<html>', { headers: { 'content-type': 'text/html' } })],
  ])('keeps the file in the list after %s', async (_case, answer) => {
    h.fetch.mockImplementation(async () => answer());
    expect(await downloadAttachments([pdf], from)).toEqual([pdf]);
  });
});
