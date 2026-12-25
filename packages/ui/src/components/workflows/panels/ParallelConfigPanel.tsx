/** Splits the flow into branches that run side by side. */

import { Columns } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { Field, INPUT_CLS, NumberField } from '../panel-fields';

interface ParallelNodeData {
  branchCount: number;
  branchLabels: string[];
}

export function ParallelConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<ParallelNodeData>(props);

  const count = data.branchCount || 2;
  const labelsFor = (length: number) =>
    Array.from({ length }, (_, index) => data.branchLabels?.[index] ?? `Branch ${index}`);

  return (
    <NodePanel {...props} title="Parallel" icon={Columns} color="teal">
      <NumberField
        label="Branch Count"
        value={count}
        onChange={(next = 2) => {
          const branchCount = Math.max(2, Math.min(10, Math.trunc(next)));
          set({ branchCount, branchLabels: labelsFor(branchCount) });
        }}
        min={2}
        max={10}
        note="2 to 10 branches"
      />
      <Field
        label="Branch Labels"
        note="Connect each branch output (branch-0, branch-1, ...) to downstream nodes"
      >
        <div className="space-y-2">
          {labelsFor(count).map((label, index) => (
            <label key={index} className="flex items-center gap-2">
              <span className="text-[10px] text-text-muted dark:text-dark-text-muted w-6 text-right">
                {index}:
              </span>
              <input
                type="text"
                value={label}
                onChange={(e) => {
                  const branchLabels = labelsFor(count);
                  branchLabels[index] = e.target.value;
                  set({ branchLabels });
                }}
                className={`${INPUT_CLS} flex-1`}
              />
            </label>
          ))}
        </div>
      </Field>
    </NodePanel>
  );
}
