/** Runs another workflow and passes values into it. */

import { useEffect, useState } from 'react';
import { GitBranch } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { KeyValueField, NumberField, SelectField } from '../panel-fields';
import type { SubWorkflowNodeData } from '../SubWorkflowNode';
import { workflowsApi } from '../../../api/endpoints/workflows';
import { silentCatch } from '../../../utils/ignore-error';

export function SubWorkflowConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<SubWorkflowNodeData>(props);
  const [workflows, setWorkflows] = useState<Array<{ value: string; label: string }>>([]);

  useEffect(() => {
    workflowsApi
      .list({ limit: '100' })
      .then((page) => setWorkflows(page.workflows.map((w) => ({ value: w.id, label: w.name }))))
      .catch(silentCatch('subWorkflow.list'));
  }, []);

  return (
    <NodePanel
      {...props}
      title="Sub-Workflow"
      icon={GitBranch}
      color="indigo"
      retry
      onInsert={(template) => navigator.clipboard?.writeText(template)}
    >
      <SelectField
        label="Target Workflow"
        value={data.subWorkflowId ?? ''}
        onChange={(subWorkflowId) =>
          set({
            subWorkflowId,
            subWorkflowName: workflows.find((w) => w.value === subWorkflowId)?.label ?? '',
          })
        }
        options={[{ value: '', label: 'Select a workflow...' }, ...workflows]}
      />
      <NumberField
        label="Max Recursion Depth"
        value={data.maxDepth ?? 5}
        onChange={(maxDepth) => set({ maxDepth: maxDepth || 5 })}
        min={1}
        max={10}
        note="Prevents infinite recursion (default: 5)"
      />
      <KeyValueField
        label="Input Mapping"
        note="Map variables into the sub-workflow. Key = variable name, Value = template expression (e.g. {{node_1.output}})"
        value={data.inputMapping}
        onChange={(inputMapping) => set({ inputMapping })}
        addLabel="Add"
        keyPlaceholder="variable"
        valuePlaceholder="{{node_2.output}}"
        upstreamNodes={props.upstreamNodes}
      />
    </NodePanel>
  );
}
