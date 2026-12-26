// @vitest-environment happy-dom

/** The card and the row of a claw show the same state and offer the same actions. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import type { ClawConfig, ClawSession, ClawTask } from '../../api/endpoints/claws';
import { cleanup, hasText, render } from '../../test-harness';
import { STALL_THRESHOLD } from '../../utils/claw-status';
import { ClawCard } from './ClawCard';
import type { ClawActions } from './ClawItemParts';
import { ClawListRow } from './ClawListRow';

const NAMES = [
  'start',
  'pause',
  'resume',
  'stop',
  'remove',
  'clone',
  'approve',
  'deny',
  'openDoctor',
  'open',
  'toggleCheck',
] as const;

function claw(session: Partial<ClawSession> | null): ClawConfig {
  return {
    id: 'c1',
    name: 'Researcher',
    mission: 'Read the feed',
    mode: 'interval',
    depth: 0,
    allowedTools: [],
    session: session && {
      state: 'running',
      cyclesCompleted: 3,
      totalToolCalls: 9,
      totalCostUsd: 0.5,
      consecutiveErrors: 0,
      tasks: [],
      planHistory: [],
      ...session,
    },
  } as unknown as ClawConfig;
}

describe.each([
  ['card', ClawCard],
  ['row', ClawListRow],
])('claw %s', (_name, Item) => {
  afterEach(cleanup);

  function open(session: Partial<ClawSession> | null) {
    const actions = Object.fromEntries(NAMES.map((n) => [n, vi.fn()])) as unknown as ClawActions;
    const c = render(
      <MemoryRouter>
        <Item claw={claw(session)} actions={actions} isSelected={false} isChecked={false} />
      </MemoryRouter>
    );
    const button = (label: string) =>
      [...c.querySelectorAll('button')].find((b) => b.title === label || b.textContent === label);
    return { c, actions, button };
  }

  it.each([
    [null, ['Start']],
    ['stopped', ['Start']],
    ['running', ['Pause', 'Stop']],
    ['waiting', ['Pause', 'Stop']],
    ['paused', ['Resume', 'Stop']],
    ['escalation_pending', ['Approve', 'Deny']],
  ] as const)('in state %s offers %j', (state, expected) => {
    const { c } = open(state && { state });
    const labels = [...c.querySelectorAll('button')].map((b) => b.title || b.textContent);
    expect(labels).toEqual([...expected, 'Doctor', 'Clone', 'Delete']);
  });

  it('a button or the checkbox does its own work and does not open the claw', () => {
    const { c, actions, button } = open({ state: 'running' });
    act(() => button('Stop')!.click());
    act(() => c.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    act(() => {
      button('Delete')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
    });
    expect(actions.stop).toHaveBeenCalledTimes(1);
    expect(actions.toggleCheck).toHaveBeenCalledTimes(1);
    expect(actions.open).not.toHaveBeenCalled();
  });

  it('opens with a click and with the keyboard', () => {
    const { c, actions } = open(null);
    const item = c.querySelector<HTMLElement>('[role=button]')!;
    act(() => item.click());
    act(() => {
      item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(actions.open).toHaveBeenCalledTimes(2);
  });

  it('shows the plan and a task that is stuck', () => {
    const tasks = [
      { id: '1', title: 'Collect', status: 'completed' },
      { id: '2', title: 'Write', status: 'in_progress', cyclesInProgress: STALL_THRESHOLD },
    ] as ClawTask[];
    const { c } = open({ tasks });
    expect(hasText(c, 'Write')).toBe(true);
    expect(c.textContent).toContain('1/2');
    expect(c.textContent).toContain(`⚠ ${STALL_THRESHOLD}c`);
  });
});
