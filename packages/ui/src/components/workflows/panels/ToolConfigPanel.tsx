/** Runs a tool; its arguments are a form made from the schema of the tool, or JSON. */

import { useEffect, useState } from 'react';
import { Code, Play } from '../../icons';
import { toolsApi } from '../../../api';
import { silentCatch } from '../../../utils/ignore-error';
import type { ToolParams } from '../../../pages/tools/types';
import { NodePanel, ResultValue, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { Field, TextField } from '../panel-fields';
import { SchemaFormFields } from '../SchemaFormFields';
import type { ToolNodeData } from '../ToolNode';

/** Module-level cache — persists for the page lifetime */
const schemaCache = new Map<string, ToolParams>();

function useToolSchema(toolName: string): ToolParams | undefined {
  const [schema, setSchema] = useState(() => schemaCache.get(toolName));

  useEffect(() => {
    if (schemaCache.has(toolName)) return;
    let cancelled = false;
    toolsApi
      .list()
      .then((tools) => {
        for (const tool of tools) schemaCache.set(tool.name, tool.parameters as ToolParams);
        if (!cancelled) setSchema(schemaCache.get(toolName));
      })
      .catch(silentCatch('toolConfig.toolsList'));
    return () => {
      cancelled = true;
    };
  }, [toolName]);

  return schema;
}

/** Text that is not JSON yet is not stored, so the text lives here. */
function JsonArguments({
  value,
  onChange,
}: {
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
}) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [error, setError] = useState('');

  return (
    <TextField
      label="Arguments (JSON)"
      value={text}
      onChange={(next) => {
        setText(next);
        try {
          const parsed: unknown = JSON.parse(next);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error('Arguments must be a JSON object');
          }
          onChange(parsed as Record<string, unknown>);
          setError('');
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Invalid JSON');
        }
      }}
      rows={8}
      mono
      note={error && <span className="text-error">{error}</span>}
    />
  );
}

export function ToolConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<ToolNodeData>(props);
  const { toolName = '', toolArgs = {}, resolvedArgs = {} } = data;
  const schema = useToolSchema(toolName);
  const hasForm = Object.keys(schema?.properties ?? {}).length > 0;
  const [asJson, setAsJson] = useState(false);
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);

  const setArgument = (name: string, value: unknown) => {
    const { [name]: _old, ...others } = toolArgs;
    set({ toolArgs: value === undefined ? others : { ...toolArgs, [name]: value } });
  };

  const testRun = async () => {
    setIsTesting(true);
    set({
      executionStatus: 'running',
      executionError: undefined,
      executionOutput: undefined,
      executionDuration: undefined,
      resolvedArgs: undefined,
    });
    const startedAt = Date.now();
    const finish = (result: Partial<ToolNodeData>) =>
      set({ ...result, executionDuration: Date.now() - startedAt });
    try {
      const executionOutput = await toolsApi.execute(toolName, toolArgs);
      finish({ executionStatus: 'success', executionOutput, resolvedArgs: toolArgs });
    } catch (err) {
      finish({
        executionStatus: 'error',
        executionError: err instanceof Error ? err.message : 'Test run failed',
      });
    }
    setIsTesting(false);
  };

  return (
    <NodePanel
      {...props}
      title={toolName}
      retry
      onInsert={(template) =>
        focusedField
          ? setArgument(focusedField, template)
          : navigator.clipboard?.writeText(template)
      }
      resultDetails={
        Object.keys(resolvedArgs).length > 0 && (
          <ResultValue
            label="Input (Resolved Args)"
            value={resolvedArgs}
            path={`${props.node.id}.input`}
          />
        )
      }
      resultNote={`Tool: ${toolName}`}
      actions={
        <button
          onClick={testRun}
          disabled={isTesting}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-white bg-primary hover:bg-primary-dark rounded-md transition-colors disabled:opacity-50"
        >
          <Play className="w-3.5 h-3.5" />
          {isTesting ? 'Running...' : 'Test Run'}
        </button>
      }
    >
      <Field label="Tool">
        <div className="px-3 py-1.5 text-sm bg-bg-tertiary dark:bg-dark-bg-tertiary rounded-md text-text-primary dark:text-dark-text-primary">
          {toolName}
        </div>
      </Field>
      {hasForm && (
        <button
          onClick={() => setAsJson(!asJson)}
          className="flex items-center gap-1 text-[10px] text-text-muted dark:text-dark-text-muted hover:text-text-secondary transition-colors"
          title={asJson ? 'Switch to the form' : 'Switch to JSON editor'}
        >
          <Code className="w-3 h-3" />
          {asJson ? 'Form Fields' : 'JSON'}
        </button>
      )}
      {hasForm && !asJson ? (
        <Field label="Arguments">
          <SchemaFormFields
            schema={schema}
            toolArgs={toolArgs}
            onFieldChange={setArgument}
            onFieldFocus={setFocusedField}
            focusedField={focusedField}
          />
        </Field>
      ) : (
        <JsonArguments value={toolArgs} onChange={(next) => set({ toolArgs: next })} />
      )}
    </NodePanel>
  );
}
