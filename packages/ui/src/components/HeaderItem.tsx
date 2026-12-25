/**
 * HeaderItem — single pinned nav item rendered in the header bar.
 *
 * Display mode controls rendering: icon-only, icon+text, or text-only.
 * Navigates on click. Shows active state when on the matching route.
 */
import { NavLink } from 'react-router';
import type { NavItem } from '../constants/nav-items';
import type { HeaderItemDisplayMode } from '../types/layout-config';

export function HeaderItem({
  item,
  displayMode = 'icon',
}: {
  item: NavItem;
  displayMode?: HeaderItemDisplayMode;
}) {
  const Icon = item.icon;

  return (
    <NavLink
      to={item.to}
      end={item.to === '/'}
      aria-label={item.label}
      title={item.label}
      className={({ isActive }) =>
        `h-8 shrink-0 flex items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
          displayMode === 'icon' ? 'w-8' : 'px-2 gap-1.5'
        } ${
          isActive
            ? 'bg-primary/15 text-primary'
            : 'text-text-secondary dark:text-dark-text-secondary hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary'
        }`
      }
    >
      {displayMode !== 'text' && <Icon className="w-4 h-4 shrink-0" />}
      {displayMode !== 'icon' && (
        <span className="text-xs font-medium truncate max-w-[80px]">{item.label}</span>
      )}
    </NavLink>
  );
}
