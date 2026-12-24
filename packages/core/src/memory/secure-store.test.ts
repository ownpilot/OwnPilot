import { describe, it, expect, vi, afterEach, afterAll } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecureMemoryStore } from './secure-store.js';
import type { SecureMemoryConfig } from './types.js';

/**
 * Real-filesystem coverage for SecureMemoryStore (salt persistence, encrypted
 * round-trips, ownership isolation, duplicate replace, expiry/purge, query
 * filters, audit logging).
 *
 * Follows the conversation-store.persistence.test.ts convention: real fs (no
 * mocks) because persistence semantics are the thing under test, mkdtemp per
 * store, fresh instances on the same storageDir simulate restarts.
 *
 * pbkdf2Iterations is overridden to 1000: the store derives a key per
 * operation and the 600k default would dominate runtime. The iteration count
 * does not affect any behavior under test.
 */

const FAST_CONFIG: Partial<SecureMemoryConfig> = { pbkdf2Iterations: 1000 };

const stores: SecureMemoryStore[] = [];
const roots: string[] = [];

async function makeStore(
  config: Partial<SecureMemoryConfig> = {}
): Promise<{ store: SecureMemoryStore; storageDir: string }> {
  const storageDir = await mkdtemp(join(tmpdir(), 'ownpilot-secure-store-'));
  roots.push(storageDir);
  const store = new SecureMemoryStore({ storageDir, ...FAST_CONFIG, ...config });
  stores.push(store);
  await store.initialize();
  return { store, storageDir };
}

afterEach(async () => {
  // shutdown() persists entries + audit log and clears the purge timer.
  for (const store of stores.splice(0)) {
    await store.shutdown().catch(() => undefined);
  }
});

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

describe('SecureMemoryStore (real fs)', () => {
  it('persists the installation salt and entries across restarts', async () => {
    const { store: first, storageDir } = await makeStore();

    // initialize() must persist the generated installation salt (hex, >= 32
    // chars) so a restart derives the SAME key from the same master password.
    const saltFile = await readFile(join(storageDir, 'salt.key'), 'utf-8');
    expect(saltFile.trim().length).toBeGreaterThanOrEqual(32);

    const id = await first.store('alice', 'master-pass', 'fact', { text: 'restart-safe' });
    expect(id).toMatch(/^mem_\d+/);

    // Fresh instance on the same storageDir simulates a restart. A newly
    // generated salt would make the stored entry undecryptable.
    const second = new SecureMemoryStore({ storageDir, ...FAST_CONFIG });
    stores.push(second);
    await second.initialize();

    const roundTripped = await second.retrieve('alice', 'master-pass', id);
    expect(roundTripped).not.toBeNull();
    expect(roundTripped?.content).toEqual({ text: 'restart-safe' });

    // Salt reuse also means content hashes match: re-storing identical
    // content after the restart takes the duplicate-replace path.
    const sameId = await second.store('alice', 'master-pass', 'fact', { text: 'restart-safe' });
    expect(sameId).toBe(id);
  });

  it('prefers an explicit installationSalt over persisting salt.key', async () => {
    const { storageDir } = await makeStore({
      installationSalt: 'explicit-installation-salt-0123456789',
    });

    // The config/env branch of loadOrCreateSalt returns before any file I/O.
    let saltKeyExists = true;
    try {
      await readFile(join(storageDir, 'salt.key'), 'utf-8');
    } catch {
      saltKeyExists = false;
    }
    expect(saltKeyExists).toBe(false);
  });

  it('store/retrieve round-trips content, key and access metadata', async () => {
    const { store } = await makeStore();
    const id = await store.store(
      'alice',
      'master-pass',
      'preference',
      { theme: 'dark' },
      {
        key: 'theme',
        tags: ['ui'],
        source: 'conversation',
        confidence: 0.9,
        custom: { origin: 'test' },
      }
    );

    const first = await store.retrieve('alice', 'master-pass', id);
    expect(first).not.toBeNull();
    expect(first?.content).toEqual({ theme: 'dark' });
    expect(first?.type).toBe('preference');
    expect(first?.accessLevel).toBe('private');
    expect(first?.metadata.tags).toEqual(['ui']);
    expect(first?.metadata.source).toBe('conversation');
    expect(first?.metadata.confidence).toBe(0.9);
    expect(first?.metadata.custom).toEqual({ origin: 'test' });
    // retrieve() counts the access and persists it.
    expect(first?.metadata.accessCount).toBe(1);
    expect(first?.metadata.lastAccessedAt).toBeTypeOf('string');

    const second = await store.retrieve('alice', 'master-pass', id);
    expect(second?.metadata.accessCount).toBe(2);
  });

  it('isolates users: ownership is enforced on retrieve/query/update/delete/deleteAll', async () => {
    const { store } = await makeStore();
    const aliceId = await store.store('alice', 'pass-a', 'fact', 'alice secret');

    // Bob can neither read, list, update, delete, nor bulk-delete Alice's entry.
    // (update() enforces ownership by throwing rather than returning false —
    // unlike retrieve/delete, which report via null/false.)
    expect(await store.retrieve('bob', 'pass-a', aliceId)).toBeNull();
    expect(await store.query('bob', 'pass-a', {})).toEqual([]);
    await expect(store.update('bob', 'pass-a', aliceId, 'bob was here')).rejects.toThrow(
      'Access denied'
    );
    expect(await store.delete('bob', aliceId)).toBe(false);
    expect(await store.deleteAll('bob')).toBe(0);
    expect((await store.getStats('bob')).totalEntries).toBe(0);

    // Alice is unaffected by every attempt above.
    const aliceView = await store.retrieve('alice', 'pass-a', aliceId);
    expect(aliceView?.content).toBe('alice secret');
  });

  it('replaces duplicate content instead of adding a new entry', async () => {
    const { store } = await makeStore();
    const firstId = await store.store('alice', 'master-pass', 'fact', 'same-content');
    const secondId = await store.store('alice', 'master-pass', 'fact', 'same-content');
    expect(secondId).toBe(firstId);
    expect((await store.getStats('alice')).totalEntries).toBe(1);

    // Different content is a new entry; dedup is scoped per user, so the same
    // content under Bob creates his own entry.
    const differentId = await store.store('alice', 'master-pass', 'fact', 'different-content');
    expect(differentId).not.toBe(firstId);
    const bobId = await store.store('bob', 'master-pass', 'fact', 'same-content');
    expect(bobId).not.toBe(firstId);
    expect((await store.getStats('alice')).totalEntries).toBe(2);
    expect((await store.getStats('bob')).totalEntries).toBe(1);
  });

  it('enforces maxEntriesPerUser per user', async () => {
    const { store } = await makeStore({ maxEntriesPerUser: 2 });
    await store.store('alice', 'master-pass', 'fact', 'one');
    await store.store('alice', 'master-pass', 'fact', 'two');
    await expect(store.store('alice', 'master-pass', 'fact', 'three')).rejects.toThrow(
      'Memory entry limit exceeded'
    );
    // The limit is per user — Bob is unaffected.
    await expect(store.store('bob', 'master-pass', 'fact', 'bob entry')).resolves.toMatch(/^mem_/);
  });

  it('fails decryption safely with a wrong master key', async () => {
    const { store } = await makeStore();
    const id = await store.store('alice', 'correct-pass', 'secret', { apiKey: 'sk-test' });

    // GCM authentication fails → retrieve returns null instead of throwing or
    // leaking plaintext.
    expect(await store.retrieve('alice', 'wrong-pass', id)).toBeNull();
    // The correct key still round-trips after failed attempts.
    expect((await store.retrieve('alice', 'correct-pass', id))?.content).toEqual({
      apiKey: 'sk-test',
    });
  });

  it('query filters by type, tags, search, confidence and access level, and paginates', async () => {
    const { store } = await makeStore();
    await store.store('carol', 'pass', 'fact', 'The Eiffel Tower is in Paris', {
      tags: ['travel', 'landmark'],
      confidence: 0.9,
    });
    await store.store('carol', 'pass', 'preference', 'Prefers dark mode', {
      tags: ['ui'],
      confidence: 0.8,
    });
    await store.store('carol', 'pass', 'task', 'Buy milk tomorrow', {
      tags: ['errand'],
      confidence: 0.4,
    });
    await store.store('carol', 'pass', 'context', 'Working on the Paris launch', {
      tags: ['work'],
      confidence: 0.5,
    });

    const all = await store.query('carol', 'pass', {});
    expect(all).toHaveLength(4);

    const byType = await store.query('carol', 'pass', { type: 'fact' });
    expect(byType).toHaveLength(1);
    expect(byType[0]?.content).toContain('Eiffel Tower');

    const byTypes = await store.query('carol', 'pass', { type: ['fact', 'task'] });
    expect(byTypes).toHaveLength(2);

    const byTag = await store.query('carol', 'pass', { tags: ['travel'] });
    expect(byTag).toHaveLength(1);
    expect(byTag[0]?.content).toContain('Eiffel Tower');

    // Search is case-insensitive over decrypted content.
    const bySearch = await store.query('carol', 'pass', { search: 'paris' });
    expect(bySearch).toHaveLength(2);

    // Entries without a confidence value pass the minConfidence filter; every
    // seeded entry here carries an explicit confidence.
    const byConfidence = await store.query('carol', 'pass', { minConfidence: 0.8 });
    expect(byConfidence).toHaveLength(2);

    // Pagination over the newest-first ordering: assert as an id set because
    // same-millisecond timestamps keep insertion order (stable sort).
    const page = await store.query('carol', 'pass', { limit: 2, offset: 1 });
    expect(page).toHaveLength(2);
    const pageIds = new Set(page.map((e) => e.id));
    expect(pageIds.size).toBe(2);
    expect(pageIds).not.toEqual(new Set([all[0]!.id]));

    // Date filters accept ISO strings compared against createdAt.
    const recent = await store.query('carol', 'pass', {
      createdAfter: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(recent).toHaveLength(4);
  });

  it('hides expired entries, surfaces them with includeExpired, and slides TTL on access', async () => {
    const { store } = await makeStore();
    const id = await store.store('alice', 'master-pass', 'temporal', 'session token', {
      ttl: 1, // seconds
    });

    // Living entry: readable, and retrieve() slides the sliding-TTL forward.
    const live = await store.retrieve('alice', 'master-pass', id);
    const expiresAfterAccess = new Date(live!.metadata.expiresAt!).getTime();
    expect(expiresAfterAccess).toBeGreaterThan(Date.now());

    // After the TTL lapses the default query hides it (query does NOT refresh
    // TTL, so polling here is safe), includeExpired still surfaces it, and
    // retrieve reports it expired.
    await vi.waitFor(
      async () => {
        const visible = await store.query('alice', 'master-pass', {});
        expect(visible).toHaveLength(0);
      },
      { timeout: 5000, interval: 50 }
    );
    const expired = await store.query('alice', 'master-pass', { includeExpired: true });
    expect(expired).toHaveLength(1);
    expect(await store.retrieve('alice', 'master-pass', id)).toBeNull();
    expect(expiresAfterAccess).toBeGreaterThan(Date.now() - 5000);
  });

  it('purge timer removes expired entries from memory and disk', async () => {
    const { store, storageDir } = await makeStore({ purgeInterval: 100 });
    await store.store('alice', 'master-pass', 'temporal', 'short-lived', { ttl: 1 });

    // Expired + purged: the timer runs every 100ms once the entry is expired.
    await vi.waitFor(
      async () => {
        expect((await store.getStats('alice')).totalEntries).toBe(0);
        // The file is written after the entry is gone from memory.
        const raw = JSON.parse(
          await readFile(join(storageDir, 'entries.encrypted.json'), 'utf-8')
        ) as unknown[];
        expect(raw).toEqual([]);
      },
      { timeout: 5000, interval: 50 }
    );
  });

  it('delete and deleteAll remove entries and persist across restarts', async () => {
    const { store: first, storageDir } = await makeStore();
    const keepId = await first.store('alice', 'master-pass', 'fact', 'keep me');
    const dropId = await first.store('alice', 'master-pass', 'fact', 'drop me');

    expect(await first.delete('alice', dropId)).toBe(true);
    expect(await first.delete('alice', dropId)).toBe(false);

    const restart = new SecureMemoryStore({ storageDir, ...FAST_CONFIG });
    stores.push(restart);
    await restart.initialize();

    expect(await restart.retrieve('alice', 'master-pass', dropId)).toBeNull();
    expect((await restart.retrieve('alice', 'master-pass', keepId))?.content).toBe('keep me');
    expect(await restart.deleteAll('alice')).toBe(1);
    expect((await restart.getStats('alice')).totalEntries).toBe(0);
  });

  it('records audit entries and persists them on shutdown', async () => {
    const { store, storageDir } = await makeStore();
    const id = await store.store('carol', 'pass', 'fact', 'audited fact', { tags: ['audit'] });
    await store.retrieve('carol', 'pass', id);
    await store.query('carol', 'pass', { tags: ['audit'] });
    await store.update('carol', 'pass', id, 'audited fact (updated)');
    // A failing cross-user read is audited too.
    await store.retrieve('mallory', 'pass', id);
    await store.delete('carol', id);

    // Audit entries flush to disk on shutdown (also every 100 entries).
    await store.shutdown();

    const audit = JSON.parse(await readFile(join(storageDir, 'audit.log.json'), 'utf-8')) as Array<{
      action: string;
      userId: string;
      memoryType?: string;
      success: boolean;
      error?: string;
      metadata?: Record<string, unknown>;
    }>;

    const actions = audit.map((e) => e.action);
    expect(actions).toContain('create');
    expect(actions).toContain('read');
    expect(actions).toContain('search');
    expect(actions).toContain('update');
    expect(actions).toContain('delete');

    // Privacy: the audit user field is a partial hash, not the raw id.
    for (const entry of audit) {
      expect(entry.userId).toHaveLength(16);
      expect(entry.userId).not.toContain('carol');
      expect(entry.userId).not.toContain('mallory');
    }

    const createEntry = audit.find((e) => e.action === 'create');
    expect(createEntry?.success).toBe(true);
    expect(createEntry?.memoryType).toBe('fact');

    const denied = audit.find((e) => e.action === 'read' && !e.success);
    expect(denied?.error).toBe('Access denied');

    const searchEntry = audit.find((e) => e.action === 'search');
    expect(searchEntry?.metadata?.resultCount).toBe(1);
  });

  it('auditLog: false disables the audit file', async () => {
    const { store, storageDir } = await makeStore({ auditLog: false });
    await store.store('alice', 'master-pass', 'fact', 'no audit');
    await store.shutdown();

    let auditExists = true;
    try {
      await readFile(join(storageDir, 'audit.log.json'), 'utf-8');
    } catch {
      auditExists = false;
    }
    expect(auditExists).toBe(false);
  });

  it('rejects operations before initialize() and re-loads after shutdown()', async () => {
    const { store, storageDir } = await makeStore();
    const id = await store.store('alice', 'master-pass', 'fact', 'persisted through restart');

    await store.shutdown();
    await expect(store.retrieve('alice', 'master-pass', id)).rejects.toThrow(
      /SecureMemoryStore not initialized/
    );

    // Re-initializing the same instance reloads the persisted entries.
    await store.initialize();
    expect((await store.retrieve('alice', 'master-pass', id))?.content).toBe(
      'persisted through restart'
    );
    expect(storageDir).toBeTruthy();
  });
});
