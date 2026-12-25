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
  workflowId: string;
  /** How many workflows this one is nested in */
  depth: number;
  subWorkflows?: SubWorkflowRunner;
}

export interface SubWorkflowRunner {
  execute(
    workflowId: string,
    userId: string,
    options: { variables: Record<string, unknown>; depth: number }
  ): Promise<WorkflowLog>;
  cancel(workflowId: string): void;
}

/**
 * The runs that this process is working on, by log id. A queued node job finds
 * the cancel signal and the progress listener of its run here.
 */
export const liveRuns = new Map<string, Pick<DispatchNodeContext, 'abortSignal' | 'onProgress'>>();
