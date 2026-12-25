/** Picks the true or the false branch. */

import { GitBranch } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { Field, Presets, TextField } from '../panel-fields';
import { Badge } from '../NodePanel';
import type { ConditionNodeData } from '../ConditionNode';

const PRESETS = ['node_1 !== null', 'node_1 > 0', 'node_1.length > 0', "node_1 === 'value'"];

export function ConditionConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<ConditionNodeData>(props);

  const { expression = '', branchTaken } = data;

  return (
    <NodePanel
      {...props}
      title="Condition"
      icon={GitBranch}
      color="emerald"
      descriptionPlaceholder="Optional: what does this condition check?"
      retry
      onInsert={(template) => set({ expression: expression + template })}
      resultDetails={
        branchTaken && (
          <Field label="Branch Taken">
            <Badge
              className={
                branchTaken === 'true' ? 'bg-success/10 text-success' : 'bg-error/10 text-error'
              }
            >
              {branchTaken === 'true' ? 'True' : 'False'}
            </Badge>
          </Field>
        )
      }
      deleteLabel="Delete Condition"
    >
      <TextField
        label="Expression"
        hint="JS — returns truthy/falsy"
        value={expression}
        onChange={(next) => set({ expression: next })}
        placeholder="node_1 > 10 || node_2.status === 'ok'"
        rows={3}
        mono
        note="Access upstream data by node ID: node_1, node_2.field"
      />
      <Presets
        label="Quick Expressions"
        presets={PRESETS}
        value={expression}
        onPick={(preset) => set({ expression: preset })}
        color="emerald"
      />
    </NodePanel>
  );
}
