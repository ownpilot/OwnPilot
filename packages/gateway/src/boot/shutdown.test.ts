import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILogService } from '@ownpilot/core/services';

const { order, stopWs, stopServices, closeDb } = vi.hoisted(() => {
  const order: string[] = [];
  const step = (name: string) =>
    vi.fn(async () => {
      order.push(name);
    });
  return { order, stopWs: step('ws'), stopServices: step('services'), closeDb: step('db') };
});
vi.mock('../ws/index.js', () => ({ wsGateway: { stop: stopWs } }));
vi.mock('../services/shutdown-cleanup.js', () => ({ shutdownAllServices: stopServices }));
vi.mock('../db/adapters/index.js', () => ({ closeAdapter: closeDb }));

import { installShutdown } from './shutdown.js';

describe('installShutdown', () => {
  const handlers = new Map<string | symbol, (arg?: unknown) => void>();
  const exit = vi.fn();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as ILogService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    order.length = 0;
    vi.spyOn(process, 'on').mockImplementation((event, handler) => {
      handlers.set(event, handler as () => void);
      return process;
    });
    vi.spyOn(process, 'exit').mockImplementation(exit as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    installShutdown({ close: vi.fn(() => void order.push('http')) as never }, log);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stops the servers, then the services, then the database, and ends with 0', async () => {
    handlers.get('SIGTERM')!();
    handlers.get('SIGINT')!(); // a second signal changes nothing
    await vi.advanceTimersByTimeAsync(0);

    expect(order).toEqual(['http', 'ws', 'services', 'db']);
    expect(exit.mock.calls).toEqual([[0]]);
  });

  it('goes on when a step fails, and ends with 1 after an uncaught error', async () => {
    stopWs.mockRejectedValueOnce(new Error('ws'));
    handlers.get('uncaughtException')!(new Error('boom'));
    await vi.advanceTimersByTimeAsync(0);

    expect(order).toEqual(['http', 'services', 'db']);
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('ends the process when a step hangs', async () => {
    stopServices.mockReturnValueOnce(new Promise(() => {}));
    handlers.get('SIGTERM')!();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('only reports an unhandled rejection', () => {
    handlers.get('unhandledRejection')!(new Error('late'));
    expect(log.error).toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });
});
