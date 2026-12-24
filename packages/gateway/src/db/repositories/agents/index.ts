/**
 * Agents Repository (PostgreSQL)
 *
 * Stores agent configurations
 */

import { BaseRepository, parseJsonField } from '../base.js';
import { buildUpdateStatement, type RawSetClause } from '../query-helpers.js';

export interface AgentRecord {
  id: string;
  name: string;
  systemPrompt?: string;
  provider: string;
  model: string;
  config: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

interface AgentRow {
  id: string;
  name: string;
  system_prompt: string | null;
  provider: string;
  model: string;
  config: string;
  created_at: string;
  updated_at: string;
}

function rowToAgent(row: AgentRow): AgentRecord {
  return {
    id: row.id,
    name: row.name,
    systemPrompt: row.system_prompt ?? undefined,
    provider: row.provider,
    model: row.model,
    config: parseJsonField(row.config, {}),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

interface DirectoryFilter {
  kind?: 'all' | 'chat' | 'scheduled';
  search?: string;
}
interface DirectoryRow extends AgentRow {
  has_chat_profile: boolean;
}

function directoryWhere(filter: DirectoryFilter): { sql: string; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.kind === 'chat') clauses.push('s.agent_id IS NULL');
  if (filter.kind === 'scheduled') clauses.push('s.agent_id IS NOT NULL');
  if (filter.search) {
    params.push(`%${filter.search}%`);
    clauses.push(
      "(a.name ILIKE $1 OR s.identity->>'name' ILIKE $1 OR s.identity->>'role' ILIKE $1 OR s.purpose->>'mission' ILIKE $1)"
    );
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

export class AgentsRepository extends BaseRepository {
  async lockForUpdate(id: string): Promise<void> {
    await this.query('SELECT id FROM agents WHERE id = $1 FOR UPDATE', [id]);
  }

  /** One row per identity, including legacy scheduled profiles without a chat record. */
  async getDirectoryPage(
    limit: number,
    offset: number,
    filter: DirectoryFilter = {}
  ): Promise<Array<AgentRecord & { hasChatProfile: boolean }>> {
    const { sql, params } = directoryWhere(filter);
    const rows = await this.query<DirectoryRow>(
      `SELECT COALESCE(a.id, s.agent_id) AS id,
        COALESCE(a.name, s.identity->>'name', 'Unnamed profile') AS name,
        a.system_prompt,
        COALESCE(a.provider, s.provider->>'providerId', 'default') AS provider,
        COALESCE(a.model, s.provider->>'modelId', 'default') AS model,
        COALESCE(a.config, '{}'::jsonb) AS config,
        COALESCE(a.created_at, s.created_at AT TIME ZONE 'UTC') AS created_at,
        COALESCE(a.updated_at, s.updated_at AT TIME ZONE 'UTC') AS updated_at,
        a.id IS NOT NULL AS has_chat_profile
       FROM agents a FULL OUTER JOIN agent_souls s ON s.agent_id = a.id
       ${sql} ORDER BY name ASC, id ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    return rows.map((row) => ({ ...rowToAgent(row), hasChatProfile: row.has_chat_profile }));
  }

  async countDirectory(filter: DirectoryFilter = {}): Promise<number> {
    const { sql, params } = directoryWhere(filter);
    const row = await this.queryOne<{ count: string }>(
      `SELECT COUNT(*) AS count FROM agents a FULL OUTER JOIN agent_souls s ON s.agent_id = a.id ${sql}`,
      params
    );
    return Number(row?.count ?? 0);
  }

  async create(data: {
    id: string;
    name: string;
    systemPrompt?: string;
    provider: string;
    model: string;
    config?: Record<string, unknown>;
  }): Promise<AgentRecord> {
    await this.execute(
      `INSERT INTO agents (id, name, system_prompt, provider, model, config)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO NOTHING`,
      [
        data.id,
        data.name,
        data.systemPrompt ?? null,
        data.provider,
        data.model,
        JSON.stringify(data.config ?? {}),
      ]
    );

    const result = await this.getById(data.id);
    if (!result) throw new Error('Failed to create agent');
    return result;
  }

  async getById(id: string): Promise<AgentRecord | null> {
    const row = await this.queryOne<AgentRow>(`SELECT * FROM agents WHERE id = $1`, [id]);
    return row ? rowToAgent(row) : null;
  }

  async getByName(name: string): Promise<AgentRecord | null> {
    const row = await this.queryOne<AgentRow>(`SELECT * FROM agents WHERE name = $1`, [name]);
    return row ? rowToAgent(row) : null;
  }

  async getAll(): Promise<AgentRecord[]> {
    const rows = await this.query<AgentRow>(`SELECT * FROM agents ORDER BY name ASC`);
    return rows.map(rowToAgent);
  }

  async getPage(limit: number, offset: number): Promise<AgentRecord[]> {
    const rows = await this.query<AgentRow>(
      `SELECT * FROM agents ORDER BY name ASC LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    return rows.map(rowToAgent);
  }

  async update(
    id: string,
    data: {
      name?: string;
      systemPrompt?: string;
      provider?: string;
      model?: string;
      config?: Record<string, unknown>;
    }
  ): Promise<AgentRecord | null> {
    const existing = await this.getById(id);
    if (!existing) return null;

    const fields = [
      { column: 'name', value: data.name },
      { column: 'system_prompt', value: data.systemPrompt },
      { column: 'provider', value: data.provider },
      { column: 'model', value: data.model },
      {
        column: 'config',
        value: data.config !== undefined ? JSON.stringify(data.config) : undefined,
      },
    ];

    const hasChanges = fields.some((f) => f.value !== undefined);
    if (!hasChanges) return existing;

    const rawClauses: RawSetClause[] = [{ sql: 'updated_at = NOW()' }];

    const stmt = buildUpdateStatement(
      'agents',
      fields,
      [{ column: 'id', value: id }],
      1,
      rawClauses
    );

    if (!stmt) return existing;

    await this.execute(stmt.sql, stmt.params);

    return this.getById(id);
  }

  /**
   * Atomic upsert for resync: creates if missing, merges config if exists.
   * Uses INSERT...ON CONFLICT to avoid check-then-act race conditions.
   */
  async upsertForResync(data: {
    id: string;
    name: string;
    systemPrompt?: string;
    provider: string;
    model: string;
    config?: Record<string, unknown>;
  }): Promise<void> {
    const configJson = JSON.stringify(data.config ?? {});
    await this.execute(
      `INSERT INTO agents (id, name, system_prompt, provider, model, config)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET
         config = agents.config::jsonb || $6::jsonb,
         updated_at = NOW()`,
      [data.id, data.name, data.systemPrompt ?? null, data.provider, data.model, configJson]
    );
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.execute(`DELETE FROM agents WHERE id = $1`, [id]);
    return result.changes > 0;
  }

  async count(): Promise<number> {
    const row = await this.queryOne<{ count: string }>(`SELECT COUNT(*) as count FROM agents`);
    return parseInt(row?.count ?? '0', 10);
  }
}

export const agentsRepo = new AgentsRepository();

// Factory function
export function createAgentsRepository(): AgentsRepository {
  return new AgentsRepository();
}
