/** A single observed snapshot; profiles and teams configure the two runtimes. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Activity, RefreshCw } from '../components/icons';
import { agentsOverviewApi, type AgentOverview } from '../api';
import { useGateway } from '../hooks/useWebSocket';
import { useToast } from '../components/ToastProvider';

const EVENTS = [
  'claw:cycle:complete',
  'claw:started',
  'claw:stopped',
  'claw:update',
  'soul:heartbeat:completed',
  'crew:task:completed',
  'coding-agent:session:created',
  'coding-agent:session:state',
];
const number = (value: number | null | undefined) =>
  value == null ? 'Unavailable' : value.toLocaleString();
const cost = (value: number | null | undefined) =>
  value == null ? 'Unavailable' : `$${value.toFixed(4)}`;

type Health = AgentOverview['claw']['health'];
function MetricsCard({
  title,
  health,
  rows,
  to,
  children,
  idleLabel = 'No active work',
}: {
  title: string;
  health?: Health;
  rows: [string, string][];
  to: string;
  children?: React.ReactNode;
  idleLabel?: string;
}) {
  const label =
    health?.status === 'not_applicable'
      ? 'Configuration'
      : health?.status === 'unknown'
        ? 'Unavailable'
        : health?.status === 'idle'
          ? idleLabel
          : (health?.status ?? 'Unavailable');
  return (
    <section
      aria-label={title}
      className="min-w-0 rounded-xl border border-border bg-bg-secondary p-4 dark:border-dark-border dark:bg-dark-bg-secondary"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-text-primary dark:text-dark-text-primary">{title}</h3>
        <span
          className={`text-xs ${health?.status === 'watch' || health?.status === 'failed' ? 'text-warning' : 'text-text-muted dark:text-dark-text-muted'}`}
        >
          {label}
        </span>
      </div>
      <dl className="space-y-2 text-sm">
        {rows.map(([name, value]) => (
          <div key={name} className="flex justify-between gap-3">
            <dt className="text-text-muted dark:text-dark-text-muted">{name}</dt>
            <dd className="text-right tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {children}
      {health?.signals.map((signal) => (
        <p key={signal} className="mt-2 text-xs text-warning">
          {signal}
        </p>
      ))}
      <Link to={to} className="mt-4 inline-block text-sm text-primary">
        Open {title.toLowerCase()} →
      </Link>
    </section>
  );
}

export function AgentsObservabilityPage() {
  const [snapshot, setSnapshot] = useState<AgentOverview | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);
  const { subscribe } = useGateway();
  const toast = useToast();

  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    setIsLoading(true);
    try {
      const next = await agentsOverviewApi.overview();
      if (request !== sequence.current) return;
      setSnapshot(next);
      setFailed(false);
    } catch {
      if (request !== sequence.current) return;
      setSnapshot(null);
      setFailed(true);
      toast.error('Runtime metrics unavailable');
    } finally {
      if (request === sequence.current) setIsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    refresh();
    return () => {
      sequence.current++;
    };
  }, [refresh]);
  useEffect(() => {
    const unsubscribe = EVENTS.map((event) => subscribe(event, refresh));
    return () => unsubscribe.forEach((stop) => stop());
  }, [subscribe, refresh]);

  const profile = snapshot?.soul;
  const claw = snapshot?.claw;
  const coding = snapshot?.coding;
  const teams = snapshot?.crew;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 dark:border-dark-border sm:px-6">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Activity className="h-5 w-5" />
            Runtime Metrics
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            Claw and Code execute work. Profiles and teams configure it.
          </p>
        </div>
        <button
          onClick={refresh}
          disabled={isLoading}
          className="flex items-center gap-2 text-sm text-primary disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </header>
      <div className="flex-1 overflow-auto p-4 sm:p-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Active runtime sessions:</span>
            <output aria-label="Active runtime sessions" className="font-semibold">
              {number(snapshot?.summary.runningRuntimes)}
            </output>
            {snapshot && (
              <time
                dateTime={snapshot.observedAt}
                className="text-xs text-text-muted dark:text-dark-text-muted"
              >
                Observed {new Date(snapshot.observedAt).toLocaleTimeString()}
              </time>
            )}
            {isLoading && (
              <span role="status" className="text-xs">
                Refreshing…
              </span>
            )}
          </div>
          {(failed || Boolean(snapshot?.errors.length)) && (
            <div
              role="alert"
              className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm"
            >
              {snapshot?.errors.join('. ') || 'Runtime metrics unavailable. Refresh to try again.'}
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <MetricsCard
              title="Claw runners"
              health={claw?.health}
              to="/agents/runners"
              rows={[
                ['Configured runners', number(claw?.stats?.total)],
                ['Active sessions', number(claw?.stats?.running)],
                ['Live session cycles', number(claw?.stats?.totalCycles)],
                ['Live session cost', cost(claw?.stats?.totalCost)],
              ]}
            />
            <MetricsCard
              title="Code runners"
              health={coding?.health}
              to="/agents/code"
              rows={[
                ['Retained sessions', number(coding?.stats?.total)],
                ['Active sessions', number(coding?.stats?.running)],
                ['Failed sessions', number(coding?.stats?.failed)],
                ['Cost', 'Not reported by session telemetry'],
              ]}
            >
              {coding?.stats && (
                <p className="mt-3 break-words text-xs text-text-muted dark:text-dark-text-muted">
                  {Object.entries(coding.stats.byProvider)
                    .map(([provider, count]) => `${provider}: ${count}`)
                    .join(' · ') || 'No retained code sessions'}
                </p>
              )}
            </MetricsCard>
            <MetricsCard
              title="Scheduled profiles"
              health={profile?.health}
              idleLabel="No recorded cycles"
              to="/agents/profiles/scheduled"
              rows={[
                ['Configured profiles', number(snapshot?.summary.totalSouls)],
                ['Enabled schedules', number(snapshot?.summary.activeSouls)],
                ['Recorded cycles', number(profile?.stats?.totalCycles)],
                ['Recorded cost', cost(profile?.stats?.totalCost)],
                [
                  'Cycle failure rate',
                  profile?.stats
                    ? `${(profile.stats.failureRate * 100).toFixed(1)}%`
                    : 'Unavailable',
                ],
              ]}
            />
            <MetricsCard
              title="Teams"
              health={teams?.health}
              to="/agents/teams"
              rows={[
                ['Configured teams', number(teams?.stats?.totalCrews)],
                [
                  'Active configuration',
                  teams?.stats ? number(teams.stats.byStatus.active ?? 0) : 'Unavailable',
                ],
                [
                  'Paused configuration',
                  teams?.stats ? number(teams.stats.byStatus.paused ?? 0) : 'Unavailable',
                ],
              ]}
            >
              <p className="mt-3 text-xs text-text-muted dark:text-dark-text-muted">
                Team membership does not count as a running session. Work is recorded by member
                profiles.
              </p>
            </MetricsCard>
          </div>
          <p className="text-xs text-text-muted dark:text-dark-text-muted">
            Open a runner or profile to inspect its detailed activity. Profile history, live Claw
            sessions, and retained code sessions have different observation windows.
          </p>
        </div>
      </div>
    </div>
  );
}
