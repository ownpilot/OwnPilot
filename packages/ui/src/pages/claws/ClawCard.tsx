import type { ReactNode } from 'react';
import type { ClawTask } from '../../api/endpoints/claws';
import { ClawFocusLine } from '../../components/ClawFocusLine';
import { clawPlan, clawStatus, needsReflection, STATUS_COLOR } from '../../utils/claw-status';
import {
  borderClass,
  ClawControls,
  openOnClick,
  SelectBox,
  type ClawItemProps,
} from './ClawItemParts';
import { formatCost, getStateBadge } from './utils';

const TONES = {
  blue: 'bg-blue-500/10 text-blue-500',
  cyan: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400',
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  gray: 'bg-gray-500/10 text-gray-600 dark:text-gray-400',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  pink: 'bg-pink-500/10 text-pink-600 dark:text-pink-400',
  red: 'bg-red-500/10 text-red-500',
};

function Pill({
  tone,
  title,
  children,
}: {
  tone: keyof typeof TONES;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

function StatTile({
  label,
  value,
  tone,
  title,
}: {
  label: string;
  value: string | number;
  tone: keyof typeof TONES;
  title: string;
}) {
  return (
    <div
      title={title}
      className={`px-2 py-1.5 rounded-md flex flex-col items-center ${TONES[tone]}`}
    >
      <span className="text-sm font-bold tabular-nums leading-tight">{value}</span>
      <span className="text-[9px] uppercase tracking-wider opacity-75 leading-tight">{label}</span>
    </div>
  );
}

function PlanSummary({ tasks }: { tasks: ClawTask[] }) {
  const { total, completed, blocked, percent, focus } = clawPlan(tasks);
  return (
    <div className="mb-3 p-2 rounded-md bg-bg-secondary dark:bg-dark-bg-secondary border border-border dark:border-dark-border">
      <div className="flex items-center justify-between mb-1 text-[11px]">
        <span className="text-text-muted dark:text-dark-text-muted">Plan</span>
        <span className="font-mono text-text-secondary dark:text-dark-text-secondary">
          {completed}/{total}
          {blocked > 0 && <span className="text-amber-500"> · {blocked} blocked</span>}
        </span>
      </div>
      <div className="bg-bg-tertiary dark:bg-dark-bg-tertiary rounded-full h-1.5 overflow-hidden mb-1.5">
        <div
          className="h-full rounded-full bg-green-500 transition-all"
          style={{ width: `${percent}%` }}
        />
      </div>
      {focus && <ClawFocusLine task={focus} />}
    </div>
  );
}

export function ClawCard(props: ClawItemProps) {
  const { claw, actions } = props;
  const { session, health } = claw;
  const badge = getStateBadge(session?.state ?? null);
  const status = clawStatus(claw);

  return (
    <div
      {...openOnClick(() => actions.open(claw))}
      className={`relative bg-bg-primary dark:bg-dark-bg-primary border rounded-xl p-4 pl-5 hover:shadow-md hover:-translate-y-0.5 transition-all cursor-pointer overflow-hidden ${borderClass(props)}`}
    >
      {status !== 'idle' && (
        <span
          className={`absolute left-0 top-0 bottom-0 w-1 ${STATUS_COLOR[status]}`}
          aria-hidden="true"
        />
      )}
      <div className="flex items-start gap-2 mb-3">
        <span className="mt-0.5">
          <SelectBox {...props} />
        </span>
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-text-primary dark:text-dark-text-primary truncate">
            {claw.name}
          </h3>
          <p className="text-xs text-text-muted dark:text-dark-text-muted mt-0.5">
            {claw.mode}
            {claw.intervalMs && ` · every ${Math.round(claw.intervalMs / 1000)}s`}
            {claw.depth > 0 && ` · depth ${claw.depth}`}
            {claw.preset && (
              <span
                className={`ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-medium ${TONES.cyan}`}
              >
                {claw.preset}
              </span>
            )}
          </p>
        </div>
        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${badge.classes}`}>
          {badge.text}
        </span>
      </div>

      <p className="text-xs text-text-secondary dark:text-dark-text-secondary line-clamp-2 mb-3">
        {claw.mission}
      </p>

      <div className="flex flex-wrap items-center gap-1.5 mb-3">
        {health && (
          <Pill
            tone={
              health.status === 'healthy' ? 'emerald' : health.status === 'idle' ? 'gray' : 'amber'
            }
            title={health.recommendations[0] ?? health.signals[0]}
          >
            {health.score} - {health.status}
            {health.contractScore < 60 ? ' · contract' : ''}
          </Pill>
        )}
        {claw.skills && claw.skills.length > 0 && (
          <Pill tone="pink">
            {claw.skills.length} {claw.skills.length === 1 ? 'skill' : 'skills'}
          </Pill>
        )}
        {claw.codingAgentProvider && <Pill tone="emerald">{claw.codingAgentProvider}</Pill>}
      </div>

      {session && (
        <div className="grid grid-cols-3 gap-1.5 mb-3">
          <StatTile
            label="cycles"
            value={session.cyclesCompleted}
            tone="blue"
            title={`${session.cyclesCompleted} cycles completed`}
          />
          <StatTile
            label="calls"
            value={session.totalToolCalls}
            tone="cyan"
            title={`${session.totalToolCalls} tool calls`}
          />
          {/* Errors matter more than the cost. */}
          {needsReflection(claw) ? (
            <StatTile
              label="errors"
              value={`⚠ ${session.consecutiveErrors}`}
              tone="red"
              title={`${session.consecutiveErrors} consecutive failed cycles`}
            />
          ) : (
            <StatTile
              label="cost"
              value={formatCost(session.totalCostUsd)}
              tone="emerald"
              title={`Total spend: ${formatCost(session.totalCostUsd)}`}
            />
          )}
        </div>
      )}

      {session && session.tasks?.length > 0 && <PlanSummary tasks={session.tasks} />}

      {status === 'escalation' && session?.pendingEscalation && (
        <p className="mb-3 p-2 rounded-lg bg-purple-500/10 border border-purple-500/20 text-xs text-purple-600 dark:text-purple-400 font-medium">
          {session.pendingEscalation.type}: {session.pendingEscalation.reason}
        </p>
      )}

      <div className="flex items-center gap-1 pt-2 border-t border-border dark:border-dark-border">
        <ClawControls claw={claw} actions={actions}>
          <div className="flex-1" />
        </ClawControls>
      </div>
    </div>
  );
}
