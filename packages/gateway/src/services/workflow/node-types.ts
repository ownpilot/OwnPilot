/**
 * Canonical workflow canvas node-type whitelist.
 *
 * Shared by route-level semantic validation (reject unknown types at save
 * time) and the execution dispatcher (refuse unknown types at run time
 * instead of silently executing them as tool nodes).
 *
 * When adding a node type, also update:
 * - NODE_KINDS in workflow-dispatch.ts, with a dryRun if it has effects
 * - validateWorkflowSemantics() in routes/workflow/index.ts (required fields)
 * - copilot-prompt.ts (LLM documentation)
 * - UI: nodeTypes registry, converter, serializers, palettes, config panel
 */
export const WORKFLOW_NODE_TYPES: ReadonlySet<string> = new Set([
  'toolNode',
  'triggerNode',
  'llmNode',
  'conditionNode',
  'codeNode',
  'transformerNode',
  'forEachNode',
  'httpRequestNode',
  'delayNode',
  'switchNode',
  'errorHandlerNode',
  'subWorkflowNode',
  'approvalNode',
  'stickyNoteNode',
  'notificationNode',
  'parallelNode',
  'mergeNode',
  'dataStoreNode',
  'schemaValidatorNode',
  'filterNode',
  'mapNode',
  'aggregateNode',
  'webhookResponseNode',
  'clawNode',
]);

/**
 * Node types that run in the engine itself instead of as a queued job: they
 * steer the run, or need what only the engine has.
 */
export const SYNC_ONLY_NODE_TYPES: ReadonlySet<string> = new Set([
  'forEachNode',
  'errorHandlerNode',
  'triggerNode',
  'stickyNoteNode',
  'approvalNode',
  'parallelNode',
  'subWorkflowNode',
  // Starts an agent and may wait for it much longer than a job should take.
  'clawNode',
]);
