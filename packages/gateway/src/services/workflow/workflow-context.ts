/**
 * Everything a node needs to run, whoever runs it: the level loop, a queued
 * job or a ForEach loop.
 */

import type { IToolService } from '@ownpilot/core/services';
import type {
  createWorkflowsRepository,
  NodeResult,
  WorkflowEdge,
  WorkflowLog,
  WorkflowNode,
} from '../../db/repositories/workflows/index.js';
import type { WorkflowProgressEvent } from './types.js';

export interface LoopProgress {
  items?: unknown[];
  results: unknown[];
  errors: Array<{ index: number; error: string }>;
  successful: Map<string, NodeResult>;
  children: Map<string, LoopProgress>;
  pendingWrite: boolean;
}

export interface DispatchNodeContext {
  node: WorkflowNode;
  nodeOutputs: Record<string, NodeResult>;
  workflow: { variables: Record<string, unknown>; edges: WorkflowEdge[] };
  nodeMap: Map<string, WorkflowNode>;
  userId: string;
  toolService: IToolService;
  abortSignal: AbortSignal;
  onProgress?: (event: WorkflowProgressEvent) => void;
  dryRun: boolean;
  repo: Pick<ReturnType<typeof createWorkflowsRepository>, 'updateLog'>;
  logId: string;
  /** Active run time across execution segments, excluding approval waits. */
  elapsedMs?: () => number;
  workflowId: string;
  /** How many workflows this one is nested in */
  depth: number;
  subWorkflows?: SubWorkflowRunner;
  /** Private to one ForEach dispatch, shared only by its retry attempts. */
  loopProgress?: LoopProgress;
}

export interface SubWorkflowRunner {
  execute(
    workflowId: string,
    userId: string,
    options: {
      variables: Record<string, unknown>;
      depth: number;
      signal: AbortSignal;
      onAcquired?: () => void;
    },
    onProgress?: (event: WorkflowProgressEvent) => void
  ): Promise<WorkflowLog>;
}

/**
 * The runs that this process is working on, by log id. A queued node job finds
 * the cancel signal and the progress listener of its run here.
 */
export const liveRuns = new Map<string, Pick<DispatchNodeContext, 'abortSignal' | 'onProgress'>>();
