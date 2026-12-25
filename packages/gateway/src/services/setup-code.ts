/**
 * The code that proves that whoever sets the first UI password can read the server's log or its
 * environment. Without it anybody who opens a new server first would own it.
 */

import { randomBytes } from 'node:crypto';

let generated: string | undefined;

/** BOOTSTRAP_TOKEN, or a random code that is valid until it is used or the server restarts. */
export function getSetupCode(): string {
  return process.env.BOOTSTRAP_TOKEN || (generated ??= randomBytes(32).toString('hex'));
}

/** A used code must not set a second password. */
export function discardSetupCode(): void {
  generated = undefined;
}

/** Shows the code in the log; one from the environment is known already and stays out of it. */
export function announceSetupCode(log: { warn: (message: string) => void }): void {
  if (process.env.BOOTSTRAP_TOKEN) {
    log.warn('No UI password is set. Open the web UI and set one with your BOOTSTRAP_TOKEN.');
    return;
  }
  log.warn(
    `No UI password is set. Open the web UI and set one with this setup code: ${getSetupCode()}`
  );
}
