/**
 * Claw Service
 *
 * Thin facade over ClawManager + ClawsRepository.
 * Provides the IClawService interface for REST API routes.
 */

import type {
  IClawService,
  ClawConfig,
  ClawSession,
  ClawCycleResult,
  ClawHistoryEntry,
  CreateClawInput,
  UpdateClawInput,
} from '@ownpilot/core/services/claw';
import { generateId, getErrorMessage, getTriggerService } from '@ownpilot/core/services';
import { DEFAULT_CLAW_LIMITS, MAX_CLAW_DEPTH } from '@ownpilot/core/services/claw';
import { getClawManager } from './manager.js';
import { getClawsRepository } from '../../db/repositories/claws.js';
import { notifyDataChanged } from '../../ws/data-changed.js';
import { getLog } from '../log.js';
import { toolBaseName } from '../permission/tool-calls.js';

const log = getLog('ClawService');

const MAX_BUDGET_USD = 10_000;

/**
 * Validate user-provided claw limits/intervals before they reach the runtime.
 * Catches values that would make a claw unrunnable (zero/negative caps),
 * dangerous (cycle timeouts in the days), or impossible to schedule
 * (interval-mode without a positive intervalMs).
 */
function validateClawLimitsAndMode(input: CreateClawInput | UpdateClawInput): void {
  const limits = input.limits;
  if (limits) {
    const checks: Array<[string, number | undefined, number, number]> = [
      ['maxTurnsPerCycle', limits.maxTurnsPerCycle, 1, 100],
      ['maxToolCallsPerCycle', limits.maxToolCallsPerCycle, 1, 1000],
      ['maxCyclesPerHour', limits.maxCyclesPerHour, 1, 3600],
      ['cycleTimeoutMs', limits.cycleTimeoutMs, 1000, 3_600_000],
    ];
    for (const [field, value, min, max] of checks) {
      if (value === undefined) continue;
      if (!Number.isFinite(value) || value < min || value > max) {
        throw new Error(
          `Invalid limits.${field}: must be a finite number between ${min} and ${max} (got ${value})`
        );
      }
    }
    for (const field of ['totalBudgetUsd', 'dailyBudgetUsd', 'monthlyBudgetUsd'] as const) {
      const value = limits[field];
      if (value !== undefined && value !== null && !(value >= 0 && value <= MAX_BUDGET_USD)) {
        throw new Error(
          `Invalid limits.${field}: must be a number between 0 and ${MAX_BUDGET_USD} (got ${value})`
        );
      }
    }
  }

  // intervalMs is only meaningful for interval-mode claws; when set it must
  // be at least 1s and at most 24h to avoid hot loops or impossible-to-trigger
  // schedules.
  const mode = (input as CreateClawInput).mode;
  const intervalMs = input.intervalMs;
  if (mode === 'interval' && (intervalMs === undefined || intervalMs <= 0)) {
    throw new Error('mode "interval" requires a positive intervalMs');
  }
  if (intervalMs !== undefined) {
    if (!Number.isFinite(intervalMs) || intervalMs < 1000 || intervalMs > 86_400_000) {
      throw new Error(
        `Invalid intervalMs: must be between 1000 (1s) and 86400000 (24h) (got ${intervalMs})`
      );
    }
  }
}

/** Triggers that only start this claw would fail for ever. */
async function deleteSchedules(clawId: string, userId: string): Promise<void> {
  try {
    const triggers = getTriggerService();
    for (const { id, action } of await triggers.listTriggers(userId, { type: 'schedule' })) {
      const { tool, claw_id: target } = action.payload ?? {};
      if (action.type !== 'tool' || target !== clawId) continue;
      if (toolBaseName(String(tool)) === 'start_claw') await triggers.deleteTrigger(userId, id);
    }
  } catch (err) {
    log.warn(`The schedules of claw ${clawId} were not removed: ${getErrorMessage(err)}`);
  }
}

export class ClawServiceImpl implements IClawService {
  // ---- CRUD ----

  async createClaw(input: CreateClawInput): Promise<ClawConfig> {
    if (!input.name?.trim()) throw new Error('Claw name is required');
    if (!input.mission?.trim()) throw new Error('Claw mission is required');
    if (input.mission.length > 10_000) throw new Error('Mission exceeds 10,000 character limit');

    validateClawLimitsAndMode(input);

    const repo = getClawsRepository();

    // Resolve parent depth and validate parent claw
    let depth = 0;
    if (input.parentClawId) {
      const parent = await repo.getByIdAnyUser(input.parentClawId);
      if (!parent) throw new Error('Parent claw not found');
      if (parent.userId !== input.userId) throw new Error('Parent claw belongs to another user');
      depth = parent.depth + 1;
      if (depth > MAX_CLAW_DEPTH)
        throw new Error(`Maximum claw depth (${MAX_CLAW_DEPTH}) exceeded`);
    }

    const claw = await repo.create({
      id: generateId('claw'),
      userId: input.userId,
      name: input.name,
      mission: input.mission,
      mode: input.mode ?? 'continuous',
      allowedTools: input.allowedTools ?? [],
      limits: { ...DEFAULT_CLAW_LIMITS, ...input.limits },
      intervalMs: input.intervalMs,
      eventFilters: input.eventFilters,
      autoStart: input.autoStart ?? false,
      stopCondition: input.stopCondition,
      provider: input.provider,
      model: input.model,
      soulId: input.soulId,
      parentClawId: input.parentClawId,
      depth,
      sandbox: input.sandbox ?? 'auto',
      codingAgentProvider: input.codingAgentProvider,
      skills: input.skills,
      preset: input.preset,
      missionContract: input.missionContract,
      autonomyPolicy: input.autonomyPolicy,
      learnSkills: input.learnSkills,
      createdBy: input.createdBy ?? 'user',
    });
    notifyDataChanged('claw', 'created', claw.id);
    return claw;
  }

  async getClaw(clawId: string, userId: string): Promise<ClawConfig | null> {
    return getClawsRepository().getById(clawId, userId);
  }

  async listClaws(userId: string): Promise<ClawConfig[]> {
    return getClawsRepository().getAll(userId);
  }

  async listClawsPaginated(
    userId: string,
    limit: number,
    offset: number
  ): Promise<{ claws: ClawConfig[]; total: number }> {
    return getClawsRepository().getAllPaginated(userId, limit, offset);
  }

  async updateClaw(
    clawId: string,
    userId: string,
    updates: UpdateClawInput
  ): Promise<ClawConfig | null> {
    if (updates.mission !== undefined && updates.mission.length > 10_000) {
      throw new Error('Mission exceeds 10,000 character limit');
    }
    validateClawLimitsAndMode(updates);
    const claw = await getClawsRepository().update(clawId, userId, updates);
    if (claw) notifyDataChanged('claw', 'updated', clawId);
    return claw;
  }

  async deleteClaw(clawId: string, userId: string): Promise<boolean> {
    // Verify ownership before stopping — manager lookups are by clawId only, so
    // stopping first would let another user interrupt a running claw.
    const repo = getClawsRepository();
    const config = await repo.getById(clawId, userId);
    if (!config) return false;
    const workspaceId = config.workspaceId;

    // Also when it is paused or waits: it would stay loaded, and could run again.
    await getClawManager().stopClaw(clawId, userId);

    const deleted = await repo.delete(clawId, userId);
    if (!deleted) return false;
    notifyDataChanged('claw', 'deleted', clawId);
    await deleteSchedules(clawId, userId);

    if (workspaceId) {
      try {
        const { deleteSessionWorkspace } = await import('../../workspace/file-workspace.js');
        deleteSessionWorkspace(workspaceId);
      } catch {
        // Best-effort — workspace may already be gone or path invalid.
        // The DB row is already deleted; orphaned files can be reclaimed by
        // a separate workspace garbage-collection pass if needed.
      }
    }

    return true;
  }

  // ---- Lifecycle ----

  async startClaw(
    clawId: string,
    userId: string,
    options?: { background?: boolean }
  ): Promise<ClawSession> {
    return getClawManager().startClaw(clawId, userId, options);
  }

  async pauseClaw(clawId: string, userId: string): Promise<boolean> {
    // Pre-check ownership — the manager's pauseClaw signature accepts userId
    // but doesn't enforce it (manager lookups are by clawId only). Without
    // this check, user A could pause user B's claws via this service entry
    // point, which is reachable from the REST API and management tools.
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) return false;
    return getClawManager().pauseClaw(clawId, userId);
  }

  async resumeClaw(clawId: string, userId: string): Promise<boolean> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) return false;
    return getClawManager().resumeClaw(clawId, userId);
  }

  async stopClaw(clawId: string, userId: string): Promise<boolean> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) return false;
    return getClawManager().stopClaw(clawId, userId);
  }

  async executeNow(clawId: string, userId: string): Promise<ClawCycleResult> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) throw new Error('Claw not found');
    const manager = getClawManager();
    const session = manager.getSession(clawId);
    if (!session) {
      throw new Error('Claw not running — start it first');
    }
    if (session.state === 'paused') {
      throw new Error('Claw is paused — resume it before triggering execute-now');
    }
    if (session.state === 'escalation_pending') {
      throw new Error('Claw is waiting on an escalation — approve or deny it first');
    }
    const result = await manager.executeNow(clawId);
    if (!result) throw new Error('Cycle in progress or a limit is reached — try again later');
    return result;
  }

  // ---- Sessions ----

  getSession(clawId: string, userId: string): ClawSession | null {
    const session = getClawManager().getSession(clawId);
    if (!session || session.config.userId !== userId) return null;
    return session;
  }

  listSessions(userId: string): ClawSession[] {
    return getClawManager().getSessionsByUser(userId);
  }

  // ---- History ----

  async getHistory(
    clawId: string,
    userId: string,
    limit = 20,
    offset = 0
  ): Promise<{ entries: ClawHistoryEntry[]; total: number }> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) return { entries: [], total: 0 };
    return getClawsRepository().getHistory(clawId, limit, offset);
  }

  // ---- Communication ----

  async sendMessage(clawId: string, userId: string, message: string): Promise<void> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) throw new Error('Claw not found');
    const sent = await getClawManager().sendMessage(clawId, message);
    if (!sent) throw new Error('Claw not running');
  }

  /**
   * Steer a running claw: inject a directive and interrupt + restart the
   * current cycle immediately (mid-run redirect). See ClawManager.steerClaw.
   */
  async steerClaw(clawId: string, userId: string, message: string): Promise<void> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) throw new Error('Claw not found');
    const steered = await getClawManager().steerClaw(clawId, userId, message);
    if (!steered) throw new Error('Claw not running');
  }

  /**
   * Operator recovery: clear `consecutiveErrors` + `recentFailures` on a
   * running claw without restarting it. See ClawManager.resetFailures.
   */
  async resetFailures(clawId: string, userId: string): Promise<void> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) throw new Error('Claw not found');
    const ok = await getClawManager().resetFailures(clawId);
    if (!ok) throw new Error('Claw not running');
  }

  /**
   * Operator-side next-cycle directive — queues an intent rendered with
   * `[OPERATOR]` framing at the top of the next cycle prompt without
   * interrupting any in-flight cycle. See ClawManager.setNextIntent.
   */
  async setNextIntent(clawId: string, userId: string, intent: string): Promise<void> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) throw new Error('Claw not found');
    const ok = await getClawManager().setNextIntent(clawId, intent, 'operator');
    if (!ok) throw new Error('Claw not running');
  }

  // ---- Plan editing (operator path) ----

  /**
   * Replace the structured task plan. Validates with the same helper the
   * tool path uses so error messages are identical. Throws if the claw is
   * not running (the plan lives on the in-memory session) — operators
   * must start the claw first if they want to set up its plan from the UI.
   */
  async replacePlan(clawId: string, userId: string, rawTasks: unknown) {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) throw new Error('Claw not found');
    const { buildValidatedTasks } = await import('../../tools/claw/plan-executors.js');
    const tasks = buildValidatedTasks(rawTasks);
    const updated = await getClawManager().replacePlan(clawId, tasks);
    if (!updated) throw new Error('Claw not running');
    return updated;
  }

  /**
   * Update a single task. Validation is shared with the tool path. Throws
   * for not-found / focus-discipline violations so the route can surface
   * the message to the operator.
   */
  async updateTask(clawId: string, userId: string, args: Record<string, unknown>) {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) throw new Error('Claw not found');
    const { validateTaskUpdateArgs } = await import('../../tools/claw/plan-executors.js');
    const update = validateTaskUpdateArgs(args);
    const result = await getClawManager().updateTaskOnSession(clawId, update);
    if (!result) throw new Error('Claw not running');
    return result;
  }

  /**
   * Atomically split a task into subtasks. Operator-side counterpart to
   * the agent's `claw_split_task` tool — shares the same validator +
   * mutator so behaviour is identical regardless of who triggers it.
   */
  async splitTask(clawId: string, userId: string, args: Record<string, unknown>) {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) throw new Error('Claw not found');
    const { validateSplitArgs } = await import('../../tools/claw/plan-executors.js');
    const split = validateSplitArgs(args);
    const result = await getClawManager().splitTaskOnSession(clawId, split);
    if (!result) throw new Error('Claw not running');
    return result;
  }

  // ---- Escalation ----

  async approveEscalation(clawId: string, userId: string): Promise<boolean> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) return false;
    return getClawManager().approveEscalation(clawId);
  }

  async denyEscalation(clawId: string, userId: string, reason?: string): Promise<boolean> {
    const claw = await getClawsRepository().getById(clawId, userId);
    if (!claw) return false;
    return getClawManager().denyEscalation(clawId, reason);
  }

  // ---- Service lifecycle ----

  async start(): Promise<void> {
    return getClawManager().start();
  }

  async stop(): Promise<void> {
    return getClawManager().stop();
  }
}

// ============================================================================
// Singleton
// ============================================================================

import { setClawService as setCoreClawService } from '@ownpilot/core/services/claw';

let _service: ClawServiceImpl | null = null;

export function getClawService(): ClawServiceImpl {
  if (!_service) {
    _service = new ClawServiceImpl();
    // Mirror into the core capability accessor so callers using
    // `import { getClawService } from '@ownpilot/core'` resolve the same
    // instance. Keeps the gateway-local accessor working for impl-typed
    // callers (it returns ClawServiceImpl, not just IClawService).
    setCoreClawService(_service);
  }
  return _service;
}
