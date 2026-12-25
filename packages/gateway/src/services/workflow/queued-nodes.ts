/**
 * Runs nodes as jobs of the persistent queue. A result is stored in the log of
 * the run by the job itself, so that a crash loses at most the running nodes.
 */

import { sleep } from '@ownpilot/core/types';
import type { NodeResult } from '../../db/repositories/workflows/index.js';
import { JobQueueService } from '../job-queue-service.js';
import { isSettled } from './node-outcome.js';
import type { DispatchNodeContext } from './workflow-context.js';
import type { WorkflowNodePayload } from './workflow-node-job-handler.js';

const FIRST_POLL_MS = 20;

export interface QueuedNodesOptions {
  /** Longest pause between two looks at the log (ms) */
  pollIntervalMs: number;
  /** How long to wait for all nodes, in case no worker runs (ms) */
  maxWaitMs: number;
}

type RunContext = Omit<DispatchNodeContext, 'node' | 'repo'> & {
  repo: {
    getLog(id: string): Promise<{ nodeResults?: Record<string, NodeResult> } | null>;
  };
};

export async function runQueuedNodes(
  nodeIds: string[],
  run: RunContext,
  { pollIntervalMs, maxWaitMs }: QueuedNodesOptions
): Promise<Record<string, NodeResult>> {
  const { abortSignal, logId, nodeMap, nodeOutputs, repo, userId, workflow, workflowId } = run;
  const cancelIfAborted = () => {
    if (abortSignal.aborted) throw new Error('Workflow execution cancelled');
  };

  cancelIfAborted();
  await Promise.all(
    nodeIds.map((nodeId) =>
      JobQueueService.getInstance().enqueue(
        'workflow_node',
        {
          workflowId,
          nodeId,
          workflowRunId: logId,
          nodeOutputs: { ...nodeOutputs },
          workflowSnapshot: {
            nodes: [nodeMap.get(nodeId)!],
            edges: workflow.edges,
            variables: workflow.variables,
          },
          userId,
        } satisfies WorkflowNodePayload,
        { queue: 'workflow_nodes' }
      )
    )
  );

  const start = Date.now();
  let pause = Math.min(FIRST_POLL_MS, pollIntervalMs);
  for (;;) {
    cancelIfAborted();
    const results = (await repo.getLog(logId))?.nodeResults ?? {};
    const pending = nodeIds.filter((id) => !isSettled(results[id]));
    if (pending.length === 0) {
      return Object.fromEntries(nodeIds.map((id) => [id, results[id]!]));
    }
    if (Date.now() - start >= maxWaitMs) {
      throw new Error(
        `Workflow level timed out after ${maxWaitMs}ms waiting for ${pending.length} node(s): ${pending.join(', ')}`
      );
    }
    await sleep(pause);
    pause = Math.min(pause * 2, pollIntervalMs);
  }
}
