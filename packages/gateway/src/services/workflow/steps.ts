/**
 * Builds the graph of a workflow from a list of steps. The assistant writes workflows this way:
 * tools, AI and approvals cannot reach more than the assistant itself. Code, HTTP requests, own
 * keys and the other nodes stay with the editor, where the user sees them.
 */

import type { WorkflowEdge, WorkflowNode } from '../../db/repositories/workflows/index.js';

export interface WorkflowStep {
  id?: string;
  name: string;
  type: 'tool' | 'ai' | 'approval';
  /** tool */
  tool?: string;
  arguments?: Record<string, unknown>;
  /** ai: what to do, or approval: what the user is asked */
  prompt?: string;
  /** Ids of the steps it waits for: the one before when left out, none when empty */
  after?: string[];
  /** tool and ai: how often it is tried again, and how long it may take */
  retries?: number;
  timeoutMs?: number;
}

const START = 'start';
const ROW_HEIGHT = 140;

function nodeData(step: WorkflowStep, after: string[]): Pick<WorkflowNode, 'type' | 'data'> {
  const { name: label, retries: retryCount, timeoutMs } = step;
  const limits = { ...(retryCount && { retryCount }), ...(timeoutMs && { timeoutMs }) };
  switch (step.type) {
    case 'tool':
      return {
        type: 'toolNode',
        data: { label, toolName: step.tool ?? '', toolArgs: step.arguments ?? {}, ...limits },
      };
    case 'ai': {
      // An AI step sees what the steps before it gave, unless it says itself what to use.
      const prompt = step.prompt ?? '';
      const results = prompt.includes('{{')
        ? []
        : after.filter((id) => id !== START).map((id) => `Result of ${id}:\n{{${id}.output}}`);
      return {
        type: 'llmNode',
        data: {
          label,
          provider: 'default',
          model: 'default',
          userMessage: [prompt, ...results].join('\n\n'),
          ...limits,
        },
      };
    }
    case 'approval':
      return { type: 'approvalNode', data: { label, approvalMessage: step.prompt ?? label } };
    default:
      throw new Error(`"${label}": the type of a step is tool, ai or approval`);
  }
}

/** Throws when the ids do not fit together; validateWorkflow() checks the rest. */
export function stepsToGraph(steps: WorkflowStep[]): {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
} {
  if (steps.length === 0) throw new Error('A workflow needs at least one step');
  const ids = steps.map((step, i) => step.id?.trim() || `step_${i + 1}`);
  const known = new Set(ids);
  if (known.size < ids.length) throw new Error('Each step needs an id of its own');
  const bad = ids.find((id) => id === START || !/^[A-Za-z_]\w*$/.test(id));
  if (bad) throw new Error(`"${bad}" cannot be the id of a step: use letters, digits and _`);

  const nodes: WorkflowNode[] = [
    {
      id: START,
      type: 'triggerNode',
      position: { x: 0, y: 0 },
      data: { label: 'Start', triggerType: 'manual' },
    },
  ];
  const edges: WorkflowEdge[] = [];
  steps.forEach((step, i) => {
    const id = ids[i]!;
    const wanted = step.after ?? ids.slice(Math.max(0, i - 1), i);
    const missing = wanted.find((other) => !known.has(other));
    if (missing) throw new Error(`"${step.name}" waits for "${missing}", which is no step`);
    const after = wanted.length > 0 ? [...new Set(wanted)] : [START];
    nodes.push({ id, position: { x: 0, y: (i + 1) * ROW_HEIGHT }, ...nodeData(step, after) });
    for (const source of after) edges.push({ id: `${source}-${id}`, source, target: id });
  });
  return { nodes, edges };
}
