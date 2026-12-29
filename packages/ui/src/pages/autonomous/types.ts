/**
 * Unified Agent Types
 *
 * What a profile looks like in the directory.
 */

import type { AgentSoul } from '../../api/endpoints/souls';

export type AgentKind = 'chat' | 'soul';

export interface UnifiedAgent {
  id: string;
  kind: AgentKind;
  name: string;
  emoji: string;
  role: string;
  mission: string;
  provider?: string;
  model?: string;

  // Source data for detail views
  soul?: AgentSoul;
}

export type ProfileTab = 'overview' | 'soul' | 'tools';

/** Build a UnifiedAgent from a soul */
export function fromSoul(soul: AgentSoul): UnifiedAgent {
  return {
    id: soul.agentId,
    kind: 'soul',
    name: soul.identity.name,
    emoji: soul.identity.emoji,
    role: soul.identity.role,
    mission: soul.purpose.mission,
    soul,
  };
}
