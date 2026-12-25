/** Runs when a node before it fails. */

import { ShieldAlert } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { CheckboxField } from '../panel-fields';
import type { NodeExecutionStatus } from '../../../api/types';

export interface ErrorHandlerNodeData {
  label?: string;
  description?: string;
  continueOnSuccess?: boolean;
  executionStatus?: NodeExecutionStatus;
  executionDuration?: number;
  executionOutput?: unknown;
  executionError?: string;
  retryAttempts?: number;
}

export function ErrorHandlerConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<ErrorHandlerNodeData>(props);

  return (
    <NodePanel
      {...props}
      title="Error Handler"
      icon={ShieldAlert}
      color="red"
      descriptionPlaceholder="What should happen when a node fails?"
      deleteLabel="Delete Error Handler"
    >
      <CheckboxField
        label="Continue on Success"
        note="When the error handler succeeds, continue executing downstream nodes of the failed node"
        checked={data.continueOnSuccess ?? false}
        onChange={(continueOnSuccess) => set({ continueOnSuccess })}
      />
    </NodePanel>
  );
}
