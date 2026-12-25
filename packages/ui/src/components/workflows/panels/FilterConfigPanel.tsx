/** Keeps the items of an array that match a condition. */

import { Filter } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { TextField } from '../panel-fields';

interface FilterNodeData {
  arrayExpression: string;
  condition: string;
}

export function FilterConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<FilterNodeData>(props);

  return (
    <NodePanel {...props} title="Filter" icon={Filter} color="emerald" retry>
      <TextField
        label="Array Expression"
        value={data.arrayExpression}
        onChange={(arrayExpression) => set({ arrayExpression })}
        placeholder="{{node_1.output.items}}"
        upstreamNodes={props.upstreamNodes}
      />
      <TextField
        label="Condition"
        value={data.condition}
        onChange={(condition) => set({ condition })}
        placeholder="item.status === 'active'"
        rows={3}
        mono
        note="Use item and index variables"
      />
    </NodePanel>
  );
}
