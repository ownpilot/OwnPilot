/** Tools with which the assistant writes, runs and looks at workflows. */

import type { ToolDefinition } from '@ownpilot/core/tools';
import { getErrorMessage, getToolService } from '@ownpilot/core/services';
import {
  createWorkflowsRepository,
  type NodeResult,
  type Workflow,
  type WorkflowLog,
} from '../db/repositories/workflows/index.js';
import { createWorkflowSchema, validateBody } from '../middleware/validation.js';
import { getLog } from '../services/log.js';
import { getWorkflowService } from '../services/workflow/index.js';
import { stepsToGraph, type WorkflowStep } from '../services/workflow/steps.js';
import { validateWorkflow } from '../services/workflow/validate.js';
import { wsGateway } from '../ws/server.js';

const log = getLog('WorkflowTools');

/** A longer run goes on without the caller. */
const WAIT_FOR_RUN_MS = 30_000;
const MAX_OUTPUT_CHARS = 2_000;

const workflowId = {
  workflow_id: { type: 'string', description: 'ID of the workflow, from list_workflows' },
} as const;

const createWorkflowDef: ToolDefinition = {
  name: 'create_workflow',
  workflowUsable: false,
  description:
    'Save an automation of several steps as a workflow, which the user can see and change in the editor. ' +
    'Steps run one after another; "after" makes them wait for other steps instead, so that some run side by side. ' +
    'A step uses the result of an earlier one with {{step_id.output}}. ' +
    'Run it with run_workflow, or on a schedule with create_trigger and action_type "workflow".',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Name of the workflow' },
      description: { type: 'string', description: 'What it is for' },
      steps: {
        type: 'array',
        description: 'The steps, in order',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Short id for references, e.g. "fetch"' },
            name: { type: 'string', description: 'What the step does' },
            type: {
              type: 'string',
              enum: ['tool', 'ai', 'approval'],
              description:
                'tool: runs a tool. ai: a model answers the prompt, without tools. approval: waits until the user approves.',
            },
            tool: { type: 'string', description: 'For tool: the exact name of the tool' },
            arguments: { type: 'object', description: 'For tool: its arguments' },
            prompt: {
              type: 'string',
              description: 'For ai: the instruction. For approval: the question to the user.',
            },
            after: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Ids of the steps to wait for. Leave it out for the step before; [] starts at once.',
            },
          },
          required: ['name', 'type'],
        },
      },
    },
    required: ['name', 'steps'],
  },
  category: 'Automation',
};

const listWorkflowsDef: ToolDefinition = {
  name: 'list_workflows',
  workflowUsable: false,
  description: 'List the workflows with their id, description and last run.',
  parameters: { type: 'object', properties: {} },
  category: 'Automation',
};

const getWorkflowDef: ToolDefinition = {
  name: 'get_workflow',
  workflowUsable: false,
  description:
    'Show the steps and inputs of a workflow and its last runs, with the result of each step of the newest one.',
  parameters: { type: 'object', properties: workflowId, required: ['workflow_id'] },
  category: 'Automation',
};

const runWorkflowDef: ToolDefinition = {
  name: 'run_workflow',
  workflowUsable: false,
  description:
    'Run a workflow and return the results of its steps. When it takes long it goes on; look at it with get_workflow.',
  parameters: {
    type: 'object',
    properties: {
      ...workflowId,
      inputs: { type: 'object', description: 'Values for the inputs that the workflow asks for' },
    },
    required: ['workflow_id'],
  },
  category: 'Automation',
};

const stopWorkflowDef: ToolDefinition = {
  name: 'stop_workflow',
  workflowUsable: false,
  description: 'Stop the running run of a workflow.',
  parameters: { type: 'object', properties: workflowId, required: ['workflow_id'] },
  category: 'Automation',
};

const deleteWorkflowDef: ToolDefinition = {
  name: 'delete_workflow',
  workflowUsable: false,
  description: 'Delete a workflow for good. Only when the user asks for it.',
  parameters: { type: 'object', properties: workflowId, required: ['workflow_id'] },
  category: 'Automation',
};

export const WORKFLOW_TOOLS: ToolDefinition[] = [
  createWorkflowDef,
  listWorkflowsDef,
  getWorkflowDef,
  runWorkflowDef,
  stopWorkflowDef,
  deleteWorkflowDef,
];

type Outcome = { success: boolean; result?: unknown; error?: string };

function announce(action: 'created' | 'deleted', id: string): void {
  wsGateway.broadcast('data:changed', { entity: 'workflow', action, id });
}

function shorten(output: unknown): unknown {
  const text = typeof output === 'string' ? output : JSON.stringify(output);
  return text && text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}…` : output;
}

function describeRun(run: WorkflowLog, { nodes }: Workflow) {
  return {
    status: run.status,
    startedAt: run.startedAt,
    durationMs: run.durationMs,
    ...(run.error && { error: run.error }),
    ...(run.status === 'awaiting_approval' && {
      message: 'It waits until the user approves it on the Workflows page.',
    }),
    steps: nodes.flatMap((node) => {
      const result = (run.nodeResults as Record<string, NodeResult | undefined>)[node.id];
      if (!result) return [];
      const { status, output, error } = result;
      return [{ id: node.id, status, output: shorten(output), ...(error && { error }) }];
    }),
  };
}

function whyFailed({ status, error }: WorkflowLog, steps: { id: string; error?: string }[]) {
  const failed = steps.filter((step) => step.error).map((step) => `${step.id}: ${step.error}`);
  return [error ?? `The run ${status}`, ...failed].join('; ');
}

async function create(args: Record<string, unknown>, userId: string): Promise<Outcome> {
  const { name, description } = args;
  const steps = (Array.isArray(args.steps) ? args.steps : []) as WorkflowStep[];
  const tools = getToolService();
  const unknown = steps.filter((s) => s.type === 'tool' && s.tool && !tools.has(s.tool));
  if (unknown.length > 0) {
    const names = unknown.map((s) => s.tool).join(', ');
    return { success: false, error: `Not found: ${names}. Look for tools with search_tools.` };
  }
  const notHere = steps.filter(
    (s) => s.tool && tools.getDefinition(s.tool)?.workflowUsable === false
  );
  if (notHere.length > 0) {
    const names = notHere.map((s) => s.tool).join(', ');
    return { success: false, error: `Cannot be a step of a workflow: ${names}` };
  }
  const input = validateBody(createWorkflowSchema, { name, description, ...stepsToGraph(steps) });
  const errors = validateWorkflow(input.nodes, input.edges);
  if (errors.length > 0) return { success: false, error: errors.join('; ') };

  const workflow = await createWorkflowsRepository(userId).create(input);
  announce('created', workflow.id);
  return { success: true, result: { id: workflow.id, name: workflow.name, steps: steps.length } };
}

async function run(workflow: Workflow, inputs: unknown, userId: string): Promise<Outcome> {
  const service = getWorkflowService();
  if (service.isRunning(workflow.id)) return { success: false, error: 'It is running already' };

  const done = service.executeWorkflow(workflow.id, userId, undefined, {
    inputs: (inputs as Record<string, unknown> | undefined) ?? {},
  });
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), WAIT_FOR_RUN_MS);
  });
  try {
    const finished = await Promise.race([done, late]);
    if (!finished) {
      done.catch((error: unknown) => log.warn('A workflow failed', { error }));
      return {
        success: true,
        result: { status: 'running', message: 'It goes on. Look at it with get_workflow.' },
      };
    }
    const ok = finished.status !== 'failed' && finished.status !== 'cancelled';
    const result = describeRun(finished, workflow);
    return ok
      ? { success: true, result }
      : { success: false, result, error: whyFailed(finished, result.steps) };
  } finally {
    clearTimeout(timer);
  }
}

export async function executeWorkflowTool(
  toolName: string,
  args: Record<string, unknown>,
  userId = 'default'
): Promise<Outcome> {
  const repo = createWorkflowsRepository(userId);
  try {
    if (toolName === 'create_workflow') return await create(args, userId);
    if (toolName === 'list_workflows') {
      const [total, workflows] = await Promise.all([repo.count(), repo.getPage(50, 0)]);
      return {
        success: true,
        result: {
          total,
          workflows: workflows.map(({ id, name, description, status, lastRun, runCount }) => ({
            id,
            name,
            description,
            status,
            lastRun,
            runCount,
          })),
        },
      };
    }

    const id = args.workflow_id;
    if (typeof id !== 'string') return { success: false, error: 'workflow_id must be a text' };
    const workflow = await repo.get(id);
    if (!workflow) return { success: false, error: `There is no workflow "${id}"` };
    switch (toolName) {
      case 'get_workflow': {
        const [newest, ...older] = await repo.getLogsForWorkflow(id, 5);
        return {
          success: true,
          result: {
            id,
            name: workflow.name,
            description: workflow.description,
            inputs: workflow.inputSchema,
            steps: workflow.nodes.map((node) => ({
              id: node.id,
              type: node.type,
              label: (node.data as { label?: string }).label,
              after: workflow.edges.filter((e) => e.target === node.id).map((e) => e.source),
            })),
            lastRun: newest ? describeRun(newest, workflow) : null,
            earlierRuns: older.map(({ status, startedAt, error }) => ({
              status,
              startedAt,
              error,
            })),
          },
        };
      }
      case 'run_workflow':
        return await run(workflow, args.inputs, userId);
      case 'stop_workflow':
        return getWorkflowService().cancelExecution(id)
          ? { success: true, result: { message: 'It stops.' } }
          : { success: false, error: 'It is not running' };
      case 'delete_workflow': {
        if (getWorkflowService().isRunning(id)) {
          return { success: false, error: 'It is running. Stop it first with stop_workflow.' };
        }
        await repo.delete(id);
        announce('deleted', id);
        return { success: true, result: { id, message: `"${workflow.name}" is deleted.` } };
      }
      default:
        return { success: false, error: `Unknown workflow tool: ${toolName}` };
    }
  } catch (error) {
    return { success: false, error: getErrorMessage(error) };
  }
}
