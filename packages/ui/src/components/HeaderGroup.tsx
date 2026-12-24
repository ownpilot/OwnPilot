/** A named shortcut group with a viewport-safe, keyboard-accessible dropdown. */
import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useId,
  type ComponentType,
} from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useLocation } from 'react-router';
import { ChevronDown } from './icons';
import { NAV_ITEM_MAP } from '../constants/nav-items';
import { NAV_DESCRIPTIONS } from '../constants/nav-descriptions';
import { isNavigationActive } from '../utils/navigation';
import type { HeaderItemConfig } from '../hooks/useHeaderItems';
import type { HeaderItemDisplayMode } from '../types/layout-config';

type GroupConfig = Extract<HeaderItemConfig, { type: 'group' }>;
type Position = { left: number; top: number; width: number; maxHeight: number };
export interface HeaderGroupControl {
  activeKey: string | null;
  onOpenChange: (key: string, open: boolean) => void;
}

export function HeaderGroup({
  config,
  displayMode = 'icon',
  menuKey,
  menuControl,
  trigger,
}: {
  config: GroupConfig;
  displayMode?: HeaderItemDisplayMode;
  menuKey?: string;
  menuControl?: HeaderGroupControl;
  trigger?: { icon: ComponentType<{ className?: string }>; label: string; compact?: boolean };
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const instanceKey = menuKey ?? config.id;
  const onOpenChange = menuControl?.onOpenChange;
  const isOpen = onOpenChange ? menuControl?.activeKey === instanceKey : localOpen;
  const setOpen = useCallback(
    (open: boolean) => {
      if (onOpenChange) onOpenChange(instanceKey, open);
      else setLocalOpen(open);
    },
    [instanceKey, onOpenChange]
  );
  const [position, setPosition] = useState<Position | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  const focusRequest = useRef<'first' | 'last' | null>(null);
  const menuId = useId();
  const location = useLocation();
  const items = config.items.flatMap((path) => {
    const item = NAV_ITEM_MAP.get(path);
    return item ? [item] : [];
  });
  const hasActiveChild = items.some((item) => isNavigationActive(location.pathname, item.to));
  const close = useCallback(() => {
    setOpen(false);
    focusRequest.current = null;
  }, [setOpen]);

  useEffect(() => close(), [location.key, close]);

  // A portal keeps dropdowns visible when the shortcut strip scrolls horizontally.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(280, Math.max(0, window.innerWidth - 16));
      const top = rect.bottom + 6;
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        top,
        width,
        maxHeight: Math.max(0, window.innerHeight - top - 8),
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: MouseEvent | FocusEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) close();
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('focusin', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('focusin', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isOpen, close]);

  useEffect(() => {
    if (!isOpen || !position || !focusRequest.current) return;
    const links = menuRef.current?.querySelectorAll<HTMLAnchorElement>('a');
    const link = focusRequest.current === 'last' ? links?.[links.length - 1] : links?.[0];
    link?.focus();
    focusRequest.current = null;
  }, [isOpen, position]);

  const GroupIcon = trigger?.icon ?? items[0]?.icon;
  return (
    <div className="shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={trigger?.label ?? `${config.label} shortcuts`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onClick={() => {
          focusRequest.current = null;
          setOpen(!isOpen);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          const last = event.key === 'ArrowUp';
          const links = menuRef.current?.querySelectorAll<HTMLAnchorElement>('a');
          if (isOpen && links?.length) (last ? links[links.length - 1] : links[0])?.focus();
          else {
            focusRequest.current = last ? 'last' : 'first';
            setOpen(true);
          }
        }}
        title={config.label}
        className={`flex h-8 items-center rounded-lg border font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${trigger?.compact ? 'w-8 justify-center' : 'max-w-40 gap-1.5 px-2.5 text-xs'} ${hasActiveChild || isOpen ? 'border-primary/25 bg-primary/10 text-primary' : 'border-border text-text-secondary hover:bg-bg-tertiary dark:border-dark-border dark:text-dark-text-secondary dark:hover:bg-dark-bg-tertiary'}`}
      >
        {displayMode !== 'text' && GroupIcon && <GroupIcon className="h-4 w-4 shrink-0" />}
        {!trigger?.compact && <span className="truncate">{config.label}</span>}
        {!trigger?.compact && (
          <ChevronDown
            className={`h-3 w-3 shrink-0 transition-transform motion-reduce:transition-none ${isOpen ? 'rotate-180' : ''}`}
          />
        )}
      </button>
      {isOpen &&
        position &&
        createPortal(
          <nav
            ref={menuRef}
            id={menuId}
            aria-label={`${config.label} shortcuts`}
            style={position}
            className="fixed z-[70] overflow-y-auto rounded-xl border border-border bg-bg-secondary p-1.5 shadow-xl dark:border-dark-border dark:bg-dark-bg-secondary"
            onKeyDown={(event) => {
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              const links = [...(menuRef.current?.querySelectorAll<HTMLAnchorElement>('a') ?? [])];
              if (!links.length) return;
              event.preventDefault();
              const current = links.indexOf(document.activeElement as HTMLAnchorElement);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? links.length - 1
                    : (current + (event.key === 'ArrowDown' ? 1 : -1) + links.length) %
                      links.length;
              links[next]?.focus();
            }}
          >
            <p className="px-2.5 py-2 text-xs font-semibold text-text-muted dark:text-dark-text-muted">
              {config.label}
            </p>
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  onClick={close}
                  className={({ isActive }) =>
                    `flex items-start gap-2.5 rounded-lg px-2.5 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${isActive ? 'bg-primary/10 text-primary' : 'text-text-secondary hover:bg-bg-tertiary dark:text-dark-text-secondary dark:hover:bg-dark-bg-tertiary'}`
                  }
                >
                  <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{item.label}</span>
                    <span className="mt-0.5 block text-xs text-text-muted dark:text-dark-text-muted">
                      {NAV_DESCRIPTIONS[item.to]}
                    </span>
                  </span>
                </NavLink>
              );
            })}
            {items.length === 0 && (
              <p className="px-2.5 py-3 text-xs text-text-muted dark:text-dark-text-muted">
                No shortcuts in this group.
              </p>
            )}
          </nav>,
          document.body
        )}
    </div>
  );
}
