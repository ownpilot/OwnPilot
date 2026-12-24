/**
 * WebSocket Hook
 *
 * Real-time communication with the gateway
 */

import {
  useState,
  useEffect,
  useCallback,
  useRef,
  createContext,
  useContext,
  type ReactNode,
} from 'react';
import { onSessionChanged } from '../utils/session-events';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

interface WSMessage<T = unknown> {
  type: string;
  payload: T;
  timestamp: string;
  correlationId?: string;
}

interface UseWebSocketOptions {
  url?: string;
  reconnect?: boolean;
  reconnectDelay?: number;
  maxReconnectAttempts?: number;
}

interface UseWebSocketResult {
  status: ConnectionStatus;
  sessionId: string | null;
  send: <T>(type: string, payload: T) => void;
  subscribe: <T>(event: string, handler: (data: T) => void) => () => void;
  connect: () => void;
  disconnect: () => void;
}

/**
 * WebSocket hook for real-time gateway communication
 */
export function useWebSocket(options: UseWebSocketOptions = {}): UseWebSocketResult {
  // Use VITE_API_BASE for WebSocket host when set (dev proxy), else same-origin (production)
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const apiBase = import.meta.env.VITE_API_BASE;
  const wsHost = apiBase ? new URL(apiBase).host : window.location.host;

  const { url = `${wsProtocol}//${wsHost}/ws`, reconnect = true, reconnectDelay = 3000 } = options;

  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [sessionId, setSessionId] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);
  const handlersRef = useRef(new Map<string, Set<(data: unknown) => void>>());

  /**
   * Handle incoming messages
   */
  const handleMessage = useCallback((event: MessageEvent) => {
    try {
      const message = JSON.parse(event.data) as WSMessage;

      // Handle connection ready
      if (message.type === 'connection:ready') {
        const payload = message.payload as { sessionId: string };
        setSessionId(payload.sessionId);
        reconnectAttemptsRef.current = 0;
      }

      // Respond to server pings to keep the session alive
      if (message.type === 'connection:ping') {
        const payload = message.payload as { timestamp: string };
        send('session:pong', { timestamp: payload.timestamp });
      }

      // Notify subscribers
      const handlers = handlersRef.current.get(message.type);
      if (handlers) {
        for (const handler of handlers) {
          try {
            handler(message.payload);
          } catch (error) {
            console.error(`Error in WebSocket handler for ${message.type}:`, error);
          }
        }
      }

      // Also notify wildcard subscribers
      const wildcardHandlers = handlersRef.current.get('*');
      if (wildcardHandlers) {
        for (const handler of wildcardHandlers) {
          try {
            handler({ type: message.type, payload: message.payload });
          } catch (error) {
            console.error('Error in wildcard WebSocket handler:', error);
          }
        }
      }
    } catch (error) {
      console.error('Failed to parse WebSocket message:', error);
    }
  }, []);

  /**
   * Connect to WebSocket
   */
  const connect = useCallback(() => {
    // Skip if a socket is already open or still opening — avoids orphaning a
    // CONNECTING socket (which would never be closed) on a double connect().
    // Intentional reconnects (login) null wsRef first, so they still proceed.
    const existing = wsRef.current?.readyState;
    if (existing === WebSocket.OPEN || existing === WebSocket.CONNECTING) {
      return;
    }

    setStatus('connecting');

    try {
      const socket = new WebSocket(url);
      wsRef.current = socket;

      // Per-socket identity guard: once wsRef.current is replaced (reconnect)
      // or nulled (disconnect / logout / unmount), this socket's late events
      // must NOT mutate state or schedule a reconnect. Without it, an
      // intentional close still reconnected (tokenless after logout; a zombie
      // socket that reconnected forever after unmount).
      const isActive = () => wsRef.current === socket;

      socket.onopen = () => {
        if (!isActive()) return;
        setStatus('connected');
      };

      socket.onmessage = (event) => {
        if (!isActive()) return;
        handleMessage(event);
      };

      socket.onclose = () => {
        if (!isActive()) return;
        wsRef.current = null;
        setStatus('disconnected');
        setSessionId(null);

        // Attempt reconnection with exponential backoff (unlimited retries)
        if (reconnect) {
          const attempt = reconnectAttemptsRef.current;
          reconnectAttemptsRef.current++;

          // Exponential backoff: 1s, 2s, 4s, 8s, 16s, cap at 30s
          const delay = Math.min(reconnectDelay * Math.pow(2, attempt), 30_000);

          reconnectTimerRef.current = setTimeout(() => {
            connect();
          }, delay);
        }
      };

      socket.onerror = (error) => {
        if (!isActive()) return;
        setStatus('error');
        console.error('WebSocket error:', error);
      };
    } catch (error) {
      setStatus('error');
      console.error('Failed to create WebSocket:', error);
    }
  }, [url, reconnect, reconnectDelay, handleMessage]);

  /**
   * Disconnect from WebSocket
   */
  const disconnect = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    setStatus('disconnected');
    setSessionId(null);
  }, []);

  /**
   * Send a message
   */
  const send = useCallback(<T,>(type: string, payload: T) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) {
      console.warn('WebSocket not connected, cannot send message');
      return;
    }

    const message: WSMessage<T> = {
      type,
      payload,
      timestamp: new Date().toISOString(),
    };

    wsRef.current.send(JSON.stringify(message));
  }, []);

  /**
   * Subscribe to an event
   */
  const subscribe = useCallback(<T,>(event: string, handler: (data: T) => void) => {
    if (!handlersRef.current.has(event)) {
      handlersRef.current.set(event, new Set());
    }

    handlersRef.current.get(event)!.add(handler as (data: unknown) => void);

    // Return unsubscribe function
    return () => {
      handlersRef.current.get(event)?.delete(handler as (data: unknown) => void);
    };
  }, []);

  // Auto-connect on mount - only run once
  // Skip WS in environments without a gateway (e.g. Claude Desktop Preview)
  useEffect(() => {
    if (import.meta.env.VITE_DISABLE_WS === 'true') return;
    connect();

    return () => {
      disconnect();
    };
  }, []); // Empty deps - only connect on mount

  // Reconnect when UI session changes (login/logout).
  useEffect(() => {
    return onSessionChanged(({ authenticated }) => {
      // Cancel a reconnect an earlier close already scheduled: on logout it
      // would reconnect tokenless (and, rejected, keep retrying forever); on
      // login the connect() below supersedes it.
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }

      // Close existing connection
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }

      if (authenticated) {
        // Session added/changed (login): reconnect so the cookie-authenticated handshake is retried.
        reconnectAttemptsRef.current = 0;
        connect();
      } else {
        // Session removed (logout): just disconnect, don't reconnect
        // (server will reject tokenless WS if password is configured)
        setStatus('disconnected');
        setSessionId(null);
      }
    });
  }, [connect]);

  return {
    status,
    sessionId,
    send,
    subscribe,
    connect,
    disconnect,
  };
}

/**
 * WebSocket context for sharing connection across components
 */
const WebSocketContext = createContext<UseWebSocketResult | null>(null);

export function WebSocketProvider({ children }: { children: ReactNode }) {
  const ws = useWebSocket();

  return <WebSocketContext.Provider value={ws}>{children}</WebSocketContext.Provider>;
}

export function useGateway(): UseWebSocketResult {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error('useGateway must be used within a WebSocketProvider');
  }
  return context;
}
