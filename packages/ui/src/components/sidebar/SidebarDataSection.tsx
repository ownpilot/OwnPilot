/**
 * SidebarDataSection — generic accordion/flat renderer for registry-backed sections.
 *
 * In FLAT mode: single nav button (icon + label → navigates to section page).
 * In ACCORDION mode: collapsible header with a page link + item list from API.
 *
 * Driven by SidebarDataSectionDef from sidebar-sections registry.
 * Data fetching is lazy — only fires when visible AND in accordion mode.
 */
import { useState, useEffect, useId, useCallback } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { ChevronRight } from '../icons';
import { isNavigationActive } from '../../utils/navigation';
import type {
  SidebarDataSectionDef,
  SidebarItem,
  SidebarItemBadgeTone,
} from '../../constants/sidebar-sections';
import type { SidebarSectionConfig } from '../../types/layout-config';
import { SIDEBAR_SECTION_LABELS } from '../../types/layout-config';
import { useGateway } from '../../hooks/useWebSocket';

// Per-tone tailwind classes for the live state dot. Pulsing is reserved for
// the "active execution / needs intervention" tones so the eye is drawn to
// rows that actually warrant attention, not every running claw.
const BADGE_TONE_CLASS: Record<SidebarItemBadgeTone, string> = {
  running: 'bg-green-500',
  pending: 'bg-amber-500',
  escalation: 'bg-purple-500 animate-pulse',
  reflection: 'bg-purple-500 animate-pulse',
  stalled: 'bg-red-500 animate-pulse',
  failed: 'bg-amber-500',
  idle: 'bg-gray-400 dark:bg-gray-600',
};

/**
 * Sections whose live state should refresh on WS events while their
 * accordion is expanded. Each subscription is `{ topic, filter? }`; the
 * filter lets noisy generic topics like `data:changed` be narrowed to a
 * single entity type so we don't refetch on unrelated CRUD.
 */
interface LiveRefetchSub {
  topic: string;
  /** Optional predicate against the event payload — return false to skip refetch. */
  filter?: (data: unknown) => boolean;
}

const isEntityMatch =
  (entity: string) =>
  (data: unknown): boolean =>
    typeof data === 'object' && data !== null && (data as { entity?: string }).entity === entity;

const LIVE_REFETCH_TOPICS: Record<string, readonly LiveRefetchSub[]> = {
  claws: [
    { topic: 'claw:update' },
    { topic: 'claw:started' },
    { topic: 'claw:stopped' },
    { topic: 'claw:plan:updated' },
    { topic: 'claw:escalation' },
  ],
  'agentic-executions': [
    { topic: 'agentic.step.start' },
    { topic: 'agentic.step.complete' },
    { topic: 'agentic.step.fail' },
  ],
  workflows: [{ topic: 'data:changed', filter: isEntityMatch('workflow') }],
  triggers: [
    { topic: 'data:changed', filter: isEntityMatch('trigger') },
    { topic: 'trigger:executed' },
  ],
};

interface SidebarDataSectionProps {
  def: SidebarDataSectionDef;
  config: SidebarSectionConfig;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onCloseCustomize: () => void;
}

export function SidebarDataSection({
  def,
  config,
  collapsed,
  onToggleCollapse,
  onCloseCustomize,
}: SidebarDataSectionProps) {
  const location = useLocation();
  const contentsId = useId();
  const label = SIDEBAR_SECTION_LABELS[config.id] ?? config.id;
  const Icon = def.icon;

  // Lazy data fetching — accordion mode, and either expanded OR a section
  // that has live state (so the header badge can summarize attention even
  // while collapsed). Flat-mode sections never fetch.
  const hasLiveState = LIVE_REFETCH_TOPICS[config.id] !== undefined;
  const shouldFetch = config.style !== 'flat' && (!collapsed || hasLiveState);
  const { items, isLoading, error, refetch } = useSidebarItems(def.fetchItems, shouldFetch);

  // Worst-tone attention summary for the collapsed header. Reflection /
  // stalled / escalation are the tones that warrant a pulsing red marker;
  // running shows a calm green dot when the section is collapsed so the
  // user sees "yes, something is alive in here" without expanding.
  const headerAttention = (() => {
    if (!collapsed || error) return null;
    if (items.length === 0) return null;
    const counts: Partial<Record<SidebarItemBadgeTone, number>> = {};
    for (const it of items) {
      const t = it.badge?.tone;
      if (t) counts[t] = (counts[t] ?? 0) + 1;
    }
    const priority: SidebarItemBadgeTone[] = [
      'escalation',
      'reflection',
      'stalled',
      'failed',
      'pending',
      'running',
    ];
    for (const tone of priority) {
      const n = counts[tone];
      if (n && n > 0) return { tone, count: n };
    }
    return null;
  })();

  // Live refetch on WS events for sections that have meaningful runtime
  // state (claws today). Only subscribes while the accordion is open so we
  // don't burn updates for collapsed sections.
  const { subscribe } = useGateway();
  useEffect(() => {
    if (!shouldFetch) return;
    const subs = LIVE_REFETCH_TOPICS[config.id];
    if (!subs || subs.length === 0) return;
    const unsubs = subs.map((sub) =>
      subscribe(sub.topic, (data) => {
        if (sub.filter && !sub.filter(data)) return;
        refetch();
      })
    );
    return () => unsubs.forEach((u) => u());
  }, [shouldFetch, config.id, subscribe, refetch]);

  const sectionClass = ({ isActive }: { isActive: boolean }) =>
    `flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${isActive ? 'border-primary/25 bg-primary/10 text-primary' : 'border-transparent text-text-secondary hover:bg-bg-tertiary dark:text-dark-text-secondary dark:hover:bg-dark-bg-tertiary'}`;

  if (config.style === 'flat') {
    return (
      <NavLink
        to={def.route}
        onClick={onCloseCustomize}
        className={sectionClass}
        data-testid={`sidebar-${config.id}`}
      >
        <Icon className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </NavLink>
    );
  }

  return (
    <div className="mb-2" data-testid={`sidebar-${config.id}`}>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? `Expand ${label}` : `Collapse ${label}`}
          aria-expanded={!collapsed}
          aria-controls={contentsId}
          className="shrink-0 rounded-lg p-2 text-text-muted hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:text-dark-text-muted dark:hover:bg-dark-bg-tertiary dark:hover:text-dark-text-primary"
        >
          <ChevronRight
            className={`h-4 w-4 transition-transform motion-reduce:transition-none ${collapsed ? '' : 'rotate-90'}`}
          />
        </button>
        <NavLink to={def.route} onClick={onCloseCustomize} className={sectionClass}>
          <Icon className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {headerAttention && (
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                headerAttention.tone === 'escalation' ||
                headerAttention.tone === 'reflection' ||
                headerAttention.tone === 'stalled'
                  ? 'bg-red-500/15 text-red-500 animate-pulse'
                  : headerAttention.tone === 'failed' || headerAttention.tone === 'pending'
                    ? 'bg-amber-500/15 text-amber-500'
                    : 'bg-green-500/15 text-green-500'
              }`}
              title={`${headerAttention.count} ${headerAttention.tone}`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${BADGE_TONE_CLASS[headerAttention.tone]}`}
              />
              {headerAttention.count}
            </span>
          )}
        </NavLink>
      </div>
      {!collapsed && (
        <div
          id={contentsId}
          className="ml-4 border-l border-border pl-2 dark:border-dark-border"
          aria-busy={isLoading}
        >
          {isLoading ? (
            <p
              role="status"
              className="px-2 py-2 text-xs text-text-muted dark:text-dark-text-muted"
            >
              Loading...
            </p>
          ) : error ? (
            <div className="px-2 py-2">
              <p
                role="status"
                className="text-xs text-text-secondary dark:text-dark-text-secondary"
              >
                Couldn't load {label.toLowerCase()}
              </p>
              <button
                type="button"
                aria-label={`Retry loading ${label}`}
                onClick={refetch}
                className="mt-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Retry
              </button>
            </div>
          ) : items.length === 0 ? (
            <p className="px-2 py-2 text-xs text-text-muted dark:text-dark-text-muted">
              No {label.toLowerCase()}
            </p>
          ) : (
            <div className="space-y-0.5">
              {items.map((item) => {
                const target = new URL(item.route, 'http://ownpilot.local');
                const currentParams = new URLSearchParams(location.search);
                const isActive =
                  isNavigationActive(location.pathname, target.pathname) &&
                  [...target.searchParams].every(([key, value]) =>
                    currentParams.getAll(key).includes(value)
                  );
                return (
                  <Link
                    key={item.id}
                    to={item.route}
                    onClick={onCloseCustomize}
                    aria-current={isActive ? 'page' : undefined}
                    className={`flex min-w-0 items-center gap-2 rounded-lg border px-2 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${isActive ? 'border-primary/25 bg-primary/10 font-medium text-primary' : 'border-transparent text-text-secondary hover:bg-bg-tertiary dark:text-dark-text-secondary dark:hover:bg-dark-bg-tertiary'}`}
                    title={item.badge?.title ? `${item.label} — ${item.badge.title}` : item.label}
                  >
                    {item.badge ? (
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${BADGE_TONE_CLASS[item.badge.tone]}`}
                        aria-label={item.badge.title ?? item.badge.tone}
                      />
                    ) : (
                      <Icon className="h-3.5 w-3.5 shrink-0 opacity-60" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// --- Internal hook: lazy data fetching ---

function useSidebarItems(
  fetchFn: () => Promise<SidebarItem[]>,
  enabled: boolean
): { items: SidebarItem[]; isLoading: boolean; error: boolean; refetch: () => void } {
  const [items, setItems] = useState<SidebarItem[]>([]);
  const [isLoading, setIsLoading] = useState(enabled);
  const [error, setError] = useState(false);
  // Bump a tick to trigger a refetch. Avoids exposing the raw fetch promise
  // and keeps the cancellation logic centralized in the effect below.
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    setIsLoading(true);
    setError(false);

    fetchFn()
      .then((result) => {
        if (!cancelled) setItems(result);
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('[sidebar items fetch failed]', err);
          setError(true);
          setItems([]);
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fetchFn, enabled, tick]);

  const refetch = useCallback(() => setTick((t) => t + 1), []);
  return { items, isLoading, error, refetch };
}
