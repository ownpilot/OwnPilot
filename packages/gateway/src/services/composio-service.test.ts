/**
 * Composio Service Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockConfigServicesRepo = {
  getFieldValue: vi.fn(),
};

// Composio now reads through the ConfigCenter capability instead of the
// repo directly. Spread the original module so other core exports stay
// intact, and only override the getter.
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConfigCenter: () => ({
    getFieldValue: (...args: unknown[]) => mockConfigServicesRepo.getFieldValue(...args),
  }),
}));

const mockComposioInstance = {
  toolkits: {
    get: vi.fn(),
    authorize: vi.fn(),
  },
  tools: {
    getRawComposioTools: vi.fn(),
    execute: vi.fn(),
  },
  connectedAccounts: {
    list: vi.fn(),
    waitForConnection: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
    refresh: vi.fn(),
  },
};

// API keys the SDK client was constructed with (one entry per construction).
const composioCtorKeys: string[] = [];

vi.mock('@composio/core', () => ({
  Composio: class MockComposio {
    constructor(config: { apiKey: string }) {
      composioCtorKeys.push(config.apiKey);
      return mockComposioInstance;
    }
  },
}));

import { composioService } from './composio-service.js';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ComposioService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    composioService.resetClient();
  });

  // ========================================================================
  // isConfigured
  // ========================================================================

  describe('isConfigured', () => {
    it('returns false when no API key is set', () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue(undefined);
      expect(composioService.isConfigured()).toBe(false);
    });

    it('returns true when Config Center has API key', () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-test-key');
      expect(composioService.isConfigured()).toBe(true);
    });

    it('returns true when env var is set', () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue(undefined);
      process.env.COMPOSIO_API_KEY = 'comp-env-key';
      expect(composioService.isConfigured()).toBe(true);
      delete process.env.COMPOSIO_API_KEY;
    });
  });

  // ========================================================================
  // getAvailableApps
  // ========================================================================

  describe('getAvailableApps', () => {
    it('returns mapped apps from SDK', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      // SDK returns a flat array (not { items: [...] })
      mockComposioInstance.toolkits.get.mockResolvedValue([
        {
          slug: 'github',
          name: 'GitHub',
          meta: { description: 'Git hosting', categories: ['dev'] },
        },
        { slug: 'gmail', name: 'Gmail', meta: {} },
      ]);

      const apps = await composioService.getAvailableApps();
      expect(apps).toHaveLength(2);
      expect(apps[0]).toEqual({
        slug: 'github',
        name: 'GitHub',
        description: 'Git hosting',
        logo: undefined,
        categories: ['dev'],
      });
    });

    it('caches results', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.toolkits.get.mockResolvedValue([{ slug: 'a', name: 'A', meta: {} }]);

      await composioService.getAvailableApps();
      await composioService.getAvailableApps();

      // Second call should use cache, SDK only called once
      expect(mockComposioInstance.toolkits.get).toHaveBeenCalledTimes(1);
    });
  });

  // ========================================================================
  // searchActions
  // ========================================================================

  describe('searchActions', () => {
    it('returns mapped actions', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.tools.getRawComposioTools.mockResolvedValue({
        items: [
          {
            slug: 'GMAIL_SEND_EMAIL',
            name: 'Send Email',
            description: 'Send an email via Gmail',
            appName: 'gmail',
          },
        ],
      });

      const actions = await composioService.searchActions('send email');
      expect(actions).toHaveLength(1);
      expect(actions[0].slug).toBe('GMAIL_SEND_EMAIL');
      expect(mockComposioInstance.tools.getRawComposioTools).toHaveBeenCalledWith({
        search: 'send email',
        limit: 10,
      });
    });

    // F751: the SDK filter key is `toolkits: string[]` (a `toolkit` key is
    // stripped by its zod schema and never reaches the API).
    it('passes app filter when provided', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.tools.getRawComposioTools.mockResolvedValue([]);

      await composioService.searchActions('send', 'gmail', 5);
      expect(mockComposioInstance.tools.getRawComposioTools).toHaveBeenCalledWith({
        search: 'send',
        toolkits: ['gmail'],
        limit: 5,
      });
    });

    // F751: getRawComposioTools resolves to a flat array, not { items }.
    it('maps the flat array the SDK returns', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.tools.getRawComposioTools.mockResolvedValue([
        {
          slug: 'GMAIL_SEND_EMAIL',
          name: 'Send Email',
          description: 'Send an email',
          toolkit: { slug: 'gmail', name: 'gmail' },
        },
      ]);

      const actions = await composioService.searchActions('send', 'gmail');
      expect(actions.map((a) => a.slug)).toEqual(['GMAIL_SEND_EMAIL']);
      expect(actions[0].appName).toBe('gmail');
    });
  });

  // ========================================================================
  // executeAction
  // ========================================================================

  describe('executeAction', () => {
    it('calls SDK with correct params', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.tools.execute.mockResolvedValue({ data: { sent: true } });

      const result = await composioService.executeAction('user1', 'GMAIL_SEND_EMAIL', {
        to: 'a@b.com',
      });
      expect(result).toEqual({ data: { sent: true } });
      expect(mockComposioInstance.tools.execute).toHaveBeenCalledWith('GMAIL_SEND_EMAIL', {
        userId: 'user1',
        arguments: { to: 'a@b.com' },
        dangerouslySkipVersionCheck: true,
      });
    });

    // F754: the SDK resolves { successful: false } instead of throwing.
    it('throws when Composio reports the action failed', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.tools.execute.mockResolvedValue({
        data: {},
        error: '401 invalid_grant',
        successful: false,
      });

      await expect(composioService.executeAction('user1', 'GMAIL_SEND_EMAIL', {})).rejects.toThrow(
        'Composio action GMAIL_SEND_EMAIL failed: 401 invalid_grant'
      );
    });

    it('returns the result when successful is true', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      const ok = { data: { id: 'm1' }, error: null, successful: true };
      mockComposioInstance.tools.execute.mockResolvedValue(ok);
      await expect(composioService.executeAction('user1', 'GMAIL_SEND_EMAIL', {})).resolves.toBe(
        ok
      );
    });
  });

  // ========================================================================
  // getConnections
  // ========================================================================

  describe('getConnections', () => {
    it('returns mapped connections', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.list.mockResolvedValue({
        items: [{ id: 'c1', appName: 'github', status: 'ACTIVE', createdAt: '2026-01-01' }],
      });

      const connections = await composioService.getConnections('user1');
      expect(connections).toHaveLength(1);
      expect(connections[0]).toEqual({
        id: 'c1',
        appName: 'github',
        status: 'ACTIVE',
        createdAt: '2026-01-01',
        updatedAt: undefined,
      });
    });

    // F750: `userIds` is the SDK filter key; an unknown `userId` key is stripped
    // and the API returns every user's connected accounts.
    it('filters by the caller user id with the SDK userIds key', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.list.mockResolvedValue({ items: [] });

      await composioService.getConnections('user1');
      expect(mockComposioInstance.connectedAccounts.list).toHaveBeenCalledWith({
        userIds: ['user1'],
      });
    });

    it('handles object-valued fields from SDK (extracts name/slug)', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.list.mockResolvedValue({
        items: [
          { id: 'c1', appName: { name: 'Google', slug: 'google' }, status: 'ACTIVE' },
          { id: 'c2', appName: { slug: 'slack' }, status: 'ACTIVE' },
        ],
      });

      const connections = await composioService.getConnections('user1');
      expect(connections[0].appName).toBe('Google');
      expect(connections[1].appName).toBe('slack');
    });
  });

  // ========================================================================
  // getConnectionStatus
  // ========================================================================

  describe('getConnectionStatus', () => {
    it('returns matching connection', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.list.mockResolvedValue({
        items: [
          { id: 'c1', appName: 'github', status: 'ACTIVE' },
          { id: 'c2', appName: 'gmail', status: 'EXPIRED' },
        ],
      });

      const conn = await composioService.getConnectionStatus('user1', 'gmail');
      expect(conn?.appName).toBe('gmail');
      expect(conn?.status).toBe('EXPIRED');
    });

    it('returns null for unconnected app', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.list.mockResolvedValue({ items: [] });

      const conn = await composioService.getConnectionStatus('user1', 'slack');
      expect(conn).toBeNull();
    });
  });

  // ========================================================================
  // initiateConnection
  // ========================================================================

  describe('initiateConnection', () => {
    it('calls toolkits.authorize and returns result', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      // F752: authorize() resolves to the SDK ConnectionRequest { id, status, redirectUrl }.
      mockComposioInstance.toolkits.authorize.mockResolvedValue({
        id: 'ca_123',
        status: 'INITIATED',
        redirectUrl: 'https://composio.dev/auth/github',
      });

      const result = await composioService.initiateConnection('user1', 'github');
      expect(result.redirectUrl).toBe('https://composio.dev/auth/github');
      expect(result.connectedAccountId).toBe('ca_123');
      expect(result.connectionStatus).toBe('INITIATED');
      expect(mockComposioInstance.toolkits.authorize).toHaveBeenCalledWith('user1', 'github');
    });
  });

  // ========================================================================
  // disconnect
  // ========================================================================

  describe('disconnect', () => {
    it('calls connectedAccounts.delete', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.delete.mockResolvedValue({});

      await composioService.disconnect('ca_123');
      expect(mockComposioInstance.connectedAccounts.delete).toHaveBeenCalledWith('ca_123');
    });
  });

  // ========================================================================
  // waitForConnection
  // ========================================================================

  describe('waitForConnection', () => {
    it('returns connection after wait', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.waitForConnection.mockResolvedValue({
        id: 'ca_123',
        appName: 'github',
        status: 'ACTIVE',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-02',
      });

      const conn = await composioService.waitForConnection('ca_123', 30);
      expect(conn.id).toBe('ca_123');
      expect(conn.appName).toBe('github');
      expect(conn.status).toBe('ACTIVE');
      // F753: the SDK timeout is in milliseconds.
      expect(mockComposioInstance.connectedAccounts.waitForConnection).toHaveBeenCalledWith(
        'ca_123',
        30_000
      );
    });

    it('uses connectedAccountId as fallback id when result has no id', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.waitForConnection.mockResolvedValue({
        appName: 'slack',
        status: 'ACTIVE',
      });

      const conn = await composioService.waitForConnection('ca_fallback');
      expect(conn.id).toBe('ca_fallback');
    });
  });

  // ========================================================================
  // getConnection
  // ========================================================================

  describe('getConnection', () => {
    // F753: a plain read that reports non-ACTIVE statuses instead of throwing.
    it('reads a single connected account without waiting', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.get.mockResolvedValue({
        id: 'ca_1',
        toolkit: { slug: 'gmail' },
        status: 'INITIATED',
        createdAt: '2026-01-01',
      });

      const conn = await composioService.getConnection('ca_1');
      expect(conn).toEqual({
        id: 'ca_1',
        appName: 'gmail',
        status: 'INITIATED',
        createdAt: '2026-01-01',
        updatedAt: undefined,
      });
      expect(mockComposioInstance.connectedAccounts.get).toHaveBeenCalledWith('ca_1');
      expect(mockComposioInstance.connectedAccounts.waitForConnection).not.toHaveBeenCalled();
    });
  });

  // ========================================================================
  // client cache vs API key (F755)
  // ========================================================================

  describe('client cache follows the configured API key', () => {
    it('rebuilds the SDK client when the key changes, reuses it otherwise', async () => {
      composioCtorKeys.length = 0;
      mockComposioInstance.connectedAccounts.list.mockResolvedValue({ items: [] });

      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key-old');
      await composioService.getConnections('user1');
      await composioService.getConnections('user1');
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key-new');
      await composioService.getConnections('user1');

      expect(composioCtorKeys).toEqual(['comp-key-old', 'comp-key-new']);
    });

    it('does not serve the apps cache across a key change', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key-old');
      mockComposioInstance.toolkits.get.mockResolvedValueOnce([{ slug: 'gmail', name: 'Gmail' }]);
      expect((await composioService.getAvailableApps()).map((a) => a.slug)).toEqual(['gmail']);

      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key-new');
      mockComposioInstance.toolkits.get.mockResolvedValueOnce([{ slug: 'slack', name: 'Slack' }]);
      expect((await composioService.getAvailableApps()).map((a) => a.slug)).toEqual(['slack']);
    });
  });

  // ========================================================================
  // refreshConnection
  // ========================================================================

  describe('refreshConnection', () => {
    it('refreshes and returns updated connection', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.refresh.mockResolvedValue({
        id: 'ca_123',
        appName: 'github',
        status: 'ACTIVE',
      });

      const conn = await composioService.refreshConnection('ca_123');
      expect(conn.id).toBe('ca_123');
      expect(conn.status).toBe('ACTIVE');
      expect(mockComposioInstance.connectedAccounts.refresh).toHaveBeenCalledWith('ca_123');
    });

    it('uses connectionId as fallback when result has no id', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.refresh.mockResolvedValue({
        toolkit: 'slack',
        status: 'ACTIVE',
      });

      const conn = await composioService.refreshConnection('ca_fallback');
      expect(conn.id).toBe('ca_fallback');
    });
  });

  // ========================================================================
  // Error handling
  // ========================================================================

  describe('error handling', () => {
    it('throws when API key not configured', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue(undefined);
      await expect(composioService.getAvailableApps()).rejects.toThrow(
        'Composio API key not configured'
      );
    });

    it('re-uses cached client on second method call', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.toolkits.get.mockResolvedValue([]);

      // First call initializes client
      await composioService.getAvailableApps();
      // Second call (after cache cleared) should reuse the client
      composioService.resetClient();
      mockComposioInstance.toolkits.get.mockResolvedValue([]);
      // Re-init client for second fetch
      await composioService.getAvailableApps();
      // Verify SDK was called both times (both fetches hit SDK)
      expect(mockComposioInstance.toolkits.get).toHaveBeenCalledTimes(2);
    });
  });

  // ========================================================================
  // getAvailableApps — object categories
  // ========================================================================

  describe('getAvailableApps — edge cases', () => {
    it('maps category objects to their name or slug', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.toolkits.get.mockResolvedValue([
        {
          slug: 'notion',
          name: 'Notion',
          meta: {
            // categories as objects (SDK may return objects instead of strings)
            categories: [
              { name: 'Productivity', slug: 'productivity' }, // → uses name
              { slug: 'collaboration' }, // → uses slug (no name)
            ],
          },
        },
      ]);

      const apps = await composioService.getAvailableApps();
      expect(apps[0]!.categories).toEqual(['Productivity', 'collaboration']);
    });
  });

  // ========================================================================
  // searchActions — toolkit fallback
  // ========================================================================

  describe('searchActions — toolkit fallback', () => {
    it('uses toolkit field when appName is missing', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.tools.getRawComposioTools.mockResolvedValue({
        items: [
          {
            slug: 'ACTION_X',
            name: 'Action X',
            description: 'does something',
            // No appName — only toolkit field
            toolkit: 'myapp',
          },
        ],
      });

      const actions = await composioService.searchActions('something');
      expect(actions[0]!.appName).toBe('myapp');
    });
  });

  // ========================================================================
  // toStr — edge cases (exercised via connection mapping)
  // ========================================================================

  describe('toStr edge cases', () => {
    it('extracts id field from connection object when name/slug/key not present', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.list.mockResolvedValue({
        items: [{ nanoid: 'n1', appName: { id: 'myapp-id' }, status: 'ACTIVE' }],
      });

      const connections = await composioService.getConnections('user1');
      expect(connections[0]!.appName).toBe('myapp-id');
    });

    it('falls back to connection nanoid when id missing', async () => {
      mockConfigServicesRepo.getFieldValue.mockReturnValue('comp-key');
      mockComposioInstance.connectedAccounts.list.mockResolvedValue({
        items: [{ nanoid: 'nano-123', status: 'ACTIVE', appName: 'app' }],
      });

      const connections = await composioService.getConnections('user1');
      expect(connections[0]!.id).toBe('nano-123');
    });
  });
});
