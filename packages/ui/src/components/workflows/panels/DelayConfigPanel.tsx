/** Waits before the workflow goes on. */

import { Clock } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { SelectField, TextField, toOptions } from '../panel-fields';
import type { NodeExecutionStatus } from '../../../api/types';

type DelayUnit = 'seconds' | 'minutes' | 'hours';

export interface DelayNodeData {
  label?: string;
  duration?: string;
  unit?: DelayUnit;
  description?: string;
  executionStatus?: NodeExecutionStatus;
  executionDuration?: number;
  executionOutput?: unknown;
  executionError?: string;
  retryAttempts?: number;
}

const UNITS = toOptions(['seconds', 'minutes', 'hours']);

export function DelayConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<DelayNodeData>(props);

  const { duration = '' } = data;

  return (
    <NodePanel
      {...props}
      title="Delay"
      icon={Clock}
      color="violet"
      descriptionPlaceholder="Optional: why is this delay needed?"
      onInsert={(template) => set({ duration: duration + template })}
      deleteLabel="Delete Delay"
    >
      <TextField
        label="Duration"
        hint="supports {{templates}}"
        value={duration}
        onChange={(next) => set({ duration: next })}
        placeholder="5 or {{node_1.output.wait}}"
        mono
        note="Enter a numeric value or a template expression that resolves to a number."
      />
      <SelectField
        label="Unit"
        value={data.unit ?? 'seconds'}
        onChange={(unit) => set({ unit })}
        options={UNITS}
      />
    </NodePanel>
  );
}
