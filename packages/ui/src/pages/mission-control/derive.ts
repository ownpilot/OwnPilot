/**
 * Ordering, filtering and feed assembly for Mission Control.
 *
 * These decide what an operator sees first across the whole fleet, so their
 * edge cases matter: a claw that has stalled mid-task but still reports
 * `running` must outrank a healthy running claw, and the "attention" filter
 * must agree with the ordering rather than drift from it. Extracted from
 * MissionControlPage.tsx (1109 LOC), where they were reachable only by
 * rendering the page.
 */

import type { ClawConfig, ClawPlanHistoryEntry } from '../../api';
import { attentionScore } from '../../utils/claw-status';

/** How many activity entries the unified feed keeps, across all claws. */
export const ACTIVITY_FEED_LIMIT = 30;

export type FleetFilter = 'all' | 'attention' | 'running' | 'paused' | 'failed' | 'escalation';

export function matchesFilter(claw: ClawConfig, filter: FleetFilter): boolean {
  const s = claw.session?.state ?? 'stopped';
  if (filter === 'all') return true;
  if (filter === 'running') return s === 'running' || s === 'starting' || s === 'waiting';
  if (filter === 'paused') return s === 'paused';
  if (filter === 'failed') return s === 'failed';
  if (filter === 'escalation') return s === 'escalation_pending';
  // Kept in terms of attentionScore so the filter cannot drift from the sort.
  if (filter === 'attention') return attentionScore(claw) <= 3;
  return true;
}

/** Name/id substring match, case-insensitive. An empty query matches all. */
export function matchesSearch(claw: ClawConfig, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return true;
  return claw.name.toLowerCase().includes(q) || claw.id.includes(q);
}

/** Filter + search + attention sort, as the fleet grid renders it. */
export function selectVisibleClaws(
  claws: ClawConfig[],
  filter: FleetFilter,
  search: string
): ClawConfig[] {
  return [...claws]
    .filter((c) => matchesFilter(c, filter))
    .filter((c) => matchesSearch(c, search))
    .sort((a, b) => attentionScore(a) - attentionScore(b));
}

export interface ActivityEntry {
  claw: ClawConfig;
  entry: ClawPlanHistoryEntry;
  at: string;
}

/**
 * Unified newest-first timeline of plan-history entries across every claw,
 * capped so one chatty claw cannot crowd out the rest of the fleet.
 */
export function buildActivityFeed(
  claws: ClawConfig[],
  limit = ACTIVITY_FEED_LIMIT
): ActivityEntry[] {
  const all: ActivityEntry[] = [];
  for (const c of claws) {
    for (const e of c.session?.planHistory ?? []) {
      all.push({ claw: c, entry: e, at: e.at });
    }
  }
  all.sort((a, b) => (a.at < b.at ? 1 : -1));
  return all.slice(0, limit);
}

/** Claws sitting on an escalation that has not been answered yet. */
export function selectEscalations(claws: ClawConfig[]): ClawConfig[] {
  return claws.filter(
    (c) => c.session?.state === 'escalation_pending' && c.session.pendingEscalation
  );
}
