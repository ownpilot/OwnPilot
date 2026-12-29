/**
 * WebSocket Gateway Server
 *
 * Central control plane for real-time communication
 */

import { WebSocketServer, type WebSocket, type RawData } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { Server as HttpsServer } from 'node:https';
import type { Http2SecureServer, Http2Server } from 'node:http2';
import { apiKeyMatches, validateJWT } from '../middleware/auth.js';
import {
  validateSession as validateUiSession,
  isPasswordConfigured,
} from '../services/ui-session.js';
import type { WSMessage } from './types.js';
import { sessionManager } from './session.js';
import { ClientEventHandler } from './events.js';
import { EventBusBridge, setEventBusBridge } from './event-bridge.js';
import { setupLegacyEventForwarding } from './legacy-events.js';
import {
  WS_PORT,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_SESSION_TIMEOUT_MS,
  WS_MAX_PAYLOAD_BYTES,
  WS_MAX_CONNECTIONS,
  WS_READY_STATE_OPEN,
} from '../config/defaults.js';
import { createLoginThrottle } from '../utils/login-throttle.js';
import { UI_SESSION_COOKIE } from '../utils/ui-session-cookie.js';
import { wsOriginsFromEnv } from '../utils/cors-origin.js';
// Lazy-imported to break circular dependency: routes/agents.ts ↔ ws/server.ts
import { getErrorMessage } from '../utils/common.js';
import { handleWebChatMessage } from './webchat-handler.js';
import { getLog } from '../services/log.js';

const log = getLog('WebSocket');

// Only failed logins may use up this budget (see `recordSuccess` below): behind a
// proxy or in Docker, all tabs of the owner come from one address.
const wsLoginThrottle = createLoginThrottle({
  maxAttempts: 10,
  windowMs: 60_000,
  lockoutMs: 0, // no lockout for WS auth
});

/**
 * Validate a WebSocket authentication token.
 * Returns true if auth is disabled (type 'none' / no keys) or token is valid.
 */
interface WsAuth {
  apiToken: string | null;
  uiSessionToken: string | null;
}

/**
 * Resolved gateway auth, mirrored from the HTTP layer at startup via
 * {@link setWsAuthConfig}.
 *
 * WS-AUTH-SOURCE: previously `validateWsAuth` read `process.env.API_KEYS`
 * directly, but the HTTP auth layer resolves keys as `dbApiKeys ?? env`
 * (server.ts) — gateway API keys configured through the UI/DB are stored in
 * settings and never mirrored to `process.env.API_KEYS`. That mismatch left
 * `/ws` OPEN (env empty → "no keys" → allow) while the HTTP API was correctly
 * protected by the DB keys. We now consume the SAME resolved config so both
 * surfaces enforce identically. Falls back to env when unset (tests / pre-init).
 */
let resolvedWsAuth: {
  type: 'none' | 'api-key' | 'jwt';
  apiKeys: string[];
  jwtSecret?: string;
  localOnly: boolean;
} | null = null;

export function setWsAuthConfig(cfg: {
  type: 'none' | 'api-key' | 'jwt';
  apiKeys?: string[];
  jwtSecret?: string;
  /** The server listens on this computer only. */
  localOnly?: boolean;
}): void {
  resolvedWsAuth = {
    type: cfg.type,
    apiKeys: (cfg.apiKeys ?? []).filter(Boolean),
    jwtSecret: cfg.jwtSecret,
    localOnly: cfg.localOnly ?? false,
  };
}

/** Test helper: clear the resolved WS auth so validation falls back to env. */
export function resetWsAuthConfig(): void {
  resolvedWsAuth = null;
}

async function validateWsAuth(auth: WsAuth): Promise<boolean> {
  if (auth.uiSessionToken && (await validateUiSession(auth.uiSessionToken))) return true;

  if (resolvedWsAuth?.type === 'jwt') {
    if (!resolvedWsAuth.jwtSecret || !auth.apiToken) return false;
    try {
      await validateJWT(auth.apiToken, resolvedWsAuth.jwtSecret);
      return true;
    } catch {
      return false;
    }
  }

  // Auth explicitly disabled — mirror the HTTP middleware (auth.ts skips all
  // checks when type === 'none').
  if (resolvedWsAuth?.type === 'none') return true;

  const apiKeys = resolvedWsAuth?.apiKeys ?? process.env.API_KEYS?.split(',').filter(Boolean) ?? [];

  if (apiKeys.length === 0) {
    // No API keys configured — but if UI password is set, require a valid session token
    // (the check above already failed, so reject)
    if (isPasswordConfigured()) return false;
    // The passwordless owner is let in on this computer only, as on the HTTP side.
    return resolvedWsAuth?.localOnly ?? true;
  }

  // Auth enabled but no token provided
  if (!auth.apiToken) return false;
  // Shared H-S14 hardened compare: hashes both sides to a fixed-size digest
  // before timingSafeEqual, so neither the match nor the key length leaks via
  // timing (the previous raw length-gated compare revealed valid-key lengths).
  return apiKeyMatches(auth.apiToken, apiKeys);
}

function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [rawKey, ...rawValue] = part.trim().split('=');
    if (rawKey === name) {
      try {
        return decodeURIComponent(rawValue.join('='));
      } catch {
        return null; // malformed %-escape: treat as no cookie, not a thrown upgrade
      }
    }
  }
  return null;
}

/**
 * Subprotocol-based bearer auth for clients that cannot set headers (the
 * standard `WebSocket` constructor — browsers and Node's undici impl).
 * Client offers `['ownpilot', 'ownpilot.auth.<base64url(token)>']`; the server
 * extracts the token from the auth entry and selects the plain companion
 * protocol in the handshake response so the token is never echoed back.
 */
const WS_AUTH_PROTOCOL_PREFIX = 'ownpilot.auth.';

function tokenFromProtocols(protocolHeader: string | undefined): string | null {
  if (!protocolHeader) return null;
  for (const part of protocolHeader.split(',')) {
    const candidate = part.trim();
    if (candidate.startsWith(WS_AUTH_PROTOCOL_PREFIX)) {
      try {
        return Buffer.from(candidate.slice(WS_AUTH_PROTOCOL_PREFIX.length), 'base64url').toString(
          'utf-8'
        );
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Select the handshake subprotocol: prefer any non-auth protocol so the
 * bearer token is never echoed back in `Sec-WebSocket-Protocol`. If the
 * client offered only the auth protocol, echo it — spec-compliant clients
 * abort the connection when the server picks none of their offers.
 */
function selectWsProtocol(protocols: Set<string>): string | false {
  for (const p of protocols) {
    if (!p.startsWith(WS_AUTH_PROTOCOL_PREFIX)) return p;
  }
  return protocols.values().next().value ?? false;
}

function getWsAuth(request: IncomingMessage, url: URL): WsAuth {
  const authHeader = request.headers.authorization;
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : null;
  return {
    apiToken:
      bearer ??
      tokenFromProtocols(request.headers['sec-websocket-protocol']) ??
      // Deprecated fallback: query-param tokens leak into access logs,
      // browser history, and proxies. Prefer the Authorization header or
      // the ownpilot.auth.* subprotocol. Gated behind WS_ALLOW_QUERY_TOKEN
      // for backward compat; default-off in production.
      (process.env.WS_ALLOW_QUERY_TOKEN === 'true' ? url.searchParams.get('token') : null),
    uiSessionToken: getCookieValue(request.headers.cookie, UI_SESSION_COOKIE),
  };
}

interface WSGatewayConfig {
  /** Port for standalone WebSocket server (if not using HTTP upgrade) */
  port?: number;
  /** Path for WebSocket endpoint when using HTTP upgrade */
  path?: string;
  /** Heartbeat interval in ms */
  heartbeatInterval?: number;
  /** Session timeout in ms */
  sessionTimeout?: number;
  /** Max message size in bytes */
  maxPayloadSize?: number;
  /** Maximum concurrent connections */
  maxConnections?: number;
  /** Allowed origins for WebSocket connections (empty = allow all) */
  allowedOrigins?: string[];
}

const DEFAULT_CONFIG: Required<WSGatewayConfig> = {
  port: WS_PORT,
  path: '/ws',
  heartbeatInterval: WS_HEARTBEAT_INTERVAL_MS,
  sessionTimeout: WS_SESSION_TIMEOUT_MS,
  maxPayloadSize: WS_MAX_PAYLOAD_BYTES,
  maxConnections: WS_MAX_CONNECTIONS,
  allowedOrigins: [],
};

/**
 * Default WS origin allowlist used when neither WS_ALLOWED_ORIGINS nor
 * CORS_ORIGINS is configured. Restricts CSWSH to local development origins.
 */
const DEFAULT_LOCALHOST_WS_ORIGINS = [
  'http://localhost:8199',
  'http://127.0.0.1:8199',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

/**
 * The gateway's own origin(s), on the port the connection came in. A WebSocket upgrade whose
 * Origin matches the server that served the page is same-origin and can never
 * be a cross-site hijack, so these are always allowed — including when the
 * gateway serves the built UI on its own port (e.g. http://127.0.0.1:8200).
 * See isOwnPage() for a server behind another address.
 */
function getGatewaySelfOrigins(port: number | undefined): string[] {
  // WS-001: include https:// variants so a gateway served over TLS on its own
  // port still recognises its same-origin (the http:// only list rejected it).
  return [
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
    `https://localhost:${port}`,
    `https://127.0.0.1:${port}`,
  ];
}

/**
 * Validate WebSocket origin against allowed origins.
 * - Always requires the browser to send an `Origin` header (CSWSH defense).
 * - Empty configured allowlist falls back to localhost-only, never allow-all.
 * - The gateway's own same-origin is always permitted (UI served by gateway).
 */
function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: string[],
  port: number | undefined
): boolean {
  const effective = allowedOrigins.length > 0 ? allowedOrigins : DEFAULT_LOCALHOST_WS_ORIGINS;
  // No origin header — reject. Browsers always send Origin on WS upgrades.
  if (!origin) return false;
  return effective.includes(origin) || getGatewaySelfOrigins(port).includes(origin);
}

/**
 * The page came from the address that the socket goes to: a LAN address, a domain, or another port
 * that Docker publishes. Enough only where everybody has to log in. On a local server without a
 * login, a site could point its own name at 127.0.0.1 and would pass this too.
 */
function isOwnPage({ headers }: IncomingMessage): boolean {
  if (!resolvedWsAuth || resolvedWsAuth.type === 'none' || resolvedWsAuth.localOnly) return false;
  try {
    return !!headers.host && new URL(headers.origin ?? '').host === headers.host.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * WebSocket Gateway Server
 */
export class WSGateway {
  private wss: WebSocketServer | null = null;
  private config: Required<WSGatewayConfig>;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private authCleanupTimer: NodeJS.Timeout | null = null;
  private clientHandler = new ClientEventHandler();
  private httpServer: (HttpServer | HttpsServer | Http2Server | Http2SecureServer) | null = null;
  private upgradeHandler: ((...args: unknown[]) => void) | null = null;
  private eventBridge: EventBusBridge | null = null;
  private legacyUnsubs: (() => void)[] = [];

  constructor(config: WSGatewayConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.setupClientHandlers();
  }

  /**
   * Initialize and start the EventBusBridge.
   * Call after the server is set up.
   */
  startEventBridge(): EventBusBridge {
    if (this.eventBridge) return this.eventBridge;
    this.eventBridge = new EventBusBridge(sessionManager);
    this.eventBridge.start();
    setEventBusBridge(this.eventBridge);

    // Legacy event forwarding: translate EventBus dot-notation events to
    // colon-separated WS broadcasts for backward compatibility with existing UI.
    // Handlers + typed payload contracts live in ws/legacy-events.ts.
    this.legacyUnsubs.push(
      ...setupLegacyEventForwarding((event, payload) => this.broadcast(event, payload))
    );

    return this.eventBridge;
  }

  /**
   * Start standalone WebSocket server
   */
  start(): void {
    if (this.wss) {
      throw new Error('WebSocket server already running');
    }

    this.wss = new WebSocketServer({
      port: this.config.port,
      maxPayload: this.config.maxPayloadSize,
      handleProtocols: selectWsProtocol,
    });

    this.setupServer();

    log.info('Gateway listening', { address: `ws://0.0.0.0:${this.config.port}` });
  }

  /**
   * Attach to existing HTTP server (upgrade handling)
   */
  attachToServer(server: HttpServer | HttpsServer | Http2Server | Http2SecureServer): void {
    if (this.wss) {
      throw new Error('WebSocket server already running');
    }

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: this.config.maxPayloadSize,
      handleProtocols: selectWsProtocol,
    });

    this.setupServer();

    // Handle HTTP upgrade requests (store handler for cleanup on stop)
    this.httpServer = server;
    this.upgradeHandler = async (...args: unknown[]) => {
      const request = args[0] as IncomingMessage;
      const socket = args[1] as import('stream').Duplex;
      const head = args[2] as Buffer;
      // Every early exit below must answer AND destroy the socket: once Node
      // emits 'upgrade' the socket is detached from the HTTP server's timeouts,
      // so a throw that skips the reply (malformed Host → Invalid URL, auth
      // backend rejecting) would leave it open until the client gives up.
      let url: URL;
      try {
        url = new URL(request.url ?? '/', `http://${request.headers.host}`);
      } catch {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      if (url.pathname === this.config.path) {
        // Rate limit auth attempts per IP
        const clientIp = request.socket.remoteAddress ?? 'unknown';
        if (!wsLoginThrottle.check(clientIp).allowed) {
          log.warn('WebSocket auth rate limited', { clientIp });
          socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
          socket.destroy();
          return;
        }

        // Authenticate before upgrading: API key via Authorization header,
        // ownpilot.auth.* subprotocol, deprecated query param, or HttpOnly UI session cookie.
        let authorized: boolean;
        try {
          authorized = await validateWsAuth(getWsAuth(request, url));
        } catch (err) {
          log.error('WebSocket auth check failed', { error: getErrorMessage(err) });
          socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
          socket.destroy();
          return;
        }
        if (!authorized) {
          log.warn('WebSocket connection rejected: invalid or missing token');
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        wsLoginThrottle.recordSuccess(clientIp);

        // Both accept-path gates (login throttle + auth) have now passed for
        // this request. Mark it so handleConnection — re-entered below via the
        // 'connection' emit carrying this same object — does not run them a
        // second time and spend another login-throttle attempt (round 45).
        this.admittedRequests.add(request);

        this.wss!.handleUpgrade(request, socket, head, (ws) => {
          this.wss!.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
    };
    server.on('upgrade', this.upgradeHandler);

    log.info('Gateway attached', { path: this.config.path });
  }

  /**
   * Setup WebSocket server event handlers
   */
  private setupServer(): void {
    if (!this.wss) return;

    this.wss.on('connection', async (socket: WebSocket, request: IncomingMessage) => {
      try {
        await this.handleConnection(socket, request);
      } catch (err) {
        log.error('Connection handler error', { error: err });
        socket.close(1011, 'Internal error');
      }
    });

    this.wss.on('error', (error) => {
      log.error('Server error', { error });
    });

    // Start heartbeat (unref so timer doesn't block process exit)
    this.heartbeatTimer = setInterval(() => {
      this.heartbeat();
    }, this.config.heartbeatInterval);
    this.heartbeatTimer.unref();

    // Start cleanup timer (unref so timer doesn't block process exit)
    this.cleanupTimer = setInterval(
      () => {
        const removed = sessionManager.cleanup(this.config.sessionTimeout);
        if (removed > 0) {
          log.info('Cleaned up stale sessions', { removed });
        }
      },
      Math.min(this.config.sessionTimeout / 3, 60_000)
    );
    this.cleanupTimer.unref();

    // Start auth-throttle cleanup timer (unref so timer doesn't block process exit)
    this.authCleanupTimer = setInterval(() => {
      wsLoginThrottle.cleanup();
    }, 2 * 60_000);
    this.authCleanupTimer.unref();
  }

  /**
   * Requests whose accept-path gates (login throttle + auth) already passed in
   * the attachToServer upgrade handler.
   *
   * handleConnection is the single accept funnel for BOTH modes:
   *   - standalone (start()): the ws library hands connections over directly, so
   *     the gates must run there.
   *   - attachToServer(): the upgrade handler gates the request BEFORE
   *     handleUpgrade(), then re-emits 'connection' with that SAME IncomingMessage.
   * Without this marker the gates ran twice per connection, spending a second
   * wsLoginThrottle attempt — so maxAttempts=10 admitted only 5 connections per
   * minute per IP (round 45). WeakSet keyed by the request object: entries vanish
   * with it, nothing accumulates.
   */
  private readonly admittedRequests = new WeakSet<IncomingMessage>();

  /**
   * Handle new WebSocket connection
   */
  private async handleConnection(socket: WebSocket, request: IncomingMessage): Promise<void> {
    // Enforce max connections
    if (sessionManager.count >= this.config.maxConnections) {
      log.warn('Connection rejected: max connections reached', {
        current: sessionManager.count,
        max: this.config.maxConnections,
      });
      socket.close(1013, 'Maximum connections reached');
      return;
    }

    // Validate origin
    const origin = request.headers.origin;
    if (
      !isOriginAllowed(origin, this.config.allowedOrigins, request.socket.localPort) &&
      !isOwnPage(request)
    ) {
      log.warn('Connection rejected: origin not allowed', { origin });
      socket.close(1008, 'Origin not allowed');
      return;
    }

    // Accept-path gates: rate limit + auth. In attachToServer mode the upgrade
    // handler already ran BOTH for this exact request before handleUpgrade(), so
    // re-running them here spent a second login-throttle attempt per connection
    // (halving wsLoginThrottle's effective budget). Standalone connections are
    // never marked, so they still run both gates here as the sole funnel.
    if (!this.admittedRequests.has(request)) {
      const clientIp = request.socket.remoteAddress ?? 'unknown';
      if (!wsLoginThrottle.check(clientIp).allowed) {
        log.warn('WebSocket auth rate limited', { clientIp });
        socket.close(1008, 'Rate limited');
        return;
      }

      const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
      const auth = getWsAuth(request, url);
      if (!(await validateWsAuth(auth))) {
        log.warn('Connection rejected: invalid or missing token');
        socket.close(1008, 'Authentication required');
        return;
      }
      wsLoginThrottle.recordSuccess(clientIp);
    }

    // Create session
    const session = sessionManager.create(socket);

    log.info('New connection', {
      sessionId: session.id,
      remoteAddress: request.socket.remoteAddress,
    });

    // Send ready event
    sessionManager.send(session.id, 'connection:ready', { sessionId: session.id });

    // Setup socket event handlers
    socket.on('message', (data: RawData) => {
      this.handleMessage(session.id, data);
    });

    socket.on('close', (code, reason) => {
      log.info('Connection closed', { sessionId: session.id, code, reason: reason.toString() });
      sessionManager.removeBySocket(socket);
    });

    socket.on('error', (error) => {
      log.error('Connection error', { sessionId: session.id, error });
    });

    socket.on('pong', () => {
      sessionManager.touch(session.id);
    });
  }

  /**
   * Handle incoming WebSocket message
   */
  private handleMessage(sessionId: string, data: RawData): void {
    // Per-session rate limiting (token bucket)
    if (!sessionManager.consumeRateLimit(sessionId)) {
      this.sendError(sessionId, 'RATE_LIMITED', 'Too many messages, slow down');
      return;
    }

    sessionManager.touch(sessionId);

    try {
      const message = JSON.parse(data.toString()) as WSMessage<unknown>;

      if (!message.type || typeof message.type !== 'string') {
        this.sendError(sessionId, 'INVALID_MESSAGE', 'Message must have a type');
        return;
      }

      const eventType = message.type;
      if (!this.clientHandler.has(eventType)) {
        this.sendError(sessionId, 'UNKNOWN_EVENT', 'Unknown event type');
        return;
      }

      this.clientHandler.process(eventType, message.payload, sessionId).catch((error) => {
        log.error('Error processing event', { eventType, error, sessionId });
        this.sendError(sessionId, 'HANDLER_ERROR', 'Failed to process event');
      });
    } catch (error) {
      log.error('Failed to parse message', { error });
      this.sendError(sessionId, 'PARSE_ERROR', 'Invalid JSON message');
    }
  }

  /**
   * Setup handlers for client events
   */
  private setupClientHandlers(): void {
    // Session ping
    this.clientHandler.handle('session:ping', async (_data, sessionId) => {
      sessionManager.send(sessionId, 'connection:ping', {
        timestamp: Date.now(),
      });
    });

    // Session pong (response to server ping)
    this.clientHandler.handle('session:pong', async (data, sessionId) => {
      log.debug('Session pong', { data });
      sessionManager.touch(sessionId);
    });

    // =========================================================================
    // Coding Agent terminal events
    // =========================================================================

    this.clientHandler.handle('coding-agent:input', async (data, wsSessionId) => {
      const userId = sessionManager.get(wsSessionId)?.userId ?? 'default';
      try {
        const { getCodingAgentSessionManager } =
          await import('../services/coding-agent/sessions.js');
        getCodingAgentSessionManager().writeToSession(data.sessionId, userId, data.data);
      } catch (err) {
        log.error('Coding agent input error', { error: String(err) });
      }
    });

    this.clientHandler.handle('coding-agent:resize', async (data, wsSessionId) => {
      const userId = sessionManager.get(wsSessionId)?.userId ?? 'default';
      try {
        const { getCodingAgentSessionManager } =
          await import('../services/coding-agent/sessions.js');
        getCodingAgentSessionManager().resizeSession(data.sessionId, userId, data.cols, data.rows);
      } catch (err) {
        log.error('Coding agent resize error', { error: String(err) });
      }
    });

    this.clientHandler.handle('coding-agent:subscribe', async (data, wsSessionId) => {
      const userId = sessionManager.get(wsSessionId)?.userId ?? 'default';
      try {
        const { getCodingAgentSessionManager } =
          await import('../services/coding-agent/sessions.js');
        getCodingAgentSessionManager().subscribe(data.sessionId, wsSessionId, userId);
      } catch (err) {
        log.error('Coding agent subscribe error', { error: String(err) });
      }
    });

    // =========================================================================
    // EventBus Bridge events
    // =========================================================================

    this.clientHandler.handle('event:subscribe', async (data, wsSessionId) => {
      if (!this.eventBridge) return;
      this.eventBridge.subscribe(wsSessionId, data.pattern);
    });

    this.clientHandler.handle('event:unsubscribe', async (data, wsSessionId) => {
      if (!this.eventBridge) return;
      this.eventBridge.unsubscribe(wsSessionId, data.pattern);
    });

    this.clientHandler.handle('event:publish', async (data, wsSessionId) => {
      if (!this.eventBridge) return;
      this.eventBridge.publish(wsSessionId, data.type, data.data);
    });

    // =========================================================================
    // WebChat events
    // =========================================================================

    this.clientHandler.handle('webchat:message', async (data, wsSessionId) => {
      try {
        await handleWebChatMessage(data, wsSessionId);
      } catch (err) {
        log.error('WebChat message error', { error: String(err) });
      }
    });
  }

  /**
   * Send error to a session
   */
  private sendError(sessionId: string, code: string, message: string): void {
    sessionManager.send(sessionId, 'connection:error', { code, message });
  }

  /**
   * Send heartbeat pings to all connections
   */
  private heartbeat(): void {
    if (!this.wss) return;

    for (const socket of this.wss.clients) {
      if (socket.readyState === WS_READY_STATE_OPEN) {
        socket.ping();
      }
    }
  }

  /**
   * Broadcast event to all connected clients
   */
  broadcast<K extends keyof import('./types.js').ServerEvents>(
    event: K,
    payload: import('./types.js').ServerEvents[K]
  ): number {
    return sessionManager.broadcast(event, payload);
  }

  /**
   * Send event to a specific session
   */
  send<K extends keyof import('./types.js').ServerEvents>(
    sessionId: string,
    event: K,
    payload: import('./types.js').ServerEvents[K]
  ): boolean {
    return sessionManager.send(sessionId, event, payload);
  }

  /**
   * Get current connection count
   */
  get connectionCount(): number {
    return sessionManager.count;
  }

  /**
   * Stop the WebSocket server
   */
  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }

      if (this.cleanupTimer) {
        clearInterval(this.cleanupTimer);
        this.cleanupTimer = null;
      }

      if (this.authCleanupTimer) {
        clearInterval(this.authCleanupTimer);
        this.authCleanupTimer = null;
      }

      // Stop legacy event forwarding
      for (const unsub of this.legacyUnsubs) unsub();
      this.legacyUnsubs = [];

      // Stop EventBusBridge
      if (this.eventBridge) {
        this.eventBridge.stop();
        this.eventBridge = null;
      }

      // Remove upgrade handler from HTTP server
      if (this.httpServer && this.upgradeHandler) {
        this.httpServer.removeListener('upgrade', this.upgradeHandler);
        this.httpServer = null;
        this.upgradeHandler = null;
      }

      if (!this.wss) {
        resolve();
        return;
      }

      // Close all connections
      for (const socket of this.wss.clients) {
        socket.close(1001, 'Server shutting down');
      }

      this.wss.close((error) => {
        if (error) {
          reject(error);
        } else {
          this.wss = null;
          resolve();
        }
      });
    });
  }
}

/** Reset auth rate limiter state (for tests) */
export function resetAuthRateLimit(): void {
  wsLoginThrottle.reset();
}

/**
 * Global WebSocket gateway instance.
 * Its origins come from wsOriginsFromEnv().
 * Empty list = falls back to DEFAULT_LOCALHOST_WS_ORIGINS (CSWSH defense).
 *
 * Shares the same sanitizer as the HTTP CORS layer (CORS-001): strips
 * literal '*', rejects entries that don't parse as http(s) origins.
 * Prevents an entry like "https//bad.com" (typo, missing colon) or
 * "file:///etc/passwd" from silently joining the WS allow-list.
 */
const _rawWsOrigins = process.env.WS_ALLOWED_ORIGINS ?? process.env.CORS_ORIGINS;
const _wsAllowedOrigins = wsOriginsFromEnv();
if (_rawWsOrigins && _rawWsOrigins.includes('*')) {
  log.warn(
    '[WARN] WS: origins env contains "*" — stripped. WS connections will use the configured non-wildcard origins (or localhost defaults).'
  );
}
export const wsGateway = new WSGateway({ allowedOrigins: _wsAllowedOrigins });
