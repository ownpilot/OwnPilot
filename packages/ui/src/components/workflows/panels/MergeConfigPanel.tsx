/** Joins branches. */

import { GitMerge } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { SelectField } from '../panel-fields';

const MODES = [
  { value: 'waitAll', label: 'Wait for All — collect all inputs' },
  { value: 'firstCompleted', label: 'First Completed — use first result' },
];

export function MergeConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<{ mode: string }>(props);

  return (
    <NodePanel {...props} title="Merge" icon={GitMerge} color="teal">
      <SelectField
        label="Merge Mode"
        value={data.mode ?? 'waitAll'}
        onChange={(mode) => set({ mode })}
        options={MODES}
        note={
          data.mode === 'firstCompleted'
            ? 'Uses the result of whichever upstream node completes first'
            : 'Waits for all incoming branches and collects results into an array'
        }
      />
    </NodePanel>
  );
}
