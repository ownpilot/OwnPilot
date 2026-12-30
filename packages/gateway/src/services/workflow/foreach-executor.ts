/**
 * Runs the body of a ForEach node once for each item. The body has everything
 * that is reached from the "each" handle and not from the "done" handle.
 */

import type {
  ForEachNodeData,
  NodeResult,
  WorkflowNode,
} from '../../db/repositories/workflows/index.js';
import { getErrorMessage } from '../../utils/common.js';
import { getLog } from '../log.js';
import { getForEachBodyNodes, topologicalSort } from './dag-utils.js';
import { nodeDataField } from './node-data.js';
import { errorResult, loopBodyNodes, nodesSkippedBy, skippedResult } from './node-outcome.js';
import { resolveTemplates } from './template-resolver.js';
import type { DispatchNodeContext } from './workflow-context.js';

const log = getLog('ForEachExecutor');

const DEFAULT_MAX_ITERATIONS = 100;

export async function executeForEachNode(
  ctx: DispatchNodeContext,
  runNode: (ctx: DispatchNodeContext) => Promise<NodeResult>
): Promise<NodeResult> {
  const { node, nodeOutputs, workflow, nodeMap, abortSignal, onProgress, dryRun } = ctx;
  const startedAt = Date.now();
  const data = node.data as ForEachNodeData;
  const stopOnError = (data.onError ?? 'stop') === 'stop';

  const done = (result: Partial<NodeResult>): NodeResult => ({
    nodeId: node.id,
    status: 'success',
    durationMs: Date.now() - startedAt,
    startedAt: new Date(startedAt).toISOString(),
    completedAt: new Date().toISOString(),
    ...result,
  });
  const cancelIfAborted = () => {
    if (abortSignal.aborted) throw new Error('Workflow execution cancelled');
  };

  try {
    const progress = ctx.loopProgress;
    const all =
      progress?.items ??
      resolveTemplates({ items: data.arrayExpression }, nodeOutputs, workflow.variables).items;
    if (!Array.isArray(all)) {
      // In a dry run the node before it may not have produced the list.
      if (dryRun) return done({ output: { dryRun: true, type: node.type } });
      return errorResult(
        node.id,
        `ForEach: expression must return an array (got ${typeof all})`,
        startedAt
      );
    }
    const maxIterations = data.maxIterations ?? DEFAULT_MAX_ITERATIONS;
    const items = progress?.items ?? all.slice(0, maxIterations);
    if (progress) progress.items = items;
    if (all.length > maxIterations) {
      log.warn(`ForEach ${node.id}: truncated ${all.length} items to ${maxIterations}`);
    }

    const { bodyNodes: body } = getForEachBodyNodes(node.id, workflow.edges);
    const edges = workflow.edges.filter((e) => body.has(e.source) && body.has(e.target));
    const nodes = [...body].map((id) => nodeMap.get(id)).filter((n): n is WorkflowNode => !!n);
    // A loop in the body runs its own body.
    const inner = loopBodyNodes(nodes, workflow.edges);
    const levels = topologicalSort(
      nodes.filter((n) => !inner.has(n.id)),
      edges
    );

    const aliases = new Map<string, string>();
    for (const bodyNode of nodes) {
      const alias = nodeDataField(bodyNode, 'outputAlias');
      if (typeof alias === 'string' && alias.trim() && !nodeMap.has(alias.trim())) {
        aliases.set(bodyNode.id, alias.trim());
      }
    }
    const store = (id: string, result: NodeResult) => {
      nodeOutputs[id] = result;
      const alias = aliases.get(id);
      if (alias) nodeOutputs[alias] = result;
    };
    const skip = (id: string) => {
      store(id, skippedResult(id));
      onProgress?.({ type: 'node_complete', nodeId: id, status: 'skipped' });
    };

    if (items.length === 0) {
      body.forEach(skip);
      return done({
        output: { results: [], count: 0, items: [] },
        iterationCount: 0,
        totalItems: 0,
      });
    }

    let results = progress?.results ?? [];
    let errors = progress?.errors ?? [];
    const checkpoint = async () => {
      cancelIfAborted();
      await ctx.repo.updateLog(ctx.logId, { nodeResults: nodeOutputs });
      cancelIfAborted();
      if (progress) progress.pendingWrite = false;
    };
    // The body and its completion notification already succeeded before this write.
    if (progress?.pendingWrite) await checkpoint();

    for (let index = results.length; index < items.length; index++) {
      const item = items[index];
      cancelIfAborted();
      // Nothing of the iteration before may decide what runs in this one.
      for (const alias of aliases.values()) delete nodeOutputs[alias];
      for (const id of body) {
        // A completed inner loop will not run again to restore its body aliases.
        const saved = inner.has(id) && progress?.successful.get(id);
        if (saved) store(id, saved);
        else delete nodeOutputs[id];
      }
      onProgress?.({
        type: 'foreach_iteration_start',
        nodeId: node.id,
        iterationIndex: index,
        iterationTotal: items.length,
      });
      // 'running': a run that is interrupted now repeats the loop.
      nodeOutputs[node.id] = {
        nodeId: node.id,
        status: 'running',
        output: { item, index, items, count: items.length },
        iterationCount: index + 1,
        totalItems: items.length,
        startedAt: new Date(startedAt).toISOString(),
      };
      const variables = { ...workflow.variables };
      if (data.itemVariable) {
        variables[data.itemVariable] = item;
        variables[`${data.itemVariable}_index`] = index;
      }

      let iterationError: string | undefined;
      const untaken: typeof edges = [];
      const runBodyNode = async (id: string): Promise<void> => {
        const bodyNode = nodeMap.get(id)!;
        const saved = progress?.successful.get(id);
        if (saved) {
          store(id, saved);
          for (const skipId of nodesSkippedBy(bodyNode, saved, edges, untaken)) {
            if (!nodeOutputs[skipId]) store(skipId, skippedResult(skipId));
          }
          return;
        }
        let result: NodeResult;
        try {
          result =
            bodyNode.type === 'approvalNode'
              ? errorResult(id, 'An approval cannot wait inside a loop')
              : await runNode({ ...ctx, node: bodyNode, workflow: { ...workflow, variables } });
        } catch (error) {
          result = errorResult(id, getErrorMessage(error, 'Unexpected error'));
        }
        // A cancelled or timed-out attempt no longer owns the shared outputs.
        if (abortSignal.aborted) return;
        store(id, result);
        if (progress && result.status === 'success') {
          progress.successful.set(id, result);
          if (bodyNode.type === 'forEachNode') {
            for (const childId of getForEachBodyNodes(id, workflow.edges).bodyNodes) {
              const child = nodeOutputs[childId];
              if (child) progress.successful.set(childId, child);
            }
          }
        }
        if (result.status === 'error') {
          iterationError = result.error || 'Node execution failed';
          onProgress?.({ type: 'node_error', nodeId: id, error: iterationError });
        } else {
          onProgress?.({
            type: 'node_complete',
            nodeId: id,
            status: result.status,
            output: result.output,
            durationMs: result.durationMs,
            branchTaken: result.branchTaken,
          });
        }
        for (const skipId of nodesSkippedBy(bodyNode, result, edges, untaken)) {
          if (!nodeOutputs[skipId]) skip(skipId);
        }
      };

      let lastNodeId: string | undefined;
      for (const level of levels) {
        cancelIfAborted();
        const active = level.filter((id) => !nodeOutputs[id]);
        await Promise.all(active.map(runBodyNode));
        cancelIfAborted();
        // Preserve graph order among parallel nodes, ignoring untaken branches.
        lastNodeId = active.at(-1) ?? lastNodeId;
        if (iterationError && stopOnError) break;
      }

      const output = lastNodeId ? nodeOutputs[lastNodeId]?.output : item;
      if (iterationError && stopOnError) {
        // Keep the failed slot in this attempt's report, but leave it open for retry.
        results = [...results, output];
        errors = [{ index, error: iterationError }];
        break;
      }
      results.push(output);
      progress?.successful.clear();
      progress?.children.clear();
      if (iterationError) {
        errors.push({ index, error: iterationError });
      }
      onProgress?.({
        type: 'foreach_iteration_complete',
        nodeId: node.id,
        iterationIndex: index,
        iterationTotal: items.length,
      });
      if (progress) progress.pendingWrite = true;
      await checkpoint();
    }

    return done({
      status: errors.length > 0 && stopOnError ? 'error' : 'success',
      output: {
        results,
        count: items.length,
        items,
        errors: errors.length > 0 ? errors : undefined,
        completedIterations: results.length,
      },
      iterationCount: results.length,
      totalItems: items.length,
      error: errors.length > 0 ? `${errors.length} iteration(s) failed` : undefined,
    });
  } catch (error) {
    return errorResult(node.id, getErrorMessage(error, 'ForEach execution failed'), startedAt);
  }
}
