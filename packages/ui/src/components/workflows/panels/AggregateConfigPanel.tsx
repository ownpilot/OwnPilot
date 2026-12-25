/** Calculates one result from an array, such as a sum or groups. */

import { BarChart } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { SelectField, TextField, toOptions } from '../panel-fields';

const OPERATIONS = toOptions(['sum', 'count', 'avg', 'min', 'max', 'groupBy', 'flatten', 'unique']);

interface AggregateNodeData {
  arrayExpression: string;
  operation: string;
  field: string;
}

export function AggregateConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<AggregateNodeData>(props);

  return (
    <NodePanel {...props} title="Aggregate" icon={BarChart} color="amber">
      <TextField
        label="Array Expression"
        value={data.arrayExpression}
        onChange={(arrayExpression) => set({ arrayExpression })}
        placeholder="{{node_1.output.items}}"
        upstreamNodes={props.upstreamNodes}
      />
      <SelectField
        label="Operation"
        value={data.operation ?? 'sum'}
        onChange={(operation) => set({ operation })}
        options={OPERATIONS}
      />
      <TextField
        label="Field"
        value={data.field}
        onChange={(field) => set({ field: field || undefined })}
        placeholder="e.g. price, name"
        note="Object field to operate on"
      />
    </NodePanel>
  );
}
