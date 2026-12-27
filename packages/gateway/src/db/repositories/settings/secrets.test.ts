/** Secrets in the settings table, against a table in memory. */

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const table = vi.hoisted(() => new Map<string, string>());

vi.mock('../../adapters/index.js', () => {
  const row = (key: string) => ({ key, value: table.get(key)!, updated_at: '2026-01-01' });
  const adapter = {
    query: async (sql: string, params: string[] = []) => {
      const prefix = sql.includes('LIKE') ? params[0]!.slice(0, -1) : '';
      return [...table.keys()].filter((key) => key.startsWith(prefix)).map(row);
    },
    queryOne: async (sql: string, params: string[] = []) => {
      if (!sql.includes('FROM settings')) return { exists: true };
      return table.has(params[0]!) ? row(params[0]!) : null;
    },
    execute: async (sql: string, params: string[]) => {
      if (sql.startsWith('UPDATE')) {
        const [value, key, before] = params as [string, string, string];
        if (table.get(key) !== before) return { changes: 0 };
        table.set(key, value);
      } else {
        table.set(params[0]!, params[1]!);
      }
      return { changes: 1 };
    },
    exec: async () => undefined,
    isConnected: () => true,
  };
  return { getAdapter: async () => adapter, getAdapterSync: () => adapter };
});

const { SettingsRepository } = await import('./index.js');
const { resetDataEncryptionKeyCache } = await import('../../data-encryption.js');

const useKey = (key: string) => {
  process.env.OWNPILOT_ENCRYPTION_KEY = key;
  resetDataEncryptionKeyCache();
};
const start = async () => {
  const repo = new SettingsRepository();
  await repo.initialize();
  return repo;
};
/** The server also makes its key the one of the database. */
const startServer = async () => {
  const repo = await start();
  await repo.protectSecrets();
  return repo;
};

const before = process.env.OWNPILOT_ENCRYPTION_KEY!;

describe('secrets in the settings', () => {
  beforeEach(() => {
    table.clear();
    delete process.env.OWNPILOT_DISABLE_DATA_ENCRYPTION;
    useKey('server');
  });
  afterAll(() => useKey(before));

  it.each([
    'api_key:openai',
    'provider_auth:xai',
    'gateway_api_keys',
    'gateway_jwt_secret',
    'telegram_bot_token',
  ])('writes %s encrypted and reads it everywhere', async (key) => {
    const repo = await startServer();
    await repo.set(key, 'sk-secret');
    expect(table.get(key)).not.toContain('sk-secret');
    expect(repo.get(key)).toBe('sk-secret');
    expect(await repo.getAsync(key)).toBe('sk-secret');
    expect(await repo.has(key)).toBe(true);
    expect((await repo.getAll()).map((s) => s.value)).toEqual(['sk-secret']);
    expect((await repo.getByPrefix(key)).map((s) => s.value)).toEqual(['sk-secret']);
    expect((await start()).get(key)).toBe('sk-secret');
  });

  it('leaves the other settings as they are', async () => {
    const repo = await startServer();
    await repo.set('gateway_api_keys_hint', 'x');
    await repo.set('default_ai_model', 'm');
    expect(table.get('gateway_api_keys_hint')).toBe('"x"');
    expect(table.get('default_ai_model')).toBe('"m"');
  });

  it('encrypts old secrets once, and gives them back as plain text when it is switched off', async () => {
    table.set('api_key:openai', '"sk-old"');
    table.set('default_ai_model', '"m"');
    expect((await startServer()).get('api_key:openai')).toBe('sk-old');
    const stored = table.get('api_key:openai');
    expect(stored).not.toContain('sk-old');
    expect(table.get('default_ai_model')).toBe('"m"');

    await startServer();
    expect(table.get('api_key:openai')).toBe(stored);

    process.env.OWNPILOT_DISABLE_DATA_ENCRYPTION = '1';
    expect((await startServer()).get('api_key:openai')).toBe('sk-old');
    expect(table.get('api_key:openai')).toBe('"sk-old"');
  });

  it('does not let a process with another key write secrets', async () => {
    await (await startServer()).set('api_key:openai', 'sk-1');
    const stored = table.get('api_key:openai');

    useKey('command line');
    const cli = await start();
    expect(cli.get('api_key:openai')).toBeNull();
    expect(await cli.has('api_key:openai')).toBe(false);
    expect(cli.isUnreadable('api_key:openai')).toBe(true);
    expect(cli.isUnreadable('api_key:anthropic')).toBe(false);
    await expect(cli.set('api_key:openai', 'sk-2')).rejects.toThrow('another encryption key');
    expect(cli.get('api_key:openai')).toBeNull();
    await cli.set('default_ai_model', 'm');

    useKey('server');
    expect(table.get('api_key:openai')).toBe(stored);
    expect((await startServer()).get('api_key:openai')).toBe('sk-1');
  });

  it('starts with a lost key, keeps what it cannot read, and takes new values', async () => {
    await (await startServer()).set('api_key:openai', 'sk-1');
    const stored = table.get('api_key:openai');

    useKey('new');
    const server = await startServer();
    expect(table.get('api_key:openai')).toBe(stored);
    expect(await server.getByPrefix('api_key:')).toEqual([]);
    await server.set('api_key:openai', 'sk-2');
    expect((await start()).get('api_key:openai')).toBe('sk-2');
  });
});
