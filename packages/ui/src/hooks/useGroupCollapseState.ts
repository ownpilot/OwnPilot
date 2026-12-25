/**
 * useGroupCollapseState — manages open/closed state for collapsible groups.
 *
 * Persists to a stable localStorage key as Record<string, boolean>.
 * Groups default to open (true) unless explicitly collapsed.
 */
import { useState, useCallback } from 'react';
import { STORAGE_KEYS } from '../constants/storage-keys';

type CollapseState = Record<string, boolean>;

function readState(storageKey: string): CollapseState {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as CollapseState;
      }
    }
  } catch {
    // Malformed JSON — fall through to empty
  }
  return {};
}

export function useGroupCollapseState(storageKey: string = STORAGE_KEYS.GROUP_COLLAPSE) {
  const [state, setState] = useState<CollapseState>(() => readState(storageKey));

  const isOpen = useCallback((groupId: string): boolean => state[groupId] !== false, [state]);

  const toggle = useCallback(
    (groupId: string) => {
      setState((prev) => {
        const wasOpen = prev[groupId] !== false; // default open
        const next = { ...prev, [groupId]: !wasOpen };
        try {
          localStorage.setItem(storageKey, JSON.stringify(next));
        } catch {
          // Storage full or unavailable
        }
        return next;
      });
    },
    [storageKey]
  );

  return { isOpen, toggle };
}
