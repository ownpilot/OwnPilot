import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { Outlet, useLocation } from 'react-router';
import { useGateway, type ConnectionStatus } from '../hooks/useWebSocket';
import { useIsMobile } from '../hooks/useMediaQuery';
import { LayoutGrid, Settings } from './icons';
import { RealtimeBridge, type BadgeCounts } from './RealtimeBridge';
import { SecurityBanner } from './SecurityBanner';
import { Sidebar } from './Sidebar';
import { usePanelCollapse } from '../hooks/usePanelCollapse';
import { STORAGE_KEYS } from '../constants/storage-keys';
import { HeaderItemsProvider } from '../hooks/useHeaderItems';
import { navGroups } from '../constants/nav-items';
import { LayoutConfigProvider } from '../hooks/useLayoutConfig';
import { HeaderItemsBar } from './HeaderItemsBar';
import { HeaderGroup } from './HeaderGroup';
import { FleetStatusIndicator } from './FleetStatusIndicator';
import { MainMenu } from './MainMenu';

const StatsPanel = lazy(() => import('./StatsPanel').then((m) => ({ default: m.StatsPanel })));
const DebugDrawer = lazy(() => import('./DebugDrawer').then((m) => ({ default: m.DebugDrawer })));
const MiniChat = lazy(() => import('./MiniChat').then((m) => ({ default: m.MiniChat })));
const MiniTerminal = lazy(() =>
  import('./MiniTerminal').then((m) => ({ default: m.MiniTerminal }))
);
const GlobalSearchOverlay = lazy(() =>
  import('./GlobalSearchOverlay').then((m) => ({ default: m.GlobalSearchOverlay }))
);

const CONNECTION_STYLES: Record<
  ConnectionStatus,
  { color: string; pulse: boolean; label: string }
> = {
  connected: { color: 'bg-success', pulse: false, label: 'Connected' },
  connecting: { color: 'bg-warning', pulse: true, label: 'Connecting...' },
  disconnected: { color: 'bg-error', pulse: false, label: 'Disconnected' },
  error: { color: 'bg-error', pulse: false, label: 'Connection Error' },
};

/** For this long a click on the button belongs to the hover that opened the menu. */
const CLICK_AFTER_HOVER_MS = 1000;

export function Layout() {
  const { status: wsStatus } = useGateway();
  const isMobile = useIsMobile();
  const [isSidebarCollapsed, setIsSidebarCollapsed] = usePanelCollapse(
    STORAGE_KEYS.SIDEBAR_COLLAPSED,
    true
  );
  const [isStatsPanelCollapsed, setIsStatsPanelCollapsed] = useState(true);
  // PulseSlotGrid removed from header — available as widget in zone config
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isCustomizePanelOpen, setIsCustomizePanelOpen] = useState(false);
  const [isSettingsDropdownOpen, setIsSettingsDropdownOpen] = useState(false);
  const [badgeCounts, setBadgeCounts] = useState<BadgeCounts>({ inbox: 0, tasks: 0 });
  const handleBadgeUpdate = useCallback(
    (updater: (prev: BadgeCounts) => BadgeCounts) => setBadgeCounts(updater),
    []
  );
  const location = useLocation();

  // The address changes at once, but `location` only when the code of the page is there.
  // This is the entry of the address at which the menu was opened.
  const menuOpenedAt = useRef<string | undefined>(undefined);
  const menuHoveredAt = useRef(-Infinity);

  const handleCustomizeToggle = useCallback(() => {
    menuOpenedAt.current = window.history.state?.key;
    setIsCustomizePanelOpen((open) => !open);
    setIsSettingsDropdownOpen(false);
    setIsSearchOpen(false);
  }, []);

  /** Opens the menu for a pointer that rests on its button. */
  const handleCustomizeOpen = useCallback(() => {
    menuHoveredAt.current = Date.now();
    menuOpenedAt.current = window.history.state?.key;
    setIsCustomizePanelOpen(true);
    setIsSettingsDropdownOpen(false);
    setIsSearchOpen(false);
  }, []);

  const handleCloseCustomize = useCallback(() => {
    setIsCustomizePanelOpen(false);
  }, []);

  // The backdrop covers the button of the menu. Who points at the button and clicks wants the
  // menu open, so that click must not close what the pointer opened a moment before.
  const handleMenuBackdropClick = useCallback((event: React.MouseEvent) => {
    if (
      Date.now() - menuHoveredAt.current < CLICK_AFTER_HOVER_MS &&
      document
        .elementsFromPoint(event.clientX, event.clientY)
        .some((element) => element.getAttribute('aria-controls') === 'main-menu')
    )
      return;
    setIsCustomizePanelOpen(false);
  }, []);

  const handleHeaderGroupOpen = useCallback(() => {
    setIsCustomizePanelOpen(false);
    setIsSettingsDropdownOpen(false);
    setIsSearchOpen(false);
  }, []);

  const handleSearchOpen = useCallback(() => {
    setIsCustomizePanelOpen(false);
    setIsSettingsDropdownOpen(false);
    setIsSearchOpen(true);
  }, []);

  // Navigation from any entry point dismisses the full menu, unless it was opened after that
  // navigation, while the page was still loading.
  useEffect(() => {
    if (menuOpenedAt.current !== location.key) setIsCustomizePanelOpen(false);
  }, [location.key]);

  const handleSidebarToggle = useCallback(() => {
    setIsSidebarCollapsed(!(isSidebarCollapsed || isCustomizePanelOpen));
    setIsCustomizePanelOpen(false);
  }, [isSidebarCollapsed, isCustomizePanelOpen, setIsSidebarCollapsed]);

  // Reset badges when navigating to their respective pages.
  // /inbox redirects to /history, so the badge reset now keys off /history.
  useEffect(() => {
    if (location.pathname === '/history' || location.pathname.startsWith('/history/')) {
      setBadgeCounts((prev) => (prev.inbox === 0 ? prev : { ...prev, inbox: 0 }));
    }
    if (location.pathname === '/tasks' || location.pathname.startsWith('/tasks/')) {
      setBadgeCounts((prev) => (prev.tasks === 0 ? prev : { ...prev, tasks: 0 }));
    }
  }, [location.pathname]);

  // Global Ctrl+K / Cmd+K to open search overlay
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        handleSearchOpen();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleSearchOpen]);

  const handleSettingsOpenChange = useCallback((_key: string, open: boolean) => {
    setIsSettingsDropdownOpen(open);
    if (open) {
      setIsCustomizePanelOpen(false);
      setIsSearchOpen(false);
    }
  }, []);

  const settingsGroup = navGroups.find((g) => g.id === 'settings');

  const connectionStyle = CONNECTION_STYLES[wsStatus];

  return (
    <LayoutConfigProvider>
      <HeaderItemsProvider>
        {/* Skip-to-content link — first focusable element for keyboard users */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:bg-bg-secondary dark:focus:bg-dark-bg-secondary focus:text-text-primary dark:focus:text-dark-text-primary focus:rounded-md focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-primary focus:text-sm focus:font-medium"
        >
          Skip to content
        </a>

        <div className="flex flex-col h-screen bg-bg-primary dark:bg-dark-bg-primary">
          {/* Global Header Bar — 5 zones: Brand | Left | Center | Right | Settings */}
          <header className="relative h-12 flex items-center px-4 border-b border-border dark:border-dark-border bg-bg-secondary dark:bg-dark-bg-secondary shrink-0 z-50">
            {/* Zone 1: Brand (fixed) */}
            <div className="flex items-center gap-2 shrink-0">
              {isMobile && (
                <button
                  type="button"
                  onClick={handleCustomizeToggle}
                  className="flex min-h-9 items-center gap-1.5 rounded-lg bg-primary-dark px-2.5 text-white shadow-sm hover:bg-primary-dark/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary dark:focus-visible:ring-offset-dark-bg-secondary"
                  aria-label="Open menu"
                  aria-controls="main-menu"
                  aria-expanded={isCustomizePanelOpen}
                  aria-haspopup="dialog"
                >
                  <LayoutGrid className="h-4 w-4" />
                  <span className="text-xs font-semibold">Menu</span>
                </button>
              )}
              <h1 className="font-semibold text-text-primary dark:text-dark-text-primary whitespace-nowrap text-sm">
                OwnPilot
              </h1>
            </div>

            {/* Zones 2-4: Configurable header zones (desktop only) */}
            {!isMobile && (
              <>
                <div className="w-px h-5 bg-border dark:bg-dark-border mx-3 shrink-0" />
                <HeaderItemsBar
                  isOverlayOpen={isCustomizePanelOpen || isSettingsDropdownOpen || isSearchOpen}
                  onGroupOpen={handleHeaderGroupOpen}
                />
              </>
            )}

            {/* Spacer — pushes settings to far right */}
            <div className="flex-1" />

            {/* Zone 5: Settings dropdown + status (fixed) */}
            <div className="flex items-center gap-2 shrink-0 ml-3">
              {/* Fleet attention chip — only renders when Claws need
                    intervention. Visible from every page so escalations and
                    reflections don't get missed by an operator working in
                    chat / workflows / settings. */}
              <FleetStatusIndicator />
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${connectionStyle.color} ${connectionStyle.pulse ? 'animate-pulse' : ''}`}
                title={connectionStyle.label}
              />
              {settingsGroup && (
                <HeaderGroup
                  config={{
                    type: 'group',
                    id: 'settings',
                    label: 'Settings',
                    items: settingsGroup.items.map((item) => item.to),
                  }}
                  trigger={{ icon: Settings, label: 'Settings menu', compact: true }}
                  menuControl={{
                    activeKey: isSettingsDropdownOpen ? 'settings' : null,
                    onOpenChange: handleSettingsOpenChange,
                  }}
                />
              )}
            </div>
          </header>

          {/* Body: sidebar + content + stats */}
          <div className="relative z-0 flex flex-1 overflow-hidden min-h-0">
            {!isMobile && (
              <Sidebar
                isCollapsed={isSidebarCollapsed || isCustomizePanelOpen}
                onToggleCollapsed={handleSidebarToggle}
                onSearchOpen={handleSearchOpen}
                onCustomizeToggle={handleCustomizeToggle}
                onCustomizeOpen={handleCustomizeOpen}
                isCustomizeOpen={isCustomizePanelOpen}
                onCloseCustomize={handleCloseCustomize}
                wsStatus={wsStatus}
                badgeCounts={badgeCounts}
              />
            )}

            {/* The full menu overlays content rather than adding another column. */}
            {isCustomizePanelOpen && (
              <MainMenu
                isMobile={isMobile}
                onClose={handleCloseCustomize}
                onBackdropClick={handleMenuBackdropClick}
                onNavigate={handleCloseCustomize}
              />
            )}

            {/* Main Content */}
            <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
              <SecurityBanner />
              <main
                id="main-content"
                className="flex-1 flex flex-col overflow-y-auto min-h-0"
                tabIndex={-1}
              >
                <Outlet />
              </main>
            </div>

            {/* Right Sidebar - Stats or Detail Panel (desktop only) */}
            {!isMobile && (
              <Suspense fallback={null}>
                <StatsPanel
                  isCollapsed={isStatsPanelCollapsed}
                  onToggle={() => setIsStatsPanelCollapsed(!isStatsPanelCollapsed)}
                />
              </Suspense>
            )}
          </div>

          {/* Realtime WS→UI wiring (invisible) */}
          <RealtimeBridge onBadgeUpdate={handleBadgeUpdate} />

          {/* Floating mini chat widget (desktop only, hidden on ChatPage) */}
          {!isMobile && (
            <Suspense fallback={null}>
              <MiniChat />
            </Suspense>
          )}

          {/* Floating mini terminal widget (desktop only, hidden on CodingAgentsPage) */}
          {!isMobile && (
            <Suspense fallback={null}>
              <MiniTerminal />
            </Suspense>
          )}

          {/* Debug Drawer */}
          <Suspense fallback={null}>
            <DebugDrawer />
          </Suspense>

          {/* Global Search Overlay */}
          {isSearchOpen && (
            <Suspense fallback={null}>
              <GlobalSearchOverlay onClose={() => setIsSearchOpen(false)} />
            </Suspense>
          )}
        </div>
      </HeaderItemsProvider>
    </LayoutConfigProvider>
  );
}
