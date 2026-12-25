/**
 * Stops the gateway on a signal or an uncaught error, and ends the process.
 */

import type { Server } from 'node:http';
import type { ILogService } from '@ownpilot/core/services';
import { closeAdapter } from '../db/adapters/index.js';
import { shutdownAllServices } from '../services/shutdown-cleanup.js';
import { wsGateway } from '../ws/index.js';

/** A step that hangs must not keep the process alive. */
const DEADLINE_MS = 15_000;

export function installShutdown(server: Pick<Server, 'close'>, log: ILogService): void {
  let stopping = false;

  const attempt = async (what: string, stop: () => Promise<void>) => {
    try {
      await stop();
    } catch (error) {
      log.warn(`${what} shutdown error`, { error: String(error) });
    }
  };

  const shutDown = async (reason: string, exitCode: number): Promise<void> => {
    if (stopping) return;
    stopping = true;
    log.info(`Received ${reason}, shutting down gracefully...`);
    setTimeout(() => {
      log.error('Shutdown took too long, exiting.');
      process.exit(1);
    }, DEADLINE_MS).unref();

    server.close();
    await attempt('WebSocket', () => wsGateway.stop());
    await shutdownAllServices(log);
    // Last: the services store their state while they stop.
    await attempt('Database', closeAdapter);

    log.info('Cleanup complete, exiting.');
    process.exit(exitCode);
  };

  process.on('SIGINT', () => shutDown('SIGINT', 0));
  process.on('SIGTERM', () => shutDown('SIGTERM', 0));

  process.on('unhandledRejection', (reason) => {
    log.error('Unhandled Promise Rejection', {
      reason: String(reason),
      name: reason instanceof Error ? reason.name : undefined,
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });

  process.on('uncaughtException', (error) => {
    // Straight to stderr first: the cause must be visible whatever the log does.
    console.error('\n=== UNCAUGHT EXCEPTION — shutting down ===\n', error);
    log.error('Uncaught Exception — shutting down', {
      error: error.message,
      name: error.name,
      stack: error.stack,
    });
    void shutDown('uncaughtException', 1);
  });
}
