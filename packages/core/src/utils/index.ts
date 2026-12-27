/**
 * Core utilities exports
 *
 * Safe JSON parsing, safe value guards, bounded LRU/FIFO maps.
 */

export { safeJsonParseWithDefault } from './safe-json.js';

export { safeCost, safeDuration } from './safe-value.js';

export { ignoreError, silentCatch } from './ignore-error.js';
export type { IgnoredErrorHandler } from './ignore-error.js';
export { isSecretEnv } from './secret-env.js';
export { isSafeRegexPattern } from './safe-regex.js';
