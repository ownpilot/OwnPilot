// @vitest-environment happy-dom

/**
 * PlansPage smoke test + regression from round 102 (F1022).
 *
 * POST /plans/:id/execute (and /resume) await the WHOLE plan run before
 * responding. The page only refetched after that, and its live refresh is
 * gated on a plan already being `running` locally — so during the run the plan
 * stayed `pending`: Start remained clickable (→ "Plan is already running"
 * error) and Pause / Abort, rendered only for `running`, were unreachable.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { PlansPage } from './PlansPage';
import { PlansTab } from './autonomous/components/PlansTab';
import type { Plan, PlanStep } from '../api';

// ─── Mocks ────────────────────────────────────────────────────────────────

const mockList = vi.fn();
const mockAction = vi.fn();
const mockSteps = vi.fn();
const mockHistory = vi.fn();
const mockRollback = vi.fn();
const mockDelete = vi.fn();
const mockCreate = vi.fn();
const mockUpdate = vi.fn();
const mockAddStep = vi.fn();
const mockConfirm = vi.fn();

vi.mock('../api/endpoints/personal-data', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  plansApi: {
    list: (...a: unknown[]) => mockList(...a),
    action: (...a: unknown[]) => mockAction(...a),
    steps: (...args: unknown[]) => mockSteps(...args),
    history: (...args: unknown[]) => mockHistory(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
    rollback: (...args: unknown[]) => mockRollback(...args),
    addStep: (...args: unknown[]) => mockAddStep(...args),
    create: (...args: unknown[]) => mockCreate(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
  },
}));

const unsubscribe = vi.hoisted(() => vi.fn());
const mockSubscribe = vi.hoisted(() => vi.fn(() => unsubscribe));
vi.mock('../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe: mockSubscribe }),
}));
const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));
vi.mock('../components/ConfirmDialog', () => ({
  useDialog: () => ({
    confirm: (...args: unknown[]) => mockConfirm(...args),
    alert: vi.fn(),
    prompt: vi.fn(),
  }),
}));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures (api/types/personal-data.ts Plan) ───────────────────────────

const basePlan: Plan = {
  id: 'plan-1',
  name: 'Quarterly review',
  goal: 'Review Q3 numbers',
  status: 'pending',
  progress: 0,
  totalSteps: 3,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
};
let serverPlan: Plan = { ...basePlan };

// ─── Helpers ──────────────────────────────────────────────────────────────

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('element not found');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await flushAsyncUpdates();
}
const byLabel = (scope: HTMLElement, label: string) =>
  scope.querySelector(`button[aria-label="${label}"]`);

function typeInput(container: HTMLElement, placeholder: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submitForm(container: HTMLElement) {
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await flushAsyncUpdates();
}

beforeEach(() => {
  vi.clearAllMocks();
  serverPlan = { ...basePlan };
  mockList.mockImplementation(async () => ({ plans: [{ ...serverPlan }] }));
  mockAction.mockResolvedValue({});
  mockSteps.mockResolvedValue({ steps: [] });
  mockHistory.mockResolvedValue({ history: [] });
  mockRollback.mockResolvedValue({});
  mockDelete.mockResolvedValue(undefined);
  mockCreate.mockResolvedValue({});
  mockUpdate.mockResolvedValue({});
  mockAddStep.mockResolvedValue({});
  mockConfirm.mockResolvedValue(true);
});
afterEach(cleanup);

describe.each([
  ['Plans page', PlansPage],
  ['Autonomous Hub plans', PlansTab],
] as const)('%s', (_name, PlanView) => {
  async function mountOnPlansTab() {
    const container = render(<PlanView />);
    await flushAsyncUpdates();
    return container;
  }

  const buttonText = (container: HTMLElement, text: string) =>
    Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === text
    );

  describe('shared plan controls', () => {
    it('filters by status and keeps that filter when manually refreshing', async () => {
      const container = await mountOnPlansTab();
      await click(buttonText(container, 'Running'));
      expect(mockList).toHaveBeenLastCalledWith({ status: 'running' });
      await click(byLabel(container, 'Refresh plans'));
      expect(mockList).toHaveBeenCalledTimes(3);
      expect(mockList).toHaveBeenLastCalledWith({ status: 'running' });
    });

    it('shows the selected plan history', async () => {
      mockHistory.mockResolvedValue({
        history: [
          {
            id: 'history-1',
            planId: basePlan.id,
            stepId: null,
            eventType: 'checkpoint',
            details: { note: 'Saved review checkpoint' },
            createdAt: basePlan.createdAt,
          },
        ],
      });
      const container = await mountOnPlansTab();
      await click(byLabel(container, 'View plan history'));
      expect(mockHistory).toHaveBeenCalledWith(basePlan.id);
      expect(document.body.textContent).toContain('Saved review checkpoint');
      expect(document.body.textContent).toContain('Plan History');
    });

    it('rolls back a checkpoint after confirmation and reloads plans', async () => {
      serverPlan = { ...basePlan, status: 'paused', checkpoint: 'checkpoint-1' };
      const container = await mountOnPlansTab();
      await click(byLabel(container, 'Rollback to checkpoint'));
      expect(mockConfirm).toHaveBeenCalled();
      expect(mockRollback).toHaveBeenCalledWith(basePlan.id);
      expect(mockList).toHaveBeenCalledTimes(2);
    });

    it('does not roll back or delete when confirmation is declined', async () => {
      mockConfirm.mockResolvedValue(false);
      serverPlan = { ...basePlan, checkpoint: 'checkpoint-1' };
      const container = await mountOnPlansTab();
      await click(byLabel(container, 'Rollback to checkpoint'));
      await click(byLabel(container, 'Delete plan'));
      expect(mockConfirm).toHaveBeenCalledTimes(2);
      expect(mockRollback).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();
    });

    it('creates a plan with the common form and refreshes the list', async () => {
      mockCreate.mockImplementation(async (body: { name: string; goal: string }) => {
        serverPlan = { ...basePlan, ...body };
        return serverPlan;
      });
      const container = await mountOnPlansTab();
      await click(buttonText(container, 'New Plan'));
      typeInput(container, 'Plan name', '  Weekly report  ');
      typeInput(container, 'What should this plan achieve?', '  Summarize the week  ');
      await submitForm(container);
      expect(mockCreate).toHaveBeenCalledWith({
        name: 'Weekly report',
        goal: 'Summarize the week',
        description: undefined,
      });
      expect(hasText(container, 'Weekly report')).toBe(true);
      expect(container.querySelector('form')).toBeNull();
    });

    it('edits the selected plan using the common form', async () => {
      mockUpdate.mockImplementation(async (_id: string, body: { name: string; goal: string }) => {
        serverPlan = { ...serverPlan, ...body };
        return serverPlan;
      });
      const container = await mountOnPlansTab();
      await click(
        Array.from(container.querySelectorAll('span')).find(
          (span) => span.textContent === basePlan.name
        )
      );
      expect(
        container.querySelector<HTMLInputElement>('input[placeholder="Plan name"]')?.value
      ).toBe(basePlan.name);
      typeInput(container, 'Plan name', 'Updated review');
      await submitForm(container);
      expect(mockUpdate).toHaveBeenCalledWith(basePlan.id, {
        name: 'Updated review',
        goal: basePlan.goal,
        description: undefined,
      });
      expect(hasText(container, 'Updated review')).toBe(true);
    });

    it('adds a step and displays the refreshed step list', async () => {
      const step: PlanStep = {
        id: 'step-1',
        planId: basePlan.id,
        name: 'Verify output',
        type: 'tool_call',
        config: { toolName: 'check_output' },
        status: 'pending',
        orderNum: 0,
        dependencies: [],
        retryCount: 0,
        maxRetries: 3,
      };
      mockAddStep.mockImplementation(async () => {
        mockSteps.mockResolvedValue({ steps: [step] });
        return step;
      });
      const container = await mountOnPlansTab();
      await click(byLabel(container, 'Expand plan steps'));
      await click(buttonText(container, 'Add Step'));
      typeInput(container, 'Step name', 'Verify output');
      typeInput(container, 'Tool name (e.g., search_memories)', 'check_output');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await act(async () => {
          buttonText(container, 'Add Step')!.dispatchEvent(
            new MouseEvent('click', { bubbles: true })
          );
        });
        expect(mockAddStep).toHaveBeenCalledWith(basePlan.id, {
          type: 'tool_call',
          name: 'Verify output',
          description: undefined,
          orderNum: 0,
          config: { toolName: 'check_output' },
        });
        expect(hasText(container, 'Verify output')).toBe(true);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    });

    it('deletes a confirmed plan and refreshes the list', async () => {
      mockDelete.mockImplementation(async () => {
        mockList.mockResolvedValue({ plans: [] });
      });
      const container = await mountOnPlansTab();
      await click(byLabel(container, 'Delete plan'));
      expect(mockDelete).toHaveBeenCalledWith(basePlan.id);
      expect(hasText(container, 'No plans yet')).toBe(true);
    });
  });

  // ─── Smoke ────────────────────────────────────────────────────────────────

  describe('PlansPage', () => {
    it('mounts and fires its list call', async () => {
      render(<PlanView />);
      await flushAsyncUpdates();
      expect(mockList).toHaveBeenCalledTimes(1);
    });

    it('renders populated plans', async () => {
      const container = await mountOnPlansTab();
      expect(hasText(container, 'Quarterly review')).toBe(true);
      expect(hasText(container, 'pending')).toBe(true);
    });

    it('renders the empty state', async () => {
      mockList.mockResolvedValue({ plans: [] });
      const container = await mountOnPlansTab();
      expect(hasText(container, 'No plans yet')).toBe(true);
    });

    it('survives a failing list request', async () => {
      mockList.mockRejectedValue(new Error('gateway down'));
      const container = await mountOnPlansTab();
      expect(hasText(container, 'Failed to load plans')).toBe(true);
    });

    it('subscribes to tool:executed only while a plan runs and unsubscribes on unmount', async () => {
      serverPlan = { ...basePlan, status: 'running' };
      await mountOnPlansTab();
      expect(mockSubscribe).toHaveBeenCalledWith('tool:executed', expect.any(Function));
      cleanup();
      expect(unsubscribe).toHaveBeenCalled();
    });
  });

  // ─── F1022 ────────────────────────────────────────────────────────────────

  describe('PlansPage — Start/Resume while the run is in flight (F1022)', () => {
    it('Start renders the plan as running with Pause/Abort and blocks a second execute', async () => {
      let finish!: (v: unknown) => void;
      mockAction.mockImplementation((_id: string, endpoint: string) =>
        endpoint === 'execute' ? new Promise((r) => (finish = r)) : Promise.resolve({})
      );
      const container = await mountOnPlansTab();

      await click(byLabel(container, 'Start plan'));
      expect(byLabel(container, 'Pause plan')).not.toBeNull();
      expect(byLabel(container, 'Abort plan')).not.toBeNull();
      expect(byLabel(container, 'Start plan')).toBeNull();
      expect(mockAction.mock.calls.filter((c) => c[1] === 'execute')).toHaveLength(1);
      // A running plan arms the live refresh.
      expect(mockSubscribe).toHaveBeenCalledWith('tool:executed', expect.any(Function));

      serverPlan = { ...serverPlan, status: 'completed', progress: 100 };
      await act(async () => finish(serverPlan));
      await flushAsyncUpdates();
      expect(hasText(container, 'completed')).toBe(true);
      expect(byLabel(container, 'Pause plan')).toBeNull();
    });

    it('a rejected execute resyncs from the server instead of staying "running"', async () => {
      mockAction.mockRejectedValueOnce(new Error('Plan execution failed'));
      const container = await mountOnPlansTab();
      const listCalls = mockList.mock.calls.length;

      await click(byLabel(container, 'Start plan'));
      expect(mockList.mock.calls.length).toBeGreaterThan(listCalls);
      expect(byLabel(container, 'Start plan')).not.toBeNull();
      expect(byLabel(container, 'Pause plan')).toBeNull();
      expect(mockToast.success).not.toHaveBeenCalled();
    });

    it('Resume on a paused plan renders it as running while resume is in flight', async () => {
      serverPlan = { ...basePlan, status: 'paused' };
      mockAction.mockImplementation(() => new Promise(() => {}));
      const container = await mountOnPlansTab();

      await click(byLabel(container, 'Resume plan'));
      expect(byLabel(container, 'Resume plan')).toBeNull();
      expect(byLabel(container, 'Pause plan')).not.toBeNull();
    });
  });

  // ─── F1171 / F1172 ────────────────────────────────────────────────────────

  describe('PlansPage — action toasts follow the server outcome (F1171, F1172)', () => {
    async function act_(status: Plan['status'], label: string, response: unknown) {
      serverPlan = { ...basePlan, status };
      mockAction.mockResolvedValue(response);
      const container = await mountOnPlansTab();
      await click(byLabel(container, label));
    }

    it('Start whose run ends paused or cancelled does not toast "Plan started"', async () => {
      await act_('pending', 'Start plan', {
        result: { status: 'paused' },
        message: 'Plan paused.',
      });
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(mockToast.info).toHaveBeenCalledWith('Plan paused.');
      cleanup();
      vi.clearAllMocks();

      await act_('paused', 'Resume plan', {
        result: { status: 'cancelled' },
        message: 'Plan execution cancelled.',
      });
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(mockToast.info).toHaveBeenCalledWith('Plan execution cancelled.');
    });

    it('Pause/Abort answered paused=false / aborted=false warn instead of claiming success', async () => {
      await act_('running', 'Pause plan', { paused: false, message: 'Plan was not running.' });
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(mockToast.warning).toHaveBeenCalledWith('Plan was not running.');
      cleanup();
      vi.clearAllMocks();

      await act_('running', 'Abort plan', { aborted: false, message: 'Plan was not running.' });
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(mockToast.warning).toHaveBeenCalledWith('Plan was not running.');
    });

    it('completed runs and real pause/abort keep their success toasts', async () => {
      await act_('pending', 'Start plan', { result: { status: 'completed' }, message: 'done' });
      expect(mockToast.success).toHaveBeenCalledWith('Plan started');
      cleanup();
      vi.clearAllMocks();
      await act_('running', 'Abort plan', { aborted: true, message: 'Plan aborted.' });
      expect(mockToast.success).toHaveBeenCalledWith('Plan aborted');
    });
  });
});
