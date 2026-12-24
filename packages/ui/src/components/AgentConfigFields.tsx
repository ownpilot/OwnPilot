/** Shared response settings for chat profile creation and editing. */
interface AgentParameters {
  maxTokens: number;
  temperature: number;
  maxTurns: number;
  maxToolCalls: number;
}

export const DEFAULT_AGENT_PARAMETERS: AgentParameters = {
  maxTokens: 8192,
  temperature: 0.7,
  maxTurns: 25,
  maxToolCalls: 200,
};

const FIELDS = [
  { key: 'maxTokens', label: 'Max Tokens', min: 1, max: 128000, step: 1 },
  { key: 'temperature', label: 'Temperature', min: 0, max: 2, step: 0.1 },
  { key: 'maxTurns', label: 'Max Turns', min: 1, max: 100, step: 1 },
  { key: 'maxToolCalls', label: 'Max Tool Calls', min: 1, max: 500, step: 1 },
] as const;

export function areAgentParametersValid(value: AgentParameters): boolean {
  return FIELDS.every(
    (field) =>
      Number.isFinite(value[field.key]) &&
      value[field.key] >= field.min &&
      value[field.key] <= field.max &&
      (field.step !== 1 || Number.isInteger(value[field.key]))
  );
}

export function AgentConfigFields({
  value,
  onChange,
}: {
  value: AgentParameters;
  onChange: (value: AgentParameters) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {FIELDS.map((field) => (
        <label
          key={field.key}
          className="block text-sm text-text-secondary dark:text-dark-text-secondary"
        >
          {field.label}
          {field.key === 'temperature' ? `: ${value.temperature}` : ''}
          <input
            type={field.key === 'temperature' ? 'range' : 'number'}
            aria-label={field.label}
            value={value[field.key]}
            min={field.min}
            max={field.max}
            step={field.step}
            onChange={(event) => onChange({ ...value, [field.key]: Number(event.target.value) })}
            className="mt-1 w-full rounded-lg border border-border bg-bg-tertiary px-3 py-2 text-text-primary dark:border-dark-border dark:bg-dark-bg-tertiary dark:text-dark-text-primary"
          />
          <span className="mt-1 block text-xs text-text-muted dark:text-dark-text-muted">
            {field.min}–{field.max.toLocaleString()}
          </span>
        </label>
      ))}
    </div>
  );
}
