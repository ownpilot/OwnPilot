import { soulsApi } from '../../../api/endpoints/souls';

export const DEFAULT_PROFILE_TOOLS = ['search_memories', 'add_note'];
/** Of the claw that a schedule starts */
export const PROFILE_BUDGET = { dailyBudgetUsd: 5, monthlyBudgetUsd: 100 };

export interface ProfileDraft {
  name: string;
  mission: string;
  emoji?: string;
  role?: string;
  personality?: string;
  tools?: string[];
  skills?: string[];
  scheduled?: boolean;
  schedule?: string;
  autonomyLevel?: number;
  provider?: string;
  model?: string;
}

/** Both ways to create a profile give it the same permissions, budget and schedule. */
export function buildProfileDeployment(draft: ProfileDraft): Parameters<typeof soulsApi.deploy>[0] {
  const name = draft.name.trim();
  const mission = draft.mission.trim();
  if (!name || !mission) throw new Error('A profile name and mission are required.');
  const cron = draft.schedule?.trim() ?? '0 */6 * * *';
  const scheduled = draft.scheduled ?? Boolean(cron);
  if (scheduled && !cron) throw new Error('An enabled schedule requires a cron expression.');
  const tools = [
    ...new Set((draft.tools ?? DEFAULT_PROFILE_TOOLS).map((tool) => tool.trim()).filter(Boolean)),
  ];
  return {
    identity: {
      name,
      emoji: draft.emoji || '🤖',
      role: draft.role || 'Assistant',
      personality: draft.personality || '',
      voice: { tone: 'professional', language: 'en' },
      boundaries: [],
    },
    purpose: { mission, goals: [], expertise: [], toolPreferences: tools },
    autonomy: {
      level: draft.autonomyLevel ?? 2,
      allowedActions: tools,
      blockedActions: ['delete_data', 'execute_code'],
      requiresApproval: [],
    },
    coreTraits: draft.personality ? [draft.personality] : [],
    skillAccess: { allowed: [...new Set(draft.skills ?? [])], blocked: [] },
    ...(scheduled && { schedule: { cron, ...PROFILE_BUDGET } }),
    ...(draft.provider ? { provider: draft.provider } : {}),
    ...(draft.model ? { model: draft.model } : {}),
  };
}

export function deployProfile(draft: ProfileDraft) {
  return soulsApi.deploy(buildProfileDeployment(draft));
}
