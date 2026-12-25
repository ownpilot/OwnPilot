/** Team coordination: membership, messages, and profile activity. */
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { crewsApi, type CrewTemplate } from '../../api/endpoints/souls';
import { LoadingSpinner } from '../../components/LoadingSpinner';
import { useToast } from '../../components/ToastProvider';
import { useAgents } from './hooks/useAgents';
import { useAgentStatus } from './hooks/useAgentStatus';
import { CrewSection } from './components/CrewSection';
import { CommsPanel } from './components/CommsPanel';
import { ActivityFeed } from './components/ActivityFeed';
import { HelpPanel } from './components/HelpPanel';

const TABS = [
  { key: 'crews', label: 'Teams' },
  { key: 'messages', label: 'Messages' },
  { key: 'activity', label: 'Activity' },
] as const;

export function AutonomousHubPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'crews';
  const active = TABS.some((item) => item.key === tab) ? tab : 'crews';
  const [templates, setTemplates] = useState<CrewTemplate[]>([]);
  const [help, setHelp] = useState(false);
  const [revision, setRevision] = useState(0);
  const toast = useToast();
  const { agents, crews, isLoading, isRefreshing, error, refresh } = useAgents();
  useEffect(() => {
    crewsApi
      .getTemplates()
      .then(setTemplates)
      .catch(() => toast.error('Failed to load team templates'));
  }, [toast]);
  const updated = useCallback(() => {
    refresh();
    setRevision((value) => value + 1);
  }, [refresh]);
  const { isConnected } = useAgentStatus(updated);
  if (isLoading) return <LoadingSpinner message="Loading teams and profiles..." />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 dark:border-dark-border sm:px-6">
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
            Teams
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            Membership, shared tasks, messages, and activity.
          </p>
        </div>
        <div className="flex gap-3 text-sm text-primary">
          <span className="text-xs text-text-muted">{isConnected ? 'Live' : 'Offline'}</span>
          <button onClick={refresh} disabled={isRefreshing}>
            Refresh
          </button>
          <button onClick={() => setHelp(true)}>Help</button>
        </div>
      </header>
      {error && (
        <div
          role="alert"
          className="mx-4 mt-3 rounded-lg border border-danger/30 p-3 text-sm text-danger"
        >
          {error}
          <button onClick={refresh} className="ml-3 underline">
            Retry
          </button>
        </div>
      )}
      <nav
        aria-label="Team features"
        className="flex gap-4 overflow-x-auto border-b border-border px-6 dark:border-dark-border"
      >
        {TABS.map((item) => (
          <button
            key={item.key}
            aria-current={active === item.key ? 'page' : undefined}
            onClick={() =>
              setParams((current) => {
                const next = new URLSearchParams(current);
                next.set('tab', item.key);
                return next;
              })
            }
            className={`whitespace-nowrap border-b-2 px-2 py-3 text-sm ${active === item.key ? 'border-primary text-primary' : 'border-transparent text-text-muted'}`}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto w-full max-w-6xl min-w-0 p-4 sm:p-6">
          {active === 'crews' && (
            <CrewSection crews={crews} templates={templates} onRefresh={refresh} />
          )}
          {active === 'messages' && <CommsPanel agents={agents} />}
          {active === 'activity' && <ActivityFeed agents={agents} refreshTrigger={revision} />}
        </div>
      </div>
      {help && <HelpPanel onClose={() => setHelp(false)} />}
    </div>
  );
}
