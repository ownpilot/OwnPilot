/**
 * Gateway Event System
 *
 * Backed by unified EventSystem from @ownpilot/core.
 * GatewayEventEmitter wraps a ScopedBus with 'gateway' prefix.
 * ClientEventHandler wraps HookBus with 'client:' prefix.
 *
 * ServerEvents colon keys (channel:connected) are converted to dots
 * so they flow through the global bus as gateway.channel.connected.
 */

import {
  getEventSystem,
  type IScopedBus,
  type IHookBus,
  type TypedEvent,
} from '@ownpilot/core/events';
import type { ServerEvents, ClientEvents } from './types.js';

type EventHandler<T = unknown> = (data: T) => void | Promise<void>;

/** Convert colon-separated keys to dot-separated for the unified bus */
function toDot(key: string): string {
  return key.replace(/:/g, '.');
}

/**
 * Type-safe event emitter backed by ScopedBus.
 * Emitting 'channel:connected' flows to global bus as 'gateway.channel.connected'.
 */
export class GatewayEventEmitter {
  private bus: IScopedBus;

  constructor() {
    this.bus = getEventSystem().scoped('gateway', 'gateway');
  }

  /**
   * Subscribe to a server event
   */
  on<K extends keyof ServerEvents>(event: K, handler: EventHandler<ServerEvents[K]>): () => void {
    return this.bus.on(toDot(event), (e: TypedEvent) => handler(e.data as ServerEvents[K]));
  }

  /**
   * Subscribe to any event (for logging/debugging)
   */
  onAny(handler: (event: string, data: unknown) => void): () => void {
    return this.bus.onAll((e: TypedEvent) => handler(e.type, e.data));
  }

  /**
   * Emit a server event.
   *
   * Fire-and-forget: returns immediately. Handlers run asynchronously via the
   * EventBus and their errors are caught/logged inside the bus — they never
   * propagate here. Do NOT await; the returned void is intentional.
   */
  emit<K extends keyof ServerEvents>(event: K, data: ServerEvents[K]): void {
    this.bus.emit(toDot(event), data);
  }
}

/**
 * Hook-context key carrying the client's original payload. The hook data keeps
 * its documented flat shape (`{ ...payload, sessionId: <WS session id> }`), but
 * that spread overwrites any payload field named `sessionId` — which several
 * client events use for a DIFFERENT id (coding-agent:* carry the coding-agent
 * session id). Handlers read the untouched payload from here instead. A symbol
 * cannot be produced by JSON, so a client can never forge or clobber it.
 */
const CLIENT_PAYLOAD = Symbol('clientPayload');

/**
 * Client event handler registry backed by HookBus.
 * Each client event is registered as a hook (client:chat.send, client:channel.connect, etc.)
 */
export class ClientEventHandler {
  private hookBus: IHookBus;
  private registeredEvents = new Set<string>();
  private unsubs: (() => void)[] = [];

  constructor() {
    this.hookBus = getEventSystem().hooks;
  }

  /**
   * Register a handler for a client event
   */
  handle<K extends keyof ClientEvents>(
    event: K,
    handler: (data: ClientEvents[K], sessionId?: string) => void | Promise<void>
  ): void {
    const hookName = `client:${toDot(event)}`;
    this.registeredEvents.add(event);
    const unsub = this.hookBus.tapAny(hookName, async (ctx) => {
      const {
        sessionId,
        [CLIENT_PAYLOAD]: clientPayload,
        ...rest
      } = ctx.data as Record<PropertyKey, unknown>;
      const data = clientPayload && typeof clientPayload === 'object' ? clientPayload : rest;
      await handler(data as ClientEvents[K], sessionId as string | undefined);
    });
    this.unsubs.push(unsub);
  }

  /**
   * Process an incoming client event
   */
  async process<K extends keyof ClientEvents>(
    event: K,
    data: ClientEvents[K],
    sessionId?: string
  ): Promise<void> {
    const hookName = `client:${toDot(event)}`;
    const payload = { ...data, sessionId, [CLIENT_PAYLOAD]: data } as Record<PropertyKey, unknown>;
    await this.hookBus.callAny(hookName, payload);
  }

  /**
   * Check if a handler exists
   */
  has<K extends keyof ClientEvents>(event: K): boolean {
    return this.registeredEvents.has(event);
  }

  /**
   * Cleanup all registered handlers
   */
  clear(): void {
    for (const unsub of this.unsubs) {
      unsub();
    }
    this.unsubs = [];
    this.registeredEvents.clear();
  }
}

/**
 * Global gateway event emitter instance
 */
export const gatewayEvents = new GatewayEventEmitter();
