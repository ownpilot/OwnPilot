/** One line per claw: less about each than ClawCard, but more of them on the screen. */

import { Link } from 'react-router';
import { Target } from '../../components/icons';
import { ClawFocusLine } from '../../components/ClawFocusLine';
import { clawPlan, clawStatus, needsReflection, STATUS_COLOR } from '../../utils/claw-status';
import {
  borderClass,
  ClawControls,
  openOnClick,
  SelectBox,
  type ClawItemProps,
} from './ClawItemParts';
import { formatCost, getStateBadge, timeAgo } from './utils';

const PILL_CLS = 'px-1.5 py-0.5 rounded font-mono font-semibold';
const OPERATOR_PREFIX = '[OPERATOR] ';

export function ClawListRow(props: ClawItemProps) {
  const { claw, actions } = props;
  const { session } = claw;
  const { total, completed, blocked, percent, focus } = clawPlan(session?.tasks);
  const reflects = needsReflection(claw);
  const label = reflects ? 'Reflection required' : getStateBadge(session?.state ?? null).text;
  const byOperator = session?.nextIntent?.startsWith(OPERATOR_PREFIX);

  return (
    <div
      {...openOnClick(() => actions.open(claw))}
      className={`group flex items-center gap-3 px-3 py-2 rounded-lg border bg-bg-primary dark:bg-dark-bg-primary transition-all cursor-pointer hover:bg-bg-secondary dark:hover:bg-dark-bg-secondary ${borderClass(props)}`}
    >
      <SelectBox {...props} />
      <span
        className={`w-2.5 h-2.5 rounded-full shrink-0 ${STATUS_COLOR[clawStatus(claw)]}`}
        title={label}
        role="img"
        aria-label={label}
      />

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-medium text-text-primary dark:text-dark-text-primary truncate">
            {claw.name}
          </span>
          <span className="text-[10px] uppercase tracking-wider text-text-muted dark:text-dark-text-muted shrink-0">
            {claw.mode}
            {claw.depth > 0 && ` · d${claw.depth}`}
          </span>
          {session?.nextIntent && (
            <span
              className={`text-[10px] px-1.5 rounded shrink-0 ${
                byOperator ? 'bg-purple-500/15 text-purple-500' : 'bg-blue-500/15 text-blue-500'
              }`}
              title={session.nextIntent}
            >
              {byOperator ? '↳ op-queued' : '↻ next'}
            </span>
          )}
        </div>
        {focus ? (
          <ClawFocusLine task={focus} />
        ) : (
          session?.lastCycleAt && (
            <span className="text-[11px] text-text-muted dark:text-dark-text-muted">
              last cycle {timeAgo(session.lastCycleAt)}
            </span>
          )
        )}
      </div>

      {session && (
        <div className="hidden sm:flex items-center gap-2 shrink-0 text-[11px]">
          {total > 0 && (
            <span
              className="flex items-center gap-1.5"
              title={`${completed} of ${total} tasks completed${blocked > 0 ? `, ${blocked} blocked` : ''}`}
            >
              <span className="w-14 h-1.5 rounded-full bg-bg-tertiary dark:bg-dark-bg-tertiary overflow-hidden">
                <span
                  className={`block h-full rounded-full transition-all ${blocked > 0 ? 'bg-amber-500' : 'bg-green-500'}`}
                  style={{ width: `${percent}%` }}
                />
              </span>
              <span className="font-mono text-text-muted dark:text-dark-text-muted tabular-nums">
                {completed}/{total}
              </span>
            </span>
          )}
          <span
            className={`${PILL_CLS} bg-blue-500/10 text-blue-500`}
            title={`${session.cyclesCompleted} cycles`}
          >
            {session.cyclesCompleted}c
          </span>
          {reflects ? (
            <span
              className={`${PILL_CLS} bg-red-500/15 text-red-500`}
              title={`${session.consecutiveErrors} consecutive errors`}
            >
              ⚠ {session.consecutiveErrors}
            </span>
          ) : (
            <span
              className={`${PILL_CLS} bg-emerald-500/10 text-emerald-500`}
              title={`Total spend: ${formatCost(session.totalCostUsd)}`}
            >
              {formatCost(session.totalCostUsd)}
            </span>
          )}
        </div>
      )}

      {/* Hidden until needed, except for a decision and where there is no pointer to hover with. */}
      <div
        className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
          clawStatus(claw) === 'escalation'
            ? ''
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100'
        }`}
      >
        <ClawControls claw={claw} actions={actions} />
        <Link
          to={`/claws?claw=${encodeURIComponent(claw.id)}&tab=plan`}
          onClick={(e) => e.stopPropagation()}
          className="p-1.5 rounded hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary transition-colors"
          title="Open Plan tab"
        >
          <Target className="w-3.5 h-3.5 text-primary" />
        </Link>
      </div>
    </div>
  );
}
