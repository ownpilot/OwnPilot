/**
 * Coding Agents API endpoints
 */

import { apiClient } from '../client';

// =============================================================================
// Types
// =============================================================================

export interface CodingAgentStatus {
  acpMode?: 'native' | 'bridge' | 'custom';
  registrationId?: string;
  provider: string;
  displayName: string;
  installed: boolean;
  configured: boolean;
  hasApiKey?: boolean;
  authMethod?: string;
  version?: string;
  ptyAvailable?: boolean;
  installCommand?: string;
}

export interface AcpSelection {
  currentValue: string;
  choices: Array<{ name: string; value: string; group?: string }>;
}
export interface AcpSettings {
  model?: AcpSelection;
  effort?: AcpSelection;
  mode?: string;
}
export interface CodingAgentTestResult {
  acp?: {
    protocolVersion?: number;
    agent?: string;
    version?: string;
    model?: AcpSelection;
    effort?: AcpSelection;
  };
  provider: string;
  available: boolean;
  installed: boolean;
  configured: boolean;
  version?: string;
  ptyAvailable: boolean;
}

export type CodingAgentSessionState =
  'starting' | 'running' | 'waiting' | 'completed' | 'failed' | 'terminated';

export type CodingAgentOutputFormat = 'text' | 'json' | 'stream-json';
export type CodingAgentFileAccess = 'none' | 'read-only' | 'read-write' | 'full';
export type CodingAgentAutonomy = 'supervised' | 'semi-auto' | 'full-auto';

export interface CodingAgentPermissions {
  output_format?: CodingAgentOutputFormat;
  file_access?: CodingAgentFileAccess;
  allowed_paths?: string[];
  network_access?: boolean;
  shell_access?: boolean;
  git_access?: boolean;
  autonomy?: CodingAgentAutonomy;
  max_file_changes?: number;
}

export interface CodingAgentSession {
  /** Last turn failure, retained for reconnecting clients. */
  error?: string;
  /** A closed ACP session can be read but cannot accept another turn. */
  acpClosed?: boolean;
  id: string;
  provider: string;
  displayName: string;
  state: CodingAgentSessionState;
  mode: 'auto' | 'interactive';
  cwd: string;
  prompt: string;
  model?: string;
  startedAt: string;
  completedAt?: string;
  exitCode?: number;
  userId: string;
  skillIds?: string[];
  permissions?: CodingAgentPermissions;
  acpEnabled?: boolean;
  acp?: {
    enabled: boolean;
    toolCalls: AcpToolCall[];
    plan: AcpPlan | null;
  };
}

// =============================================================================
// ACP (Agent Client Protocol) types
// =============================================================================

export interface AcpToolCall {
  toolCallId: string;
  title: string;
  kind: string;
  status: string;
  rawInput?: Record<string, unknown>;
  content?: AcpToolCallContent[];
  locations?: Array<{ path: string; startLine?: number }>;
  startedAt: string;
  completedAt?: string;
}

export interface AcpToolCallContent {
  type: 'text' | 'diff' | 'terminal' | 'content';
  text?: string;
  path?: string;
  oldText?: string;
  newText?: string;
  terminalId?: string;
  content?: unknown;
}

export interface AcpPlan {
  entries: Array<{ content: string; status: string; priority: string }>;
  updatedAt: string;
}

interface AcpData {
  toolCalls: AcpToolCall[];
  plan: AcpPlan | null;
  isAcp: boolean;
}

interface AcpPromptResult {
  stopReason: string;
  output: string;
}

export interface CreateCodingSessionInput {
  provider: string;
  prompt: string;
  cwd?: string;
  model?: string;
  acp_effort?: string;
  save_follow_ups?: boolean;
  settings_file?: string;
  mode?: 'auto' | 'interactive';
  timeout_seconds?: number;
  max_turns?: number;
  max_budget_usd?: number;
  skill_ids?: string[];
  permissions?: CodingAgentPermissions;
}

// =============================================================================
// Result types (persisted task outcomes)
// =============================================================================

export interface CodingAgentResultRecord {
  id: string;
  userId: string;
  sessionId?: string;
  provider: string;
  prompt: string;
  cwd?: string;
  model?: string;
  success: boolean;
  output: string;
  exitCode?: number;
  error?: string;
  durationMs: number;
  costUsd?: number;
  mode?: string;
  createdAt: string;
}

// =============================================================================
// API
// =============================================================================

export const codingAgentsApi = {
  /** Get status of all coding agent providers */
  addAcp: (name: string, binary: string, args: string[]) =>
    apiClient.post('/cli-providers', {
      name,
      display_name: name,
      binary,
      default_args: args,
      category: 'acp-stdio',
    }),
  removeAcp: (id: string) => apiClient.delete(`/cli-providers/${encodeURIComponent(id)}`),
  status: () => apiClient.get<CodingAgentStatus[]>('/coding-agents/status'),

  /** Quick connectivity test for a single provider */
  test: (provider: string, loadOptions = false, model?: string) =>
    apiClient.post<CodingAgentTestResult>('/coding-agents/test', {
      provider,
      checkAcp: true,
      loadOptions,
      ...(model && { model }),
    }),

  // --- Session management ---

  /** List active sessions */
  listSessions: () => apiClient.get<CodingAgentSession[]>('/coding-agents/sessions'),

  /** Create a new PTY session */
  createSession: (input: CreateCodingSessionInput) =>
    apiClient.post<CodingAgentSession>('/coding-agents/sessions', input),

  /** Get a specific session */
  getSession: (id: string) => apiClient.get<CodingAgentSession>(`/coding-agents/sessions/${id}`),

  /** Terminate a session */
  terminateSession: (id: string) =>
    apiClient.delete<{ terminated: boolean }>(`/coding-agents/sessions/${id}`),

  /** Send input to a session (REST fallback for WS) */
  sendInput: (id: string, data: string) =>
    apiClient.post<{ sent: boolean }>(`/coding-agents/sessions/${id}/input`, { data }),

  /** Resize terminal dimensions */
  resizeTerminal: (id: string, cols: number, rows: number) =>
    apiClient.post<{ resized: boolean }>(`/coding-agents/sessions/${id}/resize`, { cols, rows }),

  /** Get session output buffer (REST fallback for WS) */
  getOutput: (id: string) =>
    apiClient.get<{ sessionId: string; state: string; output: string; hasOutput: boolean }>(
      `/coding-agents/sessions/${id}/output`
    ),

  // --- Results ---

  /** List persisted task results */
  listResults: (page = 1, limit = 20) =>
    apiClient.get<{
      data: CodingAgentResultRecord[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/coding-agents/results?offset=${Math.max(0, page - 1) * limit}&limit=${limit}`),

  /** Get a specific result */
  getResult: (id: string) => apiClient.get<CodingAgentResultRecord>(`/coding-agents/results/${id}`),

  // --- Permissions ---

  /** List all permission profiles */
  listPermissions: () =>
    apiClient.get<CodingAgentPermissionProfile[]>('/coding-agents/permissions'),

  /** Get permission profile for a provider */
  getPermissions: (providerRef: string) =>
    apiClient.get<CodingAgentPermissionProfile>(`/coding-agents/permissions/${providerRef}`),

  /** Upsert permission profile */
  updatePermissions: (providerRef: string, data: Record<string, unknown>) =>
    apiClient.put<CodingAgentPermissionProfile>(`/coding-agents/permissions/${providerRef}`, data),

  /** Delete permission profile */
  deletePermissions: (providerRef: string) =>
    apiClient.delete<{ deleted: boolean }>(`/coding-agents/permissions/${providerRef}`),

  // --- Skill Attachments ---

  /** List skill attachments for a provider */
  listSkillAttachments: (providerRef: string) =>
    apiClient.get<SkillAttachment[]>(`/coding-agents/skills/${providerRef}`),

  /** Attach a skill to a provider */
  attachSkill: (providerRef: string, data: Record<string, unknown>) =>
    apiClient.post<SkillAttachment>(`/coding-agents/skills/${providerRef}`, data),

  /** Update a skill attachment */
  updateSkillAttachment: (providerRef: string, id: string, data: Record<string, unknown>) =>
    apiClient.put<SkillAttachment>(`/coding-agents/skills/${providerRef}/${id}`, data),

  /** Detach a skill */
  detachSkill: (providerRef: string, id: string) =>
    apiClient.delete<{ deleted: boolean }>(`/coding-agents/skills/${providerRef}/${id}`),

  // --- ACP (Agent Client Protocol) ---

  /** Get ACP-specific data for a session (tool calls, plan) */
  configureAcpSession: (sessionId: string, field: 'model' | 'effort', value: string) =>
    apiClient.post<AcpSettings>(
      `/coding-agents/sessions/${encodeURIComponent(sessionId)}/acp/settings`,
      { field, value }
    ),
  getAcpData: (sessionId: string) =>
    apiClient.get<AcpData>(`/coding-agents/sessions/${sessionId}/acp`),

  /** Send a follow-up prompt to an ACP session */
  respondToAcpPermission: (id: string, requestId: string, optionId: string) =>
    apiClient.post('/coding-agents/sessions/' + encodeURIComponent(id) + '/acp/permission', {
      requestId,
      optionId,
    }),
  promptAcpSession: (sessionId: string, prompt: string) =>
    apiClient.post<AcpPromptResult>(`/coding-agents/sessions/${sessionId}/acp/prompt`, { prompt }),

  /** Cancel an ongoing ACP prompt turn */
  cancelAcpSession: (sessionId: string) =>
    apiClient.post<{ cancelled: boolean }>(`/coding-agents/sessions/${sessionId}/acp/cancel`),

  // --- Subscriptions ---

  /** List all subscriptions */
  listSubscriptions: () => apiClient.get<CodingAgentSubscription[]>('/coding-agents/subscriptions'),

  /** Get subscription for a provider */
  getSubscription: (providerRef: string) =>
    apiClient.get<CodingAgentSubscription>(`/coding-agents/subscriptions/${providerRef}`),

  /** Upsert subscription */
  updateSubscription: (providerRef: string, data: Record<string, unknown>) =>
    apiClient.put<CodingAgentSubscription>(`/coding-agents/subscriptions/${providerRef}`, data),

  /** Delete subscription */
  deleteSubscription: (providerRef: string) =>
    apiClient.delete<{ deleted: boolean }>(`/coding-agents/subscriptions/${providerRef}`),
};

// =============================================================================
// Permission / Skill / Subscription types
// =============================================================================

export interface CodingAgentPermissionProfile {
  id: string;
  userId: string;
  providerRef: string;
  ioFormat: string;
  fsAccess: string;
  allowedDirs: string[];
  networkAccess: boolean;
  shellAccess: boolean;
  gitAccess: boolean;
  autonomy: string;
  maxFileChanges: number;
  createdAt: string;
  updatedAt: string;
}

export interface SkillAttachment {
  id: string;
  userId: string;
  providerRef: string;
  type: 'extension' | 'inline';
  extensionId?: string;
  label?: string;
  instructions?: string;
  priority: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CodingAgentSubscription {
  id: string;
  userId: string;
  providerRef: string;
  tier?: string;
  monthlyBudgetUsd: number;
  currentSpendUsd: number;
  maxConcurrentSessions: number;
  resetAt?: string;
  createdAt: string;
  updatedAt: string;
}
