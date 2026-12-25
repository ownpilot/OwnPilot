/** When the workflow starts. */

import { Play } from '../../icons';
import { NodePanel, nodeForm, type NodeConfigPanelProps } from '../NodePanel';
import { NumberField, SelectField, TextField } from '../panel-fields';
import { CronBuilder } from '../CronBuilder';
import type { TriggerNodeData } from '../TriggerNode';

const TRIGGER_TYPES = [
  { value: 'manual', label: 'Manual (click to run)' },
  { value: 'schedule', label: 'Schedule (cron)' },
  { value: 'event', label: 'Event' },
  { value: 'condition', label: 'Condition' },
  { value: 'webhook', label: 'Webhook' },
] as const;

const CONDITIONS = [
  { value: '', label: 'Select condition...' },
  { value: 'stale_goals', label: 'Stale Goals' },
  { value: 'upcoming_deadline', label: 'Upcoming Deadline' },
  { value: 'memory_threshold', label: 'Memory Threshold' },
  { value: 'low_progress', label: 'Low Progress' },
  { value: 'no_activity', label: 'No Activity' },
];

export function TriggerConfigPanel(props: NodeConfigPanelProps) {
  const { data, set } = nodeForm<TriggerNodeData>(props);

  const { triggerType = 'manual' } = data;

  return (
    <NodePanel
      {...props}
      title="Trigger"
      icon={Play}
      color="violet"
      descriptionPlaceholder={null}
      hasOutput={false}
      runs={false}
      deleteLabel="Delete Trigger"
    >
      <SelectField
        label="When to run"
        value={triggerType}
        onChange={(next) => set({ triggerType: next })}
        options={TRIGGER_TYPES}
      />
      {triggerType === 'schedule' && (
        <CronBuilder value={data.cron ?? '0 8 * * *'} onChange={(cron) => set({ cron })} />
      )}
      {triggerType === 'event' && (
        <TextField
          label="Event Type"
          value={data.eventType}
          onChange={(eventType) => set({ eventType })}
          placeholder="e.g., file_created, goal_completed"
        />
      )}
      {triggerType === 'condition' && (
        <>
          <SelectField
            label="Condition"
            value={data.condition ?? ''}
            onChange={(condition) => set({ condition })}
            options={CONDITIONS}
          />
          <NumberField
            label="Threshold"
            value={data.threshold ?? 0}
            onChange={(threshold) => set({ threshold: threshold ?? 0 })}
            min={0}
          />
        </>
      )}
      {triggerType === 'webhook' && (
        <TextField
          label="Webhook Path"
          value={data.webhookPath}
          onChange={(webhookPath) => set({ webhookPath })}
          placeholder="/hooks/my-trigger"
        />
      )}
      {data.triggerId && (
        <p className="pt-2 border-t border-border dark:border-dark-border text-[10px] text-text-muted dark:text-dark-text-muted">
          Linked trigger: {data.triggerId}
        </p>
      )}
    </NodePanel>
  );
}
