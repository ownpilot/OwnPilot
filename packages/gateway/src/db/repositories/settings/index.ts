/**
 * Settings Repository (PostgreSQL)
 *
 * Key-value store for application settings
 */

import { BaseRepository, ensureTable } from '../base.js';
import { getLog } from '../../../services/log.js';
import {
  decryptJsonData,
  encryptJsonData,
  isDataEncryptionEnabled,
  isEncryptedEnvelope,
  isEncryptionTakenBack,
  setForeignEncryptionKey,
} from '../../data-encryption.js';

const log = getLog('SettingsRepo');

interface Setting {
  key: string;
  value: unknown;
  updatedAt: Date;
}

interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
}

function safeParseJSON(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    log.warn('[Settings] Corrupt JSON value, returning null');
    return null;
  }
}

/** Settings that are encrypted in the database. */
const SECRET_KEYS =
  /^(api_key:|provider_auth:|(gateway_api_keys|gateway_jwt_secret|telegram_bot_token)$)/;

/** Encrypted with the key of the server, so another process sees whether it has the same one. */
const KEY_CHECK = 'encryption.check';

const encode = (key: string, value: unknown) =>
  JSON.stringify(
    SECRET_KEYS.test(key) && isDataEncryptionEnabled() ? encryptJsonData({ value }) : value
  );

const unreadable = new Set<string>();

/** The value of a row. Undefined for a secret that belongs to another encryption key. */
function decode({ key, value }: SettingRow): unknown {
  const parsed = safeParseJSON(value);
  if (!isEncryptedEnvelope(parsed)) return parsed;
  try {
    return decryptJsonData(parsed).value;
  } catch {
    if (!unreadable.has(key) && key !== KEY_CHECK) {
      log.error(
        `The setting "${key}" cannot be decrypted, because the encryption key is another one than before. It counts as not set: enter it again.`
      );
    }
    unreadable.add(key);
    return undefined;
  }
}

const readable = (rows: SettingRow[]): Setting[] =>
  rows
    .map((row) => ({ key: row.key, value: decode(row), updatedAt: new Date(row.updated_at) }))
    .filter((setting) => setting.value !== undefined && setting.key !== KEY_CHECK);

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
  )
`;

// In-memory cache for sync access (populated at startup)
const settingsCache: Map<string, unknown> = new Map();
let cacheInitialized = false;

export class SettingsRepository extends BaseRepository {
  /**
   * Initialize the settings table and cache
   */
  async initialize(): Promise<void> {
    await ensureTable('settings', CREATE_TABLE_SQL);
    await this.loadCache();
  }

  /**
   * Load all settings into cache for sync access
   */
  private async loadCache(): Promise<void> {
    const rows = await this.query<SettingRow>('SELECT * FROM settings');
    settingsCache.clear();
    for (const { key, value } of readable(rows)) settingsCache.set(key, value);
    const check = rows.find((row) => row.key === KEY_CHECK);
    setForeignEncryptionKey(check !== undefined && decode(check) === undefined);
    cacheInitialized = true;
  }

  /**
   * Get a setting value (sync - uses cache)
   */
  get<T = unknown>(key: string): T | null {
    if (!cacheInitialized) {
      log.warn(`[Settings] Cache not initialized, returning null for key: ${key}`);
      return null;
    }
    return (settingsCache.get(key) as T) ?? null;
  }

  /**
   * Get a setting value (async - from database)
   */
  async getAsync<T = unknown>(key: string): Promise<T | null> {
    const row = await this.queryOne<SettingRow>('SELECT * FROM settings WHERE key = $1', [key]);
    return row ? ((decode(row) as T | undefined) ?? null) : null;
  }

  /**
   * Set a setting value
   */
  async set<T = unknown>(key: string, value: T): Promise<void> {
    await this.execute(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT(key) DO UPDATE SET
         value = EXCLUDED.value,
         updated_at = EXCLUDED.updated_at`,
      [key, encode(key, value)]
    );
    unreadable.delete(key);
    // Update cache
    settingsCache.set(key, value);
  }

  /**
   * Get all settings
   */
  async getAll(): Promise<Setting[]> {
    const rows = await this.query<SettingRow>('SELECT * FROM settings ORDER BY key ASC');
    return readable(rows);
  }

  /**
   * Get settings by prefix
   */
  async getByPrefix(prefix: string): Promise<Setting[]> {
    const rows = await this.query<SettingRow>(
      'SELECT * FROM settings WHERE key LIKE $1 ORDER BY key ASC',
      [`${prefix}%`]
    );
    return readable(rows);
  }

  /**
   * Delete a setting
   */
  async delete(key: string): Promise<boolean> {
    const result = await this.execute('DELETE FROM settings WHERE key = $1', [key]);
    unreadable.delete(key);
    settingsCache.delete(key);
    return result.changes > 0;
  }

  /**
   * Delete settings by prefix
   */
  async deleteByPrefix(prefix: string): Promise<number> {
    const result = await this.execute('DELETE FROM settings WHERE key LIKE $1', [`${prefix}%`]);
    // Clear affected cache entries
    for (const key of settingsCache.keys()) {
      if (key.startsWith(prefix)) {
        settingsCache.delete(key);
      }
    }
    return result.changes;
  }

  /**
   * Check if a setting exists
   */
  async has(key: string): Promise<boolean> {
    if (SECRET_KEYS.test(key)) return (await this.getAsync(key)) !== null;
    const row = await this.queryOne<{ count: string }>(
      'SELECT COUNT(*) as count FROM settings WHERE key = $1',
      [key]
    );
    return parseInt(row?.count ?? '0', 10) > 0;
  }

  /**
   * For the server at its start: makes its encryption key the one of this database, and encrypts
   * the secrets that are plain text. With encryption switched off it does the opposite.
   */
  async protectSecrets(): Promise<void> {
    setForeignEncryptionKey(false);
    const rows = await this.query<SettingRow>('SELECT * FROM settings');
    const encrypt = isDataEncryptionEnabled();
    if (!encrypt && !isEncryptionTakenBack()) return;
    let changed = 0;
    for (const row of rows.filter(({ key }) => SECRET_KEYS.test(key))) {
      const parsed = safeParseJSON(row.value);
      const value = decode(row);
      if (value === undefined || parsed === null || isEncryptedEnvelope(parsed) === encrypt)
        continue;
      const next = encode(row.key, value);
      if (JSON.stringify(decode({ ...row, value: next })) !== JSON.stringify(value)) continue;
      // Not when somebody saved another value meanwhile.
      const result = await this.execute(
        'UPDATE settings SET value = $1 WHERE key = $2 AND value = $3',
        [next, row.key, row.value]
      );
      changed += result.changes;
    }
    if (changed > 0) {
      log.info(
        `${changed} secrets in the settings are ${encrypt ? 'encrypted' : 'plain text'} now`
      );
    }

    const check = rows.find((row) => row.key === KEY_CHECK);
    if (!encrypt || (check && decode(check) !== undefined)) return;
    if (check) log.error('The encryption key is another one than before. A new one is in use now.');
    await this.execute(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [KEY_CHECK, JSON.stringify(encryptJsonData({ value: true }))]
    );
  }

  /** There is a secret, but it belongs to another encryption key. That is not the same as none. */
  isUnreadable(key: string): boolean {
    return unreadable.has(key);
  }

  /**
   * Count all settings
   */
  async count(): Promise<number> {
    const row = await this.queryOne<{ count: string }>('SELECT COUNT(*) as count FROM settings');
    return parseInt(row?.count ?? '0', 10);
  }
}

export const settingsRepo = new SettingsRepository();

// Factory function
export function createSettingsRepository(): SettingsRepository {
  return new SettingsRepository();
}

/**
 * Initialize settings repository (call at startup)
 */
export async function initializeSettingsRepo(): Promise<void> {
  await settingsRepo.initialize();
}
