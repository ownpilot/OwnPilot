import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WebSocket, RawData } from 'ws';
import { SignJWT } from 'jose';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockSessionManager = {
  count: 0,
  create: vi.fn(() => ({ id: 'session-1' })),
  send: vi.fn(() => true),
  touch: vi.fn(),
  consumeRateLimit: vi.fn(() => true),
  removeBySocket: vi.fn(),
  broadcast: vi.fn(() => 3),
  cleanup: vi.fn(() => 0),
  get: vi.fn(),
};

const mockClientHandler = {
  handle: vi.fn(),
  has: vi.fn(() => true),
  process: vi.fn(() => Promise.resolve()),
};

const mockWss = {
  on: vi.fn(),
  clients: new Set<WebSocket>(),
  close: vi.fn((cb?: (err?: Error) => void) => cb?.()),
  handleUpgrade: vi.fn(),
  emit: vi.fn(),
};

/** Mock event system for setupLegacyEventForwarding */
const mockEventSystem = {
  onPattern: vi.fn(() => () => {}),
  on: vi.fn(() => () => {}),
  onAny: vi.fn(() => () => {}),
};

/** Mock EventBusBridge instance */
const mockEventBridgeInst = {
  start: vi.fn(),
  stop: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  publish: vi.fn(),
};

/** Mock coding agent session manager */
const mockCodingAgentSessions = {
  writeToSession: vi.fn(),
  resizeSession: vi.fn(),
  subscribe: vi.fn(),
};

/** Captures WebSocketServer constructor options (e.g. handleProtocols) per instantiation */
const mockWssCtorOptions: unknown[] = [];

// Use class mocks so `new` works correctly
vi.mock('ws', () => {
  class MockWebSocketServer {
    on = mockWss.on;
    clients = mockWss.clients;
    close = mockWss.close;
    handleUpgrade = mockWss.handleUpgrade;
    emit = mockWss.emit;
    constructor(options?: unknown) {
      mockWssCtorOptions.push(options);
    }
  }
  return { WebSocketServer: MockWebSocketServer };
});

vi.mock('./session.js', () => ({
  sessionManager: mockSessionManager,
}));

vi.mock('./events.js', () => {
  class MockClientEventHandler {
    handle = mockClientHandler.handle;
    has = mockClientHandler.has;
    process = mockClientHandler.process;
  }
  return { ClientEventHandler: MockClientEventHandler };
});

vi.mock('@ownpilot/core/events', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getEventSystem: vi.fn(() => mockEventSystem),
  };
});

vi.mock('../routes/helpers.js', () => ({
  getErrorMessage: vi.fn((e: unknown) => (e instanceof Error ? e.message : 'Unknown error')),
}));

vi.mock('../config/defaults.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    WS_PORT: 8081,
    WS_HEARTBEAT_INTERVAL_MS: 30000,
    WS_SESSION_TIMEOUT_MS: 300000,
    WS_MAX_PAYLOAD_BYTES: 1048576,
    WS_MAX_CONNECTIONS: 100,
    WS_READY_STATE_OPEN: 1,
  };
});

vi.mock('./event-bridge.js', () => ({
  EventBusBridge: vi.fn(function () {
    return mockEventBridgeInst;
  }),
  setEventBusBridge: vi.fn(),
}));

vi.mock('../services/coding-agent/sessions.js', () => ({
  getCodingAgentSessionManager: vi.fn(() => mockCodingAgentSessions),
}));

vi.mock('./webchat-handler.js', () => ({
  handleWebChatMessage: vi.fn(),
}));

vi.mock('../services/ui-session.js', () => ({
  validateSession: vi.fn(() => false),
  isPasswordConfigured: vi.fn(() => false),
}));

import { validateSession, isPasswordConfigured } from '../services/ui-session.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockSocket(readyState = 1): WebSocket {
  return {
    readyState,
    on: vi.fn(),
    close: vi.fn(),
    ping: vi.fn(),
    send: vi.fn(),
  } as unknown as WebSocket;
}

function createMockRequest(
  url = '/',
  headers: Record<string, string> = {},
  remoteAddress = '127.0.0.1'
): {
  url: string;
  headers: Record<string, string>;
  socket: { remoteAddress: string };
} {
  // Default to a localhost Origin so the WS Origin guard accepts test traffic.
  // Tests that need to simulate a missing Origin header should pass
  // `{ origin: '' }` explicitly.
  const merged: Record<string, string> = {
    host: 'localhost',
    origin: 'http://localhost:8199',
    ...headers,
  };
  // Allow callers to drop the Origin by passing an empty string.
  if (merged.origin === '') delete merged.origin;
  return {
    url,
    headers: merged,
    socket: { remoteAddress },
  };
}

/**
 * After gateway.start() or gateway.attachToServer(), extract the 'connection'
 * handler registered on mockWss.
 */
function getConnectionHandler(): (socket: WebSocket, request: unknown) => Promise<void> {
  const call = mockWss.on.mock.calls.find((c: unknown[]) => c[0] === 'connection');
  if (!call) throw new Error('connection handler not registered');
  return call[1] as (socket: WebSocket, request: unknown) => Promise<void>;
}

/**
 * Given a mock socket that went through handleConnection, extract the
 * handler registered for the given event name.
 */
function getSocketHandler(socket: WebSocket, event: string): (...args: unknown[]) => void {
  const onCalls = (socket.on as ReturnType<typeof vi.fn>).mock.calls;
  const call = onCalls.find((c: unknown[]) => c[0] === event);
  if (!call) throw new Error(`${event} handler not registered on socket`);
  return call[1] as (...args: unknown[]) => void;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('WSGateway', () => {
  let WSGateway: typeof import('./server.js').WSGateway;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    // Reset mock defaults
    mockSessionManager.count = 0;
    mockSessionManager.create.mockReturnValue({ id: 'session-1' });
    mockSessionManager.send.mockReturnValue(true);
    mockSessionManager.consumeRateLimit.mockReturnValue(true);
    mockSessionManager.broadcast.mockReturnValue(3);
    mockSessionManager.cleanup.mockReturnValue(0);
    mockClientHandler.has.mockReturnValue(true);
    mockClientHandler.process.mockReturnValue(Promise.resolve());
    mockWss.on.mockClear();
    mockWss.clients.clear();
    mockWssCtorOptions.length = 0;
    mockWss.close.mockImplementation((cb?: (err?: Error) => void) => cb?.());
    delete process.env.API_KEYS;
    vi.mocked(isPasswordConfigured).mockReturnValue(false);
    vi.mocked(validateSession).mockResolvedValue(false);

    // Restore channel service defaults

    // Re-import to get a fresh module
    const mod = await import('./server.js');
    WSGateway = mod.WSGateway;

    // Clear auth rate limiter state between tests
    mod.resetAuthRateLimit();
    // Clear resolved WS auth so each test starts on the env-fallback default.
    mod.resetWsAuthConfig();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.API_KEYS;
  });

  // =========================================================================
  // Constructor & Config
  // =========================================================================
  describe('constructor', () => {
    it('uses default config when none provided', () => {
      const gw = new WSGateway();
      expect(gw).toBeDefined();
      expect(gw.connectionCount).toBe(0);
    });

    it('merges custom config with defaults', async () => {
      const gw = new WSGateway({ port: 9999, maxConnections: 5 });
      expect(gw).toBeDefined();
      // Custom maxConnections = 5, so when count >= 5, connections rejected
      mockSessionManager.count = 5;
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      await handler(socket, createMockRequest('/'));

      expect(socket.close).toHaveBeenCalledWith(1013, 'Maximum connections reached');
    });
  });

  // =========================================================================
  // validateWsAuth (tested through handleConnection)
  // =========================================================================
  describe('validateWsAuth (via handleConnection)', () => {
    it('allows connection when no API_KEYS configured', async () => {
      delete process.env.API_KEYS;
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/?token=anything');

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(socket.close).not.toHaveBeenCalled();
    });

    it('rejects connection when API_KEYS set but no token', async () => {
      process.env.API_KEYS = 'secret-key-1,secret-key-2';
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Authentication required');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    // WS-AUTH-SOURCE: keys resolved from the DB/UI reach the WS layer via
    // setWsAuthConfig, NOT process.env.API_KEYS. These prove the WS path now
    // enforces those keys even when env is empty (the bug: env-only read left
    // /ws open while HTTP was protected by the same DB keys).
    it('enforces DB-sourced keys from setWsAuthConfig when env API_KEYS is empty', async () => {
      delete process.env.API_KEYS;
      const mod = await import('./server.js');
      mod.setWsAuthConfig({ type: 'api-key', apiKeys: ['db-key-1', 'db-key-2'] });
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      // No token offered → must be rejected (previously env-empty meant "open").
      const request = createMockRequest('/');

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Authentication required');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('accepts a valid DB-sourced key (Authorization header) with env API_KEYS empty', async () => {
      delete process.env.API_KEYS;
      const mod = await import('./server.js');
      mod.setWsAuthConfig({ type: 'api-key', apiKeys: ['db-key-1', 'db-key-2'] });
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', { authorization: 'Bearer db-key-2' });

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(socket.close).not.toHaveBeenCalled();
    });

    it.each([
      ['this computer only', true],
      ['the network', false],
    ])('without any API key, a server for %s lets a client in: %s', async (_who, localOnly) => {
      delete process.env.API_KEYS;
      const mod = await import('./server.js');
      mod.setWsAuthConfig({ type: 'api-key', apiKeys: [], localOnly });
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledTimes(localOnly ? 1 : 0);
      expect(socket.close).toHaveBeenCalledTimes(localOnly ? 0 : 1);
    });

    it('treats type "none" from setWsAuthConfig as auth-disabled (allows connection)', async () => {
      delete process.env.API_KEYS;
      const mod = await import('./server.js');
      mod.setWsAuthConfig({ type: 'none', apiKeys: [] });
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(socket.close).not.toHaveBeenCalled();
    });

    it('rejects passwordless JWT WebSocket connections without a token', async () => {
      const mod = await import('./server.js');
      mod.setWsAuthConfig({ type: 'jwt', jwtSecret: 's'.repeat(64) });
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      await handler(socket, createMockRequest('/'));

      expect(socket.close).toHaveBeenCalledWith(1008, 'Authentication required');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('accepts a valid JWT on a passwordless WebSocket gateway', async () => {
      const secret = 's'.repeat(64);
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject('ws-user')
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(new TextEncoder().encode(secret));
      const mod = await import('./server.js');
      mod.setWsAuthConfig({ type: 'jwt', jwtSecret: secret });
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      await handler(socket, createMockRequest('/', { authorization: `Bearer ${token}` }));

      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(socket.close).not.toHaveBeenCalled();
    });

    // Query-param token tests (deprecated, gated behind WS_ALLOW_QUERY_TOKEN)
    it('accepts connection with valid query-param token when WS_ALLOW_QUERY_TOKEN=true', async () => {
      process.env.WS_ALLOW_QUERY_TOKEN = 'true';
      process.env.API_KEYS = 'key-alpha,key-beta';
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/?token=key-beta');

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(socket.close).not.toHaveBeenCalled();
      delete process.env.WS_ALLOW_QUERY_TOKEN;
    });

    it('rejects connection with query-param token when WS_ALLOW_QUERY_TOKEN is not set', async () => {
      process.env.API_KEYS = 'key-alpha,key-beta';
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/?token=key-beta');

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Authentication required');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('accepts connection with valid UI session cookie', async () => {
      vi.mocked(validateSession).mockResolvedValueOnce(true);
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', {
        cookie: 'ownpilot_ui_session=valid-session-token',
      });

      await handler(socket, request);

      expect(validateSession).toHaveBeenCalledWith('valid-session-token');
      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(socket.close).not.toHaveBeenCalled();
    });

    it('rejects UI session tokens passed in the WebSocket query string', async () => {
      vi.mocked(isPasswordConfigured).mockReturnValue(true);
      vi.mocked(validateSession).mockResolvedValueOnce(true);
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/?token=valid-session-token');

      await handler(socket, request);

      expect(validateSession).not.toHaveBeenCalled();
      expect(socket.close).toHaveBeenCalledWith(1008, 'Authentication required');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('rejects connection with invalid token', async () => {
      process.env.API_KEYS = 'key-alpha,key-beta';
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/?token=wrong-key');

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Authentication required');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('accepts connection with valid token in Authorization Bearer header', async () => {
      process.env.API_KEYS = 'key-alpha,key-beta';
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', { authorization: 'Bearer key-alpha' });

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(socket.close).not.toHaveBeenCalled();
    });

    it('rejects connection with invalid Bearer token', async () => {
      process.env.API_KEYS = 'key-alpha,key-beta';
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', { authorization: 'Bearer wrong-key' });

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Authentication required');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('accepts connection with valid token via ownpilot.auth subprotocol', async () => {
      process.env.API_KEYS = 'key-alpha,key-beta';
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const encoded = Buffer.from('key-beta', 'utf-8').toString('base64url');
      const request = createMockRequest('/', {
        'sec-websocket-protocol': `ownpilot, ownpilot.auth.${encoded}`,
      });

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(socket.close).not.toHaveBeenCalled();
    });

    it('rejects connection with wrong token via ownpilot.auth subprotocol', async () => {
      process.env.API_KEYS = 'key-alpha,key-beta';
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const encoded = Buffer.from('wrong-key', 'utf-8').toString('base64url');
      const request = createMockRequest('/', {
        'sec-websocket-protocol': `ownpilot, ownpilot.auth.${encoded}`,
      });

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Authentication required');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // handleProtocols (subprotocol selection — never echo the auth token back)
  // =========================================================================
  describe('handleProtocols', () => {
    it('selects the non-auth protocol so the bearer token is not echoed', () => {
      const gw = new WSGateway();
      gw.start();

      const options = mockWssCtorOptions.at(-1) as {
        handleProtocols: (protocols: Set<string>) => string | false;
      };
      expect(typeof options.handleProtocols).toBe('function');
      expect(options.handleProtocols(new Set(['ownpilot', 'ownpilot.auth.abc']))).toBe('ownpilot');
      // Auth-only offer: echo it so spec-compliant clients complete the handshake
      expect(options.handleProtocols(new Set(['ownpilot.auth.abc']))).toBe('ownpilot.auth.abc');
      expect(options.handleProtocols(new Set())).toBe(false);
    });
  });

  // =========================================================================
  // isOriginAllowed (tested through handleConnection)
  // =========================================================================
  describe('isOriginAllowed (via handleConnection)', () => {
    it('rejects non-localhost origin when no restrictions configured (localhost-only fallback)', async () => {
      const gw = new WSGateway({ allowedOrigins: [] });
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', {
        origin: 'http://evil.example.com',
      });

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Origin not allowed');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('allows localhost origin when no restrictions configured (default fallback)', async () => {
      const gw = new WSGateway({ allowedOrigins: [] });
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', {
        origin: 'http://localhost:8199',
      });

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalled();
      expect(socket.close).not.toHaveBeenCalled();
    });

    it.each([
      ['https://localhost:9443', true], // WS-001: served over TLS on its own port
      ['http://127.0.0.1:9443', true],
      ['http://localhost:9444', false],
    ])('on port 9443, %s is the origin of the gateway itself: %s', async (origin, own) => {
      const gw = new WSGateway({ allowedOrigins: [] });
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', { origin });
      Object.assign(request.socket, { localPort: 9443 });

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledTimes(own ? 1 : 0);
      expect(socket.close).toHaveBeenCalledTimes(own ? 0 : 1);
    });

    it.each([
      ['http://192.168.1.5:9000', '192.168.1.5:9000', 'api-key', false, true],
      ['https://pilot.example.com', 'Pilot.example.com', 'jwt', false, true],
      ['http://evil.example.com', '192.168.1.5:9000', 'api-key', false, false],
      ['http://192.168.1.5:9001', '192.168.1.5:9000', 'api-key', false, false],
      ['null', '192.168.1.5:9000', 'api-key', false, false],
      // No login needed: a site that points its name at this computer must not get in.
      ['http://rebound.example.com', 'rebound.example.com', 'api-key', true, false],
      ['http://rebound.example.com', 'rebound.example.com', 'none', false, false],
    ] as const)(
      'a page of %s on host %s with auth %s, local only %s: %s',
      async (origin, host, type, localOnly, allowed) => {
        const mod = await import('./server.js');
        mod.setWsAuthConfig({ type, localOnly });
        const gw = new WSGateway({ allowedOrigins: [] });
        gw.start();
        const socket = createMockSocket();
        await getConnectionHandler()(socket, createMockRequest('/', { origin, host }));
        const refused = socket.close.mock.calls.some((call) => call[1] === 'Origin not allowed');
        expect(refused).toBe(!allowed);
      }
    );

    it('rejects when no origin header even with empty allowlist (CSWSH defense)', async () => {
      const gw = new WSGateway({ allowedOrigins: [] });
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      // Explicit empty Origin to simulate a non-browser / cross-origin attacker.
      const request = createMockRequest('/', { origin: '' });

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Origin not allowed');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('rejects connection when origin not in allowedOrigins', async () => {
      const gw = new WSGateway({
        allowedOrigins: ['http://localhost:8199'],
      });
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', {
        origin: 'http://evil.example.com',
      });

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Origin not allowed');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('accepts connection when origin matches allowedOrigins', async () => {
      const gw = new WSGateway({
        allowedOrigins: ['http://localhost:8199', 'http://localhost:3000'],
      });
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/', {
        origin: 'http://localhost:3000',
      });

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalled();
      expect(socket.close).not.toHaveBeenCalled();
    });

    it('rejects when restrictions configured but no origin header', async () => {
      const gw = new WSGateway({
        allowedOrigins: ['http://localhost:8199'],
      });
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      // No origin header
      const request = createMockRequest('/', { origin: '' });

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1008, 'Origin not allowed');
    });
  });

  // =========================================================================
  // handleConnection
  // =========================================================================
  describe('handleConnection', () => {
    it('rejects when max connections reached (closes with 1013)', async () => {
      mockSessionManager.count = 100;
      const gw = new WSGateway({ maxConnections: 100 });
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');

      await handler(socket, request);

      expect(socket.close).toHaveBeenCalledWith(1013, 'Maximum connections reached');
      expect(mockSessionManager.create).not.toHaveBeenCalled();
    });

    it('creates session and sends connection:ready on success', async () => {
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');

      await handler(socket, request);

      expect(mockSessionManager.create).toHaveBeenCalledWith(socket);
      expect(mockSessionManager.send).toHaveBeenCalledWith('session-1', 'connection:ready', {
        sessionId: 'session-1',
      });
    });

    it('sets up message, close, error, pong handlers on socket', async () => {
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');

      await handler(socket, request);

      const onCalls = (socket.on as ReturnType<typeof vi.fn>).mock.calls;
      const events = onCalls.map((c: unknown[]) => c[0]);

      expect(events).toContain('message');
      expect(events).toContain('close');
      expect(events).toContain('error');
      expect(events).toContain('pong');
    });

    it('close handler removes session by socket', async () => {
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');
      await handler(socket, request);

      const closeHandler = getSocketHandler(socket, 'close');
      closeHandler(1000, Buffer.from('normal'));

      expect(mockSessionManager.removeBySocket).toHaveBeenCalledWith(socket);
    });

    it('pong handler touches session', async () => {
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');
      await handler(socket, request);

      const pongHandler = getSocketHandler(socket, 'pong');
      pongHandler();

      expect(mockSessionManager.touch).toHaveBeenCalledWith('session-1');
    });
  });

  // =========================================================================
  // handleMessage
  // =========================================================================
  describe('handleMessage (via socket message handler)', () => {
    async function setupAndGetMessageHandler(): Promise<(data: RawData) => void> {
      const gw = new WSGateway();
      gw.start();

      const connectionHandler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');
      await connectionHandler(socket, request);

      return getSocketHandler(socket, 'message') as (data: RawData) => void;
    }

    it('rate limits when tokens exhausted (sends RATE_LIMITED error)', async () => {
      mockSessionManager.consumeRateLimit.mockReturnValue(false);
      const messageHandler = await setupAndGetMessageHandler();

      messageHandler(
        Buffer.from(JSON.stringify({ type: 'session:pong', payload: { timestamp: 1 } }))
      );

      expect(mockSessionManager.send).toHaveBeenCalledWith('session-1', 'connection:error', {
        code: 'RATE_LIMITED',
        message: 'Too many messages, slow down',
      });
    });

    it('sends PARSE_ERROR on invalid JSON', async () => {
      const messageHandler = await setupAndGetMessageHandler();

      messageHandler(Buffer.from('not valid json!!!'));

      expect(mockSessionManager.send).toHaveBeenCalledWith('session-1', 'connection:error', {
        code: 'PARSE_ERROR',
        message: 'Invalid JSON message',
      });
    });

    it('sends INVALID_MESSAGE when type is missing', async () => {
      const messageHandler = await setupAndGetMessageHandler();

      messageHandler(Buffer.from(JSON.stringify({ payload: { content: 'hi' } })));

      expect(mockSessionManager.send).toHaveBeenCalledWith('session-1', 'connection:error', {
        code: 'INVALID_MESSAGE',
        message: 'Message must have a type',
      });
    });

    it('sends INVALID_MESSAGE when type is not a string', async () => {
      const messageHandler = await setupAndGetMessageHandler();

      messageHandler(Buffer.from(JSON.stringify({ type: 123, payload: {} })));

      expect(mockSessionManager.send).toHaveBeenCalledWith('session-1', 'connection:error', {
        code: 'INVALID_MESSAGE',
        message: 'Message must have a type',
      });
    });

    it('sends UNKNOWN_EVENT for a type without a handler', async () => {
      mockClientHandler.has.mockReturnValue(false);
      const messageHandler = await setupAndGetMessageHandler();

      messageHandler(
        Buffer.from(
          JSON.stringify({
            type: 'invalid:event',
            payload: {},
          })
        )
      );

      expect(mockSessionManager.send).toHaveBeenCalledWith('session-1', 'connection:error', {
        code: 'UNKNOWN_EVENT',
        message: 'Unknown event type',
      });
    });

    it('processes valid events through clientHandler', async () => {
      const messageHandler = await setupAndGetMessageHandler();

      const payload = { pattern: 'claw.*' };
      messageHandler(Buffer.from(JSON.stringify({ type: 'event:subscribe', payload })));

      expect(mockClientHandler.has).toHaveBeenCalledWith('event:subscribe');
      expect(mockClientHandler.process).toHaveBeenCalledWith(
        'event:subscribe',
        payload,
        'session-1'
      );
    });

    it('touches session on valid message', async () => {
      const messageHandler = await setupAndGetMessageHandler();

      // Clear any prior calls from connection setup
      mockSessionManager.touch.mockClear();

      messageHandler(
        Buffer.from(JSON.stringify({ type: 'session:pong', payload: { timestamp: 1 } }))
      );

      expect(mockSessionManager.touch).toHaveBeenCalledWith('session-1');
    });
  });

  // =========================================================================
  // start / stop
  // =========================================================================
  describe('start', () => {
    it('creates WebSocketServer and sets up server', () => {
      const gw = new WSGateway();
      gw.start();

      // Verify setupServer was called (connection + error handlers registered)
      const registeredEvents = mockWss.on.mock.calls.map((c: unknown[]) => c[0]);
      expect(registeredEvents).toContain('connection');
      expect(registeredEvents).toContain('error');
    });

    it('throws if already running', () => {
      const gw = new WSGateway();
      gw.start();

      expect(() => gw.start()).toThrow('WebSocket server already running');
    });

    it('registers connection and error handlers on wss', () => {
      const gw = new WSGateway();
      gw.start();

      const registeredEvents = mockWss.on.mock.calls.map((c: unknown[]) => c[0]);
      expect(registeredEvents).toContain('connection');
      expect(registeredEvents).toContain('error');
    });

    it('starts heartbeat and cleanup timers', () => {
      const gw = new WSGateway({
        heartbeatInterval: 5000,
        sessionTimeout: 10000,
      });
      gw.start();

      // Trigger heartbeat -- add a socket to clients set for verification
      const mockSocket = createMockSocket();
      mockWss.clients.add(mockSocket as WebSocket);

      vi.advanceTimersByTime(5000);

      expect(mockSocket.ping).toHaveBeenCalled();

      // Trigger cleanup (sessionTimeout / 2 = 5000ms)
      vi.advanceTimersByTime(5000);

      expect(mockSessionManager.cleanup).toHaveBeenCalledWith(10000);

      mockWss.clients.delete(mockSocket as WebSocket);
    });
  });

  describe('stop', () => {
    it('clears timers and closes server', async () => {
      const gw = new WSGateway();
      gw.start();

      await gw.stop();

      expect(mockWss.close).toHaveBeenCalled();
    });

    it('resolves even if no server running', async () => {
      const gw = new WSGateway();
      // Never started
      await expect(gw.stop()).resolves.toBeUndefined();
    });

    it('closes all connected clients on stop', async () => {
      const gw = new WSGateway();
      gw.start();

      const socket1 = createMockSocket();
      const socket2 = createMockSocket();
      mockWss.clients.add(socket1 as WebSocket);
      mockWss.clients.add(socket2 as WebSocket);

      await gw.stop();

      expect(socket1.close).toHaveBeenCalledWith(1001, 'Server shutting down');
      expect(socket2.close).toHaveBeenCalledWith(1001, 'Server shutting down');

      mockWss.clients.clear();
    });

    it('rejects if wss.close returns an error', async () => {
      const gw = new WSGateway();
      gw.start();

      const closeError = new Error('close failed');
      mockWss.close.mockImplementation((cb?: (err?: Error) => void) => cb?.(closeError));

      await expect(gw.stop()).rejects.toThrow('close failed');

      // Reset for other tests
      mockWss.close.mockImplementation((cb?: (err?: Error) => void) => cb?.());
    });

    it('does not fire heartbeat after stop', async () => {
      const gw = new WSGateway({ heartbeatInterval: 1000 });
      gw.start();

      const mockSocket = createMockSocket();
      mockWss.clients.add(mockSocket as WebSocket);

      await gw.stop();

      // Clear any pings from before stop
      (mockSocket.ping as ReturnType<typeof vi.fn>).mockClear();

      // Advance past heartbeat interval
      vi.advanceTimersByTime(2000);

      expect(mockSocket.ping).not.toHaveBeenCalled();

      mockWss.clients.clear();
    });
  });

  // =========================================================================
  // attachToServer
  // =========================================================================
  describe('attachToServer', () => {
    it('creates a noServer WebSocketServer and registers upgrade handler', () => {
      const gw = new WSGateway();
      const mockHttpServer = {
        on: vi.fn(),
        removeListener: vi.fn(),
      };

      gw.attachToServer(mockHttpServer as unknown as import('node:http').Server);

      expect(mockHttpServer.on).toHaveBeenCalledWith('upgrade', expect.any(Function));
      // Also sets up connection/error handlers on wss
      const registeredEvents = mockWss.on.mock.calls.map((c: unknown[]) => c[0]);
      expect(registeredEvents).toContain('connection');
    });

    it('throws if already running', () => {
      const gw = new WSGateway();
      gw.start();

      const mockHttpServer = { on: vi.fn(), removeListener: vi.fn() };
      expect(() =>
        gw.attachToServer(mockHttpServer as unknown as import('node:http').Server)
      ).toThrow('WebSocket server already running');
    });

    it('removes upgrade handler on stop', async () => {
      const gw = new WSGateway();
      const mockHttpServer = {
        on: vi.fn(),
        removeListener: vi.fn(),
      };

      gw.attachToServer(mockHttpServer as unknown as import('node:http').Server);

      await gw.stop();

      expect(mockHttpServer.removeListener).toHaveBeenCalledWith('upgrade', expect.any(Function));
    });
  });

  // =========================================================================
  // broadcast / send / connectionCount
  // =========================================================================
  describe('broadcast', () => {
    it('delegates to sessionManager.broadcast', () => {
      const gw = new WSGateway();
      const payload = { sessionId: 'test-session' };

      const count = gw.broadcast('connection:ready', payload);

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith('connection:ready', payload);
      expect(count).toBe(3);
    });
  });

  describe('send', () => {
    it('delegates to sessionManager.send', () => {
      const gw = new WSGateway();
      const payload = { sessionId: 'test-session' };

      const result = gw.send('sess-1', 'connection:ready', payload);

      expect(mockSessionManager.send).toHaveBeenCalledWith('sess-1', 'connection:ready', payload);
      expect(result).toBe(true);
    });
  });

  describe('connectionCount', () => {
    it('returns sessionManager.count', () => {
      mockSessionManager.count = 42;
      const gw = new WSGateway();

      expect(gw.connectionCount).toBe(42);
    });
  });

  // =========================================================================
  // heartbeat
  // =========================================================================
  describe('heartbeat', () => {
    it('pings only sockets with readyState 1', () => {
      const gw = new WSGateway({ heartbeatInterval: 1000 });
      gw.start();

      const openSocket = createMockSocket(1);
      const closedSocket = createMockSocket(3);
      mockWss.clients.add(openSocket as WebSocket);
      mockWss.clients.add(closedSocket as WebSocket);

      vi.advanceTimersByTime(1000);

      expect(openSocket.ping).toHaveBeenCalled();
      expect(closedSocket.ping).not.toHaveBeenCalled();

      mockWss.clients.clear();
    });
  });

  // =========================================================================
  // setupClientHandlers (tested via handler registration and invocation)
  // =========================================================================
  describe('setupClientHandlers', () => {
    it('registers handlers for all expected event types', () => {
      const _gw = new WSGateway();

      // clientHandler.handle is called once per event type in the constructor
      const registeredTypes = mockClientHandler.handle.mock.calls.map((call: unknown[]) => call[0]);

      expect(registeredTypes.sort()).toEqual([
        'coding-agent:input',
        'coding-agent:resize',
        'coding-agent:subscribe',
        'event:publish',
        'event:subscribe',
        'event:unsubscribe',
        'session:ping',
        'session:pong',
        'webchat:message',
      ]);
    });

    /**
     * Helper to extract a registered handler function for a given event type
     */
    function getRegisteredHandler(
      eventType: string
    ): (data: unknown, sessionId?: string) => Promise<void> {
      const call = mockClientHandler.handle.mock.calls.find((c: unknown[]) => c[0] === eventType);
      if (!call) throw new Error(`No handler registered for ${eventType}`);
      return call[1] as (data: unknown, sessionId?: string) => Promise<void>;
    }

    describe('session:ping handler', () => {
      it('sends connection:ping back', async () => {
        const _gw = new WSGateway();
        const handler = getRegisteredHandler('session:ping');

        await handler({}, 'session-1');

        expect(mockSessionManager.send).toHaveBeenCalledWith('session-1', 'connection:ping', {
          timestamp: expect.any(Number),
        });
      });
    });

    describe('session:pong handler', () => {
      it('does not error on pong', async () => {
        const _gw = new WSGateway();
        const handler = getRegisteredHandler('session:pong');

        // Should not throw
        await expect(handler({ timestamp: 1234 })).resolves.toBeUndefined();
      });
    });
  });

  // =========================================================================
  // attachToServer upgrade handler
  // =========================================================================
  describe('attachToServer upgrade handler', () => {
    function setupGatewayWithUpgrade(): {
      gw: InstanceType<typeof WSGateway>;
      upgradeHandler: (...args: unknown[]) => Promise<void>;
      mockHttpServer: { on: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    } {
      const gw = new WSGateway({ path: '/ws' });
      const mockHttpServer = { on: vi.fn(), removeListener: vi.fn() };
      gw.attachToServer(mockHttpServer as unknown as import('node:http').Server);

      const upgradeCall = mockHttpServer.on.mock.calls.find((c: unknown[]) => c[0] === 'upgrade');
      const upgradeHandler = upgradeCall![1] as (...args: unknown[]) => Promise<void>;

      return { gw, upgradeHandler, mockHttpServer };
    }

    it('handles upgrade for matching path', async () => {
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/ws',
        headers: { host: 'localhost' },
        socket: { remoteAddress: '127.0.0.1' },
      };
      const head = Buffer.from('');

      mockWss.handleUpgrade.mockImplementation(
        (_req: unknown, _sock: unknown, _head: unknown, cb: (ws: unknown) => void) => {
          cb({});
        }
      );

      await upgradeHandler(request, mockSocket, head);

      expect(mockWss.handleUpgrade).toHaveBeenCalled();
      expect(mockWss.emit).toHaveBeenCalledWith('connection', expect.anything(), request);
    });

    it('destroys socket for non-matching path', async () => {
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/other-path',
        headers: { host: 'localhost' },
        socket: { remoteAddress: '127.0.0.1' },
      };
      const head = Buffer.from('');

      await upgradeHandler(request, mockSocket, head);

      expect(mockSocket.destroy).toHaveBeenCalled();
      expect(mockWss.handleUpgrade).not.toHaveBeenCalled();
    });

    it('rejects upgrade when token is invalid and API_KEYS are set', async () => {
      process.env.API_KEYS = 'valid-key';
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/ws?token=wrong-key',
        headers: { host: 'localhost' },
        socket: { remoteAddress: '127.0.0.1' },
      };
      const head = Buffer.from('');

      await upgradeHandler(request, mockSocket, head);

      expect(mockSocket.write).toHaveBeenCalledWith('HTTP/1.1 401 Unauthorized\r\n\r\n');
      expect(mockSocket.destroy).toHaveBeenCalled();
      expect(mockWss.handleUpgrade).not.toHaveBeenCalled();
    });

    it('allows upgrade when valid Bearer token is provided', async () => {
      process.env.API_KEYS = 'valid-key';
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/ws',
        headers: { host: 'localhost', authorization: 'Bearer valid-key' },
        socket: { remoteAddress: '127.0.0.1' },
      };
      const head = Buffer.from('');

      mockWss.handleUpgrade.mockImplementation(
        (_req: unknown, _sock: unknown, _head: unknown, cb: (ws: unknown) => void) => {
          cb({});
        }
      );

      await upgradeHandler(request, mockSocket, head);

      expect(mockWss.handleUpgrade).toHaveBeenCalled();
      expect(mockSocket.write).not.toHaveBeenCalled();
    });

    it('allows upgrade when valid UI session cookie is provided', async () => {
      vi.mocked(validateSession).mockResolvedValueOnce(true);
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/ws',
        headers: { host: 'localhost', cookie: 'ownpilot_ui_session=valid-session-token' },
        socket: { remoteAddress: '127.0.0.1' },
      };
      const head = Buffer.from('');

      mockWss.handleUpgrade.mockImplementation(
        (_req: unknown, _sock: unknown, _head: unknown, cb: (ws: unknown) => void) => {
          cb({});
        }
      );

      await upgradeHandler(request, mockSocket, head);

      expect(validateSession).toHaveBeenCalledWith('valid-session-token');
      expect(mockWss.handleUpgrade).toHaveBeenCalled();
      expect(mockSocket.write).not.toHaveBeenCalled();
    });

    it('rejects upgrade when a UI session token is passed in the query string', async () => {
      vi.mocked(isPasswordConfigured).mockReturnValue(true);
      vi.mocked(validateSession).mockResolvedValueOnce(true);
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/ws?token=valid-session-token',
        headers: { host: 'localhost' },
        socket: { remoteAddress: '127.0.0.1' },
      };
      const head = Buffer.from('');

      await upgradeHandler(request, mockSocket, head);

      expect(validateSession).not.toHaveBeenCalled();
      expect(mockWss.handleUpgrade).not.toHaveBeenCalled();
      expect(mockSocket.write).toHaveBeenCalledWith('HTTP/1.1 401 Unauthorized\r\n\r\n');
      expect(mockSocket.destroy).toHaveBeenCalled();
    });

    // F152: every pre-upgrade failure must answer + destroy the socket. A throw
    // used to reject the async handler unhandled and leave the raw socket open.
    it('answers 400 and destroys the socket for a malformed Host header', async () => {
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/ws',
        headers: { host: 'a b' },
        socket: { remoteAddress: '1.2.3.4' },
      };

      await expect(upgradeHandler(request, mockSocket, Buffer.from(''))).resolves.toBeUndefined();

      expect(mockSocket.write).toHaveBeenCalledWith('HTTP/1.1 400 Bad Request\r\n\r\n');
      expect(mockSocket.destroy).toHaveBeenCalled();
      expect(mockWss.handleUpgrade).not.toHaveBeenCalled();
    });

    it('answers 503 and destroys the socket when the auth backend throws', async () => {
      // mockReset: drop any leaked mockResolvedValueOnce queue from earlier tests
      vi.mocked(validateSession).mockReset().mockRejectedValue(new Error('db down'));
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/ws',
        headers: { host: 'localhost', cookie: 'ownpilot_ui_session=tok' },
        socket: { remoteAddress: '127.0.0.1' },
      };

      await expect(upgradeHandler(request, mockSocket, Buffer.from(''))).resolves.toBeUndefined();

      expect(mockSocket.write).toHaveBeenCalledWith('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      expect(mockSocket.destroy).toHaveBeenCalled();
      expect(mockWss.handleUpgrade).not.toHaveBeenCalled();
    });

    it('treats a malformed %-escaped session cookie as absent (401, not a throw)', async () => {
      process.env.API_KEYS = 'valid-key';
      const { upgradeHandler } = setupGatewayWithUpgrade();
      const mockSocket = { write: vi.fn(), destroy: vi.fn() };
      const request = {
        url: '/ws',
        headers: { host: 'localhost', cookie: 'ownpilot_ui_session=%E0%A4%A' },
        socket: { remoteAddress: '127.0.0.1' },
      };

      await expect(upgradeHandler(request, mockSocket, Buffer.from(''))).resolves.toBeUndefined();

      expect(validateSession).not.toHaveBeenCalled();
      expect(mockSocket.write).toHaveBeenCalledWith('HTTP/1.1 401 Unauthorized\r\n\r\n');
      expect(mockSocket.destroy).toHaveBeenCalled();
    });
  });

  // =========================================================================
  // handleMessage - handler error catching
  // =========================================================================
  describe('handleMessage handler error', () => {
    it('sends HANDLER_ERROR when clientHandler.process rejects', async () => {
      mockClientHandler.process.mockReturnValue(Promise.reject(new Error('Handler boom')));

      const gw = new WSGateway();
      gw.start();

      const connectionHandler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');
      await connectionHandler(socket, request);

      const messageHandler = getSocketHandler(socket, 'message') as (data: RawData) => void;
      mockSessionManager.send.mockClear();

      messageHandler(
        Buffer.from(JSON.stringify({ type: 'session:pong', payload: { timestamp: 1 } }))
      );

      // The error is caught asynchronously, so we need to wait
      await vi.advanceTimersByTimeAsync(0);

      expect(mockSessionManager.send).toHaveBeenCalledWith('session-1', 'connection:error', {
        code: 'HANDLER_ERROR',
        message: 'Failed to process event',
      });
    });
  });

  // =========================================================================
  // heartbeat with no wss (edge case)
  // =========================================================================
  describe('heartbeat edge cases', () => {
    it('skips heartbeat when wss is null (after stop)', async () => {
      const gw = new WSGateway({ heartbeatInterval: 1000 });
      gw.start();
      await gw.stop();

      // Should not throw when timer fires after stop
      vi.advanceTimersByTime(2000);
    });
  });

  // =========================================================================
  // socket error handler
  // =========================================================================
  describe('socket error handler', () => {
    it('handles socket error without crashing', async () => {
      const gw = new WSGateway();
      gw.start();

      const handler = getConnectionHandler();
      const socket = createMockSocket();
      const request = createMockRequest('/');
      await handler(socket, request);

      const errorHandler = getSocketHandler(socket, 'error');

      // Should not throw
      expect(() => errorHandler(new Error('socket error'))).not.toThrow();
    });
  });

  // =========================================================================
  // cleanup timer
  // =========================================================================
  describe('cleanup timer', () => {
    it('logs when stale sessions are cleaned up', () => {
      mockSessionManager.cleanup.mockReturnValue(3);
      const gw = new WSGateway({
        heartbeatInterval: 10000,
        sessionTimeout: 9000,
      });
      gw.start();

      // Cleanup interval = min(sessionTimeout / 3, 60000) = 3000
      vi.advanceTimersByTime(3000);

      expect(mockSessionManager.cleanup).toHaveBeenCalledWith(9000);
    });

    it('does not log when no sessions cleaned', () => {
      mockSessionManager.cleanup.mockReturnValue(0);
      const gw = new WSGateway({
        heartbeatInterval: 10000,
        sessionTimeout: 9000,
      });
      gw.start();

      vi.advanceTimersByTime(3000);

      // Still called, but returns 0
      expect(mockSessionManager.cleanup).toHaveBeenCalledWith(9000);
    });
  });

  // =========================================================================
  // isAuthRateLimited via handleConnection (standalone mode)
  // =========================================================================
  describe('isAuthRateLimited via handleConnection', () => {
    it('closes socket with 1008 Rate limited after 10 connections from same IP', () => {
      const gw = new WSGateway();
      gw.start();
      const handler = getConnectionHandler();

      // 10 successful connections from same IP fill the bucket
      for (let i = 0; i < 10; i++) {
        handler(createMockSocket(), createMockRequest('/', {}, '10.1.1.1'));
      }

      // 11th connection should be rate limited
      const socket = createMockSocket();
      handler(socket, createMockRequest('/', {}, '10.1.1.1'));

      expect(socket.close).toHaveBeenCalledWith(1008, 'Rate limited');
    });
  });

  // =========================================================================
  // isAuthRateLimited via attachToServer upgrade handler
  // =========================================================================
  describe('isAuthRateLimited via upgrade handler', () => {
    it('sends 429 and destroys socket when IP is rate limited', () => {
      const gw = new WSGateway({ path: '/ws' });
      const mockHttpServer = { on: vi.fn(), removeListener: vi.fn() };
      gw.attachToServer(mockHttpServer as unknown as import('node:http').Server);

      const upgradeCall = mockHttpServer.on.mock.calls.find((c: unknown[]) => c[0] === 'upgrade');
      const upgradeHandler = upgradeCall![1] as (...args: unknown[]) => void;

      const makeReq = () => ({
        url: '/ws',
        headers: { host: 'localhost' },
        socket: { remoteAddress: '10.1.1.2' },
      });

      // Fill rate limit bucket for this IP (10 calls)
      for (let i = 0; i < 10; i++) {
        upgradeHandler(makeReq(), { write: vi.fn(), destroy: vi.fn() }, Buffer.from(''));
      }

      // 11th is rate limited
      const rateLimitedSocket = { write: vi.fn(), destroy: vi.fn() };
      upgradeHandler(makeReq(), rateLimitedSocket, Buffer.from(''));

      expect(rateLimitedSocket.write).toHaveBeenCalledWith(
        'HTTP/1.1 429 Too Many Requests\r\n\r\n'
      );
      expect(rateLimitedSocket.destroy).toHaveBeenCalled();
    });
  });

  // =========================================================================
  // startEventBridge + setupLegacyEventForwarding
  // =========================================================================
  describe('startEventBridge', () => {
    it('starts EventBusBridge and registers legacy event handlers', () => {
      const gw = new WSGateway();
      gw.startEventBridge();

      expect(mockEventBridgeInst.start).toHaveBeenCalled();
      expect(mockEventSystem.onPattern).toHaveBeenCalled();
      expect(mockEventSystem.on).toHaveBeenCalled();
      expect(mockEventSystem.onAny).toHaveBeenCalled();
    });

    it('returns the same bridge on repeated calls (idempotent)', () => {
      const gw = new WSGateway();
      const bridge1 = gw.startEventBridge();
      const bridge2 = gw.startEventBridge();

      expect(bridge1).toBe(bridge2);
      expect(mockEventBridgeInst.start).toHaveBeenCalledTimes(1);
    });

    it('stops bridge and clears legacyUnsubs on stop()', async () => {
      const gw = new WSGateway();
      gw.start();
      gw.startEventBridge();

      await gw.stop();

      expect(mockEventBridgeInst.stop).toHaveBeenCalled();
    });
  });

  describe('setupLegacyEventForwarding', () => {
    function getPatternCb(pattern: string): (event: unknown) => void {
      const call = (mockEventSystem.onPattern as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => c[0] === pattern
      );
      if (!call) throw new Error(`No onPattern callback for ${pattern}`);
      return call[1] as (event: unknown) => void;
    }
    function getOnCb(eventName: string): (event: unknown) => void {
      const call = (mockEventSystem.on as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => c[0] === eventName
      );
      if (!call) throw new Error(`No on callback for ${eventName}`);
      return call[1] as (event: unknown) => void;
    }
    function getAnyCb(eventName: string): (event: unknown) => void {
      const call = (mockEventSystem.onAny as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => c[0] === eventName
      );
      if (!call) throw new Error(`No onAny callback for ${eventName}`);
      return call[1] as (event: unknown) => void;
    }

    it('forwards trigger.success as trigger:executed with success status', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('trigger.*');

      cb({
        type: 'trigger.success',
        data: { triggerId: 't-1', triggerName: 'nightly', durationMs: 100 },
      });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith(
        'trigger:executed',
        expect.objectContaining({ triggerId: 't-1', status: 'success' })
      );
    });

    it('forwards trigger.failed as trigger:executed with failure status', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('trigger.*');

      cb({
        type: 'trigger.failed',
        data: { triggerId: 't-2', triggerName: 'daily', durationMs: 50, error: 'Timeout' },
      });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith(
        'trigger:executed',
        expect.objectContaining({ status: 'failure', error: 'Timeout' })
      );
    });

    it('ignores non-success/failed trigger events', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('trigger.*');
      mockSessionManager.broadcast.mockClear();

      cb({ type: 'trigger.created', data: {} });

      const triggerCalls = (
        mockSessionManager.broadcast as ReturnType<typeof vi.fn>
      ).mock.calls.filter((c: unknown[]) => c[0] === 'trigger:executed');
      expect(triggerCalls).toHaveLength(0);
    });

    it('forwards pulse.started as pulse:activity', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('pulse.*');

      cb({ type: 'pulse.started', data: { pulseId: 'p-1', stage: 'init' } });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith(
        'pulse:activity',
        expect.objectContaining({ status: 'started', pulseId: 'p-1' })
      );
    });

    it('forwards pulse.stage with stage field', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('pulse.*');

      cb({ type: 'pulse.stage', data: { stage: 'processing', pulseId: 'p-2' } });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith(
        'pulse:activity',
        expect.objectContaining({ status: 'stage', stage: 'processing' })
      );
    });

    it('forwards pulse.completed as pulse:activity', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('pulse.*');

      cb({ type: 'pulse.completed', data: { pulseId: 'p-3' } });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith(
        'pulse:activity',
        expect.objectContaining({ status: 'completed' })
      );
    });

    it('forwards unknown pulse type using event type as status', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('pulse.*');

      cb({ type: 'pulse.custom', data: { pulseId: null } });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith(
        'pulse:activity',
        expect.objectContaining({ status: 'pulse.custom' })
      );
    });

    it('forwards gateway.system.notification as system:notification', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getOnCb('gateway.system.notification');
      const notif = { type: 'info', message: 'Hello' };

      cb({ type: 'gateway.system.notification', data: notif });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith('system:notification', notif);
    });

    it('forwards gateway.data.changed as data:changed', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getAnyCb('gateway.data.changed');
      const payload = { entity: 'memory', id: 'm-1' };

      cb({ type: 'gateway.data.changed', data: payload });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith('data:changed', payload);
    });

    it('forwards channel.user.first_seen as channel:user:first_seen', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('channel.user.*');

      cb({
        type: 'channel.user.first_seen',
        data: {
          channelPluginId: 'tg-1',
          platform: 'telegram',
          user: { platformUserId: 'u-new', displayName: 'Bob' },
        },
      });

      expect(mockSessionManager.broadcast).toHaveBeenCalledWith(
        'channel:user:first_seen',
        expect.objectContaining({ platform: 'telegram', platformUserId: 'u-new' })
      );
    });

    it('ignores unknown channel.user.* event types', () => {
      const gw = new WSGateway();
      gw.startEventBridge();
      const cb = getPatternCb('channel.user.*');
      mockSessionManager.broadcast.mockClear();

      cb({ type: 'channel.user.custom', data: {} });

      const channelUserCalls = (
        mockSessionManager.broadcast as ReturnType<typeof vi.fn>
      ).mock.calls.filter((c: unknown[]) => String(c[0]).startsWith('channel:user:'));
      expect(channelUserCalls).toHaveLength(0);
    });
  });

  // =========================================================================
  // coding-agent handlers
  // =========================================================================
  describe('coding-agent handlers', () => {
    function getRegisteredHandler(
      eventType: string
    ): (data: unknown, sessionId?: string) => Promise<void> {
      const call = mockClientHandler.handle.mock.calls.find((c: unknown[]) => c[0] === eventType);
      if (!call) throw new Error(`No handler for ${eventType}`);
      return call[1] as (data: unknown, sessionId?: string) => Promise<void>;
    }

    beforeEach(() => {
      mockSessionManager.get.mockReturnValue({ userId: 'user-1' });
    });

    describe('coding-agent:input', () => {
      it('writes to coding agent session', async () => {
        const _gw = new WSGateway();
        const handler = getRegisteredHandler('coding-agent:input');

        await handler({ sessionId: 'ca-1', data: 'ls -la\n' }, 'ws-session-1');

        expect(mockCodingAgentSessions.writeToSession).toHaveBeenCalledWith(
          'ca-1',
          'user-1',
          'ls -la\n'
        );
      });

      it('uses default userId when session not found', async () => {
        mockSessionManager.get.mockReturnValue(null);

        const _gw = new WSGateway();
        const handler = getRegisteredHandler('coding-agent:input');

        await handler({ sessionId: 'ca-1', data: 'pwd' }, 'ws-session-1');

        expect(mockCodingAgentSessions.writeToSession).toHaveBeenCalledWith(
          'ca-1',
          'default',
          'pwd'
        );
      });
    });

    describe('coding-agent:resize', () => {
      it('resizes coding agent session', async () => {
        const _gw = new WSGateway();
        const handler = getRegisteredHandler('coding-agent:resize');

        await handler({ sessionId: 'ca-1', cols: 120, rows: 30 }, 'ws-session-1');

        expect(mockCodingAgentSessions.resizeSession).toHaveBeenCalledWith(
          'ca-1',
          'user-1',
          120,
          30
        );
      });
    });

    describe('coding-agent:subscribe', () => {
      it('subscribes to coding agent session', async () => {
        const _gw = new WSGateway();
        const handler = getRegisteredHandler('coding-agent:subscribe');

        await handler({ sessionId: 'ca-1' }, 'ws-session-1');

        expect(mockCodingAgentSessions.subscribe).toHaveBeenCalledWith(
          'ca-1',
          'ws-session-1',
          'user-1'
        );
      });
    });
  });

  // =========================================================================
  // event:subscribe / event:unsubscribe / event:publish handlers
  // =========================================================================
  describe('event bridge client handlers', () => {
    function getRegisteredHandler(
      eventType: string
    ): (data: unknown, sessionId?: string) => Promise<void> {
      const call = mockClientHandler.handle.mock.calls.find((c: unknown[]) => c[0] === eventType);
      if (!call) throw new Error(`No handler for ${eventType}`);
      return call[1] as (data: unknown, sessionId?: string) => Promise<void>;
    }

    describe('event:subscribe', () => {
      it('calls eventBridge.subscribe when bridge is initialized', async () => {
        const gw = new WSGateway();
        gw.startEventBridge();
        const handler = getRegisteredHandler('event:subscribe');

        await handler({ pattern: 'trigger.*' }, 'ws-session-1');

        expect(mockEventBridgeInst.subscribe).toHaveBeenCalledWith('ws-session-1', 'trigger.*');
      });

      it('returns early when no eventBridge', async () => {
        const _gw = new WSGateway(); // bridge not started
        const handler = getRegisteredHandler('event:subscribe');

        await handler({ pattern: 'trigger.*' }, 'ws-session-1');

        expect(mockEventBridgeInst.subscribe).not.toHaveBeenCalled();
      });
    });

    describe('event:unsubscribe', () => {
      it('calls eventBridge.unsubscribe when bridge is initialized', async () => {
        const gw = new WSGateway();
        gw.startEventBridge();
        const handler = getRegisteredHandler('event:unsubscribe');

        await handler({ pattern: 'trigger.*' }, 'ws-session-1');

        expect(mockEventBridgeInst.unsubscribe).toHaveBeenCalledWith('ws-session-1', 'trigger.*');
      });

      it('returns early when no eventBridge', async () => {
        const _gw = new WSGateway();
        const handler = getRegisteredHandler('event:unsubscribe');

        await handler({ pattern: 'trigger.*' }, 'ws-session-1');

        expect(mockEventBridgeInst.unsubscribe).not.toHaveBeenCalled();
      });
    });

    describe('event:publish', () => {
      it('calls eventBridge.publish when bridge is initialized', async () => {
        const gw = new WSGateway();
        gw.startEventBridge();
        const handler = getRegisteredHandler('event:publish');

        await handler({ type: 'custom.event', data: { x: 1 } }, 'ws-session-1');

        expect(mockEventBridgeInst.publish).toHaveBeenCalledWith('ws-session-1', 'custom.event', {
          x: 1,
        });
      });

      it('returns early when no eventBridge', async () => {
        const _gw = new WSGateway();
        const handler = getRegisteredHandler('event:publish');

        await handler({ type: 'custom.event', data: {} }, 'ws-session-1');

        expect(mockEventBridgeInst.publish).not.toHaveBeenCalled();
      });
    });
  });
});
