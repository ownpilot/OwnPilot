/** Sends a notification to the user. */

import { Bell } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { SelectField, TextField, toOptions } from '../panel-fields';

const SEVERITIES = toOptions(['info', 'warning', 'error', 'success']);

interface NotificationNodeData {
  message: string;
  severity: string;
}

export function NotificationConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<NotificationNodeData>(props);

  const { message = '' } = data;

  return (
    <NodePanel
      {...props}
      title="Notification"
      icon={Bell}
      color="purple"
      retry
      onInsert={(template) => set({ message: message + template })}
    >
      <TextField
        label="Message"
        value={message}
        onChange={(next) => set({ message: next })}
        placeholder="Notification message... Supports {{node_2.output}} templates"
        rows={4}
        note="Supports {{template}} expressions for dynamic content"
        upstreamNodes={props.upstreamNodes}
      />
      <SelectField
        label="Severity"
        value={data.severity ?? 'info'}
        onChange={(severity) => set({ severity })}
        options={SEVERITIES}
      />
    </NodePanel>
  );
}
