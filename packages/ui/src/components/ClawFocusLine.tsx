import type { ClawTask } from '../api/endpoints/claws';
import { isStalled } from '../utils/claw-status';
import { Target } from './icons';

/** The task the claw works on now. */
export function ClawFocusLine({ task }: { task: ClawTask }) {
  const stalled = isStalled(task);
  return (
    <div className="flex items-center gap-1 text-[11px] min-w-0">
      <Target className={`w-3 h-3 shrink-0 ${stalled ? 'text-red-500' : 'text-blue-500'}`} />
      <span
        className={`truncate ${stalled ? 'text-red-500' : 'text-text-secondary dark:text-dark-text-secondary'}`}
        title={task.title}
      >
        {task.title}
      </span>
      {stalled && (
        <span className="text-[10px] text-red-500 shrink-0">⚠ {task.cyclesInProgress}c</span>
      )}
    </div>
  );
}
