/**
 * Workflow engine. Sorts the nodes of a workflow into levels and runs one level
 * after the other. A run that was paused or interrupted goes on with the same
 * loop, which leaves out the nodes that already have a result.
 */

import { getToolService, type IWorkflowService } from '@ownpilot/core/services';
import {
  createWorkflowsRepository,
  type NodeResult,
  type Workflow,
  type WorkflowLog,
  type WorkflowLogStatus,
  type WorkflowNode,
  type WorkflowRunOptions,
} from '../../db/repositories/workflows/index.js';
import { getErrorMessage } from '../../utils/common.js';
import { getLog } from '../log.js';
import { topologicalSort } from './dag-utils.js';
import { WorkflowExecutionLocks } from './execution-locks.js';
import { nodeDataField } from './node-data.js';
import {
  errorResult,
  isSettled,
  loopBodyNodes,
  nodesSkippedBy,
  skippedResult,
} from './node-outcome.js';
import { SYNC_ONLY_NODE_TYPES } from './node-types.js';
import { runQueuedNodes, type QueuedNodesOptions } from './queued-nodes.js';
import type { WorkflowProgressEvent } from './types.js';
import { liveRuns, type SubWorkflowRunner } from './workflow-context.js';
import { ApprovalPauseError, dispatchNode } from './workflow-dispatch.js';

const log = getLog('WorkflowService');

interface WorkflowServiceOptions {
  /** Longest pause between two looks for the results of queued nodes (ms). */
  jobifiedPollIntervalMs?: number;
  /** How long a level may take before the run fails, in case no worker runs (ms). */
  jobifiedMaxWaitMs?: number;
  /**
   * Runs every node in this process instead of through the job queue, which
   * gives up crash recovery. Env: WORKFLOW_INLINE_EXECUTION.
   */
  inlineExecution?: boolean;
}

type OnProgress = (event: WorkflowProgressEvent) => void;

/** A listener can throw immediately or return a rejected stream write. */
function progressReporter(listener: OnProgress): OnProgress {
  const report = async (event: WorkflowProgressEvent) => {
    try {
      await listener(event);
    } catch {
      // Delivery is best effort. Only cancellation should stop the run.
    }
  };
  return (event) => void report(event);
}

/** Once the write succeeds, a failed read must not turn it into a failed run. */
async function readSavedLog(
  repo: Pick<ReturnType<typeof createWorkflowsRepository>, 'getLog'>,
  saved: WorkflowLog
): Promise<WorkflowLog> {
  try {
    return (await repo.getLog(saved.id)) ?? saved;
  } catch {
    log.warn('Could not reload the saved workflow log', { logId: saved.id });
    return saved;
  }
}

// Internal to nested runs. Never accepted from JSON or stored in run options.
const PARENT_SIGNAL = Symbol('parentSignal');
const CHILD_LOCKED = Symbol('childLocked');

interface ExecuteOptions extends WorkflowRunOptions {
  [PARENT_SIGNAL]?: AbortSignal;
  [CHILD_LOCKED]?: () => void;
  /** Input parameters, for {{inputs.name}} */
  inputs?: Record<string, unknown>;
}

interface Run {
  /** With the variables of this run */
  workflow: Workflow;
  userId: string;
  log: WorkflowLog;
  elapsedMs: () => number;
  outputs: Record<string, NodeResult>;
  signal: AbortSignal;
  onProgress?: OnProgress;
  dryRun: boolean;
  depth: number;
}

/** An older run that is still marked as running is not taken up at startup. */
const MAX_RESUME_AGE_MS = 24 * 60 * 60 * 1000;

const CANCELLED = 'Workflow execution cancelled';

export class WorkflowService implements IWorkflowService {
  private readonly locks = new WorkflowExecutionLocks();
  private readonly queue: QueuedNodesOptions;
  private readonly inlineExecution: boolean;

  constructor(options: WorkflowServiceOptions = {}) {
    this.queue = {
      pollIntervalMs:
        options.jobifiedPollIntervalMs ??
        parseInt(process.env.WORKFLOW_JOBIFIED_POLL_INTERVAL_MS ?? '500', 10),
      maxWaitMs:
        options.jobifiedMaxWaitMs ??
        parseInt(process.env.WORKFLOW_JOBIFIED_MAX_WAIT_MS ?? String(10 * 60 * 1000), 10),
    };
    this.inlineExecution =
      options.inlineExecution ?? process.env.WORKFLOW_INLINE_EXECUTION === 'true';
  }

  async executeWorkflow(
    workflowId: string,
    userId: string,
    onProgress?: OnProgress,
    options: ExecuteOptions = {}
  ): Promise<WorkflowLog> {
    const parentSignal = options[PARENT_SIGNAL];
    const repo = createWorkflowsRepository(userId);
    const workflow = await repo.get(workflowId);
    if (parentSignal?.aborted) throw new Error(CANCELLED);
    if (!workflow) throw new Error('Workflow not found');
    if (workflow.nodes.length === 0) throw new Error('Workflow has no nodes');

    const { inputs, dryRun, depth } = options;
    const run: WorkflowRunOptions = {
      variables: { ...options.variables, ...(inputs && { __inputs: inputs }) },
      dryRun,
      depth,
    };
    return this.run(workflow, userId, {
      ...run,
      parentSignal,
      onProgress,
      outputs: {},
      open: () => {
        options[CHILD_LOCKED]?.();
        return repo.createLog(workflowId, workflow.name, run);
      },
    });
  }

  /** Goes on with a run after its approval was decided. */
  async resumeFromApproval(
    workflowId: string,
    userId: string,
    approvalNodeId: string,
    decision: 'approved' | 'rejected',
    logId: string,
    onProgress?: OnProgress
  ): Promise<WorkflowLog> {
    const repo = createWorkflowsRepository(userId);
    const workflow = await repo.get(workflowId);
    if (!workflow) throw new Error('Workflow not found');
    const paused = await repo.getLog(logId);
    if (!paused) throw new Error('Workflow log not found');
    if (paused.status !== 'awaiting_approval') {
      throw new Error(`Log is not awaiting approval (status: ${paused.status})`);
    }

    const outputs = { ...paused.nodeResults };
    // A step added during the pause may have the name of an old output alias.
    // Remove that alias before saving the resumed log or enqueueing any work.
    for (const { id } of workflow.nodes) {
      if (outputs[id] && outputs[id].nodeId !== id) delete outputs[id];
    }
    const now = new Date().toISOString();
    outputs[approvalNodeId] = {
      nodeId: approvalNodeId,
      status: 'success',
      output: { approved: decision === 'approved', decision },
      startedAt: outputs[approvalNodeId]?.startedAt ?? now,
      completedAt: now,
    };

    if (decision === 'rejected') {
      const rejection = {
        status: 'failed' as const,
        error: 'Approval rejected',
        nodeResults: outputs,
      };
      await repo.updateLog(logId, { ...rejection, completedAt: now });
      return readSavedLog(repo, { ...paused, ...rejection, completedAt: new Date(now) });
    }

    return this.run(workflow, userId, {
      ...(await repo.getRunOptions(logId)),
      onProgress,
      outputs,
      open: async () => {
        await repo.updateLog(logId, { status: 'running', nodeResults: outputs });
        return paused;
      },
    });
  }

  /**
   * Goes on with a run that a crash or a restart interrupted. The nodes that
   * were running then run again. A run that must not or cannot go on fails.
   */
  async resumeInterrupted(logId: string, userId: string): Promise<void> {
    const repo = createWorkflowsRepository(userId);
    const interrupted = await repo.getLog(logId);
    if (interrupted?.status !== 'running') return;
    const options = await repo.getRunOptions(logId);
    const workflow = interrupted.workflowId ? await repo.get(interrupted.workflowId) : null;

    let reason: string | undefined;
    if (!workflow) reason = 'the workflow no longer exists';
    else if (options.dryRun) reason = 'a dry run does not go on';
    // Its node in the outer run starts a new one.
    else if (options.depth) reason = 'the workflow around it runs it again';
    else if (Date.now() - new Date(interrupted.startedAt).getTime() > MAX_RESUME_AGE_MS) {
      reason = 'it is too long ago to go on';
    } else {
      log.info('Taking up an interrupted workflow run', { workflowId: workflow.id, logId });
      try {
        await this.run(workflow, userId, {
          ...options,
          outputs: { ...interrupted.nodeResults },
          open: async () => interrupted,
        });
        return;
      } catch (error) {
        reason = getErrorMessage(error);
      }
    }
    await repo.updateLog(logId, {
      status: 'failed',
      error: `Interrupted by a restart: ${reason}`,
      completedAt: new Date().toISOString(),
    });
  }

  cancelExecution(workflowId: string): boolean {
    return this.locks.cancel(workflowId);
  }

  isRunning(workflowId: string): boolean {
    return this.locks.isRunning(workflowId);
  }

  /** Runs what has no result yet, and stores how the run ended. */
  private async run(
    workflow: Workflow,
    userId: string,
    start: WorkflowRunOptions & {
      /** Opens the log, once the workflow is locked */
      open: () => Promise<WorkflowLog>;
      parentSignal?: AbortSignal;
      outputs: Record<string, NodeResult>;
      onProgress?: OnProgress;
    }
  ): Promise<WorkflowLog> {
    const controller = this.locks.tryAcquire(workflow.id);
    if (!controller) throw new Error('Workflow is already running');
    const { outputs, dryRun = false, depth = 0 } = start;
    const onProgress = start.onProgress && progressReporter(start.onProgress);
    // Link cancellation only to the child run that acquired this lock.
    const signal = start.parentSignal
      ? AbortSignal.any([controller.signal, start.parentSignal])
      : controller.signal;
    const repo = createWorkflowsRepository(userId);
    const startedAt = Date.now();
    let logId: string | undefined;

    try {
      const opened = await start.open();
      logId = opened.id;
      onProgress?.({ type: 'started', logId });
      liveRuns.set(logId, { abortSignal: signal, onProgress });

      const previousMs = opened.durationMs ?? 0;
      let durationMs = previousMs;
      const run: Run = {
        workflow: { ...workflow, variables: { ...workflow.variables, ...start.variables } },
        userId,
        log: opened,
        elapsedMs: () => {
          durationMs = previousMs + Date.now() - startedAt;
          return durationMs;
        },
        outputs,
        signal,
        onProgress,
        dryRun,
        depth,
      };
      let status: WorkflowLogStatus;
      let error: string | undefined;
      try {
        status = await this.runLevels(run);
      } catch (cause) {
        // The log already says that the run waits.
        if (cause instanceof ApprovalPauseError) {
          return await readSavedLog(repo, {
            ...opened,
            status: 'awaiting_approval',
            nodeResults: outputs,
            durationMs,
          });
        }
        error = getErrorMessage(cause, 'Workflow execution failed');
        status = signal.aborted ? 'cancelled' : 'failed';
      }

      const completedAt = new Date();
      const outcome = {
        status,
        nodeResults: outputs,
        ...(error !== undefined && { error }),
        durationMs: run.elapsedMs(),
      };
      await repo.updateLog(logId, { ...outcome, completedAt: completedAt.toISOString() });
      if (error === undefined) {
        try {
          await repo.markRun(workflow.id);
        } catch {
          log.warn('Could not update workflow run statistics', { workflowId: workflow.id, logId });
        }
        onProgress?.({ type: 'done', logId, logStatus: status, durationMs });
      } else {
        onProgress?.({ type: 'error', error });
      }
      return await readSavedLog(repo, { ...opened, ...outcome, completedAt });
    } finally {
      if (logId) liveRuns.delete(logId);
      this.locks.release(workflow.id);
    }
  }

  private async runLevels(run: Run): Promise<WorkflowLogStatus> {
    const { workflow, userId, outputs, signal, onProgress, dryRun } = run;
    const { edges } = workflow;
    // A trigger says when the workflow starts, it is not run.
    const nodes = workflow.nodes.filter((n) => n.type !== 'triggerNode');
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const inLoop = loopBodyNodes(nodes, edges);
    const errorHandler = nodes.find((n) => n.type === 'errorHandlerNode');
    const continueAfterError =
      !!errorHandler && nodeDataField(errorHandler, 'continueOnSuccess') === true;
    const repo = createWorkflowsRepository(userId);

    const context = {
      nodeOutputs: outputs,
      workflow,
      nodeMap,
      userId,
      toolService: getToolService(),
      abortSignal: signal,
      onProgress,
      dryRun,
      repo,
      logId: run.log.id,
      elapsedMs: run.elapsedMs,
      workflowId: workflow.id,
      depth: run.depth,
      subWorkflows: {
        execute: (id, owner, { signal: parentSignal, onAcquired, ...options }, progress) =>
          this.executeWorkflow(id, owner, progress, {
            ...options,
            [PARENT_SIGNAL]: parentSignal,
            [CHILD_LOCKED]: onAcquired,
          }),
      } satisfies SubWorkflowRunner,
    };

    /**
     * Stores a result, also under the alias of the node. An alias that is the id
     * of a node is ignored: that node, maybe an approval, would count as done.
     */
    const store = (node: WorkflowNode, result: NodeResult) => {
      outputs[node.id] = result;
      const alias = nodeDataField(node, 'outputAlias');
      if (typeof alias !== 'string' || !alias.trim() || nodeMap.has(alias.trim())) return;
      outputs[alias.trim()] = result;
    };
    const skip = (node: WorkflowNode) => {
      store(node, skippedResult(node.id));
      onProgress?.({ type: 'node_complete', nodeId: node.id, status: 'skipped' });
    };
    const untaken: typeof edges = [];
    const skipAfter = (node: WorkflowNode) => {
      // Without an approval nothing after it runs, whatever the error handler says.
      const recovers = continueAfterError && node !== errorHandler && node.type !== 'approvalNode';
      for (const id of nodesSkippedBy(node, outputs[node.id]!, edges, untaken, recovers)) {
        const next = nodeMap.get(id);
        if (next && !outputs[id]) skip(next);
      }
    };

    const dispatch = async (node: WorkflowNode): Promise<NodeResult> => {
      try {
        return await dispatchNode({ ...context, node });
      } catch (error) {
        if (error instanceof ApprovalPauseError) throw error;
        return errorResult(node.id, getErrorMessage(error));
      }
    };
    const finish = (node: WorkflowNode, result: NodeResult) => {
      store(node, result);
      if (result.status === 'error') {
        onProgress?.({ type: 'node_error', nodeId: node.id, error: result.error });
        if (errorHandler) this.handleError(run, errorHandler, node, continueAfterError, store);
      } else {
        onProgress?.({
          type: 'node_complete',
          nodeId: node.id,
          status: result.status,
          output: result.output,
          resolvedArgs: result.resolvedArgs,
          branchTaken: result.branchTaken,
          durationMs: result.durationMs,
          retryAttempts: result.retryAttempts,
        });
      }
      skipAfter(node);
    };

    for (const level of topologicalSort(nodes, edges)) {
      if (signal.aborted) throw new Error(CANCELLED);

      const queued: WorkflowNode[] = [];
      const direct: WorkflowNode[] = [];
      const approvals: WorkflowNode[] = [];
      for (const node of level.map((id) => nodeMap.get(id)!)) {
        const saved = outputs[node.id];
        if (saved && isSettled(saved)) {
          if (inLoop.has(node.id)) continue;
          // A worker can save the node before the engine records its alias,
          // error-handler output and skipped branches at the end of the level.
          store(node, saved);
          // Replay failures in level order. The stored handler may still
          // describe an earlier failure when a later job finished alone.
          if (
            saved.status === 'error' &&
            errorHandler &&
            node !== errorHandler &&
            run.log.status === 'running'
          ) {
            this.handleError(run, errorHandler, node, continueAfterError, store);
          }
          skipAfter(node);
        } else if (inLoop.has(node.id) || node === errorHandler) {
          // Run by their loop, and when a node fails.
          skip(node);
        } else if (node.type === 'approvalNode') {
          approvals.push(node);
        } else if (this.inlineExecution || dryRun || SYNC_ONLY_NODE_TYPES.has(node.type)) {
          direct.push(node);
        } else {
          queued.push(node);
        }
      }

      const results = await Promise.all(direct.map(dispatch));
      if (queued.length > 0) {
        const stored = await runQueuedNodes(
          queued.map((n) => n.id),
          context,
          this.queue
        );
        for (const node of queued) results.push(stored[node.id]!);
      }
      [...direct, ...queued].forEach((node, i) => finish(node, results[i]!));
      if (signal.aborted) throw new Error(CANCELLED);
      await repo.updateLog(run.log.id, { nodeResults: outputs });

      // Last and one at a time: an approval stops the run, and what was beside
      // it must be done and stored by then. The next one waits for its turn.
      for (const node of approvals) {
        if (signal.aborted) throw new Error(CANCELLED);
        // A parent cannot resume a paused child. Fail before creating a request.
        if (run.depth > 0 && !dryRun) throw new Error('A sub-workflow cannot wait for approval');
        finish(node, await dispatch(node));
      }
    }

    // A cancel during the last level.
    if (signal.aborted) throw new Error(CANCELLED);
    // A loop answers for the nodes in its body.
    const failed = nodes.some((n) => !inLoop.has(n.id) && outputs[n.id]?.status === 'error');
    return failed ? 'failed' : 'completed';
  }

  /** The error handler does nothing by itself: its output tells later nodes what failed. */
  private handleError(
    run: Run,
    handler: WorkflowNode,
    failed: WorkflowNode,
    continueOnSuccess: boolean,
    store: (node: WorkflowNode, result: NodeResult) => void
  ): void {
    const output = {
      handled: true,
      failedNodeId: failed.id,
      error: run.outputs[failed.id]?.error,
      continueOnSuccess,
    };
    const now = new Date().toISOString();
    const result: NodeResult = {
      nodeId: handler.id,
      status: 'success',
      output,
      startedAt: now,
      completedAt: now,
      durationMs: 0,
    };
    run.onProgress?.({ type: 'node_start', nodeId: handler.id, toolName: 'errorHandler' });
    store(handler, result);
    run.onProgress?.({
      type: 'node_complete',
      nodeId: handler.id,
      status: 'success',
      output,
      durationMs: 0,
    });
  }
}

let _workflowService: WorkflowService | null = null;

export function getWorkflowService(): WorkflowService {
  _workflowService ??= new WorkflowService();
  return _workflowService;
}
