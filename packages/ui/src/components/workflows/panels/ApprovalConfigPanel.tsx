/** Stops the workflow until somebody approves. */

import { ShieldCheck } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { NumberField, TextField } from '../panel-fields';
import type { ApprovalNodeData } from '../ApprovalNode';

export function ApprovalConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<ApprovalNodeData>(props);

  const { approvalMessage = '' } = data;

  return (
    <NodePanel
      {...props}
      title="Approval Gate"
      icon={ShieldCheck}
      color="amber"
      onInsert={(template) => set({ approvalMessage: approvalMessage + template })}
      statusText={data.executionStatus === 'running' ? 'AWAITING APPROVAL' : undefined}
    >
      <TextField
        label="Approval Message"
        value={approvalMessage}
        onChange={(next) => set({ approvalMessage: next })}
        placeholder="Message shown to the approver..."
        rows={3}
        note="This message will be shown when the workflow pauses for approval. Supports {{template}} expressions."
        upstreamNodes={props.upstreamNodes}
      />
      <NumberField
        label="Timeout (minutes)"
        value={data.timeoutMinutes}
        onChange={(timeoutMinutes) => set({ timeoutMinutes })}
        placeholder="No timeout"
        min={0}
        note="Auto-reject if not approved within this time. Leave empty for no timeout."
      />
    </NodePanel>
  );
}
