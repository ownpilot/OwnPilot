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
    const { items: all } = resolveTemplates(
      { items: data.arrayExpression },
      nodeOutputs,
      workflow.variables
    );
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
    const items = all.slice(0, maxIterations);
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

    const skip = (id: string) => {
      nodeOutputs[id] = skippedResult(id);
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

    const results: unknown[] = [];
    const errors: Array<{ index: number; error: string }> = [];

    for (const [index, item] of items.entries()) {
      cancelIfAborted();
      // Nothing of the iteration before may decide what runs in this one.
      for (const id of body) delete nodeOutputs[id];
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
      const runBodyNode = async (id: string): Promise<void> => {
        const bodyNode = nodeMap.get(id)!;
        let result: NodeResult;
        try {
          result =
            bodyNode.type === 'approvalNode'
              ? errorResult(id, 'An approval cannot wait inside a loop')
              : await runNode({ ...ctx, node: bodyNode, workflow: { ...workflow, variables } });
        } catch (error) {
          result = errorResult(id, getErrorMessage(error, 'Unexpected error'));
        }
        nodeOutputs[id] = result;
        if (result.status === 'error') {
          iterationError = result.error;
          onProgress?.({ type: 'node_error', nodeId: id, error: result.error });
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
        for (const skipId of nodesSkippedBy(bodyNode, result, edges)) {
          if (!nodeOutputs[skipId]) skip(skipId);
        }
      };

      for (const level of levels) {
        cancelIfAborted();
        await Promise.all(level.filter((id) => !nodeOutputs[id]).map(runBodyNode));
        if (iterationError && stopOnError) break;
      }

      // The result of an iteration is the output of the last node of the body.
      const lastNodeId = levels.at(-1)?.at(-1);
      results.push(lastNodeId ? nodeOutputs[lastNodeId]?.output : item);
      if (iterationError) {
        errors.push({ index, error: iterationError });
        if (stopOnError) break;
      }
      onProgress?.({
        type: 'foreach_iteration_complete',
        nodeId: node.id,
        iterationIndex: index,
        iterationTotal: items.length,
      });
      await ctx.repo.updateLog(ctx.logId, { nodeResults: nodeOutputs });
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
