import { useState, useMemo, useRef, useEffect, useId } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router';
import {
  Pin,
  Search,
  LayoutDashboard,
  Info,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  X,
} from '../components/icons';
import { navGroups, mainItems, bottomItems, NAV_ITEM_MAP } from '../constants/nav-items';
import type { NavGroup, NavItem } from '../constants/nav-items';
import { NAV_DESCRIPTIONS } from '../constants/nav-descriptions';
import { usePinnedItems } from '../hooks/usePinnedItems';
import { useGroupCollapseState } from '../hooks/useGroupCollapseState';
import { useToast } from '../components/ToastProvider';
import { MAX_PINNED_ITEMS } from '../types/layout-config';
import { isNavigationActive } from '../utils/navigation';

const DISPLAY_SECTIONS: NavGroup[] = [
  { id: 'main', label: 'Everyday', icon: LayoutDashboard, items: mainItems },
  ...navGroups,
  { id: 'other', label: 'Account & About', icon: Info, items: bottomItems },
];
const MENU_TARGETS = new Set(
  DISPLAY_SECTIONS.flatMap((section) => section.items.map((item) => item.to))
);

export function CustomizePage({
  onNavigate,
  autoFocusSearch = false,
}: {
  onNavigate: () => void;
  autoFocusSearch?: boolean;
}) {
  const { pinnedItems, setPinnedItems } = usePinnedItems();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const { isOpen, toggle } = useGroupCollapseState();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [arranging, setArranging] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const keyboardHelpId = useId();
  useEffect(() => {
    if (autoFocusSearch) searchRef.current?.focus();
  }, [autoFocusSearch]);
  const normalizedQuery = query.trim().toLowerCase();

  const handleNavigate = (path: string) => {
    navigate(path);
    onNavigate();
  };

  const filteredSections = useMemo(() => {
    const terms = normalizedQuery.split(/\s+/).filter(Boolean);
    const relevance = (item: NavItem) => {
      const label = item.label.toLowerCase();
      return label === normalizedQuery
        ? 3
        : label.startsWith(normalizedQuery)
          ? 2
          : label.includes(normalizedQuery)
            ? 1
            : 0;
    };
    const pinnedGroup: NavGroup = {
      id: 'pinned',
      label: 'Pinned pages',
      icon: Pin,
      items: [
        ...new Map(
          pinnedItems.flatMap((path) => {
            const item = NAV_ITEM_MAP.get(path);
            return item ? [[item.to, item] as const] : [];
          })
        ).values(),
      ],
    };
    const extras = pinnedGroup.items.filter((item) => !MENU_TARGETS.has(item.to));
    const sections =
      category === 'pinned' && !normalizedQuery
        ? [pinnedGroup]
        : normalizedQuery && extras.length
          ? [...DISPLAY_SECTIONS, { ...pinnedGroup, items: extras }]
          : DISPLAY_SECTIONS;
    const matches = sections
      .filter((section) => normalizedQuery || category === 'all' || category === section.id)
      .map((section) => ({
        ...section,
        items: section.items
          .filter((item) => {
            const text =
              `${item.label} ${section.label} ${item.to} ${NAV_DESCRIPTIONS[item.to] ?? ''}`.toLowerCase();
            return terms.every((term) => text.includes(term));
          })
          .sort((a, b) => (normalizedQuery ? relevance(b) - relevance(a) : 0)),
      }))
      .filter((section) => section.items.length > 0);
    return normalizedQuery
      ? matches.sort((a, b) => relevance(b.items[0]!) - relevance(a.items[0]!))
      : matches;
  }, [normalizedQuery, category, pinnedItems]);
  const resultCount = filteredSections.reduce((total, section) => total + section.items.length, 0);
  const knownPins = pinnedItems.flatMap((path) => {
    const item = NAV_ITEM_MAP.get(path);
    return item ? [{ path, item }] : [];
  });
  const pinnedTargets = new Set(knownPins.map(({ item }) => item.to));

  const getPageLinks = () => [
    ...(menuRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-menu-page-link]') ?? []),
  ];
  const handlePageKeyDown = (event: React.KeyboardEvent<HTMLAnchorElement>) => {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)
    )
      return;
    const links = getPageLinks();
    const index = links.indexOf(event.currentTarget);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === 'ArrowUp' && index === 0) {
      searchRef.current?.focus();
      return;
    }
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? links.length - 1
          : Math.min(links.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)));
    links[next]?.focus();
  };

  const handleTogglePin = (e: React.MouseEvent, path: string) => {
    e.stopPropagation();
    const isPinned = pinnedTargets.has(path);
    if (!isPinned && pinnedItems.length >= MAX_PINNED_ITEMS) {
      toast.warning(`Pin limit reached — max ${MAX_PINNED_ITEMS} items`);
      return;
    }
    setPinnedItems((prev) =>
      prev.some((p) => (NAV_ITEM_MAP.get(p)?.to ?? p) === path)
        ? prev.filter((p) => (NAV_ITEM_MAP.get(p)?.to ?? p) !== path)
        : prev.length < MAX_PINNED_ITEMS
          ? [...prev, path]
          : prev
    );
  };

  const movePin = (path: string, direction: number) => {
    setPinnedItems((prev) => {
      const index = prev.indexOf(path);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[nextIndex]] = [next[nextIndex]!, next[index]!];
      return next;
    });
  };

  return (
    <div ref={menuRef} className="@container flex min-h-0 w-full flex-1 flex-col">
      <>
        <div className="shrink-0 space-y-3 border-b border-border p-3 dark:border-dark-border">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted dark:text-dark-text-muted" />
            <input
              ref={searchRef}
              type="search"
              aria-label="Search pages"
              aria-describedby={keyboardHelpId}
              placeholder="Find a page or feature..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(event) => {
                if (
                  !event.altKey &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.shiftKey &&
                  ['ArrowDown', 'ArrowUp'].includes(event.key)
                ) {
                  const links = getPageLinks();
                  const link = event.key === 'ArrowDown' ? links[0] : links.at(-1);
                  if (link) {
                    event.preventDefault();
                    link.focus();
                  }
                }
                if (event.key === 'Escape' && query) {
                  event.stopPropagation();
                  setQuery('');
                }
                if (event.key === 'Enter' && normalizedQuery) {
                  const first = filteredSections[0]?.items[0];
                  if (first) {
                    event.preventDefault();
                    handleNavigate(first.to);
                  }
                }
              }}
              data-testid="customize-search"
              className="w-full rounded-xl border border-border bg-bg-primary py-2.5 pl-9 pr-10 text-sm text-text-primary placeholder-text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 dark:border-dark-border dark:bg-dark-bg-primary dark:text-dark-text-primary dark:placeholder-dark-text-muted"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear page search"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded-lg p-2 text-text-muted hover:text-text-primary dark:text-dark-text-muted dark:hover:text-dark-text-primary"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <nav aria-label="Menu categories" className="flex gap-1.5 overflow-x-auto pb-1">
            {[
              { id: 'all', label: 'All' },
              { id: 'pinned', label: 'Pinned' },
              ...DISPLAY_SECTIONS,
            ].map((section) => (
              <button
                key={section.id}
                type="button"
                data-testid={`menu-category-${section.id}`}
                aria-pressed={(normalizedQuery ? 'all' : category) === section.id}
                onClick={() => {
                  setCategory(section.id);
                  setQuery('');
                }}
                className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${(normalizedQuery ? 'all' : category) === section.id ? 'border-primary/30 bg-primary/10 text-primary' : 'border-border text-text-secondary hover:bg-bg-tertiary dark:border-dark-border dark:text-dark-text-secondary dark:hover:bg-dark-bg-tertiary'}`}
              >
                {section.label}
              </button>
            ))}
          </nav>
        </div>

        <div
          className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3"
          data-testid="customize-items-list"
        >
          {!normalizedQuery && category === 'all' && (
            <section
              aria-label="Quick access"
              className="rounded-xl border border-border bg-bg-primary p-3 dark:border-dark-border dark:bg-dark-bg-primary"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary dark:text-dark-text-primary">
                  <Pin className="h-3.5 w-3.5 text-primary" />
                  Quick access
                </h3>
                {knownPins.length > 0 && (
                  <button
                    type="button"
                    aria-label={
                      arranging ? 'Finish arranging quick access' : 'Arrange quick access'
                    }
                    aria-pressed={arranging}
                    onClick={() => setArranging((prev) => !prev)}
                    className="rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {arranging ? 'Done' : 'Arrange'}
                  </button>
                )}
              </div>
              {knownPins.length === 0 ? (
                <p className="text-xs text-text-muted dark:text-dark-text-muted">
                  Pin pages below to keep them within reach.
                </p>
              ) : (
                <div
                  data-testid="quick-access-items"
                  className={`grid gap-1.5 ${arranging ? 'grid-cols-1' : 'grid-cols-2 @xl:grid-cols-3'}`}
                >
                  {knownPins.map(({ path, item }) => {
                    const Icon = item.icon;
                    const index = pinnedItems.indexOf(path);
                    return (
                      <div
                        key={path}
                        className="flex min-w-0 items-center rounded-lg border border-border dark:border-dark-border"
                      >
                        <NavLink
                          to={item.to}
                          end={item.to === '/'}
                          onClick={onNavigate}
                          title={item.label}
                          className={({ isActive }) =>
                            `flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${isActive ? 'bg-primary/10 text-primary' : 'text-text-secondary hover:bg-bg-tertiary dark:text-dark-text-secondary dark:hover:bg-dark-bg-tertiary'}`
                          }
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </NavLink>
                        {arranging && (
                          <div className="flex shrink-0 items-center pr-1">
                            <button
                              type="button"
                              aria-label={`Move ${item.label} earlier`}
                              disabled={index === 0}
                              onClick={() => movePin(path, -1)}
                              className="rounded p-1.5 text-text-secondary hover:bg-primary/10 disabled:opacity-25 dark:text-dark-text-secondary"
                            >
                              <ChevronUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Move ${item.label} later`}
                              disabled={index === pinnedItems.length - 1}
                              onClick={() => movePin(path, 1)}
                              className="rounded p-1.5 text-text-secondary hover:bg-primary/10 disabled:opacity-25 dark:text-dark-text-secondary"
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${item.label} from quick access`}
                              onClick={() =>
                                setPinnedItems((prev) => prev.filter((p) => p !== path))
                              }
                              className="rounded p-1.5 text-text-secondary hover:bg-error/10 hover:text-error dark:text-dark-text-secondary"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          <div role="status" className="text-xs text-text-muted dark:text-dark-text-muted">
            {normalizedQuery
              ? `${resultCount} matching pages`
              : category === 'all'
                ? 'Browse all pages'
                : `${resultCount} pages`}
          </div>
          {filteredSections.length === 0 && (
            <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center dark:border-dark-border">
              <Search className="mx-auto mb-2 h-6 w-6 text-text-muted dark:text-dark-text-muted" />
              <p className="text-sm text-text-secondary dark:text-dark-text-secondary">
                {category === 'pinned' && !normalizedQuery
                  ? 'No pinned pages yet'
                  : `No pages match “${query}”`}
              </p>
              {category === 'pinned' && !normalizedQuery && (
                <p className="mt-2 text-xs text-text-muted dark:text-dark-text-muted">
                  Use the pin icon on any page to add it here.
                </p>
              )}
              <button
                type="button"
                aria-label={
                  category === 'pinned' && !normalizedQuery
                    ? 'Browse all pages'
                    : 'Clear page search'
                }
                onClick={() => {
                  setQuery('');
                  if (category === 'pinned' && !normalizedQuery) setCategory('all');
                  searchRef.current?.focus();
                }}
                className="mt-3 text-sm font-medium text-primary"
              >
                {category === 'pinned' && !normalizedQuery ? 'Browse all pages' : 'Clear search'}
              </button>
            </div>
          )}
          {filteredSections.map((section) => {
            const groupOpen = Boolean(normalizedQuery) || category !== 'all' || isOpen(section.id);
            const SectionIcon = section.icon;
            const contentsId = `menu-section-${section.id}`;
            return (
              <section key={section.id} data-testid={`customize-group-${section.id}`}>
                <button
                  type="button"
                  aria-expanded={groupOpen}
                  aria-controls={contentsId}
                  disabled={Boolean(normalizedQuery) || category !== 'all'}
                  onClick={() => toggle(section.id)}
                  data-testid={`customize-group-toggle-${section.id}`}
                  className="mb-2 flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-xs font-semibold text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:text-dark-text-secondary"
                >
                  <SectionIcon className="h-3.5 w-3.5" />
                  <span className="flex-1">{section.label}</span>
                  {section.badge && (
                    <span className="rounded bg-primary/10 px-1.5 text-[10px] text-primary">
                      {section.badge}
                    </span>
                  )}
                  <span className="font-normal text-text-muted dark:text-dark-text-muted">
                    {section.items.length}
                  </span>
                  <ChevronRight
                    className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${groupOpen ? 'rotate-90' : ''}`}
                  />
                </button>
                {groupOpen && (
                  <div id={contentsId} className="grid grid-cols-1 gap-2 @xl:grid-cols-2">
                    {section.items.map((item) => {
                      const isPinned = pinnedTargets.has(item.to);
                      const isActive = isNavigationActive(location.pathname, item.to);
                      const Icon = item.icon;
                      return (
                        <div
                          key={item.to}
                          data-active={isActive}
                          data-testid={`customize-item-${item.to.replace(/\//g, '-').replace(/^-/, '')}`}
                          className={`group flex min-w-0 items-center rounded-xl border transition-colors focus-within:ring-2 focus-within:ring-primary/40 ${isActive ? 'border-primary/30 bg-primary/10' : 'border-border bg-bg-primary hover:border-primary/30 dark:border-dark-border dark:bg-dark-bg-primary'}`}
                        >
                          <NavLink
                            data-menu-page-link
                            to={item.to}
                            end={item.to === '/'}
                            onClick={onNavigate}
                            onKeyDown={handlePageKeyDown}
                            className="flex min-w-0 flex-1 items-start gap-3 rounded-xl px-3 py-3 focus-visible:outline-none"
                          >
                            <span
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${isActive ? 'bg-primary/15 text-primary' : 'bg-bg-tertiary text-text-secondary dark:bg-dark-bg-tertiary dark:text-dark-text-secondary'}`}
                            >
                              <Icon className="h-4 w-4" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span
                                className={`block text-sm font-medium ${isActive ? 'text-primary' : 'text-text-primary dark:text-dark-text-primary'}`}
                              >
                                {item.label}
                              </span>
                              <span className="mt-0.5 block text-xs leading-relaxed text-text-muted dark:text-dark-text-muted">
                                {NAV_DESCRIPTIONS[item.to]}
                              </span>
                            </span>
                          </NavLink>
                          <button
                            type="button"
                            aria-pressed={isPinned}
                            aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${item.label} ${isPinned ? 'from' : 'to'} quick access`}
                            title={isPinned ? 'Unpin from quick access' : 'Pin to quick access'}
                            onClick={(e) => handleTogglePin(e, item.to)}
                            data-testid={`customize-pin-${item.to.replace(/\//g, '-').replace(/^-/, '')}`}
                            className={`mr-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${isPinned ? 'bg-primary/10 text-primary' : 'text-text-muted hover:bg-primary/10 hover:text-primary dark:text-dark-text-muted'}`}
                          >
                            <Pin
                              className="h-3.5 w-3.5"
                              style={isPinned ? { fill: 'currentColor' } : undefined}
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </>
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-4 py-2 text-xs text-text-muted dark:border-dark-border dark:text-dark-text-muted"
        data-testid="customize-pin-footer"
      >
        <span className="flex items-center gap-1.5">
          <Pin className="h-3 w-3" />
          {pinnedItems.length} / {MAX_PINNED_ITEMS} pinned
        </span>
        <span id={keyboardHelpId}>↑↓ Browse · Enter Open · Esc Close</span>
      </div>
    </div>
  );
}
