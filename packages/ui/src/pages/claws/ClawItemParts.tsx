/** What the card and the row of a claw have in common. */

import type { ComponentType, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import type { ClawConfig } from '../../api/endpoints/claws';
import { Copy, Pause, Play, Square, Trash2, Wrench } from '../../components/icons';
import { clawStatus, isActive } from '../../utils/claw-status';

export interface ClawActions {
  start: (claw: ClawConfig) => void;
  pause: (claw: ClawConfig) => void;
  resume: (claw: ClawConfig) => void;
  stop: (claw: ClawConfig) => void;
  remove: (claw: ClawConfig) => void;
  clone: (claw: ClawConfig) => void;
  approve: (claw: ClawConfig) => void;
  deny: (claw: ClawConfig) => void;
  openDoctor: (claw: ClawConfig) => void;
  open: (claw: ClawConfig) => void;
  toggleCheck: (claw: ClawConfig) => void;
}

export interface ClawItemProps {
  claw: ClawConfig;
  actions: ClawActions;
  isSelected: boolean;
  isChecked: boolean;
}

/** Makes an element open the claw on a click or a key, but not when a button inside it is used. */
export function openOnClick(open: () => void) {
  return {
    role: 'button',
    tabIndex: 0,
    onClick: open,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      open();
    },
  };
}

export function borderClass({ claw, isSelected }: ClawItemProps): string {
  if (isSelected) return 'border-primary ring-1 ring-primary/30';
  const status = clawStatus(claw);
  if (status === 'escalation' || status === 'reflection') return 'border-purple-500/40';
  return status === 'failed' ? 'border-amber-500/30' : 'border-border dark:border-dark-border';
}

export function SelectBox({ claw, actions, isChecked }: ClawItemProps) {
  return (
    <input
      type="checkbox"
      aria-label={`Select ${claw.name}`}
      checked={isChecked}
      onChange={() => actions.toggleCheck(claw)}
      onClick={(e) => e.stopPropagation()}
      className="w-3.5 h-3.5 rounded accent-primary shrink-0"
    />
  );
}

const TONES = {
  green: 'hover:bg-green-500/10 text-green-600 dark:text-green-400',
  amber: 'hover:bg-amber-500/10 text-amber-600 dark:text-amber-400',
  red: 'hover:bg-red-500/10 text-red-600 dark:text-red-400',
  muted:
    'hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary text-text-muted dark:text-dark-text-muted',
};

function ActionButton({
  title,
  icon: Icon,
  tone,
  onClick,
}: {
  title: string;
  icon: ComponentType<{ className?: string }>;
  tone: keyof typeof TONES;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        onClick();
      }}
      className={`p-1.5 rounded transition-colors ${TONES[tone]}`}
    >
      <Icon className="w-3.5 h-3.5" />
    </button>
  );
}

function DecisionButton({
  label,
  className,
  onClick,
}: {
  label: string;
  className: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={`px-2 py-1 text-xs rounded transition-colors ${className}`}
    >
      {label}
    </button>
  );
}

/** The buttons that fit the state of the claw; `children` stand before the ones it always has. */
export function ClawControls({
  claw,
  actions,
  children,
}: Pick<ClawItemProps, 'claw' | 'actions'> & { children?: ReactNode }) {
  const state = claw.session?.state;
  const button = (
    title: string,
    icon: ComponentType<{ className?: string }>,
    tone: keyof typeof TONES,
    action: keyof ClawActions
  ) => <ActionButton title={title} icon={icon} tone={tone} onClick={() => actions[action](claw)} />;

  return (
    <>
      {state === 'escalation_pending' ? (
        <>
          <DecisionButton
            label="Approve"
            className="bg-purple-500 text-white hover:bg-purple-600"
            onClick={() => actions.approve(claw)}
          />
          <DecisionButton
            label="Deny"
            className="bg-bg-tertiary dark:bg-dark-bg-tertiary text-text-secondary dark:text-dark-text-secondary hover:bg-border dark:hover:bg-dark-border"
            onClick={() => actions.deny(claw)}
          />
        </>
      ) : state === 'paused' ? (
        <>
          {button('Resume', Play, 'green', 'resume')}
          {button('Stop', Square, 'red', 'stop')}
        </>
      ) : isActive(claw) ? (
        <>
          {button('Pause', Pause, 'amber', 'pause')}
          {button('Stop', Square, 'red', 'stop')}
        </>
      ) : (
        button('Start', Play, 'green', 'start')
      )}
      {children}
      {button('Doctor', Wrench, 'muted', 'openDoctor')}
      {button('Clone', Copy, 'muted', 'clone')}
      {button('Delete', Trash2, 'red', 'remove')}
    </>
  );
}
