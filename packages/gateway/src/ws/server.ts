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
import type { ClientEvents, WSMessage, Channel } from './types.js';
import { sessionManager } from './session.js';
import { ClientEventHandler } from './events.js';
import { getChannelService } from '@ownpilot/core/channels';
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
import { sanitizeCorsOriginsFromEnv } from '../utils/cors-origin.js';

// Simple HTML escape to prevent XSS in demo responses
function escapeHtml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
// Lazy-imported to break circular dependency: routes/agents.ts ↔ ws/server.ts
import { getErrorMessage } from '../utils/common.js';
import { handleWebChatMessage } from './webchat-handler.js';
import { getLog } from '../services/log.js';

const log = getLog('WebSocket');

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

/** Whitelist of valid client event types (static set, avoid re-creating per message) */
const VALID_CLIENT_EVENTS = new Set<string>([
  'chat:send',
  'chat:stop',
  'chat:retry',
  'channel:connect',
  'channel:disconnect',
  'channel:subscribe',
  'channel:unsubscribe',
  'channel:send',
  'channel:list',
  'workspace:create',
  'workspace:switch',
  'workspace:delete',
  'workspace:list',
  'agent:configure',
  'agent:stop',
  'tool:cancel',
  'session:ping',
  'session:pong',
  'coding-agent:input',
  'coding-agent:resize',
  'coding-agent:subscribe',
  'event:subscribe',
  'event:unsubscribe',
  'event:publish',
  'webchat:message',
]);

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
 * Production deployments MUST set WS_ALLOWED_ORIGINS explicitly.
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
 * The gateway's own origin(s), derived from PORT. A WebSocket upgrade whose
 * Origin matches the server that served the page is same-origin and can never
 * be a cross-site hijack, so these are always allowed — including when the
 * gateway serves the built UI on its own port (e.g. http://127.0.0.1:8200).
 * Production deployments behind a domain still need WS_ALLOWED_ORIGINS.
 */
function getGatewaySelfOrigins(): string[] {
  const port = process.env.PORT ?? String(WS_PORT);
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
function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  const effective = allowedOrigins.length > 0 ? allowedOrigins : DEFAULT_LOCALHOST_WS_ORIGINS;
  // No origin header — reject. Browsers always send Origin on WS upgrades.
  if (!origin) return false;
  return effective.includes(origin) || getGatewaySelfOrigins().includes(origin);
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
    if (!isOriginAllowed(origin, this.config.allowedOrigins)) {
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

      // Validate event type against known client events
      if (!VALID_CLIENT_EVENTS.has(message.type)) {
        this.sendError(sessionId, 'UNKNOWN_EVENT', 'Unknown event type');
        return;
      }

      // Process client event
      const eventType = message.type as keyof ClientEvents;

      if (this.clientHandler.has(eventType)) {
        this.clientHandler
          .process(eventType, message.payload as ClientEvents[typeof eventType], sessionId)
          .catch((error) => {
            log.error('Error processing event', { eventType, error, sessionId });
            this.sendError(sessionId, 'HANDLER_ERROR', 'Failed to process event');
          });
      } else {
        log.warn('Unknown client event', { type: message.type });
      }
    } catch (error) {
      log.error('Failed to parse message', { error });
      this.sendError(sessionId, 'PARSE_ERROR', 'Invalid JSON message');
    }
  }

  /**
   * Setup handlers for client events
   */
  private setupClientHandlers(): void {
    // Chat send - Integrate with agent system
    this.clientHandler.handle('chat:send', async (data, sessionId) => {
      log.info('Chat message received', { data });

      try {
        // Get or create default agent
        const { getOrCreateDefaultAgent } = await import('../services/agent/service.js');
        const agent = await getOrCreateDefaultAgent();

        // Generate message ID
        const messageId = crypto.randomUUID();

        // Send stream start event
        if (sessionId) {
          sessionManager.send(sessionId, 'chat:stream:start', {
            sessionId,
            messageId,
          });
        }

        // Check demo mode
        const { isDemoMode } = await import('../services/agent/service.js');
        if (await isDemoMode()) {
          // Demo mode: send simulated response
          const safeContent = escapeHtml(String(data.content ?? '').slice(0, 500));
          const demoResponse = `This is a demo response. In production, configure an API key (OPENAI_API_KEY, ANTHROPIC_API_KEY, etc.) to get real AI responses.\n\nYour message: "${safeContent}"`;

          if (sessionId) {
            // Send chunks for demo
            const chunks = demoResponse.split(' ');
            for (const chunk of chunks) {
              sessionManager.send(sessionId, 'chat:stream:chunk', {
                sessionId,
                messageId,
                chunk: chunk + ' ',
              });
              await new Promise((r) => setTimeout(r, 50));
            }

            // Send stream end
            sessionManager.send(sessionId, 'chat:stream:end', {
              sessionId,
              messageId,
              fullContent: demoResponse,
            });

            // Send final message
            sessionManager.send(sessionId, 'chat:message', {
              sessionId,
              message: {
                id: messageId,
                content: demoResponse,
                timestamp: new Date(),
                model: 'demo',
                provider: 'demo',
              },
            });
          }
          return;
        }

        // Real mode: process with agent using streaming
        let fullContent = '';

        const result = await agent.chat(data.content, {
          stream: true,
          onChunk: (chunk) => {
            if (chunk.content && sessionId) {
              fullContent += chunk.content;
              sessionManager.send(sessionId, 'chat:stream:chunk', {
                sessionId,
                messageId,
                chunk: chunk.content,
              });
            }

            // Handle tool calls in chunk
            if (chunk.toolCalls && sessionId) {
              for (const tc of chunk.toolCalls) {
                if (tc.id) {
                  sessionManager.send(sessionId, 'tool:start', {
                    sessionId,
                    tool: {
                      id: tc.id,
                      name: tc.name ?? 'unknown',
                      arguments: {},
                      status: 'running',
                      startedAt: new Date(),
                    },
                  });
                }
              }
            }
          },
        });

        // Check result and use final content
        if (result.ok) {
          fullContent = result.value.content;
        }

        // Send stream end
        if (sessionId) {
          sessionManager.send(sessionId, 'chat:stream:end', {
            sessionId,
            messageId,
            fullContent,
          });

          // Send final message
          sessionManager.send(sessionId, 'chat:message', {
            sessionId,
            message: {
              id: messageId,
              content: fullContent,
              timestamp: new Date(),
            },
          });
        }
      } catch (error) {
        log.error('Error processing chat message', { error });
        if (sessionId) {
          sessionManager.send(sessionId, 'chat:error', {
            sessionId,
            error: getErrorMessage(error),
          });
        }
      }
    });

    // Chat stop
    this.clientHandler.handle('chat:stop', async (data, sessionId) => {
      log.info('Chat stop requested', { data });
      // Agent stop would be implemented here
      if (sessionId) {
        sessionManager.send(sessionId, 'system:notification', {
          type: 'info',
          message: 'Chat stopped',
        });
      }
    });

    // Chat retry
    this.clientHandler.handle('chat:retry', async (data, sessionId) => {
      log.info('Chat retry requested', { data });
      if (sessionId) {
        sessionManager.send(sessionId, 'system:notification', {
          type: 'info',
          message: 'Retrying message...',
        });
      }
    });

    // Channel connect - Initialize channel adapter based on type
    this.clientHandler.handle('channel:connect', async (data, sessionId) => {
      log.info('Channel connect', { data });

      try {
        // Generate channel ID if not provided
        const config = data.config as Record<string, unknown>;
        const channelId =
          (config.id as string) || `${data.type}-${crypto.randomUUID().slice(0, 8)}`;
        const channelName = (config.name as string) || `${data.type} Channel`;

        // Build the full config based on channel type
        const fullConfig = {
          id: channelId,
          type: data.type,
          name: channelName,
          ...config,
        };

        // Connect the channel using IChannelService
        const service = getChannelService();
        const pluginId = fullConfig.id ?? `channel.${fullConfig.type}`;
        await service.connect(pluginId);

        const channelApi = service.getChannel(pluginId);
        if (!channelApi) {
          throw new Error(`Channel plugin ${pluginId} not found`);
        }

        // Subscribe this session to the channel
        if (sessionId) {
          sessionManager.subscribeToChannel(sessionId, channelId);

          // Send success response
          sessionManager.send(sessionId, 'channel:connected', {
            channel: {
              id: pluginId,
              type: channelApi.getPlatform(),
              name: pluginId,
              status: channelApi.getStatus(),
              connectedAt: new Date(),
              config: {},
            },
          });
        }

        log.info('Channel connected', { type: data.type, channelId });
      } catch (error) {
        log.error('Failed to connect channel', { error });
        if (sessionId) {
          sessionManager.send(sessionId, 'channel:status', {
            channelId: 'unknown',
            status: 'error',
            error: getErrorMessage(error, 'Failed to connect channel'),
          });
        }
      }
    });

    // Channel disconnect
    this.clientHandler.handle('channel:disconnect', async (data, sessionId) => {
      log.info('Channel disconnect', { data });

      try {
        await getChannelService().disconnect(data.channelId);

        if (sessionId) {
          sessionManager.unsubscribeFromChannel(sessionId, data.channelId);
          sessionManager.send(sessionId, 'channel:disconnected', {
            channelId: data.channelId,
            reason: 'User requested disconnect',
          });
        }
      } catch (error) {
        log.error('Failed to disconnect channel', { error });
        if (sessionId) {
          sessionManager.send(sessionId, 'system:notification', {
            type: 'error',
            message: getErrorMessage(error, 'Failed to disconnect channel'),
          });
        }
      }
    });

    // Channel subscribe
    this.clientHandler.handle('channel:subscribe', async (data, sessionId) => {
      log.info('Channel subscribe', { data });

      if (sessionId) {
        const success = sessionManager.subscribeToChannel(sessionId, data.channelId);
        sessionManager.send(sessionId, 'system:notification', {
          type: success ? 'success' : 'error',
          message: success ? `Subscribed to channel ${data.channelId}` : 'Failed to subscribe',
        });
      }
    });

    // Channel unsubscribe
    this.clientHandler.handle('channel:unsubscribe', async (data, sessionId) => {
      log.info('Channel unsubscribe', { data });

      if (sessionId) {
        const success = sessionManager.unsubscribeFromChannel(sessionId, data.channelId);
        sessionManager.send(sessionId, 'system:notification', {
          type: success ? 'success' : 'error',
          message: success
            ? `Unsubscribed from channel ${data.channelId}`
            : 'Failed to unsubscribe',
        });
      }
    });

    // Channel send - Send message to a channel
    this.clientHandler.handle('channel:send', async (data, sessionId) => {
      log.info('Channel send', { data });

      try {
        // Parse legacy "adapterId:chatId" format
        const cid = data.message.channelId;
        const parts = cid.split(':');
        const chatId = parts.length > 1 ? parts.slice(1).join(':') : cid;
        const messageId = await getChannelService().send(cid, {
          platformChatId: chatId,
          text: data.message.content,
          replyToId: data.message.replyToId,
        });

        if (sessionId) {
          sessionManager.send(sessionId, 'channel:message:sent', {
            channelId: data.message.channelId,
            messageId,
          });
        }
      } catch (error) {
        log.error('Failed to send channel message', { error });
        if (sessionId) {
          sessionManager.send(sessionId, 'channel:message:error', {
            channelId: data.message.channelId,
            error: getErrorMessage(error, 'Failed to send message'),
          });
        }
      }
    });

    // Channel list - Return list of connected channels
    this.clientHandler.handle('channel:list', async (_data, sessionId) => {
      log.info('Channel list requested');

      const service = getChannelService();
      const channelInfos = service.listChannels();
      const channels: Channel[] = channelInfos.map((ch) => ({
        id: ch.pluginId,
        type: ch.platform,
        name: ch.name,
        status: ch.status,
        connectedAt: ch.status === 'connected' ? new Date() : undefined,
        config: {},
      }));

      // Compute status summary
      const byType: Record<string, number> = {};
      for (const ch of channelInfos) {
        byType[ch.platform] = (byType[ch.platform] ?? 0) + 1;
      }
      const summary = {
        total: channelInfos.length,
        connected: channelInfos.filter((c) => c.status === 'connected').length,
        disconnected: channelInfos.filter((c) => c.status === 'disconnected').length,
        error: channelInfos.filter((c) => c.status === 'error').length,
        byType,
      };

      // Send channel list to requester
      if (sessionId) {
        // Use system notification to send list (could add dedicated event type)
        sessionManager.send(sessionId, 'system:notification', {
          type: 'info',
          message: JSON.stringify({
            channels,
            summary,
          }),
        });

        // Also emit each channel as connected event for UI to process
        for (const channel of channels) {
          sessionManager.send(sessionId, 'channel:connected', { channel });
        }
      }
    });

    // Workspace create
    this.clientHandler.handle('workspace:create', async (data, sessionId) => {
      log.info('Workspace create', { data });
      if (sessionId) {
        sessionManager.send(sessionId, 'workspace:created', {
          workspace: {
            id: crypto.randomUUID(),
            name: data.name,
            channels: data.channels ?? [],
            createdAt: new Date(),
          },
        });
      }
    });

    // Workspace switch
    this.clientHandler.handle('workspace:switch', async (data, sessionId) => {
      log.info('Workspace switch', { data });
      if (sessionId) {
        sessionManager.setMetadata(sessionId, 'currentWorkspace', data.workspaceId);
        sessionManager.send(sessionId, 'system:notification', {
          type: 'success',
          message: `Switched to workspace ${data.workspaceId}`,
        });
      }
    });

    // Workspace delete
    this.clientHandler.handle('workspace:delete', async (data, sessionId) => {
      log.info('Workspace delete', { data });
      if (sessionId) {
        sessionManager.send(sessionId, 'workspace:deleted', {
          workspaceId: data.workspaceId,
        });
      }
    });

    // Workspace list
    this.clientHandler.handle('workspace:list', async (_data, sessionId) => {
      log.info('Workspace list requested');
      if (sessionId) {
        sessionManager.send(sessionId, 'system:notification', {
          type: 'info',
          message: 'Workspaces: []', // Would return actual workspaces from storage
        });
      }
    });

    // Agent configure
    this.clientHandler.handle('agent:configure', async (data, sessionId) => {
      log.info('Agent configure', { data });
      if (sessionId) {
        sessionManager.setMetadata(sessionId, 'agentConfig', data);
        sessionManager.send(sessionId, 'agent:state', {
          agentId: 'default',
          state: 'idle',
        });
      }
    });

    // Agent stop
    this.clientHandler.handle('agent:stop', async (_data, sessionId) => {
      log.info('Agent stop requested');
      if (sessionId) {
        sessionManager.send(sessionId, 'agent:state', {
          agentId: 'default',
          state: 'idle',
        });
      }
    });

    // Tool cancel
    this.clientHandler.handle('tool:cancel', async (data, sessionId) => {
      log.info('Tool cancel', { data });
      if (sessionId) {
        sessionManager.send(sessionId, 'tool:end', {
          sessionId,
          toolId: data.toolId,
          result: null,
          error: 'Cancelled by user',
        });
      }
    });

    // Session ping
    this.clientHandler.handle('session:ping', async (_data, sessionId) => {
      // Handled by touch() already, but send pong
      if (sessionId) {
        sessionManager.send(sessionId, 'connection:ping', {
          timestamp: Date.now(),
        });
      }
    });

    // Session pong (response to server ping)
    this.clientHandler.handle('session:pong', async (data, sessionId) => {
      log.debug('Session pong', { data });
      if (sessionId) {
        sessionManager.touch(sessionId);
      }
    });

    // =========================================================================
    // Coding Agent terminal events
    // =========================================================================

    this.clientHandler.handle('coding-agent:input', async (data, wsSessionId) => {
      if (!wsSessionId) return;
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
      if (!wsSessionId) return;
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
      if (!wsSessionId) return;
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
      if (!wsSessionId || !this.eventBridge) return;
      this.eventBridge.subscribe(wsSessionId, data.pattern);
    });

    this.clientHandler.handle('event:unsubscribe', async (data, wsSessionId) => {
      if (!wsSessionId || !this.eventBridge) return;
      this.eventBridge.unsubscribe(wsSessionId, data.pattern);
    });

    this.clientHandler.handle('event:publish', async (data, wsSessionId) => {
      if (!wsSessionId || !this.eventBridge) return;
      this.eventBridge.publish(wsSessionId, data.type, data.data);
    });

    // =========================================================================
    // WebChat events
    // =========================================================================

    this.clientHandler.handle('webchat:message', async (data, wsSessionId) => {
      if (!wsSessionId) return;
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
 * Reads WS_ALLOWED_ORIGINS or falls back to CORS_ORIGINS env var.
 * Empty list = falls back to DEFAULT_LOCALHOST_WS_ORIGINS (CSWSH defense).
 *
 * Shares the same sanitizer as the HTTP CORS layer (CORS-001): strips
 * literal '*', rejects entries that don't parse as http(s) origins.
 * Prevents an entry like "https//bad.com" (typo, missing colon) or
 * "file:///etc/passwd" from silently joining the WS allow-list.
 */
const _rawWsOrigins = process.env.WS_ALLOWED_ORIGINS ?? process.env.CORS_ORIGINS;
const _wsAllowedOrigins = sanitizeCorsOriginsFromEnv(_rawWsOrigins);
if (_rawWsOrigins && _rawWsOrigins.includes('*')) {
  log.warn(
    '[WARN] WS: origins env contains "*" — stripped. WS connections will use the configured non-wildcard origins (or localhost defaults).'
  );
}
// WS-001: in production with no explicit allowlist, the gateway falls back to
// localhost-only origins, so WS upgrades from a real domain are rejected. Warn
// loudly rather than failing silently.
if (process.env.NODE_ENV === 'production' && _wsAllowedOrigins.length === 0) {
  log.warn(
    '[WARN] WS: no WS_ALLOWED_ORIGINS/CORS_ORIGINS set in production — WebSocket connections from your domain will be rejected (localhost-only fallback). Set WS_ALLOWED_ORIGINS to your site origin(s).'
  );
}

export const wsGateway = new WSGateway({ allowedOrigins: _wsAllowedOrigins });
