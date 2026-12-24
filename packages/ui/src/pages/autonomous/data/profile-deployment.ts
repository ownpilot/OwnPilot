import { soulsApi } from '../../../api/endpoints/souls';

export const DEFAULT_PROFILE_TOOLS = ['search_memories', 'create_note'];
export const PROFILE_BUDGET = { maxCostPerCycle: 0.5, maxCostPerDay: 5, maxCostPerMonth: 100 };

export interface ProfileDraft {
  name: string;
  mission: string;
  emoji?: string;
  role?: string;
  personality?: string;
  tools?: string[];
  skills?: string[];
  heartbeatEnabled?: boolean;
  heartbeatInterval?: string;
  autonomyLevel?: number;
  provider?: string;
  model?: string;
}

/** Both creation paths use the same permissions, budget, and scheduling contract. */
export function buildProfileDeployment(draft: ProfileDraft): Parameters<typeof soulsApi.deploy>[0] {
  const name = draft.name.trim();
  const mission = draft.mission.trim();
  if (!name || !mission) throw new Error('A profile name and mission are required.');
  const interval = draft.heartbeatInterval?.trim() ?? '0 */6 * * *';
  const enabled = draft.heartbeatEnabled ?? Boolean(interval);
  if (enabled && !interval) throw new Error('An enabled schedule requires a cron expression.');
  const tools = [...new Set((draft.tools ?? DEFAULT_PROFILE_TOOLS).map(tool => tool.trim()).filter(Boolean))];
  const level = draft.autonomyLevel ?? 2;
  return {
    identity: { name, emoji: draft.emoji || '🤖', role: draft.role || 'Assistant', personality: draft.personality || '', voice: { tone: 'professional', language: 'en' }, boundaries: [] },
    purpose: { mission, goals: [], expertise: [], toolPreferences: tools },
    autonomy: { level, allowedActions: tools, blockedActions: ['delete_data', 'execute_code'], requiresApproval: level <= 1 ? ['send_message_to_user'] : [], ...PROFILE_BUDGET },
    // The gateway derives the executable checklist from the mission. Do not send
    // an empty checklist and pretend it is already a configured background job.
    heartbeat: { enabled, interval, selfHealingEnabled: true, maxDurationMs: 120000 },
    relationships: { delegates: [], peers: [], channels: [] },
    evolution: { evolutionMode: 'supervised', coreTraits: draft.personality ? [draft.personality] : [], mutableTraits: [] },
    bootSequence: { onStart: [], onHeartbeat: ['read_inbox'], onMessage: [] },
    skillAccess: { allowed: [...new Set(draft.skills ?? [])], blocked: [] },
    ...(draft.provider ? { provider: draft.provider } : {}),
    ...(draft.model ? { model: draft.model } : {}),
  };
}

export function deployProfile(draft: ProfileDraft) {
  return soulsApi.deploy(buildProfileDeployment(draft));
}
