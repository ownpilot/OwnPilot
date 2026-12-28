/**
 * Claw Manager
 *
 * Singleton that manages all running Claw sessions:
 * - Lifecycle: start, pause, resume, stop
 * - Scheduling: continuous (interval-based) for cyclic mode, one-shot for single-shot
 * - Resource limits: cycles/hour, budget caps, consecutive errors
 * - Escalation: pause on escalation request, resume on approval
 * - Graceful shutdown: persist all sessions, clear timers
 * - Auto-recovery: resume autoStart + interrupted sessions on boot
 *
 * Actual cycle execution is delegated to ClawRunner.
 */

import { getErrorMessage } from '@ownpilot/core/services';
import {
  CLAW_NEXT_INTENT_MAX,
  type ClawConfig,
  type ClawCycleResult,
  type ClawEscalation,
  type ClawSession,
  type ClawState,
  type ClawTask,
} from '@ownpilot/core/services/claw';
import { safeCost } from '@ownpilot/core/utils';
import { getClawsRepository } from '../../../db/repositories/claws.js';
import type { ValidatedSplit, ValidatedTaskUpdate } from '../../../tools/claw/plan-executors.js';
import {
  getOrCreateSessionWorkspace,
  updateSessionWorkspaceMeta,
} from '../../../workspace/file-workspace.js';
import { getLog } from '../../log.js';
import {
  checkBudgetThreshold,
  checkTaskForceBlock,
  checkTaskStallEscalation,
  type CycleOpsCallbacks,
} from '../manager-cycle-ops.js';
import { ensureConversationRow, runRetentionCleanup, scaffoldClawDir } from '../manager-helpers.js';
import {
  clearScheduling,
  isSchedulableState,
  scheduleImmediate,
  scheduleNext,
} from '../manager-scheduling.js';
import { shouldStop } from '../manager-stop-conditions.js';
import { spentPeriod } from '../budget.js';
import type { ManagedClaw } from '../manager-types.js';
import { ClawRunner } from '../runner.js';
import {
  CLEANUP_INTERVAL_MS,
  MAX_CONCURRENT_CLAWS,
  MAX_CONSECUTIVE_ERRORS,
  SESSION_PERSIST_INTERVAL_MS,
} from './constants.js';
import { approvalMessage, denialMessage } from './escalation-messages.js';
import { broadcastClawUpdate, emitManagerEvent, emitPlanUpdated } from './events.js';
import {
  activeState,
  isHeldState,
  manage,
  msUntilNextCycleAllowed,
  openSession,
  recordCycle,
  recordPlanHistory,
  toSavedSession,
  trimInbox,
} from './session.js';

const log = getLog('ClawManager');

export class ClawManager {
  private claws = new Map<string, ManagedClaw>();
  /**
   * Tracks claw IDs whose startClaw() is in progress. Set synchronously at
   * the top of startClaw() before any await, so concurrent invocations for
   * the same id can be rejected immediately instead of racing through
   * setup and double-spawning runners/timers/workspaces.
   */
  private starting = new Set<string>();
  /** Instances whose stopClawInternal() is in progress (see that method). */
  private stopping = new WeakSet<ManagedClaw>();
  private running = false;
  private shuttingDown = false;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  private readonly runCycle = (clawId: string) => this.executeCycle(clawId);
  private readonly cycleOps: CycleOpsCallbacks = {
    requestEscalation: (clawId, escalation) => this.requestEscalation(clawId, escalation),
    recordPlanHistory,
    markDirty: (managed) => {
      managed.dirty = true;
    },
    emitPlanUpdated,
  };

  /**
   * Boot: resume autoStart claws and interrupted sessions. One that waits for
   * the user is only loaded, so that the user can resume or approve it.
   */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.shuttingDown = false;

    const repo = getClawsRepository();

    const load = async (config: ClawConfig, hold?: ClawState) => {
      try {
        await this.startClaw(config.id, config.userId, { background: true, hold });
        log.info(`${hold ? `Loaded ${hold}` : 'Started'} claw: ${config.name} [${config.id}]`);
      } catch (err) {
        log.error('Failed to start claw', { clawId: config.id, error: getErrorMessage(err) });
      }
    };
    try {
      for (const { config, state } of await repo.getInterruptedSessions()) {
        await load(config, isHeldState(state) ? state : undefined);
      }
    } catch (err) {
      log.error('Failed to load interrupted sessions', { error: getErrorMessage(err) });
    }
    try {
      for (const config of await repo.getAutoStartClaws()) {
        if (!this.claws.has(config.id)) await load(config);
      }
    } catch (err) {
      log.error('Failed to load autoStart claws', { error: getErrorMessage(err) });
    }

    // Run initial cleanup, then schedule daily
    runRetentionCleanup();
    this.cleanupTimer = setInterval(() => runRetentionCleanup(), CLEANUP_INTERVAL_MS);
    // Don't hold the process open just for this cleanup — Node should be free
    // to exit when nothing else is keeping the event loop alive (e.g. tests).
    this.cleanupTimer.unref?.();

    log.info(`Claw Manager started (${this.claws.size} claws running)`);
  }

  /**
   * Graceful shutdown.
   *
   * Operator-initiated process exit (SIGTERM, deploy, restart) must NOT
   * mark running claws as 'stopped' — that would lose resume-on-restart
   * behavior, since getInterruptedSessions does not return it. Instead, abort any in-flight cycle so the
   * pipeline cancels cleanly, clear timers + event subscriptions, persist
   * each session in its current state, and let next boot pick them up.
   */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.shuttingDown = true;

    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    const flushPromises: Promise<void>[] = [];
    for (const [clawId, managed] of this.claws) {
      // Abort in-flight cycle so it stops promptly. A cancelled cycle
      // is neither counted nor followed by another one.
      managed.abortController?.abort();
      // Clear timers + event subscriptions so the process can exit cleanly.
      clearScheduling(managed);
      if (managed.persistTimer) {
        clearInterval(managed.persistTimer);
        managed.persistTimer = null;
      }
      // Persist current state (NOT 'stopped') so getInterruptedSessions
      // resumes this claw on next boot.
      flushPromises.push(
        this.persistSession(clawId, managed).catch((err) => {
          log.warn(
            `[${clawId}] Failed to flush session on shutdown: ${err instanceof Error ? err.message : String(err)}`
          );
        })
      );
    }
    await Promise.allSettled(flushPromises);
    this.claws.clear();
    this.starting.clear();

    log.info('Claw Manager stopped');
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  /**
   * Start a claw. A single-shot claw runs to its end before this resolves, so
   * claw_spawn_subclaw gets its output; pass `background` to resolve as soon as
   * it is running. Start errors (not found, already running, limit) still throw.
   * With `hold` it is loaded in that state and does not run.
   */
  async startClaw(
    clawId: string,
    userId: string,
    options: { background?: boolean; hold?: ClawState } = {}
  ): Promise<ClawSession> {
    if (this.claws.has(clawId)) {
      throw new Error(`Claw ${clawId} is already running`);
    }
    // Reject concurrent startClaw() calls for the same clawId. Without this
    // guard, two callers can both pass the has() check and proceed through
    // the awaited setup in parallel, ending with duplicate runners and
    // orphaned timers since map.set is last-write-wins.
    if (this.starting.has(clawId)) {
      throw new Error(`Claw ${clawId} is currently starting`);
    }

    // Enforce concurrent claw limit (count both running and starting). A
    // starting id that is already registered in `claws` (e.g. a single-shot
    // start awaiting its cycle) must be counted once, not twice.
    let pendingStarts = 0;
    for (const id of this.starting) {
      if (!this.claws.has(id)) pendingStarts++;
    }
    if (this.claws.size + pendingStarts >= MAX_CONCURRENT_CLAWS) {
      throw new Error(
        `Maximum concurrent claws (${MAX_CONCURRENT_CLAWS}) reached. Stop some claws before starting new ones.`
      );
    }

    this.starting.add(clawId);
    try {
      return await this.startClawInternal(clawId, userId, options);
    } finally {
      this.starting.delete(clawId);
    }
  }

  private async startClawInternal(
    clawId: string,
    userId: string,
    { background, hold }: { background?: boolean; hold?: ClawState }
  ): Promise<ClawSession> {
    const repo = getClawsRepository();
    const config = await repo.getById(clawId, userId);
    if (!config) throw new Error(`Claw ${clawId} not found`);

    // Ensure workspace exists
    let workspaceId = config.workspaceId;
    if (!workspaceId) {
      const ws = await getOrCreateSessionWorkspace(`claw-${clawId}`, clawId, userId);
      workspaceId = ws.id;
      await repo.update(clawId, userId, { workspaceId });
      config.workspaceId = workspaceId;
      // Backfill userId/agentId into workspace meta if not already set
      updateSessionWorkspaceMeta(ws.id, { userId, agentId: clawId });
    } else {
      // Workspace already exists — backfill userId if missing
      updateSessionWorkspaceMeta(workspaceId, { userId, agentId: clawId });
    }

    // Scaffold .claw/ directory with initial files if not exists
    await scaffoldClawDir(workspaceId, config);

    const session = openSession(
      config,
      await repo.loadSession(clawId),
      hold ?? activeState(config)
    );
    const managed = manage(session, new ClawRunner(config));
    this.claws.set(clawId, managed);

    // Persist session. On failure, unregister: no timer is armed yet, so a
    // left-behind entry would report 'running' forever and refuse restarts.
    try {
      await this.persistSession(clawId, managed);
    } catch (err) {
      if (this.claws.get(clawId) === managed) this.claws.delete(clawId);
      throw err;
    }

    if (!hold) emitManagerEvent('claw.started', { clawId, userId, name: config.name });

    // Start periodic persist timer — skips no-op writes when no mutations
    // have happened since the last persist (e.g. idle event-mode claws).
    managed.persistTimer = setInterval(() => {
      if (!managed.dirty) return;
      this.persistSession(clawId, managed).catch((err) => {
        log.warn(`Failed to persist session: ${getErrorMessage(err)}`);
      });
    }, SESSION_PERSIST_INTERVAL_MS);
    // unref so a stuck persistTimer never blocks process exit — explicit stop
    // paths (stopClaw, shutdown) still clearInterval for correctness.
    managed.persistTimer.unref?.();

    // Ensure conversation row exists so Chat tab works
    ensureConversationRow(clawId, config.userId, config.name).catch((err) => {
      log.warn(`[${clawId}] Failed to create conversation row: ${getErrorMessage(err)}`);
    });

    if (hold) return session;
    if (config.mode === 'single-shot') {
      if (background) void this.runSingleShotSafely(clawId, managed);
      else await this.runSingleShot(clawId, managed);
    } else {
      this.scheduleNext(clawId, managed);
    }

    return session;
  }

  /**
   * Operator-side plan mutations. Mirror the tool path so the UI can
   * replace the plan or tweak a single task without going through the
   * agent. Returns the updated tasks (or throws on validation failure) so
   * the route layer can surface errors to the user.
   *
   * Both methods flush the session immediately because plan edits are
   * intentful operator actions — losing them in a crash before the 30s
   * persist tick would be surprising.
   */
  async replacePlan(
    clawId: string,
    tasks: ClawTask[],
    actor: 'agent' | 'operator' = 'operator'
  ): Promise<ClawTask[] | null> {
    const managed = this.claws.get(clawId);
    if (!managed) return null;
    managed.session.tasks = tasks;
    recordPlanHistory(managed, {
      at: new Date().toISOString(),
      actor,
      kind: 'replace',
      newTaskCount: tasks.length,
    });
    managed.dirty = true;
    await this.persistSession(clawId, managed);
    emitPlanUpdated(clawId, managed, 'replace');
    return managed.session.tasks;
  }

  async updateTaskOnSession(
    clawId: string,
    update: ValidatedTaskUpdate,
    actor: 'agent' | 'operator' = 'operator'
  ): Promise<{ task: ClawTask; warnings: string[] } | null> {
    const managed = this.claws.get(clawId);
    if (!managed) return null;
    // Import lazily to avoid a circular import (plan-executors imports manager).
    const { applyTaskUpdate } = await import('../../../tools/claw/plan-executors.js');
    // Snapshot prior status BEFORE mutation so the history entry can render
    // the "pending → in_progress" arrow without a separate diff pass.
    const prevTask = managed.session.tasks.find((t) => t.id === update.id);
    const prevStatus = prevTask?.status;
    const result = applyTaskUpdate(managed.session.tasks, update);
    if (update.status !== undefined && update.status !== prevStatus) {
      recordPlanHistory(managed, {
        at: new Date().toISOString(),
        actor,
        kind: 'task_update',
        taskId: result.task.id,
        title: result.task.title,
        prevStatus,
        newStatus: result.task.status,
      });
    }
    managed.dirty = true;
    await this.persistSession(clawId, managed);
    emitPlanUpdated(clawId, managed, 'task', result.task.id);
    return result;
  }

  /**
   * Atomic split: marks the parent task blocked and inserts subtasks
   * immediately after it in the plan. Records one task_update entry for
   * the parent + one task_added entry per subtask in the plan history so
   * the change is fully auditable.
   */
  async splitTaskOnSession(
    clawId: string,
    split: ValidatedSplit,
    actor: 'agent' | 'operator' = 'operator'
  ): Promise<{ parent: ClawTask; subtasks: ClawTask[] } | null> {
    const managed = this.claws.get(clawId);
    if (!managed) return null;
    const { applySplit } = await import('../../../tools/claw/plan-executors.js');
    const prevTask = managed.session.tasks.find((t) => t.id === split.parentId);
    const prevStatus = prevTask?.status;
    const result = applySplit(managed.session.tasks, split);

    const at = new Date().toISOString();
    recordPlanHistory(managed, {
      at,
      actor,
      kind: 'task_update',
      taskId: result.parent.id,
      title: result.parent.title,
      prevStatus,
      newStatus: result.parent.status,
    });
    for (const sub of result.subtasks) {
      recordPlanHistory(managed, {
        at,
        actor,
        kind: 'task_added',
        taskId: sub.id,
        title: sub.title,
      });
    }

    managed.dirty = true;
    await this.persistSession(clawId, managed);
    // Broadcast as a replace event since multiple rows changed at once —
    // subscribers re-fetch and see all the changes together.
    emitPlanUpdated(clawId, managed, 'replace');
    return { parent: result.parent, subtasks: result.subtasks };
  }

  async pauseClaw(clawId: string, _userId: string): Promise<boolean> {
    const managed = this.claws.get(clawId);
    if (!managed) return false;
    if (managed.session.state !== 'running' && managed.session.state !== 'waiting') return false;

    clearScheduling(managed);
    // Cancel any in-flight cycle so pause is immediate.
    managed.abortController?.abort();
    managed.session.state = 'paused';
    await this.persistSession(clawId, managed);
    emitManagerEvent('claw.paused', { clawId });
    return true;
  }

  async resumeClaw(clawId: string, _userId: string): Promise<boolean> {
    const managed = this.claws.get(clawId);
    if (!managed) return false;
    if (managed.session.state !== 'paused') return false;

    managed.session.state = activeState(managed.session.config);
    managed.session.consecutiveErrors = 0;
    await this.persistSession(clawId, managed);
    emitManagerEvent('claw.resumed', { clawId });

    this.scheduleNext(clawId, managed);
    return true;
  }

  async stopClaw(clawId: string, _userId: string): Promise<boolean> {
    const managed = this.claws.get(clawId);
    if (!managed) return false;

    await this.stopClawInternal(clawId, managed, 'user');
    return true;
  }

  async executeNow(clawId: string): Promise<ClawCycleResult | null> {
    const managed = this.claws.get(clawId);
    if (!managed) return null;

    return this.executeCycle(clawId);
  }

  async sendMessage(clawId: string, message: string): Promise<boolean> {
    const managed = this.claws.get(clawId);
    if (!managed) return false;

    await this.addToInbox(clawId, managed, message);
    emitManagerEvent('claw.progress', { clawId, message: 'New message received' });
    return true;
  }

  /**
   * Queue a directive for the next cycle without interrupting the in-flight
   * one. The runner renders this prominently at the top of the next prompt
   * (with operator vs agent framing) and then auto-clears it so stale intent
   * can never leak past one cycle.
   *
   * - `actor: 'agent'` is what the `claw_set_next_intent` tool calls — the
   *   agent telling itself what to do next.
   * - `actor: 'operator'` is what the operator REST path calls — gets the
   *   `[OPERATOR] ` marker so the runner can render it differently.
   *
   * Returns `false` if the claw is not loaded (not running). Throws on
   * length violations so the caller can map to a 400.
   */
  async setNextIntent(
    clawId: string,
    intent: string,
    actor: 'agent' | 'operator' = 'agent'
  ): Promise<boolean> {
    const managed = this.claws.get(clawId);
    if (!managed) return false;
    // Only an operator gets the mark: a claw must not give itself orders in their name.
    const trimmed = intent.replace(/^(?:\s*\[OPERATOR\])+/i, '').trim();
    if (!trimmed) throw new Error('intent must not be empty');
    if (trimmed.length > CLAW_NEXT_INTENT_MAX) {
      throw new Error(
        `intent exceeds ${CLAW_NEXT_INTENT_MAX} chars — use .claw/MEMORY.md for longer context`
      );
    }
    managed.session.nextIntent = actor === 'operator' ? `[OPERATOR] ${trimmed}` : trimmed;
    await this.persistSession(clawId, managed);
    emitManagerEvent('claw.progress', {
      clawId,
      message:
        actor === 'operator'
          ? 'Operator queued next-cycle directive'
          : 'Next-cycle intent recorded',
    });
    return true;
  }

  /**
   * Operator-facing recovery: clear `consecutiveErrors` and `recentFailures`
   * without restarting the claw. Useful when reflection mode keeps firing
   * because the failure ring still holds stale errors from a tool that has
   * since been fixed (config change, network restored, etc.). After this the
   * next cycle is treated as a clean attempt and the REFLECTION banner clears.
   */
  async resetFailures(clawId: string): Promise<boolean> {
    const managed = this.claws.get(clawId);
    if (!managed) return false;
    if (managed.session.consecutiveErrors === 0 && managed.session.recentFailures.length === 0) {
      // Nothing to reset — surface as success so the UI doesn't show an error
      // for a no-op, but skip the persist/broadcast roundtrip.
      return true;
    }
    managed.session.consecutiveErrors = 0;
    managed.session.recentFailures = [];
    await this.persistSession(clawId, managed);
    emitManagerEvent('claw.progress', { clawId, message: 'Failures reset by operator' });
    return true;
  }

  /**
   * Steer a running claw: inject a directive and redirect it NOW.
   *
   * Unlike {@link sendMessage} (which lands in the inbox and is only seen on
   * the next scheduled cycle), steer interrupts any in-flight cycle and starts
   * a fresh one immediately with the steer message in context. This is the
   * mid-run "interrupt and redirect" path — the agent abandons what it was
   * doing and re-plans against the new instruction.
   */
  async steerClaw(clawId: string, _userId: string, message: string): Promise<boolean> {
    const managed = this.claws.get(clawId);
    if (!managed) return false;
    // Only steer a live claw (running or waiting for events).
    if (managed.session.state !== 'running' && managed.session.state !== 'waiting') return false;
    if (!message.trim()) return false;

    // Surface the steer prominently so the next prompt treats it as a directive.
    const steerMsg = `[STEER] ${message}`;
    await this.addToInbox(clawId, managed, steerMsg);

    // Re-check ownership and state after the await: pausing, stopping, or
    // escalating during the DB write must prevent aborting or scheduling.
    if (this.claws.get(clawId) !== managed || !isSchedulableState(managed.session.state)) {
      return false;
    }

    emitManagerEvent('claw.progress', { clawId, message: 'Steer received — redirecting' });

    if (managed.cycleInProgress) {
      // Interrupt the in-flight cycle; the aborted-cycle path starts a fresh
      // cycle immediately because steerPending is set.
      managed.steerPending = true;
      managed.abortController?.abort();
    } else {
      // Idle between cycles — run a fresh cycle right away.
      scheduleImmediate(clawId, managed, this.runCycle);
    }
    return true;
  }

  private async addToInbox(clawId: string, managed: ManagedClaw, message: string): Promise<void> {
    managed.session.inbox.push(message);
    trimInbox(managed);
    managed.dirty = true;
    await getClawsRepository().appendToInbox(clawId, message);
  }

  /**
   * Handle escalation request from claw_request_escalation tool.
   */
  async requestEscalation(clawId: string, escalation: ClawEscalation): Promise<void> {
    const managed = this.claws.get(clawId);
    if (!managed) throw new Error(`Claw ${clawId} not found`);

    managed.session.pendingEscalation = escalation;
    managed.session.state = 'escalation_pending';
    clearScheduling(managed);
    // The cycle that called claw_request_escalation has already finished its
    // tool call, but if another cycle is still in flight, cancel it so the
    // claw doesn't keep working past the escalation gate.
    managed.abortController?.abort();

    const repo = getClawsRepository();
    await repo.saveEscalationHistory(clawId, managed.session.cyclesCompleted, escalation);
    await this.persistSession(clawId, managed);

    emitManagerEvent('claw.escalation', {
      clawId,
      type: escalation.type,
      reason: escalation.reason,
      requestId: escalation.id,
    });
    broadcastClawUpdate(clawId, managed.session);

    log.info(`Claw ${clawId} requested escalation: ${escalation.type} — ${escalation.reason}`);
  }

  /** Grant what the claw asked for, and let it go on. */
  async approveEscalation(clawId: string): Promise<boolean> {
    return this.decideEscalation(clawId, approvalMessage);
  }

  /** Let the claw go on without what it asked for. */
  async denyEscalation(clawId: string, reason?: string): Promise<boolean> {
    return this.decideEscalation(clawId, (escalation) => denialMessage(escalation, reason));
  }

  private async decideEscalation(
    clawId: string,
    messageFor: (escalation: ClawEscalation | null) => string | null
  ): Promise<boolean> {
    const managed = this.claws.get(clawId);
    if (managed?.session.state !== 'escalation_pending') return false;

    const message = messageFor(managed.session.pendingEscalation);
    managed.session.pendingEscalation = null;
    managed.session.state = activeState(managed.session.config);
    if (message) await this.addToInbox(clawId, managed, message);
    await this.persistSession(clawId, managed);

    emitManagerEvent('claw.resumed', { clawId });
    this.scheduleNext(clawId, managed);
    return true;
  }

  /**
   * Add an artifact ID to the session's artifact list.
   * Called by claw tools after publishing an artifact.
   */
  addArtifact(clawId: string, artifactId: string): void {
    const managed = this.claws.get(clawId);
    if (!managed) return;
    if (!managed.session.artifacts.includes(artifactId)) {
      managed.session.artifacts.push(artifactId);
      managed.dirty = true;
    }
  }

  /**
   * Persist a session immediately (used by claw_set_context so working memory
   * survives an unexpected crash between the periodic-persist intervals).
   * Errors are logged internally so callers can fire-and-forget without
   * unhandled-rejection warnings.
   */
  async flushSession(clawId: string): Promise<void> {
    const managed = this.claws.get(clawId);
    if (!managed) return;
    try {
      await this.persistSession(clawId, managed);
    } catch (err) {
      log.warn(
        `flushSession failed for ${clawId}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  /**
   * Hot-reload runner config so changes from REST PUT take effect immediately.
   */
  updateClawConfig(clawId: string, config: ClawConfig): void {
    const managed = this.claws.get(clawId);
    if (!managed) return;
    managed.session.config = config;
    managed.runner.updateConfig(config);

    if (['running', 'waiting'].includes(managed.session.state) && !managed.cycleInProgress) {
      managed.session.state = activeState(config);

      this.scheduleNext(clawId, managed);

      this.persistSession(clawId, managed).catch((err) => {
        log.warn(
          `[${clawId}] Failed to persist hot-reloaded config state: ${getErrorMessage(err)}`
        );
      });
    }

    log.info(`[${clawId}] Config hot-reloaded`);
  }

  // ============================================================================
  // Queries
  // ============================================================================

  getSession(clawId: string): ClawSession | null {
    return this.claws.get(clawId)?.session ?? null;
  }

  getAllSessions(): ClawSession[] {
    return Array.from(this.claws.values()).map((m) => m.session);
  }

  getSessionsByUser(userId: string): ClawSession[] {
    return this.getAllSessions().filter((s) => s.config.userId === userId);
  }

  isRunning(clawId: string): boolean {
    const managed = this.claws.get(clawId);
    return managed?.session.state === 'running' || managed?.session.state === 'waiting';
  }

  // ============================================================================
  // Private: Cycle Execution
  // ============================================================================

  private async executeCycle(clawId: string): Promise<ClawCycleResult | null> {
    const managed = this.claws.get(clawId);
    if (!managed) return null;

    const cycleNumber = managed.session.cyclesCompleted + 1;
    if (managed.cycleInProgress) {
      emitManagerEvent('claw.cycle.skipped', { clawId, cycleNumber, reason: 'concurrent' });
      // Reschedule so the claw keeps cycling once the in-flight cycle finishes.
      // Without this, a missed tick from the previous timer would silently end
      // the cycling loop for non single-shot modes.
      if (managed.session.config.mode !== 'single-shot') {
        this.scheduleNext(clawId, managed);
      }
      return null;
    }

    managed.cycleInProgress = true;
    const { signal } = (managed.abortController = new AbortController());
    try {
      if (!(await this.mayRun(clawId, managed))) return null;
      if (signal.aborted) return this.handleAbortedCycle(clawId, managed, cycleNumber);
      emitManagerEvent('claw.cycle.start', { clawId, cycleNumber });

      // The cycle reads these. They stay in the inbox until it is done, so that
      // a cancelled cycle does not lose them.
      const inboxLengthAtStart = managed.session.inbox.length;
      managed.inboxEvictedDuringCycle = 0;

      const result = await managed.runner
        .runCycle(managed.session, signal)
        .catch((err: unknown) => failedCycle(getErrorMessage(err)));

      // Also a cancelled cycle has cost something.
      managed.session.totalCostUsd += safeCost(result.costUsd);
      managed.dirty = true;

      // Decided by the signal: the runner returns a cancelled cycle as a failed one.
      if (signal.aborted) {
        const cost = safeCost(result.costUsd);
        if (cost > 0) {
          await getClawsRepository()
            .saveCancelled(clawId, cycleNumber, cost)
            .catch((err: unknown) => {
              log.warn(`[${clawId}] Failed to save the cost: ${getErrorMessage(err)}`);
            });
        }
        return this.handleAbortedCycle(clawId, managed, cycleNumber);
      }

      const consumed = Math.max(0, inboxLengthAtStart - managed.inboxEvictedDuringCycle);
      managed.session.inbox = managed.session.inbox.slice(consumed);
      recordCycle(managed, cycleNumber, result);
      await getClawsRepository()
        .saveHistory(clawId, cycleNumber, result)
        .catch((err: unknown) => {
          log.warn(`[${clawId}] Failed to save cycle history: ${getErrorMessage(err)}`);
        });
      this.announceCycle(clawId, managed, cycleNumber, result);

      await this.decideNext(clawId, managed, result);
      return result;
    } catch (err) {
      // Not the cycle but the work around it, such as the database.
      log.error(`[${clawId}] Cycle ${cycleNumber} was not completed: ${getErrorMessage(err)}`);
      this.scheduleIfActive(clawId, managed);
      return null;
    } finally {
      managed.cycleInProgress = false;
      managed.abortController = null;
    }
  }

  /** Check the hourly limit and the budgets. The claw waits or stops when one is used up. */
  private async mayRun(clawId: string, managed: ManagedClaw): Promise<boolean> {
    const wait = msUntilNextCycleAllowed(managed);
    if (wait > 0) {
      this.waitForLimit(
        clawId,
        managed,
        wait,
        'Hourly cycle limit reached, continues with the next hour'
      );
      return false;
    }

    const budget = managed.session.config.limits.totalBudgetUsd;
    if (budget !== undefined && managed.session.totalCostUsd >= budget) {
      log.warn(`Claw ${clawId} budget exceeded`);
      await this.stopClawInternal(clawId, managed, 'budget_exceeded');
      return false;
    }

    const spent = await spentPeriod(managed.session.config);
    if (spent) {
      const reason = `The budget of this ${spent.period} ($${spent.budget}) is used up`;
      if (managed.session.config.mode === 'single-shot') {
        // Whatever starts it, such as a schedule, will do so again.
        managed.session.lastCycleError = reason;
        await this.stopClawInternal(clawId, managed, 'budget_exceeded');
      } else {
        this.waitForLimit(clawId, managed, spent.waitMs, `${reason}, continues after it`);
      }
      return false;
    }
    return true;
  }

  /** Not a pause: that would last until the user ends it, also over a restart. */
  private waitForLimit(clawId: string, managed: ManagedClaw, ms: number, message: string): void {
    log.warn(`Claw ${clawId}: ${message}`);
    emitManagerEvent('claw.progress', { clawId, message });
    clearScheduling(managed);
    managed.timer = setTimeout(() => {
      managed.timer = null;
      if (managed.session.config.mode === 'single-shot') {
        void this.runSingleShotSafely(clawId, managed);
      } else {
        void this.executeCycle(clawId);
      }
    }, ms);
  }

  private announceCycle(
    clawId: string,
    { session }: ManagedClaw,
    cycleNumber: number,
    result: ClawCycleResult
  ): void {
    const cycle = {
      clawId,
      cycleNumber,
      success: result.success,
      toolCallsCount: result.toolCalls.length,
      durationMs: result.durationMs,
    };
    emitManagerEvent('claw.cycle.complete', {
      ...cycle,
      outputPreview: result.outputMessage.slice(0, 200),
    });
    broadcastClawUpdate(clawId, session);
    emitManagerEvent('claw.cycle.summary', {
      ...cycle,
      costUsd: result.costUsd,
      consecutiveErrors: session.consecutiveErrors,
      totalCostUsd: session.totalCostUsd,
      state: session.state,
      error: result.error ?? null,
    });
    if (!result.success) {
      emitManagerEvent('claw.error', { clawId, error: result.error, cycleNumber });
    }
  }

  /** After a cycle: the claw is done, asks the user, has failed too often or goes on. */
  private async decideNext(
    clawId: string,
    managed: ManagedClaw,
    result: ClawCycleResult
  ): Promise<void> {
    if (shouldStop(managed, result)) {
      await this.stopClawInternal(clawId, managed, 'completed');
      return;
    }
    if (
      (await checkBudgetThreshold(clawId, managed, this.cycleOps)) ||
      (await checkTaskForceBlock(clawId, managed, this.cycleOps)) ||
      (await checkTaskStallEscalation(clawId, managed, this.cycleOps))
    ) {
      return;
    }
    if (managed.session.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      log.warn(`Claw ${clawId} auto-failed after ${MAX_CONSECUTIVE_ERRORS} consecutive errors`);
      managed.session.lastCycleError ??= `Auto-failed after ${MAX_CONSECUTIVE_ERRORS} consecutive errors`;
      await this.stopClawInternal(clawId, managed, 'failed');
      return;
    }
    if (managed.session.config.mode === 'event' && managed.session.state === 'running') {
      managed.session.state = 'waiting';
    }
    this.scheduleIfActive(clawId, managed);
  }

  /** A single-shot claw has no next cycle; see runSingleShot. */
  private scheduleIfActive(clawId: string, managed: ManagedClaw): void {
    if (
      managed.session.config.mode !== 'single-shot' &&
      this.claws.get(clawId) === managed &&
      isSchedulableState(managed.session.state)
    ) {
      // Steered while the cycle was being saved, too late to cancel it.
      if (managed.steerPending) scheduleImmediate(clawId, managed, this.runCycle);
      else this.scheduleNext(clawId, managed);
    }
    managed.steerPending = false;
  }

  /**
   * Cancelled-cycle path: no error count, no history, inbox left intact (so a
   * steer message reaches the fresh cycle). A pending steer restarts the
   * cycle immediately if this instance still owns the id and may run.
   */
  private handleAbortedCycle(clawId: string, managed: ManagedClaw, cycleNumber: number): null {
    log.info(`[${clawId}] Cycle ${cycleNumber} cancelled (pause/stop/escalation/steer)`);
    const steer = managed.steerPending;
    managed.steerPending = false;
    if (steer && this.claws.get(clawId) === managed && isSchedulableState(managed.session.state)) {
      scheduleImmediate(clawId, managed, this.runCycle);
    }
    return null;
  }

  /** One cycle, and then the claw is done: also after a pause or a decision of the operator. */
  private async runSingleShot(clawId: string, managed: ManagedClaw): Promise<void> {
    await this.executeCycle(clawId);
    // A shutdown, a pause or a request to the operator is not the end, nor is a cycle that a pause
    // aborted when the claw was resumed since: its timer starts the next one.
    if (
      !managed.timer &&
      !this.shuttingDown &&
      this.claws.get(clawId) === managed &&
      isSchedulableState(managed.session.state)
    ) {
      await this.stopClawInternal(clawId, managed, 'completed');
    }
  }

  private async runSingleShotSafely(clawId: string, managed: ManagedClaw): Promise<void> {
    try {
      await this.runSingleShot(clawId, managed);
    } catch (err) {
      log.error(`[${clawId}] Single-shot run failed: ${getErrorMessage(err)}`);
      managed.session.lastCycleError = getErrorMessage(err);
      await this.stopClawInternal(clawId, managed, 'failed').catch((stopErr) => {
        log.error(`[${clawId}] Failed to stop after error: ${getErrorMessage(stopErr)}`);
      });
    }
  }

  private scheduleNext(clawId: string, managed: ManagedClaw): void {
    if (managed.session.config.mode === 'single-shot') {
      clearScheduling(managed);
      // A cycle that was aborted by a pause may still be ending.
      managed.timer = setTimeout(
        () => {
          managed.timer = null;
          if (managed.cycleInProgress) this.scheduleNext(clawId, managed);
          else void this.runSingleShotSafely(clawId, managed);
        },
        managed.cycleInProgress ? 100 : 0
      );
      return;
    }
    scheduleNext(clawId, managed, this.runCycle);
  }

  private async stopClawInternal(
    clawId: string,
    managed: ManagedClaw,
    reason: string
  ): Promise<void> {
    // Stop only the instance that owns this id, once. A second call for an
    // already-stopped (or concurrently stopping) instance — e.g. startClaw's
    // single-shot teardown after executeCycle already stopped it — must not
    // clobber the first terminal state or delete a newer instance.
    if (this.claws.get(clawId) !== managed || this.stopping.has(managed)) return;
    this.stopping.add(managed);
    try {
      await this.stopOwnedClaw(clawId, managed, reason);
    } finally {
      this.stopping.delete(managed);
    }
  }

  private async stopOwnedClaw(clawId: string, managed: ManagedClaw, reason: string): Promise<void> {
    clearScheduling(managed);
    managed.abortController?.abort();

    if (managed.persistTimer) {
      clearInterval(managed.persistTimer);
      managed.persistTimer = null;
    }

    if (reason === 'completed') {
      managed.session.state = 'completed';
    } else if (reason === 'failed' || reason === 'budget_exceeded') {
      managed.session.state = 'failed';
    } else {
      managed.session.state = 'stopped';
    }
    managed.session.stoppedAt = new Date();

    const unsaved: unknown[] = [];
    await this.persistSession(clawId, managed).catch((err: unknown) => unsaved.push(err));
    this.claws.delete(clawId);

    emitManagerEvent('claw.stopped', {
      clawId,
      userId: managed.session.config.userId,
      reason,
    });

    log.info(`Claw ${clawId} stopped (${reason})`);

    for (const [childId, child] of [...this.claws]) {
      if (child.session.config.parentClawId === clawId) {
        await this.stopClawInternal(childId, child, 'parent_stopped').catch((err: unknown) =>
          unsaved.push(err)
        );
      }
    }
    if (unsaved.length > 0) {
      // Everything is stopped, but the next start of the gateway would resume it.
      throw new Error(
        `Claw stopped, but this could not be saved: ${unsaved.map((err) => getErrorMessage(err)).join('; ')}`
      );
    }
  }

  private async persistSession(clawId: string, managed: ManagedClaw): Promise<void> {
    trimInbox(managed);
    managed.dirty = false; // before the write: what changes meanwhile is not in it
    try {
      await getClawsRepository().saveSession(clawId, toSavedSession(managed.session));
    } catch (err) {
      managed.dirty = true;
      throw err;
    }
  }
}

/** A cycle that could not even begin, for example without a model to use. */
function failedCycle(error: string): ClawCycleResult {
  return {
    success: false,
    toolCalls: [],
    output: '',
    outputMessage: '',
    durationMs: 0,
    turns: 0,
    error,
  };
}
