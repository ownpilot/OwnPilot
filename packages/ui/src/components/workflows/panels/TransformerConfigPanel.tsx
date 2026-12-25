/** Changes data with a JavaScript expression. */

import { RefreshCw } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { Presets, TextField } from '../panel-fields';
import type { TransformerNodeData } from '../TransformerNode';

const PRESETS = [
  'data.items.map(i => i.name)',
  'data.items.filter(i => i.active)',
  'JSON.parse(data)',
  "data.split('\\n')",
];

export function TransformerConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<TransformerNodeData>(props);

  const { expression = '' } = data;

  return (
    <NodePanel
      {...props}
      title="Transform"
      icon={RefreshCw}
      color="amber"
      descriptionPlaceholder="Optional: what does this transformation do?"
      retry
      onInsert={(template) => set({ expression: expression + template })}
      deleteLabel="Delete Transformer"
    >
      <TextField
        label="Expression"
        hint="JS — transforms data"
        value={expression}
        onChange={(next) => set({ expression: next })}
        placeholder="data.items.filter(i => i.active).map(i => i.name)"
        rows={4}
        mono
        note="data = last upstream output. Also access by node ID: node_1"
      />
      <Presets
        label="Quick Transforms"
        presets={PRESETS}
        value={expression}
        onPick={(preset) => set({ expression: preset })}
        color="amber"
      />
    </NodePanel>
  );
}
