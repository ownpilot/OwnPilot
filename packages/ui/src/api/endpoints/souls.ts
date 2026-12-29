/**
 * Agent Souls API Endpoints
 */

import { apiClient } from '../client';

// =============================================================================
// Types — aligned with @ownpilot/core types.ts
// =============================================================================

export interface AgentSoul {
  id: string;
  agentId: string;
  identity: {
    name: string;
    emoji: string;
    role: string;
    personality: string;
    voice: {
      tone: string;
      language: string;
      quirks?: string[];
    };
    boundaries: string[];
    backstory?: string;
  };
  purpose: {
    mission: string;
    goals: string[];
    expertise: string[];
    toolPreferences: string[];
    knowledgeDomains?: string[];
  };
  autonomy: {
    level: number; // 0-4
    allowedActions: string[];
    blockedActions: string[];
    requiresApproval: string[];
  };
  evolution: {
    version: number;
    coreTraits: string[];
    mutableTraits: string[];
    learnings: string[];
    feedbackLog: Array<{
      id: string;
      timestamp: string;
      type: string;
      content: string;
      appliedToVersion: number;
      source: string;
    }>;
  };
  /** Of its claws, unless a claw has its own */
  provider?: {
    providerId: string;
    modelId: string;
    fallbackProviderId?: string;
    fallbackModelId?: string;
  };
  createdAt: string;
  updatedAt: string;
  /** Skills this agent has access to */
  skillAccess?: {
    allowed: string[]; // skill/extension IDs
    blocked: string[];
  };
}

export interface SoulVersion {
  id: string;
  soulId: string;
  version: number;
  snapshot: Record<string, unknown>;
  changeReason?: string;
  changedBy?: string;
  createdAt: string;
}

// =============================================================================
// Souls API
// =============================================================================

interface DeploySoulInput {
  identity: {
    name: string;
    emoji?: string;
    role?: string;
    personality?: string;
    voice?: { tone?: string; language?: string; quirks?: string[] };
    boundaries?: string[];
  };
  purpose?: {
    mission?: string;
    goals?: string[];
    expertise?: string[];
    toolPreferences?: string[];
  };
  autonomy?: {
    level?: number;
    allowedActions?: string[];
    blockedActions?: string[];
    requiresApproval?: string[];
  };
  coreTraits?: string[];
  /** Starts a claw for the mission at these times */
  schedule?: { cron: string; dailyBudgetUsd?: number; monthlyBudgetUsd?: number };
  provider?: string;
  model?: string;
  /** Skills this agent should have access to */
  skillAccess?: {
    allowed: string[];
    blocked?: string[];
  };
}

interface DeploySoulResponse {
  agentId: string;
  soul: AgentSoul;
  provider: string;
  model: string;
  /** The claw for the schedule, if there is one */
  clawId: string | null;
}

interface ToolInfo {
  name: string;
  description?: string;
  category: string;
  status: 'allowed' | 'blocked' | 'neutral';
  provider?: string;
}

interface ToolsResponse {
  tools: ToolInfo[];
  allowed: string[];
  blocked: string[];
  summary: {
    total: number;
    allowed: number;
    blocked: number;
    neutral: number;
  };
}

type SoulUpdateInput = Omit<Partial<AgentSoul>, 'provider'> & {
  provider?:
    | (Omit<NonNullable<AgentSoul['provider']>, 'fallbackProviderId' | 'fallbackModelId'> & {
        fallbackProviderId?: string | null;
        fallbackModelId?: string | null;
      })
    | null;
};

export const soulsApi = {
  list: async () => {
    const data = await apiClient.get<{ items: AgentSoul[]; total: number }>('/souls');
    return data;
  },
  get: (agentId: string) => apiClient.get<AgentSoul>(`/souls/${agentId}`),
  /** Deploy a complete soul agent (creates the profile, its identity and the claw for its schedule in one call) */
  deploy: (input: DeploySoulInput) => apiClient.post<DeploySoulResponse>('/souls/deploy', input),
  update: (agentId: string, data: SoulUpdateInput | Record<string, unknown>) =>
    apiClient.put<AgentSoul>(`/souls/${agentId}`, data as Record<string, unknown>),
  delete: (agentId: string) => apiClient.delete<void>(`/souls/${agentId}`),
  getVersions: (agentId: string) => apiClient.get<SoulVersion[]>(`/souls/${agentId}/versions`),
  feedback: (agentId: string, feedback: { type: string; content: string }) =>
    apiClient.post<AgentSoul>(`/souls/${agentId}/feedback`, feedback),
  /** Get all available tools with their permission status for this agent */
  getTools: (agentId: string) => apiClient.get<ToolsResponse>(`/souls/${agentId}/tools`),
  /** Update tool permissions (allowed/blocked lists) */
  updateTools: (agentId: string, tools: { allowed?: string[]; blocked?: string[] }) =>
    apiClient.put<ToolsResponse>(`/souls/${agentId}/tools`, tools),
};
