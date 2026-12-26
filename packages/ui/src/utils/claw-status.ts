/**
 * What a claw is doing and whether it needs its operator. The one place for these rules: the
 * sidebar, the dashboard, the claws pages and mission control must agree on them.
 */

import type { ClawConfig, ClawTask } from '../api/endpoints/claws';

// Both mirror the backend.
/** Failed cycles in a row after which the agent is told to change its strategy. */
export const REFLECT_THRESHOLD = 2;
/** Cycles on one task after which it counts as stuck. */
export const STALL_THRESHOLD = 5;

/** From what needs the operator first to what needs nothing. */
const KINDS = [
  'escalation',
  'reflection',
  'failed',
  'stalled',
  'running',
  'pending',
  'idle',
] as const;
export type ClawStatusKind = (typeof KINDS)[number];

export function isStalled(task: ClawTask | undefined): boolean {
  return task?.status === 'in_progress' && (task.cyclesInProgress ?? 0) >= STALL_THRESHOLD;
}

export function needsReflection(claw: Pick<ClawConfig, 'session'>): boolean {
  return (claw.session?.consecutiveErrors ?? 0) >= REFLECT_THRESHOLD;
}

export function clawPlan(tasks: ClawTask[] = []) {
  const count = (status: ClawTask['status']) => tasks.filter((t) => t.status === status).length;
  const focus = tasks.find((t) => t.status === 'in_progress');
  const total = tasks.length;
  const completed = count('completed');
  return {
    total,
    completed,
    blocked: count('blocked'),
    inProgress: count('in_progress'),
    percent: total > 0 ? Math.round((completed / total) * 100) : 0,
    /** The task the claw works on now. */
    focus,
    stalled: isStalled(focus),
  };
}

export function clawStatus(claw: Pick<ClawConfig, 'session'>): ClawStatusKind {
  const state = claw.session?.state;
  if (state === 'escalation_pending') return 'escalation';
  if (needsReflection(claw)) return 'reflection';
  if (state === 'failed') return 'failed';
  if (clawPlan(claw.session?.tasks).stalled) return 'stalled';
  if (state === 'running' || state === 'starting') return 'running';
  if (state === 'waiting' || state === 'paused') return 'pending';
  return 'idle';
}

/** Lower comes first in a list. Up to 3 the operator is expected to act. */
export function attentionScore(claw: Pick<ClawConfig, 'session'>): number {
  return KINDS.indexOf(clawStatus(claw));
}

/** Runs, or will run its next cycle without anybody doing something. */
export function isActive(claw: Pick<ClawConfig, 'session'>): boolean {
  return ['running', 'starting', 'waiting'].includes(claw.session?.state ?? '');
}

/** Purple waits for a decision, red is stuck, amber stopped or waits, green works. */
export const STATUS_COLOR: Record<ClawStatusKind, string> = {
  escalation: 'bg-purple-500 animate-pulse',
  reflection: 'bg-purple-500 animate-pulse',
  stalled: 'bg-red-500 animate-pulse',
  failed: 'bg-amber-500',
  running: 'bg-green-500',
  pending: 'bg-amber-500',
  idle: 'bg-gray-400 dark:bg-gray-600',
};
