/**
 * Runs nodes as jobs of the persistent queue. A result is stored in the log of
 * the run by the job itself, so that a crash loses at most the running nodes.
 */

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
  const cancelled = () => new Error('Workflow execution cancelled');
  if (abortSignal.aborted) throw cancelled();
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

  if (abortSignal.aborted) throw cancelled();
  const deadline = Date.now() + maxWaitMs;
  let pause = Math.min(FIRST_POLL_MS, pollIntervalMs);
  let pending = nodeIds;
  const timeout = () =>
    new Error(
      `Workflow level timed out after ${maxWaitMs}ms waiting for ${pending.length} node(s): ${pending.join(', ')}`
    );

  // One deadline covers both the database reads and the pauses between them.
  return new Promise<Record<string, NodeResult>>((resolve, reject) => {
    let nextPoll: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const stop = () => {
      stopped = true;
      clearTimeout(expiry);
      clearTimeout(nextPoll);
      abortSignal.removeEventListener('abort', abort);
    };
    const fail = (error: unknown) => {
      stop();
      reject(error);
    };
    const abort = () => fail(cancelled());
    const expiry = setTimeout(() => fail(timeout()), maxWaitMs);
    abortSignal.addEventListener('abort', abort, { once: true });

    const poll = async () => {
      try {
        const results = (await repo.getLog(logId))?.nodeResults ?? {};
        // The database can return after cancellation or expiry.
        if (stopped) return;
        if (Date.now() >= deadline) return fail(timeout());
        pending = nodeIds.filter((id) => !isSettled(results[id]));
        if (pending.length === 0) {
          stop();
          resolve(Object.fromEntries(nodeIds.map((id) => [id, results[id]!])));
          return;
        }
        nextPoll = setTimeout(poll, pause);
        pause = Math.min(pause * 2, pollIntervalMs);
      } catch (error) {
        fail(error);
      }
    };
    void poll();
  });
}
