/**
 * Workflow Node Job Handler
 *
 * Executes a single workflow node as a persistent job.
 * gap 24.1 Phase 2 — connects JobQueueService to WorkflowService.dispatchNode.
 *
 * Each node of a workflow-level DAG runs as its own job. The job payload contains
 * everything needed to resume from crash: workflowId, nodeId, workflowRunId,
 * nodeOutputs (already persisted by previous nodes), and the full workflow definition.
 *
 * Crash recovery: on worker restart, orphaned 'active' jobs are reclaimed (FOR UPDATE
 * SKIP LOCKED). The worker reads nodeOutputs from workflow_logs, builds the execution
 * context, and resumes from the next pending node.
 */

import type { JobRecord } from '../../db/repositories/jobs.js';
import { getJobsRepository } from '../../db/repositories/jobs.js';
import { getToolService } from '@ownpilot/core/services';
import type { IToolService } from '@ownpilot/core/services';
import type {
  NodeResult,
  SwitchNodeData,
  WorkflowNode,
  WorkflowEdge,
} from '../../db/repositories/workflows/index.js';
import { createWorkflowsRepository } from '../../db/repositories/workflows/index.js';
import { JobQueueService } from '../job-queue-service.js';
import { getLog } from '../log.js';
import { computeSkippedNodes, getDownstreamNodes } from './dag-utils.js';
import { nodeDataField } from './node-data.js';
import { WORKFLOW_NODE_TYPES } from './node-types.js';

const log = getLog('WorkflowNodeJobHandler');

export interface WorkflowNodePayload {
  workflowId: string;
  nodeId: string;
  workflowRunId: string;
  nodeOutputs: Record<string, NodeResult>;
  /**
   * Serialized workflow definition — nodes + edges + variables.
   * Stored in payload so the worker can reconstruct context without DB round-trip
   * for the workflow definition (the log already has the full workflow snapshot).
   */
  workflowSnapshot: {
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    variables: Record<string, unknown>;
  };
  userId: string;
  /**
   * Service-orchestrated executions enqueue topological levels themselves.
   * Crash recovery can opt into worker-chained downstream enqueueing.
   */
  orchestrateDownstream?: boolean;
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

function isSuccessfulDependency(result: NodeResult | undefined): boolean {
  return result?.status === 'success' || result?.output !== undefined;
}

/**
 * Whether a predecessor no longer blocks the node it feeds. Mirrors the
 * in-process level loop in WorkflowService: a triggerNode never executes (it
 * only defines how the run starts), and a 'skipped' predecessor is a not-taken
 * condition / switch branch whose join computeSkippedNodes kept alive — a node
 * fed only by dead edges is skipped itself and never enqueued. A predecessor
 * that errored or has not run yet still blocks.
 */
function isSatisfiedDependency(
  sourceId: string,
  outputs: Record<string, NodeResult>,
  nodeMap: Map<string, WorkflowNode>
): boolean {
  const result = outputs[sourceId];
  if (isSuccessfulDependency(result) || result?.status === 'skipped') return true;
  // A failed predecessor recovered by the global error handler: the in-process
  // executor (workflow-service) runs its downstream when the handler is set to
  // continueOnSuccess and is not itself the failed node — mirror that here.
  if (result?.status === 'error') {
    for (const node of nodeMap.values()) {
      if (
        node.type === 'errorHandlerNode' &&
        node.id !== sourceId &&
        nodeDataField(node, 'continueOnSuccess') === true
      ) {
        return true;
      }
    }
    return false;
  }
  return result === undefined && nodeMap.get(sourceId)?.type === 'triggerNode';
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
    orchestrateDownstream:
      typeof payload.orchestrateDownstream === 'boolean'
        ? payload.orchestrateDownstream
        : undefined,
  };
}

/**
 * Register the workflow node job handler with the JobQueueService.
 * Called once at server boot.
 */
export function registerWorkflowNodeWorker(): () => void {
  const queue = JobQueueService.getInstance();
  return queue.startWorker(
    async (job: JobRecord) => {
      return await executeWorkflowNodeJob(job);
    },
    { queue: 'workflow_nodes', concurrency: 4, name: 'workflow_node_worker' }
  );
}

/**
 * Enqueue all nodes at a given topological level.
 * Called by WorkflowService.executeWorkflow when using jobified execution.
 */
export async function enqueueWorkflowLevel(
  workflowId: string,
  workflowRunId: string,
  userId: string,
  level: string[],
  nodeMap: Map<string, WorkflowNode>,
  workflowEdges: WorkflowEdge[],
  workflowVariables: Record<string, unknown>,
  nodeOutputs: Record<string, NodeResult>
): Promise<void> {
  const queue = JobQueueService.getInstance();
  const nodesToEnqueue = level.map((id) => nodeMap.get(id)!).filter((n) => n && !nodeOutputs[n.id]); // skip already-executed nodes

  await Promise.all(
    nodesToEnqueue.map((node) =>
      queue.enqueue(
        'workflow_node',
        {
          workflowId,
          nodeId: node.id,
          workflowRunId,
          nodeOutputs: { ...nodeOutputs }, // snapshot per job to avoid concurrent mutations
          workflowSnapshot: {
            nodes: Array.from(nodeMap.values()),
            edges: workflowEdges as WorkflowEdge[],
            variables: workflowVariables,
          },
          userId,
          orchestrateDownstream: false,
        } satisfies WorkflowNodePayload,
        { queue: 'workflow_nodes' }
      )
    )
  );
}

/**
 * Execute a single workflow node job.
 * Returns the NodeResult which is stored as the job's result field.
 * On error, the job is marked failed (JobQueueService.fail called automatically).
 */
async function executeWorkflowNodeJob(job: JobRecord): Promise<Record<string, unknown>> {
  const {
    workflowId,
    nodeId,
    workflowRunId,
    nodeOutputs,
    workflowSnapshot,
    userId,
    orchestrateDownstream,
  } = parseWorkflowNodePayload(job.payload);

  const repo = createWorkflowsRepository(userId);

  // Reconstruct nodeMap from snapshot
  const nodeMap = new Map(workflowSnapshot.nodes.map((n) => [n.id, n]));

  // Gate: check all upstream nodes have completed successfully
  const node = nodeMap.get(nodeId);
  if (!node) {
    throw new Error(`Node ${nodeId} not found in workflow ${workflowId}`);
  }

  for (const edge of workflowSnapshot.edges) {
    if (edge.target === nodeId && !isSatisfiedDependency(edge.source, nodeOutputs, nodeMap)) {
      throw new Error(`Upstream node ${edge.source} has not completed — cannot execute ${nodeId}`);
    }
  }

  // A job can be claimed long after it was enqueued (shared worker pool). If
  // the run was cancelled, timed out or otherwise finalized meanwhile, running
  // the node now would perform its side effects for a run the user was told
  // had stopped. 'awaiting_approval' is NOT final: jobified nodes in the same
  // level as an approval node run while the log is in that state.
  const runLog = await repo.getLog(workflowRunId);
  if (runLog && FINALIZED_RUN_STATUSES.has(runLog.status)) {
    log.info('Skipping workflow node job — run already finalized', {
      jobId: job.id,
      nodeId,
      workflowRunId,
      runStatus: runLog.status,
    });
    return { nodeId, status: 'skipped', completedAt: new Date().toISOString() };
  }

  const toolService = getToolService() as IToolService;

  // Build the execution context for dispatchNode
  // The real dispatchNode in WorkflowService does the full routing.
  // Here we inline the minimal dispatch for this node.
  const result = await executeNodeInline(node, nodeOutputs, workflowSnapshot, userId, toolService);

  // Persist node output to workflow log (enables crash recovery). Merge with
  // the latest log state so parallel nodes in the same level do not clobber
  // each other's results when they started from the same payload snapshot.
  const { outputs: newNodeOutputs, finished } = await withRunPersistLock(
    workflowRunId,
    async () => {
      const currentLog = await repo.getLog(workflowRunId);
      let merged: Record<string, NodeResult> = {
        ...nodeOutputs,
        ...(currentLog?.nodeResults ?? {}),
        [nodeId]: result,
      };
      // Recovery runs have no service level loop behind them: apply its
      // branch / error skips and finalize the run once every node has a result.
      if (orchestrateDownstream) {
        const settled = settleRecoveredRun(workflowSnapshot.nodes, workflowSnapshot.edges, merged);
        merged = settled.outputs;
        if (settled.finished && currentLog?.status === 'running') {
          await finalizeRecoveredRun(
            repo,
            workflowId,
            workflowRunId,
            merged,
            settled.hasErrors,
            currentLog.startedAt
          );
          return { outputs: merged, finished: true };
        }
      }
      await repo.persistNodeOutputs(workflowRunId, merged);
      return { outputs: merged, finished: false };
    }
  );

  // Service-orchestrated runs advance by topological level; recovery runs can
  // let workers enqueue the next unblocked nodes from persisted state.
  if (orchestrateDownstream && !finished) {
    await enqueueUnblockedDownstream(
      workflowId,
      workflowRunId,
      userId,
      nodeId,
      nodeMap,
      workflowSnapshot.edges,
      workflowSnapshot.variables,
      newNodeOutputs
    );
  }

  log.debug('Workflow node job completed', { jobId: job.id, nodeId, status: result.status });

  return Object.fromEntries(Object.entries(result));
}

/**
 * Inline node executor (mirrors dispatchNode routing for a single node).
 * Uses the actual executor functions from node-executors.ts.
 */
/**
 * Dispatch a single node on the jobified path.
 *
 * Exported for tests: `node-types.test.ts` asserts that every registered node
 * type is either handled here or listed in SYNC_ONLY_NODE_TYPES, which is the
 * invariant that keeps a new node type from silently running as a tool node.
 */
export async function executeNodeInline(
  node: WorkflowNode,
  nodeOutputs: Record<string, NodeResult>,
  workflowSnapshot: {
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    variables: Record<string, unknown>;
  },
  userId: string,
  toolService: IToolService
): Promise<NodeResult> {
  const nodeExecutors = await import('./node-executors.js');

  switch (node.type) {
    case 'llmNode':
      return nodeExecutors.executeLlmNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'conditionNode':
      return nodeExecutors.executeConditionNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'transformerNode':
      return nodeExecutors.executeTransformerNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'codeNode':
      return nodeExecutors.executeCodeNode(
        node,
        nodeOutputs,
        workflowSnapshot.variables,
        userId,
        toolService
      );

    case 'toolNode':
      return nodeExecutors.executeNode(
        node,
        nodeOutputs,
        workflowSnapshot.variables,
        userId,
        toolService
      );

    case 'httpRequestNode':
      return nodeExecutors.executeHttpRequestNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'delayNode':
      return nodeExecutors.executeDelayNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'switchNode':
      return nodeExecutors.executeSwitchNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'notificationNode':
      return nodeExecutors.executeNotificationNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'mergeNode': {
      const incomingNodeIds = workflowSnapshot.edges
        .filter((e) => e.target === node.id)
        .map((e) => e.source);
      return nodeExecutors.executeMergeNode(
        node,
        nodeOutputs,
        workflowSnapshot.variables,
        incomingNodeIds
      );
    }

    case 'dataStoreNode':
      return nodeExecutors.executeDataStoreNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'schemaValidatorNode':
      return nodeExecutors.executeSchemaValidatorNode(
        node,
        nodeOutputs,
        workflowSnapshot.variables
      );

    case 'filterNode':
      return nodeExecutors.executeFilterNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'mapNode':
      return nodeExecutors.executeMapNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'aggregateNode':
      return nodeExecutors.executeAggregateNode(node, nodeOutputs, workflowSnapshot.variables);

    case 'webhookResponseNode':
      return nodeExecutors.executeWebhookResponseNode(
        node,
        nodeOutputs,
        workflowSnapshot.variables
      );

    // errorHandlerNode / stickyNoteNode / approvalNode / parallelNode /
    // subWorkflowNode / forEachNode / triggerNode deliberately have no case.
    //
    // They previously shared one that logged "not yet jobified, running sync"
    // and called executeNode — but executeNode is the toolNode executor, which
    // reads node.data.toolName. It does not dispatch by type, so that branch
    // ran them as tool nodes rather than synchronously. It was harmless only
    // because SYNC_ONLY_NODE_TYPES keeps them off this path entirely, which is
    // exactly the single-upstream-check dependency this file warns against.
    //
    // They now fall to `default:` and fail closed. The synchronous dispatcher
    // is reached through SYNC_ONLY_NODE_TYPES in workflow-service.ts, not here.
    default: {
      // Fail closed. This branch used to fall through to executeNode — the
      // toolNode executor — for any type it did not recognise, guarded only
      // against types missing from WORKFLOW_NODE_TYPES.
      //
      // That guard protected against *unknown* types but not against *known
      // but unhandled* ones, which is the more likely case: every node type
      // added to the registry starts life unhandled here, since this jobified
      // switch is a second copy of dispatchNode that is easy to forget.
      // clawNode hit exactly this and was patched at the caller by adding it
      // to SYNC_ONLY_TYPES in workflow-service.ts — which fixed the instance
      // and left the class open. transformerNode then hit it too: a valid
      // registered type with a real executor, not in SYNC_ONLY_TYPES, silently
      // running as a tool node with an undefined toolName.
      //
      // Now every type that reaches here errors, whether registered or not.
      // A node type added without a case fails loudly on first run instead of
      // quietly executing the wrong thing on a code-execution surface.
      const isKnown = Boolean(node.type && WORKFLOW_NODE_TYPES.has(node.type));
      log.error(
        `Node type "${node.type}" has no jobified executor` +
          (isKnown
            ? ' — it is a registered type, so add a case here or to SYNC_ONLY_TYPES in workflow-service.ts'
            : ' — unrecognized type')
      );
      return {
        nodeId: node.id,
        status: 'error',
        error: isKnown
          ? `Node type "${node.type}" is not supported on the jobified execution path`
          : `Unknown node type "${node.type}"`,
        completedAt: new Date().toISOString(),
      };
    }
  }
}

/**
 * Stop the workflow node job worker.
 * Called during server shutdown via shutdown-cleanup.ts.
 */
export function stopWorkflowNodeWorker(): void {
  JobQueueService.getInstance().shutdown();
}

/**
 * Check if any downstream nodes are now unblocked and enqueue them.
 * A node is unblocked when ALL its upstream dependencies are satisfied
 * (isSatisfiedDependency).
 */
async function enqueueUnblockedDownstream(
  workflowId: string,
  workflowRunId: string,
  userId: string,
  completedNodeId: string,
  nodeMap: Map<string, WorkflowNode>,
  workflowEdges: WorkflowEdge[],
  workflowVariables: Record<string, unknown>,
  nodeOutputs: Record<string, NodeResult>
): Promise<void> {
  const downstream = getDownstreamNodes(completedNodeId, workflowEdges);

  for (const downId of downstream) {
    // Check if all upstream nodes of this downstream node completed successfully
    const upstreamEdges = workflowEdges.filter((e) => e.target === downId);
    const allUpstreamComplete = upstreamEdges.every((e) =>
      isSatisfiedDependency(e.source, nodeOutputs, nodeMap)
    );

    if (!allUpstreamComplete) continue;

    // Check if already executed (shouldn't happen, but defensive)
    if (nodeOutputs[downId]) continue;

    const downNode = nodeMap.get(downId);
    if (!downNode) continue;

    // Skip trigger nodes
    if (downNode.type === 'triggerNode') continue;

    const queue = JobQueueService.getInstance();
    await queue.enqueue(
      'workflow_node',
      {
        workflowId,
        nodeId: downId,
        workflowRunId,
        nodeOutputs: { ...nodeOutputs }, // snapshot per job to avoid concurrent mutations
        workflowSnapshot: {
          nodes: Array.from(nodeMap.values()),
          edges: workflowEdges,
          variables: workflowVariables,
        },
        userId,
        orchestrateDownstream: true,
      } satisfies WorkflowNodePayload,
      { queue: 'workflow_nodes' }
    );
    log.debug('Enqueued unblocked downstream node', {
      nodeId: downId,
      unblockedBy: completedNodeId,
    });
  }
}

/** Upper bound on queued workflow_node jobs scanned for one recovered run. */
const RECOVERY_QUEUED_JOB_SCAN_LIMIT = 10_000;

export interface RecoveredRunState {
  /** Persisted results plus the skip markers derived from them. */
  outputs: Record<string, NodeResult>;
  /** Nodes without a result whose upstream nodes are all satisfied. */
  ready: string[];
  /** Every executable node has a result — the run can be finalized. */
  finished: boolean;
  hasErrors: boolean;
}

/**
 * Apply WorkflowService's per-node post-processing to a recovered run.
 *
 * Recovery advances a run through the worker chain, not the service's level
 * loop, which is where not-taken condition / switch branches and the
 * downstream of a failed node are marked 'skipped' and the run is finalized.
 * Without this, recovery executed the not-taken branch (a crash can persist the
 * branch node's result before the service writes the skip markers, and nodes
 * evaluated during recovery never got them) and never finalized the run.
 * Mirrors the service: dead edges seed computeSkippedNodes; an error skips
 * everything downstream unless a continue-on-success error handler exists.
 */
export function settleRecoveredRun(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  persisted: Record<string, NodeResult>
): RecoveredRunState {
  const outputs: Record<string, NodeResult> = { ...persisted };
  const executable = nodes.filter((n) => n.type !== 'triggerNode');
  const skip = (ids: Iterable<string>) => {
    for (const id of ids) {
      if (!outputs[id]) {
        outputs[id] = { nodeId: id, status: 'skipped', completedAt: new Date().toISOString() };
      }
    }
  };
  const errorHandler = executable.find((n) => n.type === 'errorHandlerNode');
  const handlerContinues =
    errorHandler !== undefined && nodeDataField(errorHandler, 'continueOnSuccess') === true;

  for (const node of executable) {
    const result = persisted[node.id];
    if (!result) continue;
    if (result.status === 'success' && result.branchTaken) {
      let deadSeed: WorkflowEdge[] = [];
      if (node.type === 'conditionNode') {
        const skippedHandle = result.branchTaken === 'true' ? 'false' : 'true';
        deadSeed = edges.filter(
          (e) => e.source === node.id && (e.sourceHandle ?? '') === skippedHandle
        );
      } else if (node.type === 'switchNode') {
        const cases = (node.data as SwitchNodeData).cases ?? [];
        const notTaken = new Set(
          [...cases.map((c) => c.label), 'default'].filter((h) => h !== result.branchTaken)
        );
        deadSeed = edges.filter((e) => e.source === node.id && notTaken.has(e.sourceHandle ?? ''));
      }
      if (deadSeed.length > 0) skip(computeSkippedNodes(deadSeed, edges));
    } else if (result.status === 'error' && !handlerContinues) {
      skip(getDownstreamNodes(node.id, edges));
    }
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const ready = executable
    .filter(
      (n) =>
        !outputs[n.id] &&
        edges
          .filter((e) => e.target === n.id)
          .every((e) => isSatisfiedDependency(e.source, outputs, nodeMap))
    )
    .map((n) => n.id);

  return {
    outputs,
    ready,
    finished: executable.every((n) => outputs[n.id] !== undefined),
    hasErrors: Object.values(outputs).some((r) => r.status === 'error'),
  };
}

async function finalizeRecoveredRun(
  repo: ReturnType<typeof createWorkflowsRepository>,
  workflowId: string,
  workflowRunId: string,
  outputs: Record<string, NodeResult>,
  hasErrors: boolean,
  startedAt: Date | string | undefined
): Promise<void> {
  const now = Date.now();
  const status = hasErrors ? 'failed' : 'completed';
  await repo.updateLog(workflowRunId, {
    status,
    nodeResults: outputs,
    completedAt: new Date(now).toISOString(),
    ...(startedAt ? { durationMs: now - new Date(startedAt).getTime() } : {}),
  });
  await repo.markRun(workflowId);
  log.info('Recovered workflow run finalized', { workflowId, workflowRunId, status });
}

/**
 * Cancel the run's node jobs that were enqueued before the crash and never
 * claimed. Recovery re-derives the runnable nodes from the persisted results;
 * leaving these queued ran every such node twice. server.ts runs recovery
 * before it starts the node worker, so none of them is executing here.
 */
async function cancelQueuedNodeJobs(workflowRunId: string): Promise<number> {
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

/**
 * Resume a crashed workflow from its persisted nodeOutputs.
 * Called during orphan recovery to restart incomplete workflow runs.
 */
export async function resumeWorkflowFromRecovery(
  workflowRunId: string,
  userId: string
): Promise<void> {
  const repo = createWorkflowsRepository(userId);
  const recovery = await repo.getLogForRecovery(workflowRunId);
  if (!recovery) {
    log.debug('No recovery data found for workflow log', { workflowRunId });
    return;
  }

  const { workflowId } = recovery;

  // Get current workflow definition
  const workflow = await repo.get(workflowId);
  if (!workflow) {
    log.warn('Workflow not found for recovery', { workflowId, workflowRunId });
    return;
  }

  const cancelledJobs = await cancelQueuedNodeJobs(workflowRunId);

  // Find pending nodes whose upstream dependencies are already persisted.
  // Workers will chain further downstream nodes after each recovery job.
  const settled = settleRecoveredRun(workflow.nodes, workflow.edges, recovery.nodeResults);
  if (settled.finished) {
    // The crash hit after the last node persisted but before finalize.
    const current = await repo.getLog(workflowRunId);
    await finalizeRecoveredRun(
      repo,
      workflowId,
      workflowRunId,
      settled.outputs,
      settled.hasErrors,
      current?.startedAt
    );
    return;
  }
  const nodeOutputs = settled.outputs;
  const pendingNodeIds = settled.ready;
  if (Object.keys(nodeOutputs).length !== Object.keys(recovery.nodeResults).length) {
    await repo.persistNodeOutputs(workflowRunId, nodeOutputs);
  }

  if (pendingNodeIds.length === 0) {
    log.debug('No pending nodes found for recovery', { workflowRunId });
    return;
  }

  log.info(`Resuming workflow ${workflowId} from crash, ${pendingNodeIds.length} pending nodes`, {
    workflowRunId,
    pendingNodeIds,
    cancelledJobs,
  });

  // Enqueue all pending nodes — they'll gate on upstream completion
  const queue = JobQueueService.getInstance();
  await Promise.all(
    pendingNodeIds.map((nodeId) =>
      queue.enqueue(
        'workflow_node',
        {
          workflowId,
          nodeId,
          workflowRunId,
          nodeOutputs: { ...nodeOutputs }, // snapshot per job to avoid concurrent mutations
          workflowSnapshot: {
            nodes: workflow.nodes,
            edges: workflow.edges,
            variables: workflow.variables,
          },
          userId,
          orchestrateDownstream: true,
        } satisfies WorkflowNodePayload,
        { queue: 'workflow_nodes' }
      )
    )
  );
}
