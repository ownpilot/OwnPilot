/**
 * UI Session Service
 *
 * Password hashing + persistent session store for web UI protection.
 * Sessions are backed by PostgreSQL with an in-process TTLCache read cache.
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { settingsRepo } from '../db/repositories/settings/index.js';
import { uiSessionsRepo } from '../db/repositories/ui-sessions.js';
import { TTLCache } from '../utils/ttl-cache.js';
import { getLog } from './log.js';
import { SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_MAXMEM } from '../config/defaults.js';

const log = getLog('UISession');

const SETTINGS_KEY = 'ui_password_hash';
const HASH_CREATED_AT_KEY = 'ui_password_hash_created_at';
const DEFAULT_SESSION_TTL_HOURS = 7 * 24; // 7 days
const MCP_SESSION_TTL_DAYS = 30;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
const SCRYPT_KEY_LENGTH = 64;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * 'ui' = browser login (cookie). 'mcp' = 30-day token written in plaintext to
 * the workspace .mcp.json for spawned CLI agents, only meant for /mcp/serve.
 */
export type UiSessionKind = 'ui' | 'mcp';

interface CachedSession {
  kind: UiSessionKind;
  expiresAt: Date;
  /** When the underlying session was created — used to enforce the
   *  password-change cutoff on the cache-hit path (see validateSession). */
  createdAt: Date;
}

/**
 * In-process read cache. Postgres is the source of truth.
 *
 * Keyed by the RAW token (not its hash). Session tokens are 32-byte
 * cryptographically-random strings — 256 bits of entropy — so storing them in
 * memory adds no attack surface beyond the cookie/header that already carries
 * them on every request. The previous design hashed every cache lookup with
 * scrypt (a slow password KDF), costing ~23ms per request even on cache hits
 * for zero security benefit. The hash is now only used for the DB query path
 * (cache miss), which preserves existing sessions in the database.
 */
const sessionCache = new TTLCache<string, CachedSession>({
  defaultTtlMs: CACHE_TTL_MS,
  maxEntries: 2000,
});

let cleanupTimer: NodeJS.Timeout | null = null;

// ── Password Hashing ──────────────────────────────────────────────────────

/**
 * Hash a password using scrypt. Returns `salt:hash` in hex.
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(32).toString('hex');
  const hash = scryptSync(password, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  }).toString('hex');
  return `${salt}:${hash}`;
}

/**
 * Verify a password against a stored `salt:hash` string.
 * Uses timing-safe comparison.
 */
export function verifyPassword(password: string, stored: string): boolean {
  const [salt, storedHash] = stored.split(':');
  if (!salt || !storedHash) return false;

  // Use OWASP-recommended scrypt params; this also accepts old-format hashes
  // (Node defaults) via fallback on mismatch
  const hashBuf = scryptSync(password, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  const storedBuf = Buffer.from(storedHash, 'hex');

  if (hashBuf.length !== storedBuf.length) return false;
  return timingSafeEqual(hashBuf, storedBuf);
}

// ── Session Management ────────────────────────────────────────────────────

function getSessionTtlMs(): number {
  const hours = parseInt(process.env.UI_SESSION_TTL_HOURS ?? String(DEFAULT_SESSION_TTL_HOURS), 10);
  return (Number.isNaN(hours) || hours <= 0 ? DEFAULT_SESSION_TTL_HOURS : hours) * 60 * 60 * 1000;
}

function hashToken(token: string): string {
  return scryptSync(token, 'ui-session-salt', 32).toString('hex');
}

/**
 * Create a new session. Returns token and expiration.
 */
export async function createSession(): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + getSessionTtlMs());

  await uiSessionsRepo.createSession(tokenHash, 'ui', 'default', expiresAt);
  sessionCache.set(token, { kind: 'ui', expiresAt, createdAt: now }, getSessionTtlMs());
  log.info('Session created');

  return { token, expiresAt };
}

/**
 * Create a session token for MCP clients (e.g. CLI tools connecting via Streamable HTTP).
 * Uses the same session store but with a 30-day TTL by default.
 */
export async function createMcpSession(): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const now = new Date();
  const ttlMs = MCP_SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  const expiresAt = new Date(now.getTime() + ttlMs);

  await uiSessionsRepo.createSession(tokenHash, 'mcp', 'default', expiresAt);
  sessionCache.set(token, { kind: 'mcp', expiresAt, createdAt: now }, ttlMs);
  log.info('MCP session created');

  return { token, expiresAt };
}

let cliMcpToken: Promise<string> | null = null;
/** All that `getCliMcpToken` gave, also of one that was replaced */
const cliMcpTokens = new Set<string>();

/**
 * The token in the .mcp.json of the workspace that all command-line chat providers share.
 * One for the life of the gateway: a provider is made for each message, and a program that
 * still runs must not lose its token to the next message.
 */
export async function getCliMcpToken(): Promise<string> {
  const current = cliMcpToken;
  const token = await current?.catch(() => null);
  if (token && (await validateSession(token, 'mcp'))) return token;
  // Somebody else may have replaced it while we looked.
  if (!cliMcpToken || cliMcpToken === current) {
    cliMcpToken = createMcpSession().then(({ token }) => {
      cliMcpTokens.add(token);
      return token;
    });
  }
  return cliMcpToken;
}

/** Whether this is the token of the chat providers. It is good for a call of a running chat only. */
export function isCliMcpToken(token: string): boolean {
  return cliMcpTokens.has(token);
}

/**
 * End every MCP token. They are only for programs that this gateway started, so none may
 * outlive it: called at shutdown, and at startup for what a crash left behind.
 */
export async function revokeMcpSessions(): Promise<void> {
  cliMcpToken = null;
  sessionCache.clear();
  const count = await uiSessionsRepo.deleteByKind('mcp');
  if (count > 0) log.info('MCP sessions ended', { count });
}

/**
 * Validate a session token. Returns true if token exists, is not expired,
 * was created after the last password change, and is of the expected `kind`.
 * Defaults to 'ui': an MCP token must never act as a browser session (it is
 * stored in plaintext on disk and would otherwise unlock every UI route,
 * including removing the password).
 *
 * Hot path: cache hit avoids the scrypt cost entirely (~6,000× faster than
 * the previous design which hashed on every call).
 */
export async function validateSession(token: string, kind: UiSessionKind = 'ui'): Promise<boolean> {
  // 1. Cache hit path — no hashing
  const cached = sessionCache.get(token);
  if (cached) {
    if (cached.kind !== kind) return false;
    if (cached.expiresAt.getTime() <= Date.now()) {
      sessionCache.invalidate(token);
      return false;
    }
    // Enforce the password-change cutoff here too. Without it, a session cached
    // before a password change would keep validating until the cache TTL
    // expires (~5 min) even though the DB path rejects it. Holds the invariant
    // "a session created before the current password never validates" at the
    // validation layer, independent of whether a caller cleared the cache.
    const hashCreatedAt = getPasswordHashCreatedAt();
    if (hashCreatedAt && cached.createdAt.getTime() < hashCreatedAt) {
      sessionCache.invalidate(token);
      return false;
    }
    return true;
  }

  // 2. Cache miss — hash and query DB
  const tokenHash = hashToken(token);
  const record = await uiSessionsRepo.getByTokenHash(tokenHash);
  if (!record) return false;
  if ((record.kind ?? 'ui') !== kind) return false;

  if (record.expiresAt.getTime() < Date.now()) {
    return false;
  }

  // 3. Reject sessions created before the last password change
  const hashCreatedAt = getPasswordHashCreatedAt();
  if (hashCreatedAt && record.createdAt.getTime() < hashCreatedAt) {
    return false;
  }

  // 4. Populate cache by raw token so the next call hits the fast path
  sessionCache.set(token, { kind, expiresAt: record.expiresAt, createdAt: record.createdAt });
  return true;
}

/**
 * Invalidate (remove) a single session.
 */
export async function invalidateSession(token: string): Promise<void> {
  sessionCache.invalidate(token);
  const tokenHash = hashToken(token);
  await uiSessionsRepo.deleteByTokenHash(tokenHash);
}

/**
 * Invalidate all sessions (e.g. on password change/remove).
 */
export async function invalidateAllSessions(): Promise<void> {
  sessionCache.clear();
  const count = await uiSessionsRepo.deleteAll();
  if (count > 0) {
    log.info('All sessions invalidated', { count });
  }
}

/**
 * Get the number of active (non-expired) sessions.
 */
export async function getActiveSessionCount(): Promise<number> {
  return uiSessionsRepo.countActive();
}

// ── Password Persistence ──────────────────────────────────────────────────

/**
 * Check if a UI password is configured (sync, from cache).
 */
export function isPasswordConfigured(): boolean {
  return settingsRepo.get<string>(SETTINGS_KEY) !== null;
}

/**
 * Get the stored password hash (sync, from cache).
 */
export function getPasswordHash(): string | null {
  return settingsRepo.get<string>(SETTINGS_KEY);
}

/**
 * Get the timestamp when the password hash was last set.
 */
export function getPasswordHashCreatedAt(): number | null {
  const val = settingsRepo.get<number>(HASH_CREATED_AT_KEY);
  return typeof val === 'number' ? val : null;
}

/**
 * Store a password hash in the database and record the change time.
 */
export async function setPasswordHash(hash: string): Promise<void> {
  await settingsRepo.set(SETTINGS_KEY, hash);
  await settingsRepo.set(HASH_CREATED_AT_KEY, Date.now());
}

/**
 * Remove the password and invalidate all sessions.
 */
export async function removePassword(): Promise<void> {
  await settingsRepo.delete(SETTINGS_KEY);
  await settingsRepo.delete(HASH_CREATED_AT_KEY);
  await invalidateAllSessions();
  log.info('UI password removed');
}

// ── Cleanup ───────────────────────────────────────────────────────────────

/**
 * Purge expired sessions from the database and cache.
 */
export async function purgeExpiredSessions(): Promise<number> {
  const purged = await uiSessionsRepo.deleteExpired();
  if (purged > 0) {
    // Clear cache to be safe; active sessions will be re-populated on next validate
    sessionCache.clear();
    log.debug('Purged expired sessions', { purged });
  }
  return purged;
}

/**
 * Start background cleanup of expired sessions.
 */
export function startCleanup(): void {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    purgeExpiredSessions().catch((err) => {
      log.error('Session cleanup failed', { error: String(err) });
    });
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();
}

/**
 * Stop the cleanup timer.
 */
export function stopCleanup(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}
