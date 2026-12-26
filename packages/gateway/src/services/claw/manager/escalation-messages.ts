/** What the claw reads after the user has decided about its request. */

import type { ClawEscalation } from '@ownpilot/core/services/claw';

/** Null when the approval says it all, as for a higher budget. */
export function approvalMessage(escalation: ClawEscalation | null): string | null {
  const { taskId, taskTitle, cyclesInProgress } = escalation?.details ?? {};
  switch (escalation?.type) {
    case 'task_stalled':
      return (
        `[ESCALATION_APPROVED] Operator confirmed your "${taskId ?? 'focus'}" task ("${taskTitle ?? 'current focus'}") ` +
        `has stalled at ${cyclesInProgress ?? 'many'} cycles. On THIS cycle you must take one of: ` +
        `(1) claw_split_task to break it into smaller subtasks, ` +
        `(2) claw_update_task with status="blocked" and a note explaining what is blocking you, ` +
        `(3) claw_request_escalation with a concrete, actionable ask for the operator. ` +
        `Do not run another attempt at the same task with the same approach.`
      );
    // The task stays blocked, so say again what can be done about it: otherwise
    // the claw goes back to what has failed.
    case 'task_force_blocked':
      return (
        `[ESCALATION_APPROVED] Operator approved your task_force_blocked escalation for "${taskId ?? 'focus'}" ("${taskTitle ?? 'force-blocked task'}"). ` +
        `The task remains blocked. Choose ONE of: ` +
        `(A) claw_split_task into one-hypothesis-per-subtask and try the FIRST subtask with a different approach, ` +
        `(B) claw_complete_report status="failed" if no path forward exists (dependent tasks WILL fail too), ` +
        `(C) claw_update_task to unblock the task ONLY if you have a concretely different strategy — explain it in the notes field.`
      );
    default:
      return null;
  }
}

export function denialMessage(escalation: ClawEscalation | null, reason?: string): string {
  const why = reason ? ` Reason: ${reason}` : '';
  // "Continue" would be wrong here: the task is still blocked.
  return escalation?.type === 'task_force_blocked'
    ? `[ESCALATION_DENIED] Operator denied your task_force_blocked escalation.${why} The task remains blocked. Do not unblock it without a fundamentally different strategy. If the rest of the mission depends on this task, call claw_complete_report with status="failed" so the operator sees the outcome instead of grinding through downstream tasks that cannot succeed.`
    : `[ESCALATION_DENIED] Your escalation request "${escalation?.type}" was denied.${why} Continue with your current capabilities.`;
}
