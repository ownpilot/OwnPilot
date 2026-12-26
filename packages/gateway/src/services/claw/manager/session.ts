/** A claw's session: as it starts, as it runs in memory and as it is stored. */

import {
  CLAW_PLAN_HISTORY_MAX,
  CLAW_RECENT_FAILURES_MAX,
  type ClawConfig,
  type ClawCycleResult,
  type ClawPlanHistoryEntry,
  type ClawSession,
  type ClawState,
} from '@ownpilot/core/services/claw';
import { safeDuration } from '@ownpilot/core/utils';
import type { ClawsRepository } from '../../../db/repositories/claws.js';
import { stringifyToolResult, truncateForFailureLog } from '../manager-failure.js';
import {
  extractSavedNextIntent,
  extractSavedPlanHistory,
  extractSavedTasks,
  stripSavedTasks,
} from '../manager-task-plan.js';
import type { ManagedClaw } from '../manager-types.js';
import type { ClawRunner } from '../runner.js';
import { MAX_INBOX_BYTES, MAX_INBOX_MESSAGES } from './constants.js';

type SavedSession = NonNullable<Awaited<ReturnType<ClawsRepository['loadSession']>>>;

const HOUR_MS = 3_600_000;

/** The state of a claw that may run: an event claw waits for its event. */
export function activeState(config: ClawConfig): ClawState {
  return config.mode === 'event' ? 'waiting' : 'running';
}

/** These wait for the user, also after a restart. */
export function isHeldState(state: ClawState | undefined): boolean {
  return state === 'paused' || state === 'escalation_pending';
}

/**
 * The session to start with. Errors are not taken over: a claw that starts
 * again gets a clean try. A request to the user only while it is still waited for.
 */
export function openSession(
  config: ClawConfig,
  saved: SavedSession | null,
  state: ClawState
): ClawSession {
  return {
    cyclesCompleted: 0,
    totalToolCalls: 0,
    totalCostUsd: 0,
    lastCycleAt: null,
    lastCycleDurationMs: null,
    lastCycleError: null,
    startedAt: new Date(),
    inbox: [],
    artifacts: [],
    ...saved,
    config,
    state,
    stoppedAt: null,
    persistentContext: stripSavedTasks(saved?.persistentContext ?? {}),
    pendingEscalation: state === 'escalation_pending' ? (saved?.pendingEscalation ?? null) : null,
    consecutiveErrors: 0,
    recentFailures: [],
    tasks: extractSavedTasks(saved?.persistentContext),
    planHistory: extractSavedPlanHistory(saved?.persistentContext),
    nextIntent: extractSavedNextIntent(saved?.persistentContext),
  };
}

/** The columns of the session. The plan and the next intent have none and go into the context. */
export function toSavedSession(session: ClawSession): SavedSession {
  return {
    state: session.state,
    cyclesCompleted: session.cyclesCompleted,
    totalToolCalls: session.totalToolCalls,
    totalCostUsd: session.totalCostUsd,
    lastCycleAt: session.lastCycleAt,
    lastCycleDurationMs: session.lastCycleDurationMs,
    lastCycleError: session.lastCycleError,
    startedAt: session.startedAt,
    stoppedAt: session.stoppedAt,
    persistentContext: {
      // The claw writes this context itself, so it could fill in the reserved keys.
      ...stripSavedTasks(session.persistentContext),
      __claw_tasks: session.tasks,
      ...(session.planHistory?.length ? { __claw_plan_history: session.planHistory } : {}),
      ...(session.nextIntent ? { __claw_next_intent: session.nextIntent } : {}),
    },
    inbox: session.inbox,
    artifacts: session.artifacts,
    pendingEscalation: session.pendingEscalation,
  };
}

export function manage(session: ClawSession, runner: ClawRunner): ManagedClaw {
  return {
    session,
    runner,
    timer: null,
    eventSubscriptions: [],
    cyclesThisHour: 0,
    hourWindow: Math.floor(Date.now() / HOUR_MS),
    persistTimer: null,
    lastCycleToolCalls: 0,
    cycleInProgress: false,
    idleCycles: 0,
    abortController: null,
    steerPending: false,
    dirty: true,
    inboxEvictedDuringCycle: 0,
  };
}

/** How long until the claw may run again: 0 unless it has used up its cycles of this hour. */
export function msUntilNextCycleAllowed(managed: ManagedClaw): number {
  const hour = Math.floor(Date.now() / HOUR_MS);
  if (hour !== managed.hourWindow) {
    managed.hourWindow = hour;
    managed.cyclesThisHour = 0;
  }
  return managed.cyclesThisHour < managed.session.config.limits.maxCyclesPerHour
    ? 0
    : Math.max(1000, (hour + 1) * HOUR_MS - Date.now());
}

/** Drop the oldest messages of an inbox that is over its limits. */
export function trimInbox(managed: ManagedClaw): void {
  const { inbox } = managed.session;
  const sizes = inbox.map((message) => Buffer.byteLength(message, 'utf8') + 4); // +4 for the JSON
  let bytes = sizes.reduce((sum, size) => sum + size, 0);
  let dropped = 0;
  while (
    dropped < inbox.length &&
    (bytes > MAX_INBOX_BYTES || inbox.length - dropped > MAX_INBOX_MESSAGES)
  ) {
    bytes -= sizes[dropped++] ?? 0;
  }
  if (dropped === 0) return;
  inbox.splice(0, dropped);
  // The running cycle has read these; see its use in executeCycle.
  managed.inboxEvictedDuringCycle += dropped;
}

export function recordPlanHistory(managed: ManagedClaw, entry: ClawPlanHistoryEntry): void {
  managed.session.planHistory = [...(managed.session.planHistory ?? []), entry].slice(
    -CLAW_PLAN_HISTORY_MAX
  );
}

/** Add a finished cycle, except for its cost, to the totals, the errors in a row and the recent failures. */
export function recordCycle(
  managed: ManagedClaw,
  cycleNumber: number,
  result: ClawCycleResult
): void {
  const { session } = managed;
  session.cyclesCompleted = cycleNumber;
  session.totalToolCalls += result.toolCalls.length;
  session.lastCycleAt = new Date();
  session.lastCycleDurationMs = safeDuration(result.durationMs);
  session.lastCycleError = result.error ?? null;
  session.consecutiveErrors = result.success ? 0 : session.consecutiveErrors + 1;
  managed.lastCycleToolCalls = result.toolCalls.length;
  managed.cyclesThisHour++;
  managed.dirty = true;
  for (const task of session.tasks) {
    if (task.status === 'in_progress') task.cyclesInProgress = (task.cyclesInProgress ?? 0) + 1;
  }

  const toolErrors = result.toolCalls
    .filter((call) => !call.success)
    .map((call) => ({
      tool: call.tool,
      error: truncateForFailureLog(stringifyToolResult(call.result)),
    }));
  if (result.success && toolErrors.length === 0) return;
  session.recentFailures.push({
    cycleNumber,
    at: new Date().toISOString(),
    error: result.error ?? null,
    ...(toolErrors.length > 0 ? { toolErrors } : {}),
  });
  session.recentFailures.splice(0, session.recentFailures.length - CLAW_RECENT_FAILURES_MAX);
}
