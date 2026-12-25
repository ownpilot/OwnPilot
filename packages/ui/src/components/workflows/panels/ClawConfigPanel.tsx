/** Starts a claw agent. */

import { Bot } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { CheckboxField, NumberField, SelectField, TextField, toOptions } from '../panel-fields';
import type { ClawNodeData } from '../ClawNode';

const MODES = [
  { value: 'single-shot', label: 'Single-shot (run once)' },
  { value: 'continuous', label: 'Continuous' },
  { value: 'interval', label: 'Interval' },
  { value: 'event', label: 'Event-driven' },
] as const;

const SANDBOXES = toOptions(['auto', 'docker', 'local']);

const required = <span className="text-error">*</span>;

export function ClawConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<ClawNodeData>(props);

  const { mission = '' } = data;

  return (
    <NodePanel
      {...props}
      title="Claw Agent"
      icon={Bot}
      color="orange"
      onInsert={(template) => set({ mission: mission + template })}
    >
      <TextField
        label={<>Agent Name {required}</>}
        value={data.name}
        onChange={(name) => set({ name })}
        placeholder="e.g. Research Agent"
        upstreamNodes={props.upstreamNodes}
      />
      <TextField
        label={<>Mission {required}</>}
        value={mission}
        onChange={(next) => set({ mission: next })}
        placeholder="What should this agent accomplish?"
        rows={4}
        note="Mission statement for the autonomous agent. Supports {{template}} expressions."
        upstreamNodes={props.upstreamNodes}
      />
      <SelectField
        label="Mode"
        value={data.mode ?? 'single-shot'}
        onChange={(mode) => set({ mode })}
        options={MODES}
      />
      <SelectField
        label="Sandbox"
        value={data.sandbox ?? 'auto'}
        onChange={(sandbox) => set({ sandbox })}
        options={SANDBOXES}
      />
      <CheckboxField
        label="Wait for completion"
        checked={data.waitForCompletion ?? true}
        onChange={(waitForCompletion) => set({ waitForCompletion })}
      />
      <NumberField
        label="Timeout (ms)"
        value={data.timeoutMs}
        onChange={(timeoutMs) => set({ timeoutMs })}
        placeholder="600000 (10 min default)"
        min={0}
        step={1000}
        note="Max wait time when waiting for completion. Leave empty for the 10-minute default."
      />
    </NodePanel>
  );
}
