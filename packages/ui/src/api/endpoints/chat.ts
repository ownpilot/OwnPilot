/**
 * Chat API Endpoints
 */

import { apiClient } from '../client';
import type { StreamOptions } from '../client';
import type { Conversation, HistoryMessage, UnifiedMessage, ChannelInfo } from '../types';
import type { ContextBreakdown, SessionInfo } from '../../types';

export interface ChatRequestBody {
  message: string;
  provider: string;
  model: string;
  stream?: boolean;
  /** Continue an existing conversation by ID. */
  conversationId?: string;
  agentId?: string;
  workspaceId?: string;
  directTools?: string[];
  includeToolList?: boolean;
  historyLength?: number;
}

export interface GenerationRequestBody {
  message: string;
  systemPrompt?: string;
  provider?: string;
  model?: string;
}

export const chatApi = {
  /** Tool-free, isolated completion; does not create an agent or chat history. */
  generate: (body: GenerationRequestBody, options?: StreamOptions) =>
    apiClient.post<{ message: string }>('/chat/generate', { ...body, stream: false }, options),
  generateStream: (body: GenerationRequestBody, options?: StreamOptions) =>
    apiClient.stream('/chat/generate', { ...body, stream: true }, options),
  /** Send a chat message — returns raw Response for SSE streaming */
  send: (body: ChatRequestBody, options?: StreamOptions) =>
    apiClient.stream('/chat', body, options),
  /** Reset conversation context */
  resetContext: (provider: string, model: string) =>
    apiClient.post<void>('/chat/reset-context', { provider, model }),

  // ---- Chat History ----

  /** List conversations with pagination and filters */
  listHistory: (params?: {
    limit?: number;
    offset?: number;
    search?: string;
    agentId?: string;
    archived?: boolean;
    source?: 'web' | 'channel';
    channelPlatform?: string;
  }) =>
    apiClient.get<{
      conversations: Conversation[];
      total: number;
      limit: number;
      offset: number;
    }>('/chat/history', {
      params: params as Record<string, string | number | boolean | undefined>,
    }),

  /** Get a single conversation with all messages */
  getHistory: (id: string, options?: { quiet?: boolean }) =>
    apiClient.get<{
      conversation: Conversation;
      messages: HistoryMessage[];
    }>(`/chat/history/${id}`, options),

  /** Get unified conversation (merges AI + channel messages) */
  getUnifiedHistory: (id: string) =>
    apiClient.get<{
      conversation: Conversation & {
        source: 'web' | 'channel';
        channelPlatform?: string;
        channelSenderName?: string;
      };
      messages: UnifiedMessage[];
      channelInfo?: ChannelInfo | null;
    }>(`/chat/history/${id}/unified`),

  /** Send a message from WebUI through the full AI pipeline (triggers AI response + phone delivery) */
  sendChannelMessage: (conversationId: string, text: string) =>
    apiClient.post<{ queued: boolean }>('/chat/channel-send', { conversationId, text }),

  /** Send a reply from WebUI to a channel conversation */
  channelReply: (conversationId: string, text: string) =>
    apiClient.post<{
      sent: boolean;
      messageId: string;
      channelPluginId: string;
    }>(`/chat/history/${conversationId}/channel-reply`, { text }),

  /** Delete a conversation */
  deleteHistory: (id: string) => apiClient.delete<{ deleted: boolean }>(`/chat/history/${id}`),

  /** Archive or unarchive a conversation */
  archiveHistory: (id: string, archived: boolean) =>
    apiClient.patch<{ archived: boolean }>(`/chat/history/${id}/archive`, { archived }),

  /** Rename a conversation */
  renameConversation: (id: string, title: string) =>
    apiClient.patch<{ id: string; title: string | null }>(`/chat/history/${id}`, { title }),

  // ---- Bulk Operations ----

  /** Bulk delete conversations by IDs */
  bulkDeleteHistory: (ids: string[]) =>
    apiClient.post<{ deleted: number }>('/chat/history/bulk-delete', { ids }),

  /** Delete all conversations */
  deleteAllHistory: () =>
    apiClient.post<{ deleted: number }>('/chat/history/bulk-delete', { all: true }),

  /** Delete conversations older than N days */
  deleteOldHistory: (olderThanDays: number) =>
    apiClient.post<{ deleted: number }>('/chat/history/bulk-delete', { olderThanDays }),

  /** Bulk archive/unarchive conversations */
  bulkArchiveHistory: (ids: string[], archived: boolean) =>
    apiClient.post<{ updated: number; archived: boolean }>('/chat/history/bulk-archive', {
      ids,
      archived,
    }),

  // ---- Context Management ----

  /**
   * Get detailed context breakdown for current session. The gateway caches the
   * web chat agent per conversation, so pass the conversation (session) id.
   */
  getContextDetail: (provider: string, model: string, conversationId?: string) =>
    apiClient.get<{ breakdown: ContextBreakdown | null }>('/chat/context-detail', {
      params: { provider, model, ...(conversationId && { conversationId }) } as Record<
        string,
        string
      >,
    }),

  /** Compact conversation context by summarizing old messages (conversationId: see getContextDetail) */
  compactContext: (
    provider: string,
    model: string,
    keepRecentMessages?: number,
    conversationId?: string
  ) =>
    apiClient.post<{
      compacted: boolean;
      reason?: string;
      summary?: string;
      removedMessages: number;
      newTokenEstimate: number;
      previousTokenEstimate?: number;
      session?: SessionInfo;
    }>('/chat/compact', {
      provider,
      model,
      keepRecentMessages,
      ...(conversationId && { conversationId }),
    }),

  /** Fetch and extract text from a URL (for ToolPicker URL tab) */
  fetchUrl: (url: string) =>
    apiClient.get<{ url: string; title: string; text: string; charCount: number }>(
      `/chat/fetch-url?url=${encodeURIComponent(url)}`
    ),
};
