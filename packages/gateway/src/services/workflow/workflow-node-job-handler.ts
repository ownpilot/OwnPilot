/**
 * The queue's side of workflow nodes: runs one node per job, and takes up the
 * runs that a crash interrupted.
 */

import { getToolService } from '@ownpilot/core/services';
import type { JobRecord } from '../../db/repositories/jobs.js';
import { getJobsRepository } from '../../db/repositories/jobs.js';
import type {
  NodeResult,
  WorkflowEdge,
  WorkflowNode,
} from '../../db/repositories/workflows/index.js';
import { createWorkflowsRepository } from '../../db/repositories/workflows/index.js';
import { JobQueueService } from '../job-queue-service.js';
import { getLog } from '../log.js';
import { isSettled, skippedResult } from './node-outcome.js';
import { liveRuns } from './workflow-context.js';
import { dispatchNode } from './workflow-dispatch.js';

const log = getLog('WorkflowNodeJobHandler');

/** Jobs outlive a restart: a payload stored by an older version must stay readable. */
export interface WorkflowNodePayload {
  workflowId: string;
  nodeId: string;
  /** Id of the workflow log */
  workflowRunId: string;
  nodeOutputs: Record<string, NodeResult>;
  /** What the node needs of the workflow, as it was when the run started */
  workflowSnapshot: {
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    variables: Record<string, unknown>;
  };
  userId: string;
}

/** Run statuses after which no queued node job of that run may execute. */
const FINALIZED_RUN_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/**
 * Per-run tail of the node-result read-merge-write. The worker runs several
 * jobs concurrently, and two nodes of one run that finish together would both
 * read the log before either writes — the second write then drops the first
 * node's result and the level waits for it until it times out. Serializing the
 * merge per run (in-process; the worker lives in the gateway process) keeps
 * every result.
 */
const persistTails = new Map<string, Promise<void>>();

async function withRunPersistLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const run = (persistTails.get(runId) ?? Promise.resolve()).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  persistTails.set(runId, tail);
  try {
    return await run;
  } finally {
    if (persistTails.get(runId) === tail) persistTails.delete(runId);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWorkflowNodePayload(payload: Record<string, unknown>): WorkflowNodePayload {
  const snapshot = payload.workflowSnapshot;
  if (
    typeof payload.workflowId !== 'string' ||
    typeof payload.nodeId !== 'string' ||
    typeof payload.workflowRunId !== 'string' ||
    typeof payload.userId !== 'string' ||
    !isRecord(payload.nodeOutputs) ||
    !isRecord(snapshot) ||
    !Array.isArray(snapshot.nodes) ||
    !Array.isArray(snapshot.edges) ||
    !isRecord(snapshot.variables)
  ) {
    throw new Error('Invalid workflow node job payload');
  }

  return {
    workflowId: payload.workflowId,
    nodeId: payload.nodeId,
    workflowRunId: payload.workflowRunId,
    nodeOutputs: payload.nodeOutputs as Record<string, NodeResult>,
    workflowSnapshot: {
      nodes: snapshot.nodes as WorkflowNode[],
      edges: snapshot.edges as WorkflowEdge[],
      variables: snapshot.variables,
    },
    userId: payload.userId,
  };
}

/** Starts the worker for node jobs. Called once at startup. */
export function registerWorkflowNodeWorker(): () => void {
  return JobQueueService.getInstance().startWorker(executeWorkflowNodeJob, {
    queue: 'workflow_nodes',
    concurrency: 4,
    name: 'workflow_node_worker',
  });
}

/** Stops the worker. Called at shutdown. */
export function stopWorkflowNodeWorker(): void {
  JobQueueService.getInstance().shutdown();
}

// Two deliveries can arrive before either one has saved its result.
const activeNodes = new Map<string, Promise<Record<string, unknown>>>();

async function executeWorkflowNodeJob(job: JobRecord): Promise<Record<string, unknown>> {
  const payload = parseWorkflowNodePayload(job.payload);
  const key = JSON.stringify([payload.userId, payload.workflowRunId, payload.nodeId]);
  const active = activeNodes.get(key);
  if (active) return active;

  const execution = runNodeJob(job, payload);
  activeNodes.set(key, execution);
  try {
    return await execution;
  } finally {
    activeNodes.delete(key);
  }
}

async function runNodeJob(
  job: JobRecord,
  payload: WorkflowNodePayload
): Promise<Record<string, unknown>> {
  const { workflowId, nodeId, workflowRunId, nodeOutputs, workflowSnapshot, userId } = payload;
  const { nodes, edges, variables } = workflowSnapshot;
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const node = nodeMap.get(nodeId);
  if (!node) throw new Error(`Node ${nodeId} not found in workflow ${workflowId}`);

  // A job can be claimed long after it was enqueued. If the run was cancelled
  // or finished meanwhile, the node must not have its effects any more. A run
  // that waits for an approval is not finished: nodes beside it still run.
  const repo = createWorkflowsRepository(userId);
  // Keep the original run across reads. Finalization removes it from liveRuns
  // even when a pending read still returns the earlier running snapshot.
  const run = liveRuns.get(workflowRunId);
  const lostRun = () => run && (run.abortSignal.aborted || liveRuns.get(workflowRunId) !== run);
  const runLog = await repo.getLog(workflowRunId);
  if (lostRun()) return { ...skippedResult(nodeId) };
  if (runLog && FINALIZED_RUN_STATUSES.has(runLog.status)) {
    log.info('Skipping workflow node job — run already finalized', {
      jobId: job.id,
      nodeId,
      workflowRunId,
      runStatus: runLog.status,
    });
    return { ...skippedResult(nodeId) };
  }

  // The node can be durable even if the worker never acknowledged the job.
  const saved = runLog?.nodeResults?.[nodeId];
  if (saved && isSettled(saved)) return { ...saved };

  const result = await dispatchNode({
    node,
    nodeOutputs,
    workflow: { edges, variables },
    nodeMap,
    userId,
    toolService: getToolService(),
    abortSignal: run?.abortSignal ?? new AbortController().signal,
    onProgress: run?.onProgress,
    dryRun: false,
    repo,
    logId: workflowRunId,
    workflowId,
    depth: 0,
  });

  // Merged with what is stored by now: nodes of the same level run at the same
  // time, each with the outputs from before the level. Re-check run status
  // inside the lock so a stale in-flight job never overwrites a finalized run.
  let persisted = true;
  await withRunPersistLock(workflowRunId, async () => {
    const current = await repo.getLog(workflowRunId);
    if (lostRun() || !current || FINALIZED_RUN_STATUSES.has(current.status)) {
      persisted = false;
      log.info('Dropping workflow node job output — run finalized while in-flight', {
        jobId: job.id,
        nodeId,
        workflowRunId,
        runStatus: current?.status ?? 'missing',
      });
      return;
    }
    await repo.persistNodeOutputs(workflowRunId, {
      ...nodeOutputs,
      ...(current.nodeResults ?? {}),
      [nodeId]: result,
    });
  });
  if (!persisted) {
    return { ...skippedResult(nodeId) };
  }
  log.debug('Workflow node job completed', { jobId: job.id, nodeId, status: result.status });
  return { ...result };
}

// ============================================================================
// Crash recovery
// ============================================================================

/** Upper bound on queued workflow_node jobs scanned for one recovered run. */
const RECOVERY_QUEUED_JOB_SCAN_LIMIT = 10_000;

/**
 * Cancels the jobs of an interrupted run that no worker has claimed. The run is
 * taken up from its stored results and enqueues them again; left in the queue
 * they would run twice. Call it before the worker starts.
 */
export async function cancelQueuedNodeJobs(workflowRunId: string): Promise<number> {
  const jobsRepo = getJobsRepository();
  const queued = await jobsRepo.listByStatus(
    'available',
    'workflow_nodes',
    RECOVERY_QUEUED_JOB_SCAN_LIMIT
  );
  let cancelled = 0;
  for (const job of queued) {
    if (job.payload?.workflowRunId !== workflowRunId) continue;
    await jobsRepo.cancel(job.id);
    cancelled++;
  }
  return cancelled;
}
