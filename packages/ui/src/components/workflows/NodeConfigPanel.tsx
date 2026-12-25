/** The right panel of the workflow editor: shows the config panel of the selected node. */

import type { ComponentType } from 'react';
import type { NodeConfigPanelProps } from './NodePanel';
import {
  ToolConfigPanel,
  TriggerConfigPanel,
  LlmConfigPanel,
  ConditionConfigPanel,
  CodeConfigPanel,
  TransformerConfigPanel,
  ForEachConfigPanel,
  HttpRequestConfigPanel,
  DelayConfigPanel,
  SwitchConfigPanel,
  ErrorHandlerConfigPanel,
  SubWorkflowConfigPanel,
  ApprovalConfigPanel,
  StickyNoteConfigPanel,
  NotificationConfigPanel,
  ParallelConfigPanel,
  MergeConfigPanel,
  DataStoreConfigPanel,
  SchemaValidatorConfigPanel,
  FilterConfigPanel,
  MapConfigPanel,
  AggregateConfigPanel,
  WebhookResponseConfigPanel,
  ClawConfigPanel,
} from './panels';

const PANELS: Record<string, ComponentType<NodeConfigPanelProps>> = {
  triggerNode: TriggerConfigPanel,
  llmNode: LlmConfigPanel,
  conditionNode: ConditionConfigPanel,
  codeNode: CodeConfigPanel,
  transformerNode: TransformerConfigPanel,
  forEachNode: ForEachConfigPanel,
  httpRequestNode: HttpRequestConfigPanel,
  delayNode: DelayConfigPanel,
  switchNode: SwitchConfigPanel,
  errorHandlerNode: ErrorHandlerConfigPanel,
  subWorkflowNode: SubWorkflowConfigPanel,
  approvalNode: ApprovalConfigPanel,
  stickyNoteNode: StickyNoteConfigPanel,
  notificationNode: NotificationConfigPanel,
  parallelNode: ParallelConfigPanel,
  mergeNode: MergeConfigPanel,
  dataStoreNode: DataStoreConfigPanel,
  schemaValidatorNode: SchemaValidatorConfigPanel,
  filterNode: FilterConfigPanel,
  mapNode: MapConfigPanel,
  aggregateNode: AggregateConfigPanel,
  webhookResponseNode: WebhookResponseConfigPanel,
  clawNode: ClawConfigPanel,
};

/** The key gives every node its own panel: what is typed for one never shows up in another. */
export function NodeConfigPanel(props: NodeConfigPanelProps) {
  const Panel = PANELS[props.node.type ?? ''] ?? ToolConfigPanel;
  return <Panel key={props.node.id} {...props} />;
}
