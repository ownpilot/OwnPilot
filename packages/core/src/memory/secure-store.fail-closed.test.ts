/**
 * Real-filesystem tests for SecureMemoryStore write-path fail-closed behaviour.
 *
 * Kept separate from secure-store.test.ts (owned elsewhere).
 *
 * Regressions (2026-10 round 58):
 *  - F582: store() dedups by a content hash keyed only by the installation
 *    salt, and update()/dedup re-encrypted the existing entry under whatever
 *    master key the caller passed. One write with a wrong key silently re-keyed
 *    the entry, making it permanently unreadable with the user's real key.
 *  - F583: store() deduped into an EXPIRED entry, inheriting its past
 *    expiresAt — the memory just stored was invisible immediately.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecureMemoryStore } from './secure-store.js';

const GOOD = 'correct-master-key';
const BAD = 'wrong-master-key';

describe('SecureMemoryStore fail-closed writes (real fs)', () => {
  let dir: string;
  let store: SecureMemoryStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ownpilot-secure-store-'));
    store = new SecureMemoryStore({
      storageDir: dir,
      pbkdf2Iterations: 1000,
      installationSalt: 'fail-closed-test-salt-0123456789abcdef',
      purgeInterval: 0,
      auditLog: false,
    });
    await store.initialize();
  });

  afterEach(async () => {
    await store.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  it('rejects update() with a wrong master key and keeps the entry readable', async () => {
    const id = await store.store('alice', GOOD, 'fact', 'likes tea');
    await expect(store.update('alice', BAD, id, 'likes coffee')).rejects.toThrow(
      'wrong master key'
    );
    expect((await store.retrieve('alice', GOOD, id))?.content).toBe('likes tea');
    // The right key still updates normally.
    expect(await store.update('alice', GOOD, id, 'likes coffee')).toBe(true);
    expect((await store.retrieve('alice', GOOD, id))?.content).toBe('likes coffee');
  });

  it('rejects a wrong-key duplicate store() instead of re-keying the original', async () => {
    const id = await store.store('alice', GOOD, 'fact', 'birthday is 1 May');
    await expect(store.store('alice', BAD, 'fact', 'birthday is 1 May')).rejects.toThrow(
      'wrong master key'
    );
    expect((await store.retrieve('alice', GOOD, id))?.content).toBe('birthday is 1 May');
    expect(await store.store('alice', GOOD, 'fact', 'birthday is 1 May')).toBe(id);
  });

  it('never dedups into an expired entry', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const expiredId = await store.store('bob', GOOD, 'fact', 'works at Acme', {
      expiresAt: past,
    });
    const id = await store.store('bob', GOOD, 'fact', 'works at Acme');
    expect(id).not.toBe(expiredId);
    expect((await store.retrieve('bob', GOOD, id))?.content).toBe('works at Acme');
    expect(await store.query('bob', GOOD, { search: 'acme' })).toHaveLength(1);
    // A live duplicate still dedups.
    expect(await store.store('bob', GOOD, 'fact', 'works at Acme')).toBe(id);
  });
});
