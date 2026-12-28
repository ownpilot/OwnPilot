/**
 * Claws Repository (PostgreSQL)
 *
 * CRUD for claw configs, session persistence, and execution history.
 */

import { generateId } from '@ownpilot/core/services';
import type {
  ClawConfig,
  ClawLimits,
  ClawLimitsPatch,
  ClawMode,
  ClawState,
  ClawSandboxMode,
  ClawCreator,
  ClawAutonomyPolicy,
  ClawCycleResult,
  ClawMissionContract,
  ClawHistoryEntry,
  ClawToolCall,
  ClawEscalation,
} from '@ownpilot/core/services/claw';
import { DEFAULT_CLAW_LIMITS } from '@ownpilot/core/services/claw';
import { BaseRepository, parseJsonField, parseJsonFieldNullable } from './base.js';

// ============================================================================
// Row Types
// ============================================================================

interface ClawRow {
  id: string;
  user_id: string;
  name: string;
  mission: string;
  mode: string;
  allowed_tools: string;
  limits: string;
  interval_ms: number | null;
  event_filters: string | null;
  auto_start: boolean;
  stop_condition: string | null;
  provider: string | null;
  model: string | null;
  workspace_id: string | null;
  soul_id: string | null;
  parent_claw_id: string | null;
  depth: number;
  sandbox: string;
  coding_agent_provider: string | null;
  skills: string | null;
  preset: string | null;
  mission_contract: string | null;
  autonomy_policy: string | null;
  learn_skills: boolean | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface SessionRow {
  claw_id: string;
  state: string;
  cycles_completed: number;
  total_tool_calls: number;
  total_cost_usd: string;
  last_cycle_at: string | null;
  last_cycle_duration_ms: number | null;
  last_cycle_error: string | null;
  started_at: string;
  stopped_at: string | null;
  persistent_context: string;
  inbox: string;
  artifacts: string;
  pending_escalation: string | null;
}

/** A one-off task and how its last run ended. */
export interface ClawTaskRun {
  id: string;
  name: string;
  mission: string;
  provider: string | null;
  model: string | null;
  createdAt: string;
  /** Null until the task has been started. */
  state: ClawState | null;
  startedAt: string | null;
  stoppedAt: string | null;
  totalCostUsd: number;
  totalToolCalls: number;
  result: string | null;
  error: string | null;
}

interface TaskRunRow {
  id: string;
  name: string;
  mission: string;
  provider: string | null;
  model: string | null;
  created_at: string;
  state: string | null;
  started_at: string | null;
  stopped_at: string | null;
  total_cost_usd: string | null;
  total_tool_calls: number | null;
  error: string | null;
  success: boolean | null;
  output_message: string | null;
}

interface HistoryRow {
  id: string;
  claw_id: string;
  cycle_number: number;
  entry_type: string;
  success: boolean;
  tool_calls: string;
  output_message: string;
  tokens_used: string | null;
  cost_usd: string | null;
  duration_ms: number;
  error: string | null;
  executed_at: string;
}

// ============================================================================
// Row Mappers
// ============================================================================

function normalizeMissionContract(
  value: Partial<ClawMissionContract> | null | undefined
): ClawMissionContract | undefined {
  if (!value || Object.keys(value).length === 0) return undefined;
  return {
    successCriteria: value.successCriteria ?? [],
    deliverables: value.deliverables ?? [],
    constraints: value.constraints ?? [],
    escalationRules: value.escalationRules ?? [],
    evidenceRequired: value.evidenceRequired ?? true,
    minConfidence: value.minConfidence ?? 0.8,
  };
}

function normalizeAutonomyPolicy(
  value: Partial<ClawAutonomyPolicy> | null | undefined
): ClawAutonomyPolicy | undefined {
  if (!value || Object.keys(value).length === 0) return undefined;
  return {
    allowSelfModify: value.allowSelfModify ?? false,
    allowSubclaws: value.allowSubclaws ?? true,
    requireEvidence: value.requireEvidence ?? true,
    destructiveActionPolicy: value.destructiveActionPolicy ?? 'ask',
    // Only carry per-category overrides when present so an absent field stays
    // absent (preserves the single-knob backward-compatible behavior).
    ...(value.categoryPolicies ? { categoryPolicies: value.categoryPolicies } : {}),
    filesystemScopes: value.filesystemScopes ?? [],
    maxCostUsdBeforePause: value.maxCostUsdBeforePause,
  };
}

function rowToTaskRun(row: TaskRunRow): ClawTaskRun {
  const iso = (value: string | null) => (value ? new Date(value).toISOString() : null);
  // A single-shot claw ends as 'completed' even when its only cycle failed.
  const failed = row.state === 'completed' && row.success === false;
  return {
    id: row.id,
    name: row.name,
    mission: row.mission,
    provider: row.provider,
    model: row.model,
    createdAt: new Date(row.created_at).toISOString(),
    state: failed ? 'failed' : (row.state as ClawState | null),
    startedAt: iso(row.started_at),
    stoppedAt: iso(row.stopped_at),
    totalCostUsd: parseFloat(row.total_cost_usd ?? '0'),
    totalToolCalls: row.total_tool_calls ?? 0,
    result: row.output_message || null,
    error: row.error || null,
  };
}

function rowToConfig(row: ClawRow): ClawConfig {
  const missionContract = row.mission_contract
    ? normalizeMissionContract(
        parseJsonFieldNullable<Partial<ClawMissionContract>>(row.mission_contract)
      )
    : undefined;
  const autonomyPolicy = row.autonomy_policy
    ? normalizeAutonomyPolicy(
        parseJsonFieldNullable<Partial<ClawAutonomyPolicy>>(row.autonomy_policy)
      )
    : undefined;

  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    mission: row.mission,
    mode: row.mode as ClawMode,
    allowedTools: parseJsonField<string[]>(row.allowed_tools, []),
    limits: parseJsonField<ClawLimits>(row.limits, { ...DEFAULT_CLAW_LIMITS }),
    intervalMs: row.interval_ms ?? undefined,
    eventFilters: row.event_filters
      ? (parseJsonFieldNullable<string[]>(row.event_filters) ?? undefined)
      : undefined,
    autoStart: row.auto_start,
    stopCondition: row.stop_condition ?? undefined,
    provider: row.provider ?? undefined,
    model: row.model ?? undefined,
    workspaceId: row.workspace_id ?? undefined,
    soulId: row.soul_id ?? undefined,
    parentClawId: row.parent_claw_id ?? undefined,
    depth: row.depth,
    sandbox: row.sandbox as ClawSandboxMode,
    codingAgentProvider: row.coding_agent_provider ?? undefined,
    skills: parseJsonField<string[]>(row.skills ?? '[]', []),
    preset: row.preset ?? undefined,
    missionContract,
    autonomyPolicy,
    learnSkills: row.learn_skills ?? true,
    createdBy: row.created_by as ClawCreator,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function rowToHistory(row: HistoryRow): ClawHistoryEntry {
  return {
    id: row.id,
    clawId: row.claw_id,
    cycleNumber: row.cycle_number,
    entryType: row.entry_type as ClawHistoryEntry['entryType'],
    success: row.success,
    toolCalls: parseJsonField<ClawToolCall[]>(row.tool_calls, []),
    outputMessage: row.output_message,
    tokensUsed: row.tokens_used
      ? (parseJsonFieldNullable<{ prompt: number; completion: number }>(row.tokens_used) ??
        undefined)
      : undefined,
    costUsd: row.cost_usd ? parseFloat(row.cost_usd) : undefined,
    durationMs: row.duration_ms,
    error: row.error ?? undefined,
    executedAt: new Date(row.executed_at),
  };
}

// ============================================================================
// Repository
// ============================================================================

export class ClawsRepository extends BaseRepository {
  // ---------- Claw CRUD ----------

  async create(data: {
    id: string;
    userId: string;
    name: string;
    mission: string;
    mode: ClawMode;
    allowedTools: string[];
    limits: ClawLimits;
    intervalMs?: number;
    eventFilters?: string[];
    autoStart: boolean;
    stopCondition?: string;
    provider?: string;
    model?: string;
    soulId?: string;
    parentClawId?: string;
    depth: number;
    sandbox: ClawSandboxMode;
    codingAgentProvider?: string;
    skills?: string[];
    preset?: string;
    missionContract?: Partial<ClawMissionContract>;
    autonomyPolicy?: Partial<ClawAutonomyPolicy>;
    learnSkills?: boolean;
    createdBy: ClawCreator;
  }): Promise<ClawConfig> {
    await this.execute(
      `INSERT INTO claws
       (id, user_id, name, mission, mode, allowed_tools, limits, interval_ms, event_filters,
        auto_start, stop_condition, provider, model, soul_id, parent_claw_id,
        depth, sandbox, coding_agent_provider, skills, preset, mission_contract, autonomy_policy,
        learn_skills, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
        $17, $18, $19, $20, $21, $22, $23, $24)`,
      [
        data.id,
        data.userId,
        data.name,
        data.mission,
        data.mode,
        JSON.stringify(data.allowedTools),
        JSON.stringify(data.limits),
        data.intervalMs ?? null,
        data.eventFilters ? JSON.stringify(data.eventFilters) : null,
        data.autoStart,
        data.stopCondition ?? null,
        data.provider ?? null,
        data.model ?? null,
        data.soulId ?? null,
        data.parentClawId ?? null,
        data.depth,
        data.sandbox,
        data.codingAgentProvider ?? null,
        JSON.stringify(data.skills ?? []),
        data.preset ?? null,
        JSON.stringify(data.missionContract ?? {}),
        JSON.stringify(data.autonomyPolicy ?? {}),
        data.learnSkills ?? true,
        data.createdBy,
      ]
    );

    const result = await this.getById(data.id, data.userId);
    if (!result) throw new Error('Failed to create claw');
    return result;
  }

  async getById(id: string, userId: string): Promise<ClawConfig | null> {
    const row = await this.queryOne<ClawRow>(`SELECT * FROM claws WHERE id = $1 AND user_id = $2`, [
      id,
      userId,
    ]);
    return row ? rowToConfig(row) : null;
  }

  async getByIdAnyUser(id: string): Promise<ClawConfig | null> {
    const row = await this.queryOne<ClawRow>(`SELECT * FROM claws WHERE id = $1`, [id]);
    return row ? rowToConfig(row) : null;
  }

  async getAll(userId: string): Promise<ClawConfig[]> {
    // Defensive cap to prevent unbounded scans. MAX_CONCURRENT_CLAWS is 50,
    // and historical claws stay in this table — 1000 is generous headroom.
    // Use getAllPaginated() when explicit pagination is needed.
    const rows = await this.query<ClawRow>(
      `SELECT * FROM claws WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1000`,
      [userId]
    );
    return rows.map(rowToConfig);
  }

  async getAllPaginated(
    userId: string,
    limit: number,
    offset: number
  ): Promise<{ claws: ClawConfig[]; total: number }> {
    const countResult = await this.query<{ count: string }>(
      `SELECT COUNT(*) as count FROM claws WHERE user_id = $1`,
      [userId]
    );
    const total = parseInt(countResult[0]?.count ?? '0', 10);
    const rows = await this.query<ClawRow>(
      `SELECT * FROM claws WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return { claws: rows.map(rowToConfig), total };
  }

  /**
   * One-off tasks: single-shot claws that no other claw spawned, newest first,
   * with the stored outcome of their last run. Read from the database because a
   * finished claw is no longer in the manager's memory.
   */
  async getTasksPaginated(
    userId: string,
    limit: number,
    offset: number
  ): Promise<{ tasks: ClawTaskRun[]; total: number }> {
    const scope = `c.user_id = $1 AND c.mode = 'single-shot' AND c.parent_claw_id IS NULL`;
    const count = await this.queryOne<{ count: string }>(
      `SELECT COUNT(*) AS count FROM claws c WHERE ${scope}`,
      [userId]
    );
    const rows = await this.query<TaskRunRow>(
      `SELECT c.id, c.name, c.mission, c.provider, c.model, c.created_at,
              s.state, s.started_at, s.stopped_at, s.total_cost_usd, s.total_tool_calls,
              COALESCE(h.error, s.last_cycle_error) AS error,
              h.success, h.output_message
       FROM claws c
       LEFT JOIN claw_sessions s ON s.claw_id = c.id
       LEFT JOIN LATERAL (
         SELECT success, output_message, error FROM claw_history
         WHERE claw_id = c.id AND entry_type = 'cycle'
         ORDER BY executed_at DESC LIMIT 1
       ) h ON TRUE
       WHERE ${scope}
       ORDER BY c.created_at DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return { tasks: rows.map(rowToTaskRun), total: parseInt(count?.count ?? '0', 10) };
  }

  async getAutoStartClaws(): Promise<ClawConfig[]> {
    const rows = await this.query<ClawRow>(`SELECT * FROM claws WHERE auto_start = true`);
    return rows.map(rowToConfig);
  }

  async getChildClaws(parentId: string): Promise<ClawConfig[]> {
    // Defensive cap. Spawn depth is capped by MAX_CLAW_DEPTH (3) and per-claw
    // spawn limits, so this should never approach the cap in practice.
    const rows = await this.query<ClawRow>(
      `SELECT * FROM claws WHERE parent_claw_id = $1 ORDER BY created_at ASC LIMIT 1000`,
      [parentId]
    );
    return rows.map(rowToConfig);
  }

  async update(
    id: string,
    userId: string,
    updates: Partial<{
      name: string;
      mission: string;
      mode: ClawMode;
      allowedTools: string[];
      limits: ClawLimitsPatch;
      intervalMs: number;
      eventFilters: string[];
      autoStart: boolean;
      stopCondition: string | null;
      provider: string | null;
      model: string | null;
      workspaceId: string;
      soulId: string | null;
      sandbox: ClawSandboxMode;
      codingAgentProvider: string | null;
      skills: string[];
      preset: string | null;
      missionContract: Partial<ClawMissionContract> | null;
      autonomyPolicy: Partial<ClawAutonomyPolicy> | null;
      learnSkills: boolean;
    }>
  ): Promise<ClawConfig | null> {
    let mergedLimits: ClawLimits | undefined;
    if (updates.limits !== undefined) {
      const current = await this.getById(id, userId);
      if (!current) return null;
      mergedLimits = Object.fromEntries(
        Object.entries({ ...current.limits, ...updates.limits }).filter(([, v]) => v !== null)
      ) as unknown as ClawLimits;
    }

    const sets: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    if (updates.name !== undefined) {
      sets.push(`name = $${idx++}`);
      params.push(updates.name);
    }
    if (updates.mission !== undefined) {
      sets.push(`mission = $${idx++}`);
      params.push(updates.mission);
    }
    if (updates.mode !== undefined) {
      sets.push(`mode = $${idx++}`);
      params.push(updates.mode);
    }
    if (updates.allowedTools !== undefined) {
      sets.push(`allowed_tools = $${idx++}`);
      params.push(JSON.stringify(updates.allowedTools));
    }
    if (updates.limits !== undefined) {
      sets.push(`limits = $${idx++}`);
      params.push(JSON.stringify(mergedLimits));
    }
    if (updates.intervalMs !== undefined) {
      sets.push(`interval_ms = $${idx++}`);
      params.push(updates.intervalMs);
    }
    if (updates.eventFilters !== undefined) {
      sets.push(`event_filters = $${idx++}`);
      params.push(JSON.stringify(updates.eventFilters));
    }
    if (updates.autoStart !== undefined) {
      sets.push(`auto_start = $${idx++}`);
      params.push(updates.autoStart);
    }
    if (updates.stopCondition !== undefined) {
      sets.push(`stop_condition = $${idx++}`);
      params.push(updates.stopCondition);
    }
    if (updates.provider !== undefined) {
      sets.push(`provider = $${idx++}`);
      params.push(updates.provider);
    }
    if (updates.model !== undefined) {
      sets.push(`model = $${idx++}`);
      params.push(updates.model);
    }
    if (updates.workspaceId !== undefined) {
      sets.push(`workspace_id = $${idx++}`);
      params.push(updates.workspaceId);
    }
    if (updates.soulId !== undefined) {
      sets.push(`soul_id = $${idx++}`);
      params.push(updates.soulId);
    }
    if (updates.sandbox !== undefined) {
      sets.push(`sandbox = $${idx++}`);
      params.push(updates.sandbox);
    }
    if (updates.codingAgentProvider !== undefined) {
      sets.push(`coding_agent_provider = $${idx++}`);
      params.push(updates.codingAgentProvider);
    }
    if (updates.skills !== undefined) {
      sets.push(`skills = $${idx++}`);
      params.push(JSON.stringify(updates.skills));
    }
    if (updates.preset !== undefined) {
      sets.push(`preset = $${idx++}`);
      params.push(updates.preset);
    }
    if (updates.missionContract !== undefined) {
      sets.push(`mission_contract = $${idx++}`);
      params.push(JSON.stringify(updates.missionContract ?? {}));
    }
    if (updates.autonomyPolicy !== undefined) {
      sets.push(`autonomy_policy = $${idx++}`);
      params.push(JSON.stringify(updates.autonomyPolicy ?? {}));
    }
    if (updates.learnSkills !== undefined) {
      sets.push(`learn_skills = $${idx++}`);
      params.push(updates.learnSkills);
    }

    if (sets.length === 0) return this.getById(id, userId);

    sets.push(`updated_at = NOW()`);
    params.push(id, userId);

    await this.execute(
      `UPDATE claws SET ${sets.join(', ')} WHERE id = $${idx++} AND user_id = $${idx}`,
      params
    );

    return this.getById(id, userId);
  }

  async delete(id: string, userId: string): Promise<boolean> {
    const result = await this.execute(`DELETE FROM claws WHERE id = $1 AND user_id = $2`, [
      id,
      userId,
    ]);
    return (result?.changes ?? 0) > 0;
  }

  // ---------- Session Persistence ----------

  async saveSession(
    clawId: string,
    session: {
      state: ClawState;
      cyclesCompleted: number;
      totalToolCalls: number;
      totalCostUsd: number;
      lastCycleAt: Date | null;
      lastCycleDurationMs: number | null;
      lastCycleError: string | null;
      startedAt: Date;
      stoppedAt: Date | null;
      persistentContext: Record<string, unknown>;
      inbox: string[];
      artifacts: string[];
      pendingEscalation: ClawEscalation | null;
    }
  ): Promise<void> {
    await this.execute(
      `INSERT INTO claw_sessions
       (claw_id, state, cycles_completed, total_tool_calls, total_cost_usd,
        last_cycle_at, last_cycle_duration_ms, last_cycle_error,
        started_at, stopped_at, persistent_context, inbox, artifacts, pending_escalation)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (claw_id) DO UPDATE SET
         state = EXCLUDED.state,
         cycles_completed = EXCLUDED.cycles_completed,
         total_tool_calls = EXCLUDED.total_tool_calls,
         total_cost_usd = EXCLUDED.total_cost_usd,
         last_cycle_at = EXCLUDED.last_cycle_at,
         last_cycle_duration_ms = EXCLUDED.last_cycle_duration_ms,
         last_cycle_error = EXCLUDED.last_cycle_error,
         stopped_at = EXCLUDED.stopped_at,
         persistent_context = EXCLUDED.persistent_context,
         inbox = EXCLUDED.inbox,
         artifacts = EXCLUDED.artifacts,
         pending_escalation = EXCLUDED.pending_escalation`,
      [
        clawId,
        session.state,
        session.cyclesCompleted,
        session.totalToolCalls,
        session.totalCostUsd,
        session.lastCycleAt,
        session.lastCycleDurationMs,
        session.lastCycleError,
        session.startedAt,
        session.stoppedAt,
        JSON.stringify(session.persistentContext),
        JSON.stringify(session.inbox),
        JSON.stringify(session.artifacts),
        session.pendingEscalation ? JSON.stringify(session.pendingEscalation) : null,
      ]
    );
  }

  async loadSession(clawId: string): Promise<{
    state: ClawState;
    cyclesCompleted: number;
    totalToolCalls: number;
    totalCostUsd: number;
    lastCycleAt: Date | null;
    lastCycleDurationMs: number | null;
    lastCycleError: string | null;
    startedAt: Date;
    stoppedAt: Date | null;
    persistentContext: Record<string, unknown>;
    inbox: string[];
    artifacts: string[];
    pendingEscalation: ClawEscalation | null;
  } | null> {
    const row = await this.queryOne<SessionRow>(`SELECT * FROM claw_sessions WHERE claw_id = $1`, [
      clawId,
    ]);
    if (!row) return null;
    return {
      state: row.state as ClawState,
      cyclesCompleted: row.cycles_completed,
      totalToolCalls: row.total_tool_calls,
      totalCostUsd: parseFloat(row.total_cost_usd),
      lastCycleAt: row.last_cycle_at ? new Date(row.last_cycle_at) : null,
      lastCycleDurationMs: row.last_cycle_duration_ms,
      lastCycleError: row.last_cycle_error,
      startedAt: new Date(row.started_at),
      stoppedAt: row.stopped_at ? new Date(row.stopped_at) : null,
      persistentContext: parseJsonField<Record<string, unknown>>(row.persistent_context, {}),
      inbox: parseJsonField<string[]>(row.inbox, []),
      artifacts: parseJsonField<string[]>(row.artifacts, []),
      pendingEscalation: row.pending_escalation
        ? (parseJsonFieldNullable<ClawEscalation>(row.pending_escalation) ?? null)
        : null,
    };
  }

  async getInterruptedSessions(): Promise<
    Array<{ clawId: string; config: ClawConfig; state: ClawState }>
  > {
    // 'paused' and 'escalation_pending' ones are loaded but not run: they wait
    // for the user, who cannot decide about a claw that is not loaded.
    const rows = await this.query<ClawRow & { session_state: string }>(
      `SELECT c.*, cs.state AS session_state
       FROM claws c
       JOIN claw_sessions cs ON c.id = cs.claw_id
       WHERE cs.state IN ('running', 'waiting', 'starting', 'paused', 'escalation_pending')`,
      []
    );
    return rows.map((row) => ({
      clawId: row.id,
      config: rowToConfig(row),
      state: row.session_state as ClawState,
    }));
  }

  async deleteSession(clawId: string): Promise<void> {
    await this.execute(`DELETE FROM claw_sessions WHERE claw_id = $1`, [clawId]);
  }

  /**
   * Get sessions that appear orphaned — running/waiting but with no recent heartbeat.
   */
  async getOrphanedSessions(
    thresholdMs: number
  ): Promise<Array<{ id: string; name: string; user_id: string }>> {
    const rows = await this.query<{ id: string; name: string; user_id: string }>(
      `SELECT c.id, c.name, c.user_id
       FROM claw_sessions cs
       JOIN claws c ON c.id = cs.claw_id
       WHERE cs.state IN ('running', 'waiting')
         AND (cs.last_cycle_at IS NULL OR EXTRACT(EPOCH FROM (NOW() - cs.last_cycle_at)) * 1000 > $1)`,
      [thresholdMs]
    );
    return rows;
  }

  /**
   * Update session state (used during orphan recovery).
   * The `reason` is persisted into last_cycle_error so operators can see
   * *why* a session was marked terminal (e.g. 'orphan_recovery') instead of
   * looking at a state with no context.
   */
  async updateSessionStatus(clawId: string, state: string, reason: string): Promise<void> {
    await this.execute(
      `UPDATE claw_sessions
       SET state = $2, stopped_at = NOW(), last_cycle_error = $3
       WHERE claw_id = $1`,
      [clawId, state, reason]
    );
  }

  async appendToInbox(clawId: string, message: string): Promise<void> {
    // COALESCE guards against legacy rows where inbox could be NULL; `NULL || jsonb`
    // returns NULL in Postgres, which would silently drop the message.
    await this.execute(
      `UPDATE claw_sessions
       SET inbox = COALESCE(inbox, '[]'::jsonb) || $2::jsonb
       WHERE claw_id = $1`,
      [clawId, JSON.stringify([message])]
    );
  }

  // ---------- History ----------

  /**
   * Truncate persisted history fields so a single rogue cycle (tens of MB
   * of output, multi-page stack trace) doesn't bloat claw_history rows
   * indefinitely. Per-tool detail lives in claw_audit_log; history just
   * needs enough context for the UI cycle list and basic debugging.
   */
  private static truncateHistoryField(
    value: string | null | undefined,
    maxBytes: number
  ): string | null {
    if (value === null || value === undefined) return null;
    if (Buffer.byteLength(value, 'utf-8') <= maxBytes) return value;
    return value.slice(0, maxBytes - 64) + `\n... [truncated to ${maxBytes} bytes]`;
  }

  /**
   * Serialize tool calls for the jsonb `tool_calls` column under a byte budget,
   * ALWAYS producing valid JSON. A naive string truncation of the serialized
   * array (as truncateHistoryField does for TEXT columns) chops it mid-token,
   * and Postgres then rejects the insert with "invalid input syntax for type
   * json". Instead cap the large per-call fields (args, result) and, if still
   * over budget, keep a valid prefix of the array plus a marker element.
   */
  private static truncateToolCallsJson(toolCalls: ClawToolCall[], maxBytes: number): string {
    const fits = (s: string): boolean => Buffer.byteLength(s, 'utf-8') <= maxBytes;

    let json = JSON.stringify(toolCalls);
    if (fits(json)) return json;

    // 1. Cap the two fields that can carry multi-KB payloads (a giant file read
    //    result, a huge args blob) while keeping every call structurally valid.
    const FIELD_CAP = 2000;
    const capValue = (v: unknown): unknown => {
      const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? '');
      if (s.length <= FIELD_CAP) return v;
      return `${s.slice(0, FIELD_CAP)}… [+${s.length - FIELD_CAP} chars, truncated for history]`;
    };
    const trimmed = toolCalls.map((tc) => ({
      ...tc,
      args: capValue(tc.args),
      result: capValue(tc.result),
    }));
    json = JSON.stringify(trimmed);
    if (fits(json)) return json;

    // 2. Still over budget (very many calls): binary-search the largest prefix
    //    that fits once a "_truncated" marker element is appended.
    const marker = (omitted: number): ClawToolCall => ({
      tool: '_truncated',
      args: {},
      result: `${omitted} more tool call(s) omitted to fit ${maxBytes} bytes`,
      success: true,
      durationMs: 0,
    });
    let lo = 0;
    let hi = trimmed.length;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = [...trimmed.slice(0, mid), marker(trimmed.length - mid)];
      if (fits(JSON.stringify(candidate))) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return JSON.stringify([...trimmed.slice(0, best), marker(trimmed.length - best)]);
  }

  async saveHistory(clawId: string, cycleNumber: number, result: ClawCycleResult): Promise<void> {
    const HISTORY_OUTPUT_MAX = 64 * 1024; // 64KB final assistant message
    const HISTORY_ERROR_MAX = 4 * 1024; // 4KB error/stack trace
    const HISTORY_TOOLS_MAX = 64 * 1024; // 64KB tool-call JSON blob

    await this.execute(
      `INSERT INTO claw_history
       (id, claw_id, cycle_number, entry_type, success, tool_calls, output_message, tokens_used, cost_usd, duration_ms, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        generateId('ch'),
        clawId,
        cycleNumber,
        'cycle',
        result.success,
        // tool_calls is jsonb — must stay valid JSON under the byte cap.
        ClawsRepository.truncateToolCallsJson(result.toolCalls, HISTORY_TOOLS_MAX),
        ClawsRepository.truncateHistoryField(result.outputMessage, HISTORY_OUTPUT_MAX),
        result.tokensUsed ? JSON.stringify(result.tokensUsed) : null,
        result.costUsd ?? null,
        result.durationMs,
        ClawsRepository.truncateHistoryField(result.error ?? null, HISTORY_ERROR_MAX),
      ]
    );
  }

  async saveEscalationHistory(
    clawId: string,
    cycleNumber: number,
    escalation: ClawEscalation
  ): Promise<void> {
    await this.execute(
      `INSERT INTO claw_history
       (id, claw_id, cycle_number, entry_type, success, output_message, duration_ms)
       VALUES ($1, $2, $3, 'escalation', $4, $5, 0)`,
      [
        generateId('ch'),
        clawId,
        cycleNumber,
        false,
        `Escalation requested: ${escalation.type} — ${escalation.reason}`,
      ]
    );
  }

  /** A cancelled cycle is no part of the work, but what it cost counts. */
  async saveCancelled(clawId: string, cycleNumber: number, costUsd: number): Promise<void> {
    await this.execute(
      `INSERT INTO claw_history
       (id, claw_id, cycle_number, entry_type, success, output_message, cost_usd, duration_ms)
       VALUES ($1, $2, $3, 'cancelled', FALSE, 'Cancelled', $4, 0)`,
      [generateId('ch'), clawId, cycleNumber, costUsd]
    );
  }

  /** What the cycles since then have cost, with those of the claws that it started. */
  async getCostSince(clawId: string, since: Date): Promise<number> {
    const row = await this.queryOne<{ total: string }>(
      `WITH RECURSIVE family AS (
         SELECT id FROM claws WHERE id = $1
         UNION
         SELECT c.id FROM claws c JOIN family f ON c.parent_claw_id = f.id
       )
       SELECT COALESCE(SUM(h.cost_usd), 0) AS total
       FROM claw_history h JOIN family f ON h.claw_id = f.id
       WHERE h.executed_at >= $2`,
      [clawId, since.toISOString()]
    );
    return Number(row?.total ?? 0);
  }

  async getHistory(
    clawId: string,
    limit: number,
    offset: number
  ): Promise<{ entries: ClawHistoryEntry[]; total: number }> {
    const countRow = await this.queryOne<{ count: string }>(
      `SELECT COUNT(*) as count FROM claw_history WHERE claw_id = $1`,
      [clawId]
    );
    const total = parseInt(countRow?.count ?? '0', 10);

    const rows = await this.query<HistoryRow>(
      `SELECT * FROM claw_history
       WHERE claw_id = $1
       ORDER BY executed_at DESC
       LIMIT $2 OFFSET $3`,
      [clawId, limit, offset]
    );

    return { entries: rows.map(rowToHistory), total };
  }

  async cleanupOldHistory(retentionDays: number): Promise<number> {
    const result = await this.execute(
      `DELETE FROM claw_history WHERE executed_at < NOW() - INTERVAL '1 day' * $1`,
      [retentionDays]
    );
    return result?.changes ?? 0;
  }

  async cleanupOldAuditLog(retentionDays: number): Promise<number> {
    const result = await this.execute(
      `DELETE FROM claw_audit_log WHERE executed_at < NOW() - INTERVAL '1 day' * $1`,
      [retentionDays]
    );
    return result?.changes ?? 0;
  }

  // ---------- Audit Log ----------

  async saveAuditEntry(entry: {
    clawId: string;
    cycleNumber: number;
    toolName: string;
    toolArgs: Record<string, unknown>;
    toolResult: string;
    success: boolean;
    durationMs: number;
    category?: string;
  }): Promise<void> {
    await this.execute(
      `INSERT INTO claw_audit_log (id, claw_id, cycle_number, tool_name, tool_args, tool_result, success, duration_ms, category)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        generateId('aud'),
        entry.clawId,
        entry.cycleNumber,
        entry.toolName,
        JSON.stringify(entry.toolArgs),
        (entry.toolResult ?? '').slice(0, 10_000),
        entry.success,
        entry.durationMs,
        entry.category ?? this.categorizeToolCall(entry.toolName),
      ]
    );
  }

  async saveAuditBatch(
    entries: Array<{
      clawId: string;
      cycleNumber: number;
      toolName: string;
      toolArgs: Record<string, unknown>;
      toolResult: string;
      success: boolean;
      durationMs: number;
      category?: string;
    }>
  ): Promise<void> {
    if (entries.length === 0) return;

    // Single batch INSERT instead of N serial queries
    const valuePlaceholders: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    for (const entry of entries) {
      valuePlaceholders.push(
        `($${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++})`
      );
      params.push(
        generateId('aud'),
        entry.clawId,
        entry.cycleNumber,
        entry.toolName,
        JSON.stringify(entry.toolArgs),
        (entry.toolResult ?? '').slice(0, 10_000),
        entry.success,
        entry.durationMs,
        entry.category ?? this.categorizeToolCall(entry.toolName)
      );
    }

    await this.execute(
      `INSERT INTO claw_audit_log (id, claw_id, cycle_number, tool_name, tool_args, tool_result, success, duration_ms, category)
       VALUES ${valuePlaceholders.join(', ')}`,
      params
    );
  }

  async getAuditLog(
    clawId: string,
    limit: number,
    offset: number,
    category?: string
  ): Promise<{
    entries: Array<{
      id: string;
      clawId: string;
      cycleNumber: number;
      toolName: string;
      toolArgs: Record<string, unknown>;
      toolResult: string;
      success: boolean;
      durationMs: number;
      category: string;
      executedAt: string;
    }>;
    total: number;
  }> {
    let countSql = `SELECT COUNT(*) as count FROM claw_audit_log WHERE claw_id = $1`;
    let sql = `SELECT * FROM claw_audit_log WHERE claw_id = $1`;
    const params: unknown[] = [clawId];
    let paramIdx = 2;

    if (category) {
      const catFilter = ` AND category = $${paramIdx++}`;
      countSql += catFilter;
      sql += catFilter;
      params.push(category);
    }

    const countRow = await this.queryOne<{ count: string }>(countSql, params);
    const total = parseInt(countRow?.count ?? '0', 10);

    sql += ` ORDER BY executed_at DESC LIMIT $${paramIdx++} OFFSET $${paramIdx}`;
    const rows = await this.query<{
      id: string;
      claw_id: string;
      cycle_number: number;
      tool_name: string;
      tool_args: string;
      tool_result: string;
      success: boolean;
      duration_ms: number;
      category: string;
      executed_at: string;
    }>(sql, [...params, limit, offset]);

    return {
      entries: rows.map((r) => ({
        id: r.id,
        clawId: r.claw_id,
        cycleNumber: r.cycle_number,
        toolName: r.tool_name,
        toolArgs: parseJsonField<Record<string, unknown>>(r.tool_args, {}),
        toolResult: r.tool_result,
        success: r.success,
        durationMs: r.duration_ms,
        category: r.category,
        executedAt: r.executed_at,
      })),
      total,
    };
  }

  private categorizeToolCall(toolName: string): string {
    if (toolName.startsWith('claw_')) return 'claw';
    if (toolName.startsWith('browse_') || toolName.startsWith('browser_')) return 'browser';
    if (
      toolName === 'run_cli_tool' ||
      toolName === 'install_cli_tool' ||
      toolName === 'list_cli_tools'
    )
      return 'cli';
    if (toolName === 'run_coding_task' || toolName.startsWith('orchestrat')) return 'coding-agent';
    if (
      toolName.startsWith('fetch_') ||
      toolName.startsWith('http_') ||
      toolName === 'search_web' ||
      toolName === 'post_json' ||
      toolName === 'call_json_api'
    )
      return 'web';
    if (toolName.startsWith('execute_') || toolName === 'eval_js' || toolName === 'eval_python')
      return 'code-exec';
    if (toolName.startsWith('git_')) return 'git';
    if (toolName.includes('memory') || toolName.includes('goal') || toolName.includes('plan'))
      return 'knowledge';
    if (
      toolName === 'read_file' ||
      toolName === 'write_file' ||
      toolName === 'edit_file' ||
      toolName === 'move_file' ||
      toolName === 'copy_file' ||
      toolName === 'delete_file' ||
      toolName === 'create_directory' ||
      toolName === 'get_file_info' ||
      toolName === 'list_directory' ||
      toolName === 'search_files' ||
      toolName === 'download_file'
    )
      return 'filesystem';
    return 'tool';
  }
}

// ============================================================================
// Factory
// ============================================================================

let _repo: ClawsRepository | null = null;

export function getClawsRepository(): ClawsRepository {
  if (!_repo) {
    _repo = new ClawsRepository();
  }
  return _repo;
}
