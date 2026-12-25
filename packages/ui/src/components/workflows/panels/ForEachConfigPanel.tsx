/** Runs the nodes of its body once for every item of an array. */

import { RefreshCw } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { Field, NumberField, Presets, SelectField, TextField } from '../panel-fields';
import { Badge } from '../NodePanel';
import type { ForEachNodeData } from '../ForEachNode';

const PRESETS = ['{{node_1.output}}', '{{node_1.output.items}}', '{{node_1.output.data}}'];

const ERROR_MODES = [
  { value: 'stop', label: 'Stop on first error' },
  { value: 'continue', label: 'Continue (collect errors)' },
] as const;

export function ForEachConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<ForEachNodeData>(props);

  const { arrayExpression = '', itemVariable } = data;
  const output = data.executionOutput as { completedIterations?: number; count?: number } | null;

  return (
    <NodePanel
      {...props}
      title="ForEach"
      icon={RefreshCw}
      color="sky"
      descriptionPlaceholder="What does this loop do?"
      retry
      onInsert={(template) => set({ arrayExpression: arrayExpression + template })}
      resultDetails={
        output && (
          <Field label="Iterations">
            <Badge className="bg-sky-500/20 text-sky-600 dark:text-sky-400">
              {`${output.completedIterations ?? 0} / ${output.count ?? 0} items`}
            </Badge>
          </Field>
        )
      }
      deleteLabel="Delete ForEach"
    >
      <TextField
        label="Array to Iterate"
        hint="template expression"
        value={arrayExpression}
        onChange={(next) => set({ arrayExpression: next })}
        placeholder="{{node_1.output}} or {{node_1.output.items}}"
        rows={2}
        mono
        note="Use {{nodeId.output}} to reference upstream data"
        upstreamNodes={props.upstreamNodes}
      />
      <Presets
        label="Quick Templates"
        presets={PRESETS}
        value={arrayExpression}
        onPick={(preset) => set({ arrayExpression: preset })}
        color="sky"
      />
      <TextField
        label="Item Variable Name"
        hint="optional alias"
        value={itemVariable}
        onChange={(name) => set({ itemVariable: name || undefined })}
        placeholder="e.g., issue, task, email"
        note={itemVariable && `Body nodes can use {{${itemVariable}}} for the current item`}
      />
      <NumberField
        label="Max Iterations"
        hint="safety limit"
        value={data.maxIterations ?? 100}
        onChange={(maxIterations) => set({ maxIterations })}
        min={1}
        max={1000}
      />
      <SelectField
        label="On Error"
        value={data.onError ?? 'stop'}
        onChange={(onError) => set({ onError })}
        options={ERROR_MODES}
      />
    </NodePanel>
  );
}
