import { useState, useEffect } from 'react';
import { triggersApi, workflowsApi, apiClient } from '../api';
import { silentCatch } from '../utils/ignore-error';
import type { Trigger, TriggerConfig, TriggerAction, Workflow } from '../api';
import { useModalClose } from '../hooks';

// Simple cron presets for quick selection
export const CRON_PRESETS: Array<{ label: string; cron: string; desc: string }> = [
  { label: 'Every hour', cron: '0 * * * *', desc: 'At minute 0 of every hour' },
  { label: 'Every morning (8:00)', cron: '0 8 * * *', desc: '8:00 AM daily' },
  { label: 'Every evening (20:00)', cron: '0 20 * * *', desc: '8:00 PM daily' },
  { label: 'Every 15 min', cron: '*/15 * * * *', desc: 'Every 15 minutes' },
  { label: 'Weekdays 9AM', cron: '0 9 * * 1-5', desc: 'Mon-Fri at 9:00 AM' },
  { label: 'Monday 9AM', cron: '0 9 * * 1', desc: 'Every Monday at 9:00 AM' },
];

/**
 * Client-side cron validation: checks format and field ranges
 */
export function validateCron(cron: string): { valid: boolean; error?: string } {
  const trimmed = cron.trim();
  if (!trimmed) return { valid: false, error: 'Cron expression is required' };

  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return {
      valid: false,
      error: `Expected 5 fields (minute hour day month weekday), got ${parts.length}`,
    };
  }

  const fieldNames = ['Minute', 'Hour', 'Day', 'Month', 'Weekday'];
  const fieldRanges: [number, number][] = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 6],
  ];

  for (let i = 0; i < 5; i++) {
    const part = parts[i]!;
    const [min, max] = fieldRanges[i]!;
    const name = fieldNames[i]!;

    if (part === '*') continue;
    // 'L' = last day of month — accepted by the backend scheduler
    // (@ownpilot/core validateCronExpression) for the Day field only
    if (part === 'L') {
      if (name !== 'Day')
        return { valid: false, error: `${name}: "L" is only supported in the Day field` };
      continue;
    }
    if (part.startsWith('*/')) {
      const step = parseInt(part.slice(2), 10);
      if (isNaN(step) || step <= 0)
        return { valid: false, error: `${name}: invalid step "/${part.slice(2)}"` };
      continue;
    }
    // Split on comma for lists, then check each element
    const elements = part.split(',');
    for (const el of elements) {
      if (el.includes('-')) {
        // Range, optionally with a step suffix (n-m/s) — the same grammar the
        // backend scheduler accepts and executes (@ownpilot/core
        // validateCronField + matchesCronElement).
        const [rangePart, stepPart] = el.split('/');
        const [a, b] = rangePart!.split('-').map(Number);
        if (isNaN(a!) || isNaN(b!))
          return { valid: false, error: `${name}: invalid range "${el}"` };
        if (a! < min || a! > max || b! < min || b! > max)
          return { valid: false, error: `${name}: ${el} out of range ${min}-${max}` };
        if (stepPart !== undefined) {
          const step = parseInt(stepPart, 10);
          if (isNaN(step) || step <= 0)
            return { valid: false, error: `${name}: invalid step "/${stepPart}"` };
        }
      } else if (el.includes('/')) {
        // Value with step (n/s) — mirrors the backend grammar
        // (matchesCronElement).  Detected BEFORE parseInt so the slash does
        // not silently discard the step (parseInt('1/3',10) === 1, not an error).
        const [startPart = '', stepPart = ''] = el.split('/');
        const n = parseInt(startPart, 10);
        if (isNaN(n)) return { valid: false, error: `${name}: "${el}" is not a number` };
        if (n < min || n > max)
          return { valid: false, error: `${name}: ${n} out of range ${min}-${max}` };
        const step = parseInt(stepPart, 10);
        if (isNaN(step) || step <= 0)
          return { valid: false, error: `${name}: invalid step "/${stepPart}"` };
      } else {
        const n = parseInt(el, 10);
        if (isNaN(n)) return { valid: false, error: `${name}: "${el}" is not a number` };
        if (n < min || n > max)
          return { valid: false, error: `${name}: ${n} out of range ${min}-${max}` };
      }
    }
  }

  return { valid: true };
}

/** The address and the secret of a saved trigger, for the program that calls it. */
function WebhookInfo({ trigger }: { trigger: Trigger | null }) {
  const secret = trigger?.type === 'webhook' ? trigger.config.secret : undefined;
  const muted = 'text-xs text-text-muted dark:text-dark-text-muted';
  if (!trigger || typeof secret !== 'string') {
    return (
      <p className={muted}>
        The address and the secret are made when you save. Open the trigger again to see them.
      </p>
    );
  }
  const fields = [
    {
      label: 'Address (POST)',
      value: `${import.meta.env.VITE_API_BASE || window.location.origin}/webhooks/trigger/${trigger.id}`,
    },
    { label: 'Secret', value: secret },
  ];
  return (
    <div className="space-y-2">
      {fields.map(({ label, value }) => (
        <label
          key={label}
          className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary"
        >
          {label}
          <input
            readOnly
            value={value}
            onFocus={(e) => e.target.select()}
            className="mt-1 w-full px-3 py-2 font-mono text-xs bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary"
          />
        </label>
      ))}
      <p className={muted}>
        Send two headers with each call: <code>X-Webhook-Timestamp</code> with the time in seconds,
        and <code>X-Webhook-Signature</code> with the HMAC-SHA256 of{' '}
        <code>{'<timestamp>.<body>'}</code>, in hex.
      </p>
    </div>
  );
}

interface TriggerModalProps {
  trigger: Trigger | null;
  onClose: () => void;
  onSave: () => void;
}

export function TriggerModal({ trigger, onClose, onSave }: TriggerModalProps) {
  const { onBackdropClick } = useModalClose(onClose);
  const [name, setName] = useState(trigger?.name ?? '');
  const [description, setDescription] = useState(trigger?.description ?? '');
  const [type, setType] = useState<Trigger['type']>(trigger?.type ?? 'schedule');
  const [cron, setCron] = useState(trigger?.config.cron ?? '0 8 * * *');
  const [once, setOnce] = useState(Boolean(trigger?.config.at));
  const [at, setAt] = useState(trigger?.config.at?.slice(0, 16) ?? '');
  const [deliver, setDeliver] = useState(trigger ? trigger.action.payload.deliver === true : true);
  const [eventType, setEventType] = useState(trigger?.config.eventType ?? '');
  const [condition, setCondition] = useState(trigger?.config.condition ?? '');
  const [threshold, setThreshold] = useState(trigger?.config.threshold ?? 0);
  const [actionType, setActionType] = useState<TriggerAction['type']>(
    trigger?.action.type ?? 'chat'
  );
  const [actionPayload, setActionPayload] = useState(
    JSON.stringify(trigger?.action.payload ?? {}, null, 2)
  );
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Advanced: zero-token gating + job chaining
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(trigger?.action.preRun || trigger?.action.contextFrom || trigger?.action.noAgentMode)
  );
  const [preRunEnabled, setPreRunEnabled] = useState(Boolean(trigger?.action.preRun));
  const [preRunCode, setPreRunCode] = useState(
    trigger?.action.preRun?.code ??
      '// Runs before the action. __context__.data = { trigger, payload }.\n' +
        '// Return { wakeAgent: false } to skip the agent (no tokens spent).\n' +
        '// Optionally return { output, context }.\nreturn { wakeAgent: true };'
  );
  const [noAgentMode, setNoAgentMode] = useState(Boolean(trigger?.action.noAgentMode));
  const [contextFrom, setContextFrom] = useState(trigger?.action.contextFrom ?? '');
  const [allTriggers, setAllTriggers] = useState<Trigger[]>([]);

  // Fetch workflows when action type is 'workflow'
  useEffect(() => {
    if (actionType === 'workflow') {
      workflowsApi
        .list({ limit: '100' })
        .then((res) => setWorkflows(res.workflows))
        .catch(silentCatch('triggerModal.workflows'));
    }
  }, [actionType]);

  // Fetch triggers for the "chain from" dropdown
  useEffect(() => {
    triggersApi
      .list()
      .then((res) => setAllTriggers(res.triggers ?? []))
      .catch(silentCatch('triggerModal.triggers'));
  }, []);

  // Cron validation
  const cronValidation = type === 'schedule' && !once ? validateCron(cron) : { valid: true };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaveError(null);

    // Client-side cron validation
    if (type === 'schedule' && !cronValidation.valid) {
      setSaveError(cronValidation.error ?? 'Invalid cron expression');
      return;
    }
    if (type === 'schedule' && once && !at) {
      setSaveError('Choose the date and time');
      return;
    }
    if (type === 'event' && !eventType.trim()) {
      setSaveError('Event type is required');
      return;
    }

    setIsSaving(true);
    try {
      const config: TriggerConfig = {};
      if (type === 'schedule') {
        if (once) config.at = at;
        else config.cron = cron.trim();
      } else if (type === 'event') {
        config.eventType = eventType.trim();
      } else if (type === 'condition') {
        config.condition = condition;
        if (threshold > 0) config.threshold = threshold;
      }

      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(actionPayload);
      } catch {
        // If not valid JSON, wrap as message
        if (actionPayload.trim()) {
          payload = { message: actionPayload.trim() };
        }
      }

      if (actionType === 'chat') {
        payload = { ...payload };
        if (deliver) payload.deliver = true;
        else delete payload.deliver;
      }

      const action: TriggerAction = {
        type: actionType,
        payload,
      };
      if (preRunEnabled && preRunCode.trim()) {
        action.preRun = { code: preRunCode };
        if (noAgentMode) action.noAgentMode = true;
      }
      if (contextFrom) action.contextFrom = contextFrom;

      const body = {
        name: name.trim(),
        description: description.trim() || undefined,
        type,
        config,
        action,
        // A new time for one that has run means that it shall run again.
        enabled:
          once && at !== trigger?.config.at?.slice(0, 16) ? true : (trigger?.enabled ?? true),
      };

      if (trigger) {
        await triggersApi.update(trigger.id, body);
      } else {
        await apiClient.post('/triggers', body);
      }
      onSave();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save trigger');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={onBackdropClick}
    >
      <div className="w-full max-w-lg bg-bg-primary dark:bg-dark-bg-primary border border-border dark:border-dark-border rounded-xl shadow-xl max-h-[90vh] overflow-y-auto">
        <form onSubmit={handleSubmit}>
          <div className="p-6 border-b border-border dark:border-dark-border">
            <h3 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
              {trigger ? 'Edit Trigger' : 'Create Trigger'}
            </h3>
          </div>

          <div className="p-6 space-y-4">
            <div>
              <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Morning Briefing"
                className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                autoFocus
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                Description (optional)
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What does this trigger do?"
                className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                Trigger Type
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as Trigger['type'])}
                className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
              >
                <option value="schedule">Schedule</option>
                <option value="event">Event</option>
                <option value="condition">Condition</option>
                <option value="webhook">Webhook</option>
              </select>
            </div>

            {type === 'schedule' && (
              <div>
                <label
                  htmlFor="trigger-repeat"
                  className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1"
                >
                  When
                </label>
                <select
                  id="trigger-repeat"
                  value={once ? 'once' : 'repeat'}
                  onChange={(e) => setOnce(e.target.value === 'once')}
                  className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                >
                  <option value="repeat">Again and again</option>
                  <option value="once">Once</option>
                </select>
                {once && (
                  <input
                    id="trigger-at"
                    type="datetime-local"
                    aria-label="Date and time"
                    value={at}
                    onChange={(e) => setAt(e.target.value)}
                    className="mt-2 w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                )}
              </div>
            )}

            {type === 'schedule' && !once && (
              <div>
                <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                  Cron Expression
                </label>
                <input
                  type="text"
                  value={cron}
                  onChange={(e) => {
                    setCron(e.target.value);
                    setSaveError(null);
                  }}
                  placeholder="0 8 * * *"
                  className={`w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 ${
                    cron.trim() && !cronValidation.valid
                      ? 'border-error focus:ring-error/50'
                      : 'border-border dark:border-dark-border focus:ring-primary/50'
                  }`}
                />
                {cron.trim() && !cronValidation.valid ? (
                  <p className="mt-1 text-xs text-error">{cronValidation.error}</p>
                ) : (
                  <p className="mt-1 text-xs text-text-muted dark:text-dark-text-muted">
                    Format: minute hour day month weekday (e.g., "0 8 * * *" = 8:00 AM daily)
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {CRON_PRESETS.map((preset) => (
                    <button
                      key={preset.cron}
                      type="button"
                      onClick={() => {
                        setCron(preset.cron);
                        setSaveError(null);
                      }}
                      className={`px-2 py-0.5 text-xs rounded border transition-colors ${
                        cron === preset.cron
                          ? 'bg-primary/20 border-primary text-primary'
                          : 'bg-bg-tertiary dark:bg-dark-bg-tertiary border-border dark:border-dark-border text-text-muted dark:text-dark-text-muted hover:border-primary/50'
                      }`}
                      title={preset.desc}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {type === 'event' && (
              <div>
                <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                  Event Type
                </label>
                <input
                  type="text"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  placeholder="e.g., file_created, goal_completed"
                  className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                />
              </div>
            )}

            {type === 'condition' && (
              <div className="space-y-3">
                <div>
                  <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                    Condition
                  </label>
                  <select
                    value={condition}
                    onChange={(e) => setCondition(e.target.value)}
                    className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                  >
                    <option value="">Select condition...</option>
                    <option value="stale_goals">Stale Goals</option>
                    <option value="upcoming_deadline">Upcoming Deadline</option>
                    <option value="memory_threshold">Memory Threshold</option>
                    <option value="low_progress">Low Progress</option>
                    <option value="no_activity">No Activity</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                    Threshold
                  </label>
                  <input
                    type="number"
                    value={threshold}
                    onChange={(e) => setThreshold(Number(e.target.value))}
                    placeholder="0"
                    min={0}
                    className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                  <p className="mt-1 text-xs text-text-muted dark:text-dark-text-muted">
                    {condition === 'stale_goals' && 'Days since last update (default: 3)'}
                    {condition === 'upcoming_deadline' && 'Days until deadline (default: 7)'}
                    {condition === 'memory_threshold' && 'Memory count threshold (default: 100)'}
                    {condition === 'low_progress' && 'Progress percentage below (default: 20)'}
                    {!condition && 'Depends on the condition type'}
                  </p>
                </div>
              </div>
            )}

            {type === 'webhook' && <WebhookInfo trigger={trigger} />}

            <div>
              <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                Action Type
              </label>
              <select
                value={actionType}
                onChange={(e) => setActionType(e.target.value as TriggerAction['type'])}
                className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
              >
                <option value="chat">Start Chat</option>
                <option value="tool">Run Tool</option>
                <option value="workflow">Run Workflow</option>
                <option value="notification">Send Notification</option>
                <option value="goal_check">Check Goals</option>
                <option value="memory_summary">Memory Summary</option>
                <option value="profile_learn">Learn User Profile</option>
              </select>
            </div>

            {actionType === 'workflow' ? (
              <div>
                <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                  Workflow
                </label>
                <select
                  value={(() => {
                    try {
                      return (
                        ((JSON.parse(actionPayload) as Record<string, unknown>)
                          .workflowId as string) ?? ''
                      );
                    } catch {
                      return '';
                    }
                  })()}
                  onChange={(e) =>
                    setActionPayload(JSON.stringify({ workflowId: e.target.value }, null, 2))
                  }
                  className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                >
                  <option value="">Select a workflow...</option>
                  {workflows.map((wf) => (
                    <option key={wf.id} value={wf.id}>
                      {wf.name} {wf.status === 'inactive' ? '(inactive)' : ''}
                    </option>
                  ))}
                </select>
                {workflows.length === 0 && (
                  <p className="mt-1 text-xs text-text-muted dark:text-dark-text-muted">
                    No workflows found. Create one first in the Workflows page.
                  </p>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                  Action Payload
                </label>
                <textarea
                  value={actionPayload}
                  onChange={(e) => setActionPayload(e.target.value)}
                  placeholder={
                    actionType === 'chat'
                      ? 'Message to send to the AI'
                      : 'JSON payload for the action'
                  }
                  rows={3}
                  className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50 resize-none font-mono text-sm"
                />
              </div>
            )}

            {actionType === 'chat' && (
              <label className="flex items-center gap-2 text-sm text-text-secondary dark:text-dark-text-secondary">
                <input
                  id="trigger-deliver"
                  type="checkbox"
                  checked={deliver}
                  onChange={(e) => setDeliver(e.target.checked)}
                />
                Send me the answer
              </label>
            )}

            <div className="pt-2 border-t border-border dark:border-dark-border">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-sm font-medium text-text-secondary dark:text-dark-text-secondary hover:text-primary transition-colors"
              >
                {showAdvanced ? '▾' : '▸'} Advanced — gating &amp; chaining
              </button>

              {showAdvanced && (
                <div className="mt-3 space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-text-secondary dark:text-dark-text-secondary mb-1">
                      Chain from (optional)
                    </label>
                    <select
                      value={contextFrom}
                      onChange={(e) => setContextFrom(e.target.value)}
                      className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50"
                    >
                      <option value="">None</option>
                      {allTriggers
                        .filter((t) => t.id !== trigger?.id)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                    </select>
                    <p className="mt-1 text-xs text-text-muted dark:text-dark-text-muted">
                      Injects the selected trigger's last successful result as{' '}
                      <code>payload.chainedContext</code>.
                    </p>
                  </div>

                  <div>
                    <label className="flex items-center gap-2 text-sm font-medium text-text-secondary dark:text-dark-text-secondary">
                      <input
                        type="checkbox"
                        checked={preRunEnabled}
                        onChange={(e) => setPreRunEnabled(e.target.checked)}
                      />
                      Pre-run gating script (zero-token)
                    </label>
                    {preRunEnabled && (
                      <div className="mt-2 space-y-2">
                        <textarea
                          value={preRunCode}
                          onChange={(e) => setPreRunCode(e.target.value)}
                          rows={6}
                          className="w-full px-3 py-2 bg-bg-tertiary dark:bg-dark-bg-tertiary border border-border dark:border-dark-border rounded-lg text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50 resize-none font-mono text-xs"
                        />
                        <p className="text-xs text-text-muted dark:text-dark-text-muted">
                          Runs in a sandbox before the action. Return{' '}
                          <code>{'{ wakeAgent: false }'}</code> to skip the agent and spend no
                          tokens. <code>__context__.data</code> ={' '}
                          <code>{'{ trigger, payload }'}</code>.
                        </p>
                        <label className="flex items-center gap-2 text-sm text-text-secondary dark:text-dark-text-secondary">
                          <input
                            type="checkbox"
                            checked={noAgentMode}
                            onChange={(e) => setNoAgentMode(e.target.checked)}
                          />
                          No-agent mode — always skip the action; deliver the script's{' '}
                          <code>output</code> verbatim
                        </label>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="p-4 border-t border-border dark:border-dark-border">
            {saveError && (
              <div className="mb-3 p-2 bg-error/10 border border-error/30 rounded-lg text-sm text-error">
                {saveError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-text-secondary dark:text-dark-text-secondary hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  !name.trim() ||
                  isSaving ||
                  (type === 'schedule' && !cronValidation.valid) ||
                  (type === 'event' && !eventType.trim())
                }
                className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-lg disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {isSaving ? 'Saving...' : trigger ? 'Save' : 'Create'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
