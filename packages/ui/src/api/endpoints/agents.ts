/**
 * Agents API Endpoints
 */

import { apiClient } from '../client';
import type { Agent, AgentDetail } from '../../types';
import type { AgentSoul } from './souls';

export interface ProfileDirectoryItem extends Agent {
  hasChatProfile: boolean;
  scheduledProfile: AgentSoul | null;
}
export interface ProfileDirectoryPage {
  items: ProfileDirectoryItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export const agentsApi = {
  listProfiles: (
    params: { kind?: 'all' | 'chat' | 'scheduled'; search?: string; offset?: number } = {}
  ) => apiClient.get<ProfileDirectoryPage>('/agents/profiles', { params }),
  list: async () => {
    const data = await apiClient.get<{ items: Agent[] }>('/agents');
    return data.items;
  },
  get: (id: string) => apiClient.get<AgentDetail>(`/agents/${id}`),
  create: (agent: {
    name: string;
    systemPrompt: string;
    provider?: string;
    model?: string;
    tools?: string[];
    maxTurns?: number;
    maxToolCalls?: number;
    maxTokens?: number;
    temperature?: number;
  }) => apiClient.post<Agent>('/agents', agent),
  update: (id: string, data: Record<string, unknown>) =>
    apiClient.patch<AgentDetail>(`/agents/${id}`, data),
  delete: (id: string) => apiClient.delete<void>(`/agents/${id}`),
};
