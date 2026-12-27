/**
 * Up to 0.9 there were plans beside workflows. Each stored plan is copied once into a workflow
 * that is switched off. What a workflow cannot do in the same way is not guessed: such a plan
 * is only named in the log. The tables of the plans stay as they are.
 */

import { getErrorMessage } from '@ownpilot/core/services';
import { getLog } from '../../services/log.js';
import { stepsToGraph, type WorkflowStep } from '../../services/workflow/steps.js';
import { validateWorkflow } from '../../services/workflow/validate.js';
import { getAdapter } from '../adapters/index.js';
import { parseJsonField } from '../repositories/base.js';
import { settingsRepo } from '../repositories/settings/index.js';
import { createWorkflowsRepository } from '../repositories/workflows/index.js';

const log = getLog('CopyPlans');

/** Ids of the plans that need no further look. */
const SETTING = 'plans.copied';
const MAX_RETRIES = 5;
const MAX_TIMEOUT_MS = 300_000;

/** These came with every installation. */
const EXAMPLES = new Set(['Weekly Goal Review', 'Daily Memory Digest', 'Task Cleanup']);

interface PlanRow {
  id: string;
  name: string;
  goal: string;
  description: string | null;
  started_at: unknown;
}

export interface PlanStepRow {
  id: string;
  type: string;
  name: string;
  config: unknown;
  dependencies: unknown;
  max_retries: number;
  timeout_ms: number | null;
  on_failure: string | null;
}

type Call = { toolName?: string; toolArgs?: Record<string, unknown> };
type Config = Call & { prompt?: string; choices?: string[]; steps?: Array<string | Call> };

const REASONS: Record<string, string> = {
  user_input: 'asks for an answer; an approval only takes yes or no',
  condition: 'jumps to another step',
  loop: 'repeats a tool with a counter',
  sub_plan: 'runs another plan',
};

/** The steps of a plan, one after another, for stepsToGraph(). Throws with what does not fit. */
export function planToSteps(rows: PlanStepRow[]): WorkflowStep[] {
  const steps: WorkflowStep[] = [];
  const earlier = new Set<string>();
  let last: string[] = [];
  for (const row of rows) {
    const fail = (reason: string): never => {
      throw new Error(`step "${row.name}" ${reason}`);
    };
    if (row.on_failure && row.on_failure !== 'abort') fail('goes on after an error');
    if (parseJsonField<string[]>(row.dependencies, []).some((id) => !earlier.has(id))) {
      fail('waits for a later step');
    }
    const config = parseJsonField<Config>(row.config, {});
    const common = {
      after: last,
      retries: Math.min(row.max_retries, MAX_RETRIES),
      timeoutMs: row.timeout_ms ? Math.min(row.timeout_ms, MAX_TIMEOUT_MS) : undefined,
    };
    const add = (step: Omit<WorkflowStep, 'id'>) => {
      const id = `step_${steps.length + 1}`;
      steps.push({ ...common, ...step, id });
      return id;
    };
    const before = steps.map((step) => step.id!);

    if (row.type === 'tool_call') {
      last = [
        add({ type: 'tool', name: row.name, tool: config.toolName, arguments: config.toolArgs }),
      ];
    } else if (row.type === 'parallel') {
      const calls = (config.steps ?? []).map((s) => (typeof s === 'string' ? { toolName: s } : s));
      if (calls.length === 0) fail('has no tools');
      last = calls.map((call: Call) =>
        add({
          type: 'tool',
          name: `${row.name}: ${call.toolName}`,
          tool: call.toolName,
          arguments: call.toolArgs,
        })
      );
    } else if (row.type === 'llm_decision') {
      // It saw the results of all steps before it.
      const prompt = [
        config.prompt ?? '',
        ...(config.choices?.length
          ? [`Available choices:\n${config.choices.map((choice) => `- ${choice}`).join('\n')}`]
          : []),
        ...before.map((id) => `Result of ${id}:\n{{${id}.output}}`),
      ].join('\n\n');
      last = [add({ type: 'ai', name: row.name, prompt })];
    } else {
      fail(REASONS[row.type] ?? `has the unknown type "${row.type}"`);
    }
    earlier.add(row.id);
  }
  return steps;
}

export async function copyPlans(userId: string): Promise<{ copied: string[]; left: string[] }> {
  const db = await getAdapter();
  const seen = new Set((await settingsRepo.get<string[]>(SETTING)) ?? []);
  const plans = (
    await db.query<PlanRow>(
      'SELECT id, name, goal, description, started_at FROM plans WHERE user_id = $1 ORDER BY created_at',
      [userId]
    )
  ).filter((plan) => !seen.has(plan.id));

  const copied: string[] = [];
  const left: string[] = [];
  for (const plan of plans) {
    const rows = await db.query<PlanStepRow>(
      `SELECT id, type, name, config, dependencies, max_retries, timeout_ms, on_failure
       FROM plan_steps WHERE plan_id = $1 ORDER BY order_num`,
      [plan.id]
    );
    const untouched = EXAMPLES.has(plan.name) && !plan.started_at;
    if (rows.length > 0 && !untouched) {
      try {
        const graph = stepsToGraph(planToSteps(rows));
        const errors = validateWorkflow(graph.nodes, graph.edges);
        if (errors.length > 0) throw new Error(errors.join('; '));
        await createWorkflowsRepository(userId).create({
          ...graph,
          name: plan.name,
          description: [plan.goal, plan.description, 'Copied from a plan. AI steps have no tools.']
            .filter(Boolean)
            .join('\n'),
          status: 'inactive',
        });
        copied.push(plan.name);
      } catch (error) {
        left.push(`"${plan.name}": ${getErrorMessage(error)}`);
      }
    }
    seen.add(plan.id);
    await settingsRepo.set(SETTING, [...seen]);
  }
  // Their tools are gone, so these fail from now on.
  const triggers = await db.query<{ name: string }>(
    `SELECT name FROM triggers WHERE user_id = $1 AND action->>'type' = 'tool'
       AND action->'payload'->>'tool' ~ '(^|\\.)(create_plan|add_plan_step|execute_plan|pause_plan)$'`,
    [userId]
  );
  if (triggers.length > 0) {
    log.warn(`These triggers call a tool for plans: ${triggers.map((t) => t.name).join(', ')}`);
  }
  if (copied.length > 0) log.info(`Copied plans into workflows: ${copied.join(', ')}`);
  if (left.length > 0) log.warn(`Plans without a workflow of their own: ${left.join('; ')}`);
  return { copied, left };
}
