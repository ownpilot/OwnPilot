/** Answers the webhook call that started the workflow. */

import { Send } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { NumberField, TextField } from '../panel-fields';

interface WebhookResponseNodeData {
  statusCode: number;
  body: string;
  contentType: string;
  headers: string;
}

export function WebhookResponseConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<WebhookResponseNodeData>(props);

  return (
    <NodePanel {...props} title="Webhook Response" icon={Send} color="rose" hasOutput={false}>
      <NumberField
        label="Status Code"
        value={data.statusCode ?? 200}
        onChange={(statusCode) => set({ statusCode: statusCode || 200 })}
        min={100}
        max={599}
      />
      <TextField
        label="Body"
        value={data.body}
        onChange={(body) => set({ body })}
        placeholder='{"success": true, "data": {{node_1.output}}}'
        rows={4}
        mono
        note="Supports {{template}} expressions for dynamic content"
      />
      <TextField
        label="Content-Type"
        value={data.contentType ?? 'application/json'}
        onChange={(contentType) => set({ contentType: contentType || 'application/json' })}
        placeholder="application/json"
      />
      <TextField
        label="Headers"
        value={data.headers}
        onChange={(headers) => set({ headers: headers || undefined })}
        placeholder={'X-Custom-Header: value\nX-Request-Id: {{node_1.output.id}}'}
        rows={3}
        mono
        note="One header per line, format: Header-Name: value"
      />
    </NodePanel>
  );
}
