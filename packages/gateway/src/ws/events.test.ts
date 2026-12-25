import { describe, it, expect, vi } from 'vitest';
import { ClientEventHandler } from './events.js';

describe('ClientEventHandler', () => {
  it('knows only the message types that have a handler', () => {
    const events = new ClientEventHandler();
    events.handle('event:subscribe', vi.fn());

    expect(events.has('event:subscribe')).toBe(true);
    expect(events.has('event:publish')).toBe(false);
    expect(events.has('constructor')).toBe(false);
  });

  it('gives the handler the payload as sent and the id of the WebSocket session', async () => {
    const events = new ClientEventHandler();
    const input = vi.fn();
    events.handle('coding-agent:input', input);

    // The payload has a session id of its own: that of the coding agent.
    const payload = { sessionId: 'coding-1', data: 'ls' };
    await events.process('coding-agent:input', payload, 'ws-1');

    expect(input).toHaveBeenCalledWith(payload, 'ws-1');
  });

  it.each([undefined, null, 'text', 5])(
    'gives the handler an empty payload for %s',
    async (payload) => {
      const events = new ClientEventHandler();
      const subscribe = vi.fn();
      events.handle('event:subscribe', subscribe);

      await events.process('event:subscribe', payload, 'ws-1');

      expect(subscribe).toHaveBeenCalledWith({}, 'ws-1');
    }
  );

  it('waits for the handler and passes its error on', async () => {
    const events = new ClientEventHandler();
    events.handle('event:publish', async () => {
      await Promise.resolve();
      throw new Error('boom');
    });

    await expect(events.process('event:publish', {}, 'ws-1')).rejects.toThrow('boom');
  });
});
