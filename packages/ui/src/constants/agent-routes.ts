/** Stable aliases keep saved pins, query strings, and runtime links working. */
export const AGENT_ROUTE_ALIASES: Record<string, string> = {
  '/claws': '/agents/runners',
  '/coding-agents': '/agents/code',
  '/mission-control': '/agents/activity',
  '/agent-observability': '/agents/activity/metrics',
  '/agentic': '/agents/tasks',
};

export function agentRoute(pathname: string, search = '', hash = ''): string {
  let path = AGENT_ROUTE_ALIASES[pathname] ?? pathname;
  if (pathname === '/autonomous') {
    const tab = new URLSearchParams(search).get('tab');
    path =
      tab === 'plans'
        ? '/workflows'
        : ['crews', 'messages', 'activity'].includes(tab ?? '')
          ? '/agents/teams'
          : '/agents/profiles/scheduled';
  } else if (pathname.startsWith('/autonomous/agent/')) {
    path = pathname.replace('/autonomous/agent/', '/agents/profiles/');
  }
  return path + search + hash;
}

/** Existing page context resolvers use the original runtime categories. */
export function agentContextPath(pathname: string): string {
  if (pathname === '/agents') return '/claws';
  if (pathname === '/agents/profiles') return '/agents';
  if (pathname === '/agents/profiles/scheduled' || pathname === '/agents/teams')
    return '/autonomous';
  if (pathname.startsWith('/agents/profiles/'))
    return pathname.replace('/agents/profiles/', '/autonomous/agent/');
  const alias = Object.entries(AGENT_ROUTE_ALIASES).find(([, path]) => pathname === path);
  return alias?.[0] ?? pathname;
}
