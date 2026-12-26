/**
 * Pure derivations over the claw list.
 *
 * Split out of ClawsPage.tsx. These were inline `claws.filter(...)` chains in
 * the component body, re-evaluated on every render and untestable in isolation.
 * They depend on nothing but their arguments.
 */

import type { ClawConfig } from '../../api/endpoints/claws';
import { clawPlan, isActive, needsReflection } from '../../utils/claw-status';

const STOPPED_STATES = ['stopped', 'completed', 'failed'];
const ATTENTION_HEALTH = ['watch', 'stuck', 'expensive', 'failed'];

export interface ClawFilters {
  searchQuery: string;
  filterMode: string;
  filterState: string;
}

export function filterClaws(claws: ClawConfig[], filters: ClawFilters): ClawConfig[] {
  const { searchQuery, filterMode, filterState } = filters;
  return claws.filter((c) => {
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      if (
        !c.name.toLowerCase().includes(q) &&
        !c.mission.toLowerCase().includes(q) &&
        !c.id.toLowerCase().includes(q)
      )
        return false;
    }
    if (filterMode && c.mode !== filterMode) return false;
    if (filterState) {
      const state = c.session?.state ?? 'stopped';
      if (filterState === 'active' && !isActive(c)) return false;
      if (filterState === 'attention' && !ATTENTION_HEALTH.includes(c.health?.status ?? 'healthy'))
        return false;
      if (filterState === 'stopped' && !STOPPED_STATES.includes(state)) return false;
      if (filterState === 'paused' && state !== 'paused') return false;
    }
    return true;
  });
}

export function countRunning(claws: ClawConfig[]): number {
  return claws.filter(isActive).length;
}

/**
 * Attention buckets surfaced at page level so an operator sees them without
 * drilling into individual claws.
 */
export function deriveAttention(claws: ClawConfig[]): {
  reflectClaws: ClawConfig[];
  stalledClaws: ClawConfig[];
  failedClaws: ClawConfig[];
  operatorQueuedClaws: ClawConfig[];
} {
  return {
    reflectClaws: claws.filter(needsReflection),
    stalledClaws: claws.filter((c) => clawPlan(c.session?.tasks).stalled),
    failedClaws: claws.filter((c) => c.session?.state === 'failed'),
    operatorQueuedClaws: claws.filter((c) => c.session?.nextIntent?.startsWith('[OPERATOR] ')),
  };
}
