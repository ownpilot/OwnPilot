import { Link, Navigate, Outlet, useLocation } from 'react-router';
import { agentRoute } from '../constants/agent-routes';

const TABS = [
  ['/agents/runners', 'Runners'],
  ['/agents/code', 'Code'],
  ['/agents/profiles', 'Profiles'],
  ['/agents/teams', 'Teams'],
  ['/agents/tasks', 'Tasks'],
  ['/agents/activity', 'Activity'],
] as const;

export function LegacyAgentRedirect() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={agentRoute(pathname, search, hash)} replace />;
}

export function ScheduledProfilesRedirect() {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  params.set('filter', 'scheduled');
  return (
    <Navigate to={{ pathname: '/agents/profiles', search: params.toString(), hash }} replace />
  );
}

export function AgentsCenterPage() {
  const { pathname } = useLocation();
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <nav
        aria-label="Agents"
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-3 dark:border-dark-border"
      >
        <span className="mr-3 text-sm font-semibold">Agents</span>
        {TABS.map(([to, label]) => (
          <Link
            key={to}
            to={to}
            aria-current={pathname === to || pathname.startsWith(to + '/') ? 'page' : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-3 text-sm ${pathname === to || pathname.startsWith(to + '/') ? 'border-primary text-primary' : 'border-transparent text-text-muted dark:text-dark-text-muted'}`}
          >
            {label}
          </Link>
        ))}
        {pathname.startsWith('/agents/activity') && (
          <Link
            className="ml-auto whitespace-nowrap text-xs text-primary"
            to="/agents/activity/metrics"
          >
            Runtime metrics
          </Link>
        )}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">
        <Outlet />
      </div>
    </div>
  );
}
