/**
 * AgentTasksPage — hand an agent a one-off task and see how it ended.
 *
 * A task is a single-shot claw, so its result, cost and history are stored and
 * its tools go through the same permission checks as every other claw.
 */

import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { clawsApi, type ClawTaskRun } from '../api/endpoints/claws';
import { modelsApi } from '../api/endpoints/models';
import { providersApi } from '../api/endpoints/providers';
import { useDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import { ListChecks, Play, Square, Trash2 } from '../components/icons';
import { LoadingSpinner } from '../components/LoadingSpinner';
import { MarkdownContent } from '../components/MarkdownContent';
import { useToast } from '../components/ToastProvider';
import { usePageData } from '../hooks/usePageData';
import { usePagination } from '../hooks/usePagination';
import { useGateway } from '../hooks/useWebSocket';

const PAGE_SIZE = 20;
const POLL_MS = 5_000;
const ACTIVE_STATES = new Set(['starting', 'running', 'waiting', 'paused', 'escalation_pending']);

const FIELD =
  'w-full rounded-lg border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/50 disabled:opacity-50 dark:border-dark-border dark:bg-dark-bg-tertiary dark:text-dark-text-primary';
const LABEL = 'mb-1 block text-xs font-medium text-text-muted dark:text-dark-text-muted';
const CARD =
  'rounded-xl border border-border bg-bg-secondary dark:border-dark-border dark:bg-dark-bg-secondary';
const PAGER = 'rounded bg-bg-tertiary px-3 py-1 disabled:opacity-40 dark:bg-dark-bg-tertiary';

const isActive = (task: ClawTaskRun) => task.state !== null && ACTIVE_STATES.has(task.state);

/** First line of the task, short enough for a list. */
function taskName(mission: string): string {
  const line = mission.split('\n')[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 57)}...` : line;
}

function stateLabel(task: ClawTaskRun): { text: string; className: string } {
  switch (task.state) {
    case null:
      return { text: 'Not started', className: 'text-text-muted dark:text-dark-text-muted' };
    case 'completed':
      return { text: 'Done', className: 'text-success' };
    case 'failed':
      return { text: 'Failed', className: 'text-error' };
    case 'stopped':
      return { text: 'Stopped', className: 'text-text-muted dark:text-dark-text-muted' };
    case 'escalation_pending':
      return { text: 'Needs your answer', className: 'text-warning' };
    default:
      return { text: 'Running', className: 'text-primary' };
  }
}

function RunTaskForm({ onStarted }: { onStarted: () => void }) {
  const toast = useToast();
  const [mission, setMission] = useState('');
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [isStarting, setIsStarting] = useState(false);
  const { data: providerList } = usePageData(() => providersApi.list(), []);
  // The combined list, because it is the one that includes local providers.
  const { data: catalog } = usePageData(() => modelsApi.list(), []);
  const providers = (catalog?.configuredProviders ?? []).map((id) => ({
    id,
    name: providerList?.providers?.find((p) => p.id === id)?.name ?? id,
  }));
  const models = (catalog?.models ?? []).filter((m) => m.provider === provider);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const text = mission.trim();
    if (!text || isStarting) return;
    setIsStarting(true);
    try {
      const claw = await clawsApi.create({
        name: taskName(text),
        mission: text,
        mode: 'single-shot',
        ...(provider && { provider }),
        ...(provider && model && { model }),
      });
      setMission('');
      await clawsApi.start(claw.id);
      toast.success('Task started');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start the task');
    } finally {
      setIsStarting(false);
      onStarted();
    }
  };

  return (
    <form onSubmit={handleSubmit} className={`${CARD} space-y-3 p-4`}>
      <div>
        <label htmlFor="task-mission" className={LABEL}>
          What should be done?
        </label>
        <textarea
          id="task-mission"
          value={mission}
          onChange={(e) => setMission(e.target.value)}
          rows={4}
          maxLength={10_000}
          placeholder="Compare three standing desks under 400 EUR and recommend one"
          className={FIELD}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-40 flex-1">
          <label htmlFor="task-provider" className={LABEL}>
            Provider
          </label>
          <select
            id="task-provider"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value);
              setModel('');
            }}
            className={FIELD}
          >
            <option value="">Default</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-40 flex-1">
          <label htmlFor="task-model" className={LABEL}>
            Model
          </label>
          <select
            id="task-model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            disabled={!provider}
            className={FIELD}
          >
            <option value="">Default</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={!mission.trim() || isStarting}
          className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50"
        >
          <Play className="h-4 w-4" />
          {isStarting ? 'Starting...' : 'Run task'}
        </button>
      </div>
      <p className="text-xs text-text-muted dark:text-dark-text-muted">
        For work in a code repository, start a{' '}
        <Link to="/agents/code" className="text-primary">
          coding session
        </Link>
        . For repeating work, create a{' '}
        <Link to="/agents/runners" className="text-primary">
          runner
        </Link>
        .
      </p>
    </form>
  );
}

export function AgentTasksPage() {
  const toast = useToast();
  const { confirm } = useDialog();
  const { subscribe } = useGateway();
  const { page, setPage, params } = usePagination(PAGE_SIZE);
  const { data, isLoading, error, refetch } = usePageData(
    () => clawsApi.tasks(params.limit, params.offset),
    [params],
    { errorMessage: 'Failed to load tasks' }
  );
  const tasks = data?.tasks ?? [];
  const total = data?.total ?? 0;
  const hasActive = tasks.some(isActive);

  useEffect(() => {
    const refresh = () => void refetch({ silent: true });
    const unsubscribe = [subscribe('claw:started', refresh), subscribe('claw:stopped', refresh)];
    return () => unsubscribe.forEach((off) => off());
  }, [subscribe, refetch]);

  // Cost and state also change between those two events.
  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => void refetch({ silent: true }), POLL_MS);
    return () => clearInterval(timer);
  }, [hasActive, refetch]);

  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
    } catch {
      toast.error(failure);
    }
    await refetch({ silent: true });
  };

  const handleDelete = async (task: ClawTaskRun) => {
    const confirmed = await confirm({
      title: 'Delete task',
      message: `Delete "${task.name}", its result and its files?`,
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (confirmed) await run(() => clawsApi.delete(task.id), 'Failed to delete the task');
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4 md:p-6">
      <header>
        <h1 className="text-xl font-semibold text-text-primary dark:text-dark-text-primary">
          Tasks
        </h1>
        <p className="text-sm text-text-muted dark:text-dark-text-muted">
          Hand an agent a one-off task. It works in the background and keeps the result here.
        </p>
      </header>

      <RunTaskForm onStarted={() => void refetch({ silent: true })} />

      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      {isLoading ? (
        <LoadingSpinner message="Loading tasks..." />
      ) : tasks.length === 0 ? (
        !error && (
          <EmptyState
            icon={ListChecks}
            title="No tasks yet"
            description="Describe a task above and run it."
          />
        )
      ) : (
        <ul className="space-y-2">
          {tasks.map((task) => {
            const state = stateLabel(task);
            const active = isActive(task);
            return (
              <li key={task.id} className={`${CARD} p-4`}>
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <Link
                      to={`/claws?claw=${encodeURIComponent(task.id)}`}
                      className="block truncate text-sm font-medium text-text-primary hover:text-primary dark:text-dark-text-primary"
                    >
                      {task.name}
                    </Link>
                    <p className="text-xs text-text-muted dark:text-dark-text-muted">
                      <span className={state.className}>{state.text}</span>
                      {' · '}
                      {new Date(task.startedAt ?? task.createdAt).toLocaleString()}
                      {` · $${task.totalCostUsd.toFixed(4)}`}
                      {` · ${task.totalToolCalls} tool calls`}
                    </p>
                  </div>
                  {active ? (
                    <button
                      onClick={() =>
                        void run(() => clawsApi.stop(task.id), 'Failed to stop the task')
                      }
                      aria-label={`Stop ${task.name}`}
                      className="rounded p-1.5 text-text-muted hover:text-error dark:text-dark-text-muted"
                    >
                      <Square className="h-4 w-4" />
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={() =>
                          void run(() => clawsApi.start(task.id), 'Failed to start the task')
                        }
                        aria-label={`Run ${task.name} again`}
                        className="rounded p-1.5 text-text-muted hover:text-primary dark:text-dark-text-muted"
                      >
                        <Play className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => void handleDelete(task)}
                        aria-label={`Delete ${task.name}`}
                        className="rounded p-1.5 text-text-muted hover:text-error dark:text-dark-text-muted"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </>
                  )}
                </div>
                {!active && task.error && (
                  <p className="mt-2 break-words text-sm text-error">{task.error}</p>
                )}
                {!active && task.result && (
                  <details className="mt-2 text-sm">
                    <summary className="cursor-pointer text-primary">Result</summary>
                    <MarkdownContent content={task.result} className="mt-2" compact />
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between text-xs text-text-muted dark:text-dark-text-muted">
          <button disabled={page === 0} onClick={() => setPage(page - 1)} className={PAGER}>
            Previous
          </button>
          <span>
            Page {page + 1} of {Math.ceil(total / PAGE_SIZE)}
          </span>
          <button
            disabled={(page + 1) * PAGE_SIZE >= total}
            onClick={() => setPage(page + 1)}
            className={PAGER}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
