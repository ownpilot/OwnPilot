/**
 * HeaderItemsBar — renders 3 configurable header zones (left, center, right).
 *
 * Each zone reads its entries from useLayoutConfig zone config.
 * Falls back to legacy useHeaderItems if zones are empty (migration compat).
 * Desktop only — Layout guards with {!isMobile && <HeaderItemsBar />}.
 */
import { useState, useCallback, useEffect } from 'react';
import { useHeaderItems } from '../hooks/useHeaderItems';
import { useLayoutConfig } from '../hooks/useLayoutConfig';
import { NAV_ITEM_MAP } from '../constants/nav-items';
import { HeaderItem } from './HeaderItem';
import { HeaderGroup, type HeaderGroupControl } from './HeaderGroup';
import type { HeaderZoneId, HeaderZoneEntry, HeaderItemDisplayMode } from '../types/layout-config';

const ZONE_IDS: HeaderZoneId[] = ['left', 'center', 'right'];

function ZoneEntries({
  entries,
  displayMode,
  scope,
  menuControl,
}: {
  entries: HeaderZoneEntry[];
  displayMode: HeaderItemDisplayMode;
  scope: string;
  menuControl: HeaderGroupControl;
}) {
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map((entry, index) => {
        if (entry.type === 'item') {
          const navItem = NAV_ITEM_MAP.get(entry.path);
          if (!navItem) return null;
          return <HeaderItem key={entry.path} item={navItem} displayMode={displayMode} />;
        }
        if (entry.type === 'group') {
          const menuKey = `${scope}:${index}:${entry.id}`;
          return (
            <HeaderGroup
              key={menuKey}
              config={entry}
              displayMode={displayMode}
              menuKey={menuKey}
              menuControl={menuControl}
            />
          );
        }
        return null;
      })}
    </>
  );
}

export function HeaderItemsBar({
  isOverlayOpen = false,
  onGroupOpen,
}: { isOverlayOpen?: boolean; onGroupOpen?: () => void } = {}) {
  const { headerItems } = useHeaderItems();
  const { config, getZone } = useLayoutConfig();
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const onOpenChange = useCallback(
    (key: string, open: boolean) => {
      setActiveGroup((current) => (open ? key : current === key ? null : current));
      if (open) onGroupOpen?.();
    },
    [onGroupOpen]
  );
  useEffect(() => {
    if (isOverlayOpen) setActiveGroup(null);
  }, [isOverlayOpen]);
  const menuControl: HeaderGroupControl = {
    activeKey: isOverlayOpen ? null : activeGroup,
    onOpenChange,
  };

  // Check if any zone has entries
  const hasZoneEntries = ZONE_IDS.some((id) => getZone(id).entries.length > 0);

  // Fallback: if no zone entries configured, render legacy headerItems in center zone
  if (!hasZoneEntries && headerItems.length === 0) return null;

  if (!hasZoneEntries) {
    // Legacy mode: render all headerItems as a single flat bar
    const displayMode = config.header.itemDisplayMode;
    return (
      <nav
        aria-label="Header shortcuts"
        className="flex min-w-0 items-center gap-1 overflow-x-auto py-1"
      >
        {headerItems.map((cfg, index) => {
          if (cfg.type === 'item') {
            const navItem = NAV_ITEM_MAP.get(cfg.path);
            if (!navItem) return null;
            return <HeaderItem key={cfg.path} item={navItem} displayMode={displayMode} />;
          }
          if (cfg.type === 'group') {
            const menuKey = `legacy:${index}:${cfg.id}`;
            return (
              <HeaderGroup
                key={menuKey}
                config={cfg}
                displayMode={displayMode}
                menuKey={menuKey}
                menuControl={menuControl}
              />
            );
          }
          return null;
        })}
      </nav>
    );
  }

  // Zone mode: left | center | right
  const leftZone = getZone('left');
  const centerZone = getZone('center');
  const rightZone = getZone('right');

  const zones = [
    { zone: leftZone, justify: 'justify-start' },
    { zone: centerZone, justify: 'justify-center' },
    { zone: rightZone, justify: 'justify-end' },
  ];

  return (
    <nav
      aria-label="Header shortcuts"
      className="flex min-w-0 items-center gap-3 overflow-x-auto py-1"
    >
      {zones.map(({ zone, justify }, idx) => {
        if (zone.entries.length === 0) return null;
        return (
          <div key={idx} className={`flex shrink-0 items-center gap-1 ${justify}`}>
            <ZoneEntries
              entries={zone.entries}
              displayMode={zone.displayMode}
              scope={ZONE_IDS[idx]!}
              menuControl={menuControl}
            />
          </div>
        );
      })}
    </nav>
  );
}
