/** Reads and writes values that outlive the run. */

import { Database } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { SelectField, TextField, toOptions } from '../panel-fields';

const OPERATIONS = toOptions(['get', 'set', 'delete', 'list', 'has']);

interface DataStoreNodeData {
  operation: string;
  key: string;
  value: string;
  namespace: string;
}

export function DataStoreConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<DataStoreNodeData>(props);

  const operation = data.operation ?? 'get';

  return (
    <NodePanel {...props} title="Data Store" icon={Database} color="cyan">
      <SelectField
        label="Operation"
        value={operation}
        onChange={(next) => set({ operation: next })}
        options={OPERATIONS}
      />
      {operation !== 'list' && (
        <TextField
          label="Key"
          value={data.key}
          onChange={(key) => set({ key })}
          placeholder="my_key or {{node_1.output.id}}"
          note="Supports {{template}} expressions"
        />
      )}
      {operation === 'set' && (
        <TextField
          label="Value"
          value={data.value}
          onChange={(value) => set({ value })}
          placeholder="Value to store... Supports {{template}} expressions"
          rows={3}
        />
      )}
      <TextField
        label="Namespace"
        value={data.namespace}
        onChange={(namespace) => set({ namespace: namespace || undefined })}
        placeholder="default"
      />
    </NodePanel>
  );
}
