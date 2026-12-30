/**
 * Runs a single workflow node. NODE_KINDS says for each type what running it
 * means; dispatchNode adds the progress event, the dry run and the retries.
 */

import type {
  CodeNodeData,
  LlmNodeData,
  NodeResult,
  ToolNodeData,
  WorkflowNode,
} from '../../db/repositories/workflows/index.js';
import { createWorkflowApprovalsRepository } from '../../db/repositories/workflows/approvals.js';
import { withTimeout } from '@ownpilot/core/types';
import { getErrorMessage } from '../../utils/common.js';
import { executeForEachNode } from './foreach-executor.js';
import { nodeDataField, nodeDataRecord } from './node-data.js';
import {
  executeAggregateNode,
  executeClawNode,
  executeCodeNode,
  executeConditionNode,
  executeDataStoreNode,
  executeDelayNode,
  executeFilterNode,
  executeHttpRequestNode,
  executeLlmNode,
  executeMapNode,
  executeMergeNode,
  executeNode,
  executeNotificationNode,
  executeSchemaValidatorNode,
  executeSwitchNode,
  executeTransformerNode,
  executeWebhookResponseNode,
} from './node-executors.js';
import { errorResult } from './node-outcome.js';
import { resolveTemplates } from './template-resolver.js';
import type { WorkflowProgressEvent } from './types.js';
import type { DispatchNodeContext } from './workflow-context.js';

// ============================================================================
// Dry-run helper
// ============================================================================

/** Creates a dry-run node result: resolvedArgs are shown but no side-effects occur. */
export function dryRunResult(
  node: WorkflowNode,
  resolvedArgs: Record<string, unknown>
): NodeResult {
  return {
    nodeId: node.id,
    status: 'success',
    output: { dryRun: true, type: node.type, resolvedArgs },
    resolvedArgs,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: 0,
  };
}

// ============================================================================
// Approval pause error (signals workflow paused for approval, not a failure)
// ============================================================================

export class ApprovalPauseError extends Error {
  approvalId: string;
  constructor(approvalId: string) {
    super('Workflow paused for approval');
    this.name = 'ApprovalPauseError';
    this.approvalId = approvalId;
  }
}

// ============================================================================
// Retry & timeout wrapper
// ============================================================================

/**
 * Execute a node function with configurable retry count and timeout.
 * Checks abortSignal between retry attempts so cancelled workflows stop retrying promptly.
 * VM-based nodes (condition, transformer, switch) skip the timeout since
 * they run synchronously in-process.
 */
export async function executeWithRetryAndTimeout(
  node: WorkflowNode,
  executeFn: (signal: AbortSignal) => Promise<NodeResult>,
  abortSignal: AbortSignal,
  onProgress?: (event: WorkflowProgressEvent) => void
): Promise<NodeResult> {
  const data = nodeDataRecord(node);
  const retryCount = typeof data.retryCount === 'number' ? data.retryCount : 0;
  const timeoutMs = typeof data.timeoutMs === 'number' ? data.timeoutMs : 0;
  const isVmNode =
    node.type === 'conditionNode' || node.type === 'transformerNode' || node.type === 'switchNode';

  let lastResult!: NodeResult;

  for (let attempt = 0; attempt <= retryCount; attempt++) {
    if (attempt > 0 && !abortSignal.aborted) {
      const delay = Math.min(100 * Math.pow(2, attempt - 1), 5000);
      onProgress?.({ type: 'node_retry', nodeId: node.id, retryAttempt: attempt });
      if (!abortSignal.aborted) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            abortSignal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, delay);
          abortSignal.addEventListener('abort', finish, { once: true });
        });
      }
    }
    if (abortSignal.aborted) throw new Error('Workflow execution cancelled');

    const attemptStart = Date.now();
    // Signal nested work before retrying. withTimeout only stops waiting.
    const attemptController =
      timeoutMs > 0 && (node.type === 'forEachNode' || node.type === 'subWorkflowNode')
        ? new AbortController()
        : undefined;
    try {
      if (timeoutMs > 0 && !isVmNode) {
        const signal = attemptController
          ? AbortSignal.any([abortSignal, attemptController.signal])
          : abortSignal;
        lastResult = await withTimeout(executeFn(signal), timeoutMs);
      } else {
        lastResult = await executeFn(abortSignal);
      }
    } catch (error) {
      attemptController?.abort();
      lastResult = {
        nodeId: node.id,
        status: 'error',
        error: getErrorMessage(error, 'Node execution failed'),
        durationMs: Date.now() - attemptStart,
        startedAt: new Date(attemptStart).toISOString(),
        completedAt: new Date().toISOString(),
      };
    }

    if (lastResult.status !== 'error') {
      lastResult.retryAttempts = attempt;
      return lastResult;
    }
  }

  lastResult.retryAttempts = retryCount;
  return lastResult;
}

// ============================================================================
// Node kinds
// ============================================================================

interface NodeKind {
  /** What the progress event calls the running node; without it there is none */
  label?: (node: WorkflowNode) => string;
  /**
   * What a dry run shows in place of running the node. Every node that has an
   * effect outside the workflow needs it; undefined runs the node after all.
   */
  dryRun?: (ctx: DispatchNodeContext) => Record<string, unknown> | undefined;
  run: (ctx: DispatchNodeContext) => NodeResult | Promise<NodeResult>;
  /** Runs once, without the retries and the timeout of the node */
  once?: boolean;
}

/** Fields of the node with their templates filled in */
const resolved = (ctx: DispatchNodeContext, ...fields: string[]): Record<string, unknown> =>
  resolveTemplates(
    Object.fromEntries(fields.map((field) => [field, nodeDataField(ctx.node, field)])),
    ctx.nodeOutputs,
    ctx.workflow.variables
  );

/** Fields of the node as they are */
const plain = ({ node }: DispatchNodeContext, ...fields: string[]): Record<string, unknown> =>
  Object.fromEntries(fields.map((field) => [field, nodeDataField(node, field)]));

/** A node that only computes something from the outputs before it */
const pure = (
  label: string,
  execute: (
    node: WorkflowNode,
    outputs: Record<string, NodeResult>,
    variables: Record<string, unknown>
  ) => NodeResult | Promise<NodeResult>
): NodeKind => ({
  label: () => label,
  run: ({ node, nodeOutputs, workflow }) => execute(node, nodeOutputs, workflow.variables),
});

/** Saved result-map order may differ from completion order after a restart. */
function latestInput({ node, nodeOutputs, workflow }: DispatchNodeContext): NodeResult | null {
  let latest: NodeResult | null = null;
  let latestTime = -Infinity;
  for (const { source, target, sourceHandle } of workflow.edges) {
    if (target !== node.id) continue;
    const result = nodeOutputs[source];
    if (!result || result.status === 'skipped' || result.output === undefined) continue;
    if (result.branchTaken && result.branchTaken !== sourceHandle) continue;

    // Prefer recorded times. The last incoming edge wins ties, including legacy logs.
    const time = Date.parse(result.completedAt ?? '');
    const completed = Number.isFinite(time) ? time : -Infinity;
    if (completed >= latestTime) {
      latest = result;
      latestTime = completed;
    }
  }
  return latest;
}

/** Pass null for no live input. Only standalone executor calls lack graph context. */
const withUpstreamData = (
  label: string,
  execute: (
    node: WorkflowNode,
    outputs: Record<string, NodeResult>,
    variables: Record<string, unknown>,
    input: NodeResult | null
  ) => NodeResult
): NodeKind => ({
  label: () => label,
  run: (ctx) => execute(ctx.node, ctx.nodeOutputs, ctx.workflow.variables, latestInput(ctx)),
});

const NODE_KINDS: Record<string, NodeKind> = {
  toolNode: {
    label: (node) => (node.data as ToolNodeData).toolName,
    dryRun: ({ node, nodeOutputs, workflow }) =>
      resolveTemplates((node.data as ToolNodeData).toolArgs ?? {}, nodeOutputs, workflow.variables),
    run: ({ node, nodeOutputs, workflow, userId, toolService }) =>
      executeNode(node, nodeOutputs, workflow.variables, userId, toolService),
  },
  llmNode: {
    label: (node) => `llm:${(node.data as LlmNodeData).provider}`,
    dryRun: (ctx) => resolved(ctx, 'userMessage'),
    run: ({ node, nodeOutputs, workflow }) => executeLlmNode(node, nodeOutputs, workflow.variables),
  },
  codeNode: {
    label: (node) => `code:${(node.data as CodeNodeData).language}`,
    dryRun: (ctx) => plain(ctx, 'language', 'code'),
    run: ({ node, nodeOutputs, workflow, userId, toolService }) =>
      executeCodeNode(node, nodeOutputs, workflow.variables, userId, toolService),
  },
  httpRequestNode: {
    label: () => 'httpRequest',
    dryRun: (ctx) => resolved(ctx, 'url', 'method'),
    run: ({ node, nodeOutputs, workflow }) =>
      executeHttpRequestNode(node, nodeOutputs, workflow.variables),
  },
  delayNode: {
    label: () => 'delay',
    dryRun: (ctx) => plain(ctx, 'duration', 'unit'),
    run: ({ node, nodeOutputs, workflow, abortSignal }) =>
      executeDelayNode(node, nodeOutputs, workflow.variables, abortSignal),
  },
  notificationNode: {
    label: () => 'notification',
    dryRun: (ctx) => ({ ...resolved(ctx, 'message'), ...plain(ctx, 'severity') }),
    run: ({ node, nodeOutputs, workflow }) =>
      executeNotificationNode(node, nodeOutputs, workflow.variables),
  },
  dataStoreNode: {
    label: () => 'dataStore',
    dryRun: (ctx) =>
      ['set', 'delete'].includes(nodeDataField(ctx.node, 'operation') as string)
        ? { ...plain(ctx, 'operation', 'namespace'), ...resolved(ctx, 'key', 'value') }
        : undefined,
    run: ({ node, nodeOutputs, workflow }) =>
      executeDataStoreNode(node, nodeOutputs, workflow.variables),
  },
  clawNode: {
    label: () => 'claw',
    dryRun: (ctx) => ({ ...resolved(ctx, 'name', 'mission'), ...plain(ctx, 'mode', 'sandbox') }),
    run: ({ node, nodeOutputs, workflow, userId, abortSignal }) =>
      executeClawNode(node, nodeOutputs, workflow.variables, userId, abortSignal),
  },
  conditionNode: withUpstreamData('condition', (...args) => executeConditionNode(...args)),
  switchNode: withUpstreamData('switch', (...args) => executeSwitchNode(...args)),
  transformerNode: withUpstreamData('transformer', (...args) => executeTransformerNode(...args)),
  schemaValidatorNode: withUpstreamData('schemaValidator', (...args) =>
    executeSchemaValidatorNode(...args)
  ),
  filterNode: pure('filter', (...args) => executeFilterNode(...args)),
  mapNode: pure('map', (...args) => executeMapNode(...args)),
  aggregateNode: pure('aggregate', (...args) => executeAggregateNode(...args)),
  webhookResponseNode: pure('webhookResponse', (...args) => executeWebhookResponseNode(...args)),
  mergeNode: {
    label: () => 'merge',
    run: ({ node, nodeOutputs, workflow }) =>
      executeMergeNode(
        node,
        nodeOutputs,
        workflow.variables,
        workflow.edges
          .filter(({ source, target, sourceHandle }) => {
            if (target !== node.id) return false;
            // A live input can keep the merge running beside an untaken branch.
            const taken = nodeOutputs[source]?.branchTaken;
            return !taken || taken === sourceHandle;
          })
          .map((e) => e.source)
      ),
  },
  forEachNode: {
    label: () => 'forEach',
    run: (ctx) => executeForEachNode(ctx, dispatchNode),
  },
  parallelNode: {
    label: () => 'parallel',
    dryRun: ({ node }) => ({ branchCount: branchCount(node) }),
    run: listBranches,
    once: true,
  },
  stickyNoteNode: {
    run: ({ node }) => ({
      nodeId: node.id,
      status: 'skipped',
      output: null,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 0,
    }),
    once: true,
  },
  approvalNode: {
    label: () => 'approval',
    dryRun: (ctx) => plain(ctx, 'approvalMessage', 'timeoutMinutes'),
    run: pauseForApproval,
    once: true,
  },
  subWorkflowNode: {
    label: (node) => {
      const data = nodeDataRecord(node);
      return `subWorkflow:${data.subWorkflowName ?? data.subWorkflowId ?? 'unknown'}`;
    },
    dryRun: (ctx) =>
      subWorkflowProblem(ctx)
        ? undefined
        : {
            subWorkflowId: nodeDataField(ctx.node, 'subWorkflowId'),
            inputMapping: mappedVariables(ctx),
            depth: ctx.depth + 1,
          },
    run: runSubWorkflow,
  },
};

/** Whether dispatchNode runs this type. Triggers and error handlers are not run as nodes. */
export function canDispatch(type: string): boolean {
  return Object.hasOwn(NODE_KINDS, type);
}

/** Runs one node. Throws only when the run is cancelled or waits for an approval. */
export async function dispatchNode(ctx: DispatchNodeContext): Promise<NodeResult> {
  const { node, abortSignal, onProgress, dryRun } = ctx;
  const type = node.type || 'toolNode';
  if (!canDispatch(type)) return errorResult(node.id, `Unknown node type "${type}"`);
  const kind = NODE_KINDS[type]!;

  if (kind.label) onProgress?.({ type: 'node_start', nodeId: node.id, toolName: kind.label(node) });
  if (dryRun) {
    const args = kind.dryRun?.(ctx);
    if (args) return dryRunResult(node, args);
  }
  if (abortSignal.aborted) throw new Error('Workflow execution cancelled');
  if (kind.once) return kind.run(ctx);
  if (type === 'forEachNode') {
    const children = ctx.loopProgress?.children;
    const loopProgress = children?.get(node.id) ?? {
      results: [],
      errors: [],
      successful: new Map(),
      children: new Map(),
      pendingWrite: false,
    };
    children?.set(node.id, loopProgress);
    ctx = { ...ctx, loopProgress };
  }
  const execute =
    type === 'subWorkflowNode'
      ? childAttempts(ctx)
      : async (signal: AbortSignal) =>
          kind.run(signal === abortSignal ? ctx : { ...ctx, abortSignal: signal });
  return executeWithRetryAndTimeout(node, execute, abortSignal, onProgress);
}

// ============================================================================
// Nodes that belong to the engine itself
// ============================================================================

function branchCount(node: WorkflowNode): number {
  return (nodeDataField(node, 'branchCount') as number) || 2;
}

/** The branches run side by side by themselves: their nodes are on the same level. */
function listBranches({ node, workflow }: DispatchNodeContext): NodeResult {
  const count = branchCount(node);
  const branches = Object.fromEntries(
    Array.from({ length: count }, (_, i) => {
      const targets = workflow.edges
        .filter((e) => e.source === node.id && e.sourceHandle === `branch-${i}`)
        .map((e) => e.target);
      return [`branch-${i}`, { targets }];
    })
  );
  const now = new Date().toISOString();
  return {
    nodeId: node.id,
    status: 'success',
    output: { branches, branchCount: count },
    durationMs: 0,
    startedAt: now,
    completedAt: now,
  };
}

/** Stores the open approval and stops the run by throwing ApprovalPauseError. */
async function pauseForApproval(ctx: DispatchNodeContext): Promise<never> {
  const { node, nodeOutputs, userId, onProgress, repo, logId, workflowId } = ctx;
  const data = nodeDataRecord(node);
  const timeoutMinutes = typeof data.timeoutMinutes === 'number' ? data.timeoutMinutes : 0;
  const approval = await createWorkflowApprovalsRepository(userId).create({
    workflowLogId: logId,
    workflowId,
    nodeId: node.id,
    context: {
      approvalMessage: data.approvalMessage,
      nodeLabel: data.label,
      completedNodes: Object.keys(nodeOutputs).length,
    },
    message: (data.approvalMessage as string) ?? undefined,
    expiresAt: timeoutMinutes ? new Date(Date.now() + timeoutMinutes * 60_000) : undefined,
  });

  const output = { approvalId: approval.id, status: 'awaiting_approval' };
  nodeOutputs[node.id] = {
    nodeId: node.id,
    status: 'running',
    output,
    startedAt: new Date().toISOString(),
  };
  await repo.updateLog(logId, {
    status: 'awaiting_approval',
    nodeResults: nodeOutputs,
    durationMs: ctx.elapsedMs?.(),
  });
  // Best effort: the approval is stored, an open page only learns of it later.
  try {
    const { wsGateway } = await import('../../ws/server.js');
    wsGateway.broadcast('approval:required', {
      approvalId: approval.id,
      workflowId,
      nodeId: node.id,
    });
  } catch {
    // WebSocket unavailable
  }
  // A disconnected listener cannot undo the pause or prevent the next notification.
  const notify = async (event: WorkflowProgressEvent) => {
    try {
      await onProgress?.(event);
    } catch {
      // The persisted log is authoritative.
    }
  };
  void notify({ type: 'node_complete', nodeId: node.id, status: 'running', output });
  void notify({ type: 'done', logId, logStatus: 'awaiting_approval' });
  throw new ApprovalPauseError(approval.id);
}

/**
 * Hard limit whatever the node asks for. A workflow that calls itself is
 * stopped by its lock, but A→B→A is not and would go on to the depth asked.
 */
const MAX_SUBWORKFLOW_DEPTH = 10;

function subWorkflowProblem({ node, depth }: DispatchNodeContext): string | null {
  const { subWorkflowId, maxDepth } = nodeDataRecord(node);
  if (!subWorkflowId) return 'Sub-workflow node has no target workflow configured';
  const limit = Math.min(
    Math.max(1, typeof maxDepth === 'number' ? maxDepth : 5),
    MAX_SUBWORKFLOW_DEPTH
  );
  return depth >= limit
    ? `Max sub-workflow depth ${limit} exceeded (current depth: ${depth})`
    : null;
}

function mappedVariables({
  node,
  nodeOutputs,
  workflow,
}: DispatchNodeContext): Record<string, unknown> {
  const mapping = (nodeDataField(node, 'inputMapping') ?? {}) as Record<string, string>;
  return resolveTemplates(mapping, nodeOutputs, workflow.variables);
}

/** Only this dispatch's retries share the child. An expired lookup that never
 * acquired the lock cannot prevent the next attempt from starting. */
function childAttempts(ctx: DispatchNodeContext) {
  let acquired = false;
  let previous: Promise<NodeResult> | undefined;
  return async (signal: AbortSignal): Promise<NodeResult> => {
    if (acquired && previous) {
      // The retry's timeout includes this wait. A late release must not launch
      // a replacement once the retry has expired or its parent was cancelled.
      const settled = await new Promise<NodeResult | undefined>((resolve) => {
        const abort = () => resolve(undefined);
        const finish = (result?: NodeResult) => {
          signal.removeEventListener('abort', abort);
          resolve(result);
        };
        signal.addEventListener('abort', abort, { once: true });
        previous!.then(finish, () => finish());
      });
      if (signal.aborted) throw new Error('Workflow execution cancelled');
      if (settled?.status === 'success') return settled;
    }
    acquired = false;
    previous = runSubWorkflow({ ...ctx, abortSignal: signal }, () => {
      acquired = true;
    });
    return previous;
  };
}

async function runSubWorkflow(
  ctx: DispatchNodeContext,
  onAcquired?: () => void
): Promise<NodeResult> {
  const { node, userId, depth, subWorkflows } = ctx;
  const startedAt = Date.now();
  const problem = subWorkflowProblem(ctx);
  if (problem) return errorResult(node.id, problem, startedAt);
  if (!subWorkflows) return errorResult(node.id, 'Sub-workflows cannot run here', startedAt);

  const id = nodeDataField(node, 'subWorkflowId') as string;
  const variables = mappedVariables(ctx);
  // The saved result map loses execution order. Remember the last completion
  // for steps that finish within the same millisecond.
  let lastObserved: string | undefined;
  const options = { variables, depth: depth + 1, signal: ctx.abortSignal, onAcquired };
  const log = await subWorkflows.execute(id, userId, options, (event) => {
    if (
      event.type === 'node_complete' &&
      event.status === 'success' &&
      event.output !== undefined
    ) {
      lastObserved = event.nodeId;
    }
  });
  if (log.status !== 'completed') {
    const reason =
      log.status === 'awaiting_approval'
        ? 'Sub-workflow waits for an approval, which only a workflow of its own can do'
        : (log.error ?? `Sub-workflow ${log.status}`);
    return { ...errorResult(node.id, reason, startedAt), resolvedArgs: variables };
  }
  let latest: NodeResult | undefined;
  let latestTime = -Infinity;
  for (const [key, result] of Object.entries(log.nodeResults)) {
    if (result.status !== 'success' || result.output === undefined) continue;
    // An output alias is another key for the same step, not a later completion.
    if (key !== result.nodeId && Object.hasOwn(log.nodeResults, result.nodeId)) continue;
    const time = Date.parse(result.completedAt ?? '');
    const completed = Number.isFinite(time) ? time : -Infinity;
    if (completed < latestTime) continue;
    if (completed === latestTime && latest && latest.nodeId === lastObserved) continue;
    latest = result;
    latestTime = completed;
  }
  return {
    nodeId: node.id,
    status: 'success',
    output: latest?.output ?? null,
    resolvedArgs: variables,
    startedAt: new Date(startedAt).toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
  };
}
