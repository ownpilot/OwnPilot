/**
 * The handlers of the messages that WebSocket clients send, by message type.
 */

import type { ClientEvents } from './types.js';

type ClientEventCallback<K extends keyof ClientEvents> = (
  data: ClientEvents[K],
  sessionId: string
) => void | Promise<void>;

export class ClientEventHandler {
  private readonly handlers = new Map<string, ClientEventCallback<keyof ClientEvents>>();

  handle<K extends keyof ClientEvents>(event: K, handler: ClientEventCallback<K>): void {
    this.handlers.set(event, handler as ClientEventCallback<keyof ClientEvents>);
  }

  /** Whether clients may send this message type */
  has(event: string): event is keyof ClientEvents {
    return this.handlers.has(event);
  }

  /** The payload comes from the client: its shape is not checked here. */
  async process(event: keyof ClientEvents, payload: unknown, sessionId: string): Promise<void> {
    await this.handlers.get(event)?.((payload ?? {}) as ClientEvents[typeof event], sessionId);
  }
}
