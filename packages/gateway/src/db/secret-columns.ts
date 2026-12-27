/**
 * Columns outside of the settings and the Config Center that hold secrets. A TEXT column has
 * the envelope as its text, a JSONB column as its value; see data-encryption.ts.
 */

import { getLog } from '../services/log.js';
import {
  decryptJsonData,
  encryptJsonData,
  isDataEncryptionEnabled,
  isEncryptedEnvelope,
  isEncryptionTakenBack,
} from './data-encryption.js';
import { BaseRepository, parseJsonField } from './repositories/base.js';

const log = getLog('SecretColumns');

const reported = new Set<string>();

function open(parsed: unknown, what: string): unknown {
  if (!isEncryptedEnvelope(parsed)) return parsed;
  try {
    return decryptJsonData(parsed).value;
  } catch {
    if (reported.has(what)) return undefined;
    reported.add(what);
    log.error(
      `${what} cannot be decrypted, because the encryption key is another one than before. Enter it again.`
    );
    return undefined;
  }
}

/** For a TEXT column. */
export function sealText(value: string): string {
  return value && isDataEncryptionEnabled() ? JSON.stringify(encryptJsonData({ value })) : value;
}

export function openText(stored: string | null, what: string): string | undefined {
  if (!stored?.startsWith('{"__enc"')) return stored ?? undefined;
  return open(parseJsonField<unknown>(stored, stored), what) as string | undefined;
}

/** For a JSONB column. */
export function sealRecord(value: Record<string, string>): string {
  const secret = Object.keys(value).length > 0 && isDataEncryptionEnabled();
  return JSON.stringify(secret ? encryptJsonData({ value }) : value);
}

export function openRecord(stored: unknown, what: string): Record<string, string> {
  const parsed = parseJsonField<unknown>(stored as string | null, {});
  return (open(parsed, what) as Record<string, string> | undefined) ?? {};
}

const COLUMNS = [
  { table: 'local_providers', column: 'api_key', json: false },
  { table: 'mcp_servers', column: 'env', json: true },
  { table: 'mcp_servers', column: 'headers', json: true },
] as const;

class SecretColumns extends BaseRepository {
  /** Encrypts what is plain text, or the opposite when encryption is switched off. */
  async protect(): Promise<void> {
    const encrypt = isDataEncryptionEnabled();
    if (!encrypt && !isEncryptionTakenBack()) return;
    for (const { table, column, json } of COLUMNS) {
      const rows = await this.query<{ id: string; secret: string }>(
        `SELECT id, ${column} AS secret FROM ${table} WHERE ${column} IS NOT NULL`
      );
      for (const { id, secret } of rows) {
        const parsed = json ? parseJsonField<unknown>(secret, {}) : secret;
        const encrypted = json
          ? isEncryptedEnvelope(parsed)
          : String(secret).startsWith('{"__enc"');
        if (encrypted === encrypt) continue;
        const what = `${table}.${column} of ${id}`;
        const value = json ? openRecord(secret, what) : openText(secret, what);
        // Nothing to hide, or it cannot be read: it stays as it is.
        if (!value || Object.keys(value).length === 0) continue;
        const next = typeof value === 'string' ? sealText(value) : sealRecord(value);
        await this.execute(`UPDATE ${table} SET ${column} = $1 WHERE id = $2`, [next, id]);
      }
    }
    await this.protectWebhooks(encrypt);
  }

  /** The secret of a webhook is one field of the config of its trigger. */
  private async protectWebhooks(encrypt: boolean): Promise<void> {
    const rows = await this.query<{ id: string; config: string }>(
      `SELECT id, config FROM triggers WHERE type = 'webhook'`
    );
    for (const { id, config } of rows) {
      const parsed = parseJsonField<{ secret?: unknown }>(config, {});
      const { secret } = parsed;
      if (typeof secret !== 'string' || secret.startsWith('{"__enc"') === encrypt) continue;
      const value = openText(secret, `The secret of trigger ${id}`);
      if (!value) continue;
      await this.execute(`UPDATE triggers SET config = $1 WHERE id = $2`, [
        JSON.stringify({ ...parsed, secret: sealText(value) }),
        id,
      ]);
    }
  }
}

export async function protectSecretColumns(): Promise<void> {
  await new SecretColumns().protect();
}
