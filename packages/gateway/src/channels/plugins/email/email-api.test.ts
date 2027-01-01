/**
 * Email Channel API Tests
 *
 * Tests for EmailChannelAPI — covers constructor, connect/disconnect,
 * sendMessage, status/platform, and configuration getters.
 * The internal toSmtpTransporter/isRecord helpers are not exported
 * and are tested indirectly through class behavior.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Mocks
// =============================================================================

const mockSendMail = vi.fn();
const mockVerify = vi.fn();
const mockClose = vi.fn();

const mockTransporter = {
  sendMail: mockSendMail,
  verify: mockVerify,
  close: mockClose,
};

vi.mock('nodemailer', () => ({
  createTransport: () => mockTransporter,
}));

beforeEach(() => {
  vi.clearAllMocks();
});

// =============================================================================
// Tests
// =============================================================================

describe('EmailChannelAPI', () => {
  let EmailChannelAPI: (typeof import('./email-api.js'))['EmailChannelAPI'];

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    const mod = await import('./email-api.js');
    EmailChannelAPI = mod.EmailChannelAPI;
  });

  function createAPI(config: Record<string, unknown> = {}, pluginId = 'channel.email') {
    return new EmailChannelAPI(config, pluginId);
  }

  // ── Constructor ──────────────────────────────────────────────────────

  describe('constructor', () => {
    it('stores pluginId', () => {
      const api = createAPI({}, 'channel.email');
      expect(api.getPluginId()).toBe('channel.email');
    });
  });

  // ── getStatus / getPlatform ──────────────────────────────────────────

  describe('getStatus / getPlatform', () => {
    it('returns disconnected initially', () => {
      const api = createAPI();
      expect(api.getStatus()).toBe('disconnected');
    });

    it('returns email platform', () => {
      const api = createAPI();
      expect(api.getPlatform()).toBe('email');
    });
  });

  // ── sendTyping ───────────────────────────────────────────────────────

  describe('sendTyping', () => {
    it('is a no-op (email does not support typing)', async () => {
      const api = createAPI();
      await api.sendTyping('someone@example.com');
      expect(api.getStatus()).toBe('disconnected');
    });
  });

  // ── getFromAddress / getPluginId ─────────────────────────────────────

  describe('getFromAddress / getPluginId', () => {
    it('returns empty from address when not configured', () => {
      const api = createAPI({});
      expect(api.getFromAddress()).toBe('');
    });

    it('is empty until connect sets it (from_address is loaded during connect)', async () => {
      // fromAddress is only set in connect(), not in the constructor
      const api = createAPI({ from_address: 'bot@example.com' });
      expect(api.getFromAddress()).toBe('');
      // After connect (even one that fails due to missing credentials),
      // from_address is still loaded
      await expect(api.connect()).rejects.toThrow('SMTP host, SMTP user, SMTP password');
      expect(api.getFromAddress()).toBe('bot@example.com');
    });

    it('returns pluginId via getPluginId', () => {
      const api = createAPI({}, 'my-email-plugin');
      expect(api.getPluginId()).toBe('my-email-plugin');
    });
  });

  // ── sendMessage ─────────────────────────────────────────────────────

  it.each([
    ['channel.email:<1@mail.example>', '<1@mail.example>'],
    ['channel.email:0f8f-made-up', undefined],
  ])('answers %s in its thread', async (replyToId, header) => {
    const api = createAPI();
    Object.assign(api, { status: 'connected', transporter: mockTransporter });
    mockSendMail.mockResolvedValue({ messageId: 'x' });
    await api.sendMessage({ platformChatId: 'a@b.c', text: 'a < b', replyToId });
    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        inReplyTo: header,
        references: header,
        text: 'a < b',
        html: expect.stringContaining('a &lt; b'),
      })
    );
  });

  // ── connect ──────────────────────────────────────────────────────────

  describe('connect', () => {
    it('names the missing settings and sets error status', async () => {
      const api = createAPI({});
      await expect(api.connect()).rejects.toMatchObject({
        name: 'ChannelNotConfiguredError',
      });
      expect(api.getStatus()).toBe('error');
    });

    it('passes the refusal of the mail server on', async () => {
      const api = createAPI({
        smtp_host: 'smtp.example.com',
        smtp_user: 'user',
        smtp_pass: 'pass',
        from_address: 'bot@example.com',
      });
      mockVerify.mockRejectedValueOnce(new Error('535 bad login'));
      await expect(api.connect()).rejects.toThrow('535 bad login');
      expect(api.getStatus()).toBe('error');
    });
  });

  // ── disconnect ───────────────────────────────────────────────────────

  describe('disconnect', () => {
    it('disconnects when no transporter (safe no-op)', async () => {
      const api = createAPI();
      await api.disconnect();
      expect(api.getStatus()).toBe('disconnected');
    });
  });

  // ── sendMessage ──────────────────────────────────────────────────────

  describe('sendMessage', () => {
    it('throws when not connected', async () => {
      const api = createAPI();
      await expect(
        api.sendMessage({
          platformChatId: 'recipient@example.com',
          text: 'Hello',
        })
      ).rejects.toThrow('Email channel not connected');
    });
  });
});
