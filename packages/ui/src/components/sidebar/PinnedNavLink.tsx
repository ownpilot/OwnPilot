/**
 * PinnedNavLink — A sidebar navigation link with active state, icon, and optional badge.
 *
 * Extracted from Sidebar.tsx to reduce its size. Handles the special Chat
 * route (/) by resetting the conversation when clicked while already on it.
 */

import { useLocation, useNavigate, useSearchParams, NavLink } from 'react-router';
import { useChatStore } from '../../hooks/useChatStore';
import { chatApi } from '../../api/endpoints/chat';
import { ignoreError } from '../../utils/ignore-error';
import type { NavItem } from '../../constants/nav-items';

interface PinnedNavLinkProps {
  item: NavItem;
  badge?: number;
  onCloseCustomize?: () => void;
  isCustomizeOpen?: boolean;
  isCollapsed?: boolean;
}

export function PinnedNavLink({
  item,
  badge,
  onCloseCustomize,
  isCustomizeOpen,
  isCollapsed = false,
}: PinnedNavLinkProps) {
  const Icon = item.icon;
  const location = useLocation();
  const { clearMessages, provider, model, sessionId, messages } = useChatStore();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const handleClick = (e: React.MouseEvent) => {
    onCloseCustomize?.();
    // Chat item: if already on "/" start a new chat instead of no-op navigation
    if (item.to === '/' && location.pathname === '/') {
      e.preventDefault();
      clearMessages();
      navigate('/', { replace: true });
      // Reset backend context (best-effort)
      ignoreError(chatApi.resetContext(provider, model), 'sidebar:resetContext');
    }
  };

  // Chat link: de-highlight when a conversation is active
  const hasActiveConversation =
    item.to === '/' && (sessionId || searchParams.get('conversationId') || messages.length > 0);

  return (
    <NavLink
      to={item.to}
      end={item.to === '/'}
      onClick={handleClick}
      title={isCollapsed ? item.label : undefined}
      aria-label={item.label}
      className={({ isActive }) =>
        `relative flex min-w-0 items-center border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${isCollapsed ? 'min-h-14 flex-col justify-center gap-1 rounded-xl px-1 py-2' : 'gap-2 rounded-lg px-3 py-2.5 md:py-2'} text-sm ${
          isActive && !isCustomizeOpen && !hasActiveConversation
            ? 'border-primary/25 bg-primary/10 font-medium text-primary'
            : 'border-transparent text-text-secondary dark:text-dark-text-secondary hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary'
        }`
      }
    >
      <Icon className={`${isCollapsed ? 'h-5 w-5' : 'h-4 w-4'} shrink-0`} />
      <span
        className={isCollapsed ? 'max-w-full truncate text-[10px] leading-3' : 'truncate flex-1'}
      >
        {item.label}
      </span>
      {badge != null && badge > 0 && (
        <span
          className={`${isCollapsed ? 'absolute -right-1 -top-1' : 'ml-auto'} min-w-[1.25rem] h-5 px-1 flex items-center justify-center rounded-full bg-error text-white text-[10px] font-bold leading-none`}
        >
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </NavLink>
  );
}
