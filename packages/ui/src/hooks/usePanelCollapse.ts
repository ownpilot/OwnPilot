import { useEffect, useState } from 'react';

/** Keep panel width preferences across page changes and reloads. */
export function usePanelCollapse(storageKey: string, initiallyCollapsed = false) {
  const [isCollapsed, setIsCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved === 'true' ? true : saved === 'false' ? false : initiallyCollapsed;
    } catch {
      return initiallyCollapsed;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, String(isCollapsed));
    } catch {
      // Panel controls still work when preference storage is unavailable.
    }
  }, [storageKey, isCollapsed]);

  return [isCollapsed, setIsCollapsed] as const;
}
