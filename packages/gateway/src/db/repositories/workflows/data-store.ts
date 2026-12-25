/**
 * Values that workflows keep between runs (the Data Store node).
 */

import { BaseRepository } from '../base.js';

/** Per namespace, so one runaway workflow cannot fill the store for the others. */
const MAX_ENTRIES = 10_000;

export class WorkflowDataStoreRepository extends BaseRepository {
  async get(namespace: string, key: string): Promise<unknown> {
    const row = await this.queryOne<{ value: unknown }>(
      'SELECT value FROM workflow_data_store WHERE namespace = $1 AND key = $2',
      [namespace, key]
    );
    return row?.value ?? null;
  }

  async has(namespace: string, key: string): Promise<boolean> {
    const row = await this.queryOne(
      'SELECT 1 AS found FROM workflow_data_store WHERE namespace = $1 AND key = $2',
      [namespace, key]
    );
    return row !== null;
  }

  async list(namespace: string): Promise<string[]> {
    const rows = await this.query<{ key: string }>(
      'SELECT key FROM workflow_data_store WHERE namespace = $1 ORDER BY created_at, key',
      [namespace]
    );
    return rows.map((row) => row.key);
  }

  /** Returns the value that was there before. */
  async set(namespace: string, key: string, value: unknown): Promise<unknown> {
    // A full store refuses new keys; dropping old ones would lose data silently.
    const row = await this.queryOne<{ previous: unknown }>(
      `WITH old AS (
         SELECT value FROM workflow_data_store WHERE namespace = $1 AND key = $2
       )
       INSERT INTO workflow_data_store (namespace, key, value)
       SELECT $1, $2, $3::jsonb
       WHERE EXISTS (SELECT 1 FROM old)
          OR (SELECT COUNT(*) FROM workflow_data_store WHERE namespace = $1) < $4
       ON CONFLICT (namespace, key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
       RETURNING (SELECT value FROM old) AS previous`,
      [namespace, key, JSON.stringify(value ?? null), MAX_ENTRIES]
    );
    if (!row) {
      throw new Error(
        `Data store namespace "${namespace}" is full (${MAX_ENTRIES} keys). Delete some keys or use another namespace.`
      );
    }
    return row.previous ?? null;
  }

  async delete(namespace: string, key: string): Promise<boolean> {
    const result = await this.execute(
      'DELETE FROM workflow_data_store WHERE namespace = $1 AND key = $2',
      [namespace, key]
    );
    return result.changes > 0;
  }
}

export const workflowDataStoreRepo = new WorkflowDataStoreRepository();
