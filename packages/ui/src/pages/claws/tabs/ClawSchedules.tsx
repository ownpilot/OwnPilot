/** The triggers that start this claw at set times. */

import { useState } from 'react';
import { triggersApi } from '../../../api';
import type { ClawConfig } from '../../../api/endpoints/claws';
import type { Trigger } from '../../../api/types/triggers';
import { CRON_PRESETS, validateCron } from '../../../components/TriggerModal';
import { useToast } from '../../../components/ToastProvider';
import { usePageData } from '../../../hooks/usePageData';
import { inputClass, labelClass } from '../utils';

function startsClaw({ type, action }: Trigger, clawId: string): boolean {
  const { tool, claw_id: target } = action.payload;
  return (
    type === 'schedule' &&
    action.type === 'tool' &&
    target === clawId &&
    /(^|\.)start_claw$/.test(String(tool))
  );
}

const inWords = (cron: string) => CRON_PRESETS.find((preset) => preset.cron === cron)?.label;

export function ClawSchedules({ claw }: { claw: ClawConfig }) {
  const toast = useToast();
  const [cron, setCron] = useState('0 8 * * *');
  const [busy, setBusy] = useState(false);
  const { data, error, refetch } = usePageData(
    async () => {
      const { triggers } = await triggersApi.list({ type: 'schedule', limit: '100' });
      return triggers.filter((trigger) => startsClaw(trigger, claw.id));
    },
    [claw.id],
    { errorMessage: 'Failed to load the schedules' }
  );

  const change = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      await refetch({ silent: true });
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'Failed to change the schedule');
    } finally {
      setBusy(false);
    }
  };

  const { valid, error: problem } = validateCron(cron);

  return (
    <section className="p-3 rounded-lg bg-bg-secondary dark:bg-dark-bg-secondary border border-border dark:border-dark-border">
      <h4 className={labelClass}>Runs at set times</h4>
      {claw.mode !== 'single-shot' && (
        <p className="mt-1 text-xs text-text-muted dark:text-dark-text-muted">
          A set time starts this claw. In the mode “{claw.mode}” it then goes on by itself; choose
          single-shot for one run each time.
        </p>
      )}
      {error && <p className="mt-2 text-xs text-error">{error}</p>}
      <ul className="mt-2 space-y-1.5">
        {data?.map((trigger) => {
          const expression = trigger.config.cron ?? trigger.config.at ?? '';
          return (
            <li key={trigger.id} className="flex items-center gap-3 text-xs">
              <span className="flex-1 text-text-primary dark:text-dark-text-primary">
                {inWords(expression) ?? <code>{expression}</code>}
                <span className="ml-2 text-text-muted dark:text-dark-text-muted">
                  {!trigger.enabled
                    ? 'paused'
                    : trigger.nextFire &&
                      `next ${new Date(trigger.nextFire).toLocaleString(undefined, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}`}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void change(() => triggersApi.update(trigger.id, { enabled: !trigger.enabled }))
                }
                className="text-primary hover:underline disabled:opacity-50"
              >
                {trigger.enabled ? 'Pause' : 'Resume'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void change(() => triggersApi.delete(trigger.id))}
                className="text-error hover:underline disabled:opacity-50"
              >
                Remove
              </button>
            </li>
          );
        })}
      </ul>
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void change(() =>
            triggersApi.create({
              name: `${claw.name}: ${inWords(cron.trim()) ?? cron.trim()}`.slice(0, 200),
              type: 'schedule',
              config: { cron: cron.trim() },
              action: { type: 'tool', payload: { tool: 'start_claw', claw_id: claw.id } },
              enabled: true,
            })
          );
        }}
      >
        <label className="flex-1 min-w-40">
          <span className={labelClass}>Time</span>
          <select
            value={inWords(cron) ? cron : ''}
            onChange={(event) => event.target.value && setCron(event.target.value)}
            className={inputClass}
          >
            <option value="">Other</option>
            {CRON_PRESETS.map((preset) => (
              <option key={preset.cron} value={preset.cron}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex-1 min-w-40">
          <span className={labelClass}>Cron expression</span>
          <input
            value={cron}
            onChange={(event) => setCron(event.target.value)}
            className={inputClass}
          />
        </label>
        <button
          type="submit"
          disabled={busy || !valid}
          className="px-3 py-1.5 text-xs rounded-lg bg-primary text-white disabled:opacity-50"
        >
          Add
        </button>
      </form>
      {!valid && <p className="mt-1 text-xs text-error">{problem}</p>}
    </section>
  );
}
