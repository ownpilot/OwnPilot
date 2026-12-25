/** Checks data against a JSON schema. */

import { Shield } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { CheckboxField, TextField } from '../panel-fields';

interface SchemaValidatorNodeData {
  /** The text the user typed, or the schema as an object. */
  schema: unknown;
  strict: boolean;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function SchemaValidatorConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<SchemaValidatorNodeData>(props);

  const schema =
    typeof data.schema === 'string'
      ? data.schema
      : data.schema
        ? JSON.stringify(data.schema, null, 2)
        : '';

  return (
    <NodePanel {...props} title="Schema Validator" icon={Shield} color="orange" retry>
      <TextField
        label="Schema (JSON)"
        value={schema}
        onChange={(text) => set({ schema: text })}
        placeholder='{"type": "object", "properties": {...}}'
        rows={6}
        mono
        note={schema.trim() && !isJson(schema) && <span className="text-error">Invalid JSON</span>}
      />
      <CheckboxField
        label="Strict Mode"
        checked={data.strict ?? false}
        onChange={(strict) => set({ strict: strict || undefined })}
      />
    </NodePanel>
  );
}
