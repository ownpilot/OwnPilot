/**
 * Unified Agent Types
 *
 * Unified agent types for the Autonomous Hub.
 */

import type { AgentSoul, AgentCrew } from '../../api/endpoints/souls';

export type AgentKind = 'chat' | 'soul';

export type AgentStatus =
  | 'needs_setup'
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'idle'
  | 'error'
  | 'stopped'
  | 'starting'
  | 'waiting';

export function getProfileStatus(soul?: AgentSoul | null): AgentStatus {
  if (!soul?.heartbeat.enabled) return 'idle';
  return soul.heartbeat.checklist?.length ? 'scheduled' : 'needs_setup';
}

export interface UnifiedAgent {
  id: string;
  kind: AgentKind;
  name: string;
  emoji: string;
  role: string;
  mission: string;
  provider?: string;
  model?: string;
  status: AgentStatus;
  crewId?: string;
  crewName?: string;
  lastActiveAt?: string;
  todayCost?: number;
  unreadMessages?: number;
  heartbeatEnabled?: boolean;

  // Source data for detail views
  soul?: AgentSoul;
}

export type ProfileTab = 'overview' | 'soul' | 'tools' | 'messages' | 'activity' | 'budget';

/** Build a UnifiedAgent from a soul */
export function fromSoul(soul: AgentSoul, crews: AgentCrew[]): UnifiedAgent {
  const crew = soul.relationships?.crewId
    ? crews.find((c) => c.id === soul.relationships.crewId)
    : undefined;
  return {
    id: soul.agentId,
    kind: 'soul',
    name: soul.identity.name,
    emoji: soul.identity.emoji,
    role: soul.identity.role,
    mission: soul.purpose.mission,
    status: getProfileStatus(soul),
    crewId: soul.relationships?.crewId,
    crewName: crew?.name,
    heartbeatEnabled: soul.heartbeat.enabled,
    soul,
  };
}
