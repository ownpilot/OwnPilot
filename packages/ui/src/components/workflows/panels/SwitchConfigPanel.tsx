/** Picks the branch whose value matches the result of an expression. */

import { Plus, Shuffle } from '../../icons';
import type { NodeExecutionStatus } from '../../../api/types';
import { Badge, NodePanel, ResultValue, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { Field, LINK_BUTTON_CLS, PairInputs, RemoveButton, TextField } from '../panel-fields';

interface SwitchCase {
  label: string;
  value: string;
}

export interface SwitchNodeData {
  label?: string;
  expression?: string;
  cases?: SwitchCase[];
  description?: string;
  retryCount?: number;
  timeoutMs?: number;
  executionStatus?: NodeExecutionStatus;
  executionDuration?: number;
  executionOutput?: unknown;
  executionError?: string;
  retryAttempts?: number;
  evaluatedValue?: unknown;
  matchedCase?: string;
  branchTaken?: string;
  resolvedArgs?: {
    evaluatedValue?: unknown;
    matchedCase?: string;
  };
}

export function getSwitchExecutionDetails(data: SwitchNodeData): {
  evaluatedValue: unknown;
  branchTaken?: string;
} {
  return {
    evaluatedValue:
      data.evaluatedValue ?? data.resolvedArgs?.evaluatedValue ?? data.executionOutput,
    branchTaken: data.branchTaken ?? data.matchedCase ?? data.resolvedArgs?.matchedCase,
  };
}

export function SwitchConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<SwitchNodeData>(props);
  const { expression = '', cases = [{ label: 'Case 1', value: '' }] } = data;
  const { evaluatedValue, branchTaken } = getSwitchExecutionDetails(data);

  const editCase = (index: number, part: Partial<SwitchCase>) =>
    set({ cases: cases.map((entry, i) => (i === index ? { ...entry, ...part } : entry)) });

  return (
    <NodePanel
      {...props}
      title="Switch"
      icon={Shuffle}
      color="cyan"
      descriptionPlaceholder="Optional: describe the branching logic"
      retry
      onInsert={(template) => set({ expression: expression + template })}
      output={
        <>
          <ResultValue
            label="Evaluated Value"
            value={evaluatedValue}
            path={`${props.node.id}.output.value`}
          />
          {branchTaken && (
            <Field label="Branch Taken">
              <Badge className="bg-cyan-500/20 text-cyan-600 dark:text-cyan-400">
                {branchTaken}
              </Badge>
            </Field>
          )}
        </>
      }
      deleteLabel="Delete Switch"
    >
      <TextField
        label="Expression"
        hint="supports {{templates}}"
        value={expression}
        onChange={(next) => set({ expression: next })}
        placeholder="{{node_1.output.status}} or node_1.type"
        rows={3}
        mono
        note="The evaluated result is matched against case values below."
      />
      <Field
        label="Cases"
        note="Each case is compared against the expression result. First match wins; unmatched routes to default."
      >
        <div className="space-y-1.5">
          {cases.map((entry, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <PairInputs
                first={{
                  value: entry.label,
                  onChange: (label) => editCase(index, { label }),
                  placeholder: 'Label',
                }}
                second={{
                  value: entry.value,
                  onChange: (value) => editCase(index, { value }),
                  placeholder: 'Match value',
                }}
              />
              <RemoveButton
                title={cases.length <= 1 ? 'At least one case is required' : 'Remove case'}
                onClick={() => set({ cases: cases.filter((_, i) => i !== index) })}
                disabled={cases.length <= 1}
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              set({ cases: [...cases, { label: `Case ${cases.length + 1}`, value: '' }] })
            }
            className={LINK_BUTTON_CLS}
          >
            <Plus className="w-3 h-3" />
            Add Case
          </button>
        </div>
      </Field>
    </NodePanel>
  );
}
