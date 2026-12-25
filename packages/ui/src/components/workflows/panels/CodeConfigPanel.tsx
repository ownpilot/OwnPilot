/** Runs a script. */

import { Terminal } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { SelectField, TextField } from '../panel-fields';
import type { CodeNodeData } from '../CodeNode';

const LANGUAGES = [
  { value: 'javascript', label: 'JavaScript' },
  { value: 'python', label: 'Python' },
  { value: 'shell', label: 'Shell' },
] as const;

const EXAMPLES = {
  javascript: '// Your JavaScript code here\nconst result = 42;\nreturn result;',
  python: '# Your Python code here\nresult = 42\nprint(result)',
  shell: '# Shell script\necho "Hello"',
};

export function CodeConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<CodeNodeData>(props);

  const { code = '', language = 'javascript' } = data;

  return (
    <NodePanel
      {...props}
      title="Code"
      icon={Terminal}
      color="teal"
      retry
      onInsert={(template) => set({ code: code + template })}
      resultNote={language}
      deleteLabel="Delete Code Node"
    >
      <SelectField
        label="Language"
        value={language}
        onChange={(next) => set({ language: next })}
        options={LANGUAGES}
      />
      <TextField
        label="Code"
        hint="supports {{nodeId.output}} templates"
        value={code}
        onChange={(next) => set({ code: next })}
        placeholder={EXAMPLES[language]}
        rows={12}
        mono
      />
    </NodePanel>
  );
}
