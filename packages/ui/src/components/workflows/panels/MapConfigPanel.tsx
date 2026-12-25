/** Turns every item of an array into another value. */

import { Repeat } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { TextField } from '../panel-fields';

interface MapNodeData {
  arrayExpression: string;
  expression: string;
}

export function MapConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<MapNodeData>(props);

  return (
    <NodePanel {...props} title="Map" icon={Repeat} color="sky" retry>
      <TextField
        label="Array Expression"
        value={data.arrayExpression}
        onChange={(arrayExpression) => set({ arrayExpression })}
        placeholder="{{node_1.output.items}}"
        upstreamNodes={props.upstreamNodes}
      />
      <TextField
        label="Expression"
        value={data.expression}
        onChange={(expression) => set({ expression })}
        placeholder="{ ...item, processed: true }"
        rows={3}
        mono
        note="Use item and index variables, return transformed item"
      />
    </NodePanel>
  );
}
