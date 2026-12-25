/**
 * Utility types for OwnPilot
 */

import { silentCatch } from '../utils/ignore-error.js';

/**
 * Sleep for specified milliseconds
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run function with timeout
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  timeoutError?: Error
): Promise<T> {
  let timeoutId: NodeJS.Timeout;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(timeoutError ?? new Error(`Timeout after ${ms}ms`));
    }, ms);
  });

  // If the timeout wins, `promise` keeps running and may reject later.
  // Attach a no-op handler so that rejection stays bounded here instead of
  // surfacing as an unhandledRejection in long-running services.
  promise.catch(silentCatch('withTimeout.raceLoser'));

  try {
    const result = await Promise.race([promise, timeoutPromise]);
    clearTimeout(timeoutId!);
    return result;
  } catch (error) {
    clearTimeout(timeoutId!);
    throw error;
  }
}
