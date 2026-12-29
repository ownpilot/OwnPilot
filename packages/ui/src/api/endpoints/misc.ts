/**
 * Miscellaneous API Endpoints
 *
 * Smaller endpoint groups that don't warrant their own file.
 */

import { apiClient } from '../client';
import type { RequestOptions, StreamOptions } from '../client';
import type {
  PulseStatus,
  PulseLogEntry,
  PulseEngineConfig,
  PulseStats,
  PulseDirectives,
  PulseRuleDefinition,
  PulseActionType,
  AutonomyConfig,
  AutonomyLevel,
  PendingApproval,
  SandboxStatus,
  DatabaseStatus,
  BackupInfo,
  DatabaseStats,
  DebugInfo,
  LogDetail,
  RequestLog,
  LogStats,
  PluginInfo,
  PluginStats,
  ConfigServiceView,
  ConfigServiceStats,
  WorkspaceSelectorInfo,
  CustomTable,
  CustomRecord,
  Channel,
  ChannelMessage,
  ChannelUser,
  ChannelStats,
  AIBriefing,
  DailyBriefingData,
  MergedModel,
  AvailableProvider,
  CapabilityDef,
  LocalProvider,
  LocalProviderTemplate,
  FileWorkspaceInfo,
  WorkspaceFile,
  ExpenseMonthlyResponse,
  ExpenseSummaryResponse,
  ColumnDefinition,
  ExpenseEntry,
  ConfigEntryView,
  SyncApplyResult,
  SyncResetResult,
} from '../types';

// ---- Autonomy ----

export const autonomyApi = {
  getConfig: () =>
    apiClient.get<{ config: AutonomyConfig; levels: AutonomyLevel[] }>('/autonomy/config'),
  getApprovals: () =>
    apiClient
      .get<{ pending: PendingApproval[]; count: number }>('/autonomy/approvals')
      .then((r) => r.pending ?? []),
  setLevel: (level: number) => apiClient.post<void>('/autonomy/level', { level }),
  updateBudget: (budget: Record<string, unknown>) =>
    apiClient.patch<void>('/autonomy/budget', budget),
  allowTool: (tool: string) => apiClient.post<void>('/autonomy/tools/allow', { tool }),
  blockTool: (tool: string) => apiClient.post<void>('/autonomy/tools/block', { tool }),
  removeTool: (tool: string) => apiClient.delete<void>(`/autonomy/tools/${tool}`),
  resolveApproval: (actionId: string, decision: 'approve' | 'reject') =>
    apiClient.post<void>(`/autonomy/approvals/${actionId}/${decision}`),
  resetConfig: () => apiClient.post<void>('/autonomy/config/reset'),
};

// ---- Agent Command Center ----

interface RuntimeHealth {
  status: 'healthy' | 'watch' | 'failed' | 'idle' | 'unknown' | 'not_applicable';
  score: number | null;
  signals: string[];
  recommendations: string[];
}
interface RuntimeSection<T> {
  stats: T | null;
  health: RuntimeHealth;
}
export interface AgentOverview {
  observedAt: string;
  errors: string[];
  claw: RuntimeSection<{
    total: number;
    running: number;
    totalCost: number;
    totalCycles: number;
    byMode: Record<string, number>;
    byState: Record<string, number>;
  }>;
  coding: RuntimeSection<{
    total: number;
    running: number;
    failed: number;
    byState: Record<string, number>;
    byProvider: Record<string, number>;
  }>;
  summary: {
    totalProfiles: number | null;
    runningRuntimes: number | null;
  };
  totalCost: number | null;
  costScope: string;
}

export const agentsOverviewApi = {
  overview: () => apiClient.get<AgentOverview>('/agent-command/overview'),
};

// ---- Pulse Engine ----

export const pulseApi = {
  status: () => apiClient.get<PulseStatus>('/autonomy/pulse/status'),
  start: () => apiClient.post<{ running: boolean; message: string }>('/autonomy/pulse/start'),
  stop: () => apiClient.post<{ running: boolean; message: string }>('/autonomy/pulse/stop'),
  run: () => apiClient.post<PulseLogEntry>('/autonomy/pulse/run'),
  updateSettings: (settings: Partial<PulseEngineConfig>) =>
    apiClient.patch<{ config: PulseEngineConfig; message: string }>(
      '/autonomy/pulse/settings',
      settings
    ),
  history: (params?: { limit?: number; offset?: number }) => {
    const p: Record<string, string> = {};
    if (params?.limit != null) p.limit = String(params.limit);
    if (params?.offset != null) p.offset = String(params.offset);
    return apiClient.get<{ history: PulseLogEntry[]; total: number }>('/autonomy/pulse/history', {
      params: Object.keys(p).length ? p : undefined,
    });
  },
  stats: () => apiClient.get<PulseStats>('/autonomy/pulse/stats'),
  getDirectives: () =>
    apiClient.get<{
      directives: PulseDirectives;
      ruleDefinitions: PulseRuleDefinition[];
      actionTypes: PulseActionType[];
      defaultThresholds: import('../types').RuleThresholds;
      defaultCooldowns: import('../types').ActionCooldowns;
    }>('/autonomy/pulse/directives'),
  updateDirectives: (d: Partial<PulseDirectives>) =>
    apiClient.put<{ directives: PulseDirectives }>('/autonomy/pulse/directives', d),
};

// ---- System / Health / Database ----

export interface ToolDependency {
  package: string;
  category: string;
  tools: string[];
  description: string;
  installed: boolean;
  version: string | null;
  type?: 'cli';
}

export interface ToolDependenciesResponse {
  packages: ToolDependency[];
  cliTools: ToolDependency[];
  summary: {
    packagesInstalled: number;
    packagesTotal: number;
    cliInstalled: number;
    cliTotal: number;
  };
}

const adminHeaders = (adminKey?: string) => (adminKey ? { 'X-Admin-Key': adminKey } : undefined);

export const systemApi = {
  health: () =>
    apiClient.get<{
      status: string;
      version: string;
      uptime: number;
      checks: Array<Record<string, unknown>>;
      sandbox?: SandboxStatus;
      database?: DatabaseStatus;
    }>('/health'),
  toolDependencies: () => apiClient.get<ToolDependenciesResponse>('/health/tool-dependencies'),
  databaseStats: (adminKey?: string) =>
    apiClient.get<DatabaseStats>('/db/stats', { headers: adminHeaders(adminKey) }),
  databaseOperation: (endpoint: string, body?: Record<string, unknown>, adminKey?: string) =>
    apiClient.post<Record<string, unknown>>(
      `/db/${endpoint}`,
      body,
      adminKey ? { headers: { 'X-Admin-Key': adminKey } } : undefined
    ),
  databaseOperationStatus: (adminKey?: string) =>
    apiClient.get<{
      output?: string[];
      isRunning: boolean;
      lastResult?: 'success' | 'failure';
      lastError?: string;
    }>('/db/operation/status', { headers: adminHeaders(adminKey) }),
  deleteBackup: (filename: string, adminKey?: string) =>
    apiClient.delete<void>(
      `/db/backup/${encodeURIComponent(filename)}`,
      adminKey ? { headers: { 'X-Admin-Key': adminKey } } : undefined
    ),
  listBackups: (adminKey?: string) =>
    apiClient.get<{ backups: BackupInfo[]; count: number; backupDir: string }>('/db/backups', {
      headers: adminHeaders(adminKey),
    }),
  // As files: a link cannot send the admin key, and an export has no envelope.
  downloadBackup: (filename: string, adminKey?: string) =>
    apiClient.get<Blob>(`/db/backups/${encodeURIComponent(filename)}/download`, {
      headers: adminHeaders(adminKey),
      responseType: 'blob',
    }),
  exportJson: (tables?: string[], adminKey?: string) =>
    apiClient.get<Blob>('/db/export', {
      params: tables?.length ? { tables: tables.join(',') } : undefined,
      headers: adminHeaders(adminKey),
      responseType: 'blob',
    }),
  importJson: (
    data: Record<string, unknown>,
    options?: { truncate?: boolean; skipExisting?: boolean },
    adminKey?: string
  ) =>
    apiClient.post<{ message: string; tables: string[] }>(
      '/db/import',
      { data, options },
      {
        headers: adminKey ? { 'X-Admin-Key': adminKey } : undefined,
      }
    ),
  exportCsvTable: (table: string, adminKey?: string) =>
    apiClient.get<string>(`/db/export/csv/${table}`, {
      headers: adminKey ? { 'X-Admin-Key': adminKey } : undefined,
      // The gateway answers with a raw text/csv body, not the JSON envelope.
      responseType: 'text',
    }),
  importCsv: (table: string, csvContent: string, adminKey?: string) =>
    apiClient.post<{ imported: number; errors: number; message: string }>(
      `/db/import/csv/${table}`,
      csvContent,
      { headers: { 'Content-Type': 'text/csv', ...(adminKey ? { 'X-Admin-Key': adminKey } : {}) } }
    ),
};

// ---- Debug / Logs ----

export const debugApi = {
  get: (count?: number, adminKey?: string) =>
    apiClient.get<DebugInfo>('/debug', {
      params: count ? { count: String(count) } : undefined,
      headers: adminHeaders(adminKey),
    }),
  clear: (adminKey?: string) =>
    apiClient.delete<void>('/debug', { headers: adminHeaders(adminKey) }),
  listLogs: (params?: Record<string, string>) =>
    apiClient.get<{ logs: RequestLog[] }>('/chat/logs', { params }),
  getLogStats: (params?: Record<string, string>) =>
    apiClient.get<LogStats>('/chat/logs/stats', { params }),
  getLogs: (id: string) => apiClient.get<LogDetail>(`/chat/logs/${id}`),
  deleteLogs: (params: { olderThanDays?: number; all?: boolean }) => {
    const p: Record<string, string> = {};
    if (params.olderThanDays !== undefined) p.olderThanDays = String(params.olderThanDays);
    if (params.all) p.all = 'true';
    return apiClient.delete<void>('/chat/logs', { params: p });
  },
};

// ---- Plugins ----

export const pluginsApi = {
  list: () => apiClient.get<PluginInfo[]>('/plugins'),
  stats: () => apiClient.get<PluginStats>('/plugins/stats'),
};

// ---- Workspaces ----

export const workspacesApi = {
  list: () => apiClient.get<{ workspaces: WorkspaceSelectorInfo[] }>('/workspaces'),
  create: (name: string) => apiClient.post<WorkspaceSelectorInfo>('/workspaces', { name }),
  delete: (id: string) => apiClient.delete<void>(`/workspaces/${id}`),
};

// ---- Custom Data ----

export const customDataApi = {
  tables: () => apiClient.get<CustomTable[]>('/custom-data/tables'),
  search: (tableId: string, query: string) =>
    apiClient.get<CustomRecord[]>(`/custom-data/tables/${tableId}/search`, {
      params: { q: query },
    }),
  records: (tableId: string, limit?: number) =>
    apiClient.get<{ records: CustomRecord[]; total: number }>(
      `/custom-data/tables/${tableId}/records`,
      { params: limit ? { limit: String(limit) } : undefined }
    ),
  createTable: (table: {
    name: string;
    displayName: string;
    description?: string;
    columns: ColumnDefinition[];
  }) => apiClient.post<CustomTable>('/custom-data/tables', table),
  deleteTable: (tableId: string) => apiClient.delete<void>(`/custom-data/tables/${tableId}`),
  createRecord: (tableId: string, data: Record<string, unknown>) =>
    apiClient.post<CustomRecord>(`/custom-data/tables/${tableId}/records`, { data }),
  updateRecord: (recordId: string, data: Record<string, unknown>) =>
    apiClient.put<CustomRecord>(`/custom-data/records/${recordId}`, { data }),
  deleteRecord: (recordId: string) => apiClient.delete<void>(`/custom-data/records/${recordId}`),
};

// ---- Dashboard ----

export const dashboardApi = {
  data: () => apiClient.get<DailyBriefingData>('/dashboard/data'),
  briefing: (options?: RequestOptions) =>
    apiClient.get<{ aiBriefing?: AIBriefing; error?: string }>('/dashboard/briefing', options),
  /** Returns raw Response for SSE stream parsing */
  briefingStream: (options?: StreamOptions) => {
    const { provider, model } = options?.params ?? {};
    // The stream route reads selection from POST JSON, unlike the cached GET.
    const selection = provider === undefined && model === undefined ? {} : { provider, model };
    return apiClient.stream('/dashboard/briefing/stream', selection, options);
  },
};

// ---- Model Configs ----

export const modelConfigsApi = {
  list: () => apiClient.get<MergedModel[]>('/model-configs'),
  availableProviders: () =>
    apiClient.get<AvailableProvider[]>('/model-configs/providers/available'),
  capabilities: () => apiClient.get<CapabilityDef[]>('/model-configs/capabilities/list'),
  syncApply: () => apiClient.post<SyncApplyResult>('/model-configs/sync/apply'),
  syncReset: () => apiClient.post<SyncResetResult>('/model-configs/sync/reset'),
};

// ---- Local Providers ----

export const localProvidersApi = {
  list: () => apiClient.get<LocalProvider[]>('/local-providers'),
  templates: () => apiClient.get<LocalProviderTemplate[]>('/local-providers/templates'),
  create: (data: {
    name: string;
    providerType: string;
    baseUrl: string;
    apiKey?: string;
    discoveryEndpoint?: string;
  }) => apiClient.post<LocalProvider>('/local-providers', data),
  models: (id: string) =>
    apiClient.get<Array<{ modelId: string; displayName?: string }>>(
      `/local-providers/${id}/models`
    ),
};

// ---- File Workspaces ----

const workspaceFilePath = (id: string, path: string) =>
  // Each part by itself: a `#`, `?` or `%` in a name otherwise leads to another file.
  `/file-workspaces/${encodeURIComponent(id)}/file/${path.split('/').map(encodeURIComponent).join('/')}`;

export const fileWorkspacesApi = {
  list: () => apiClient.get<{ workspaces: FileWorkspaceInfo[]; count: number }>('/file-workspaces'),
  files: (id: string, path?: string) =>
    apiClient.get<{ path: string; files: WorkspaceFile[]; count: number }>(
      `/file-workspaces/${id}/files`,
      { params: path ? { path } : undefined }
    ),
  readFile: (id: string, path: string) =>
    apiClient.get<{ path: string; content: string; size: number }>(workspaceFilePath(id, path)),
  writeFile: (id: string, path: string, content: string) =>
    apiClient.put<{ path: string; written: boolean }>(workspaceFilePath(id, path), { content }),
  /** For a link that downloads the file. */
  fileUrl: (id: string, path: string) => `/api/v1${workspaceFilePath(id, path)}?download=true`,
  /** Returns URL for browser download (not an API call) */
  downloadUrl: (id: string) => `/api/v1/file-workspaces/${id}/download`,
  delete: (id: string) => apiClient.delete<void>(`/file-workspaces/${id}`),
  cleanup: (options?: { mode?: 'empty' | 'old' | 'both'; maxAgeDays?: number }) =>
    apiClient.post<{
      deleted: number;
      kept: number;
      mode: string;
      stats: { deletedEmpty: number; deletedOld: number };
    }>('/file-workspaces/cleanup', {
      mode: options?.mode ?? 'old',
      maxAgeDays: options?.maxAgeDays ?? 7,
    }),
};

// ---- Config Services ----

export const configServicesApi = {
  list: () => apiClient.get<{ services: ConfigServiceView[]; count: number }>('/config-services'),
  stats: () => apiClient.get<ConfigServiceStats>('/config-services/stats'),
  categories: () => apiClient.get<{ categories: string[] }>('/config-services/categories'),
  createEntry: (serviceName: string, body: Record<string, unknown>) =>
    apiClient.post<ConfigEntryView>(`/config-services/${serviceName}/entries`, body),
  updateEntry: (serviceName: string, entryId: string, body: Record<string, unknown>) =>
    apiClient.put<ConfigEntryView>(`/config-services/${serviceName}/entries/${entryId}`, body),
  deleteEntry: (serviceName: string, entryId: string) =>
    apiClient.delete<void>(`/config-services/${serviceName}/entries/${entryId}`),
  setDefault: (serviceName: string, entryId: string) =>
    apiClient.put<void>(`/config-services/${serviceName}/entries/${entryId}/default`),
};

// ---- Channels ----

export const channelsApi = {
  list: () =>
    apiClient.get<{
      channels: Channel[];
      summary: { total: number; connected: number; disconnected: number };
      availableTypes: string[];
    }>('/channels'),
  send: (channelId: string, body: Record<string, unknown>) =>
    apiClient.post<void>(`/channels/${channelId}/send`, body),
  inbox: (params?: { limit?: number; channelId?: string }) =>
    apiClient.get<{
      messages: ChannelMessage[];
      total: number;
      unreadCount: number;
    }>('/channels/messages/inbox', { params: params as Record<string, string> }),
  markRead: (messageId: string) => apiClient.post<void>(`/channels/messages/${messageId}/read`),
  setup: (channelId: string, config: Record<string, unknown>) =>
    apiClient.post<{
      pluginId: string;
      status: string;
      botInfo?: { username: string; firstName: string };
    }>(`/channels/${channelId}/setup`, { config }),
  connect: (channelId: string) =>
    apiClient.post<{ pluginId: string; status: string }>(`/channels/${channelId}/connect`),
  disconnect: (channelId: string) =>
    apiClient.post<{ pluginId: string; status: string }>(`/channels/${channelId}/disconnect`),
  logout: (channelId: string) =>
    apiClient.post<{ pluginId: string; status: string }>(`/channels/${channelId}/logout`),
  reply: (
    channelId: string,
    body: { text: string; platformChatId?: string; replyToMessageId?: string }
  ) =>
    apiClient.post<{ messageId: string; platformMessageId: string }>(
      `/channels/${channelId}/reply`,
      body
    ),
  clearMessages: (channelId?: string) =>
    apiClient.delete<{ deleted: number }>('/channels/messages', {
      params: channelId ? { channelId } : undefined,
    }),
  getUsers: (channelId: string) =>
    apiClient.get<{ users: ChannelUser[]; count: number }>(`/channels/${channelId}/users`),
  getStats: (channelId: string) => apiClient.get<ChannelStats>(`/channels/${channelId}/stats`),
  reconnect: (channelId: string) =>
    apiClient.post<{ pluginId: string; status: string }>(`/channels/${channelId}/reconnect`),
  getDetail: (channelId: string) => apiClient.get<Channel>(`/channels/${channelId}`),
  getQr: (channelId: string) =>
    apiClient.get<{
      qr: string | null;
      status: string;
      botInfo?: { username?: string; firstName?: string };
    }>(`/channels/${channelId}/qr`),
  blockUser: (userId: string) =>
    apiClient.post<{ blocked: boolean }>(`/channels/auth/users/${userId}/block`),
  unblockUser: (userId: string) =>
    apiClient.post<{ unblocked: boolean }>(`/channels/auth/users/${userId}/unblock`),
  deleteUser: (userId: string) =>
    apiClient.delete<{ deleted: boolean }>(`/channels/auth/users/${userId}`),
  getPairing: () =>
    apiClient.get<{
      channels: Array<{
        pluginId: string;
        platform: string;
        name: string;
        key: string;
        claimed: boolean;
        ownerUserId: string | null;
      }>;
      hasAnyOwner: boolean;
    }>('/channels/pairing'),
  revokeOwner: (channelId: string) =>
    apiClient.post<{ pluginId: string; platform: string; newKey: string }>(
      `/channels/${channelId}/revoke-owner`
    ),
};

// ---- Expenses ----

export const expensesApi = {
  monthly: (year: number) =>
    apiClient.get<ExpenseMonthlyResponse>(`/expenses/monthly`, { params: { year } }),
  summary: (params: Record<string, string>) =>
    apiClient.get<ExpenseSummaryResponse>(`/expenses/summary`, { params }),
  list: (params: Record<string, string>) =>
    apiClient.get<{
      expenses: ExpenseEntry[];
      total: number;
      categories: Record<string, { color: string }>;
    }>(`/expenses`, { params }),
  create: (expense: {
    date: string;
    amount: number;
    currency: string;
    category: string;
    description: string;
    notes?: string;
    paymentMethod?: string;
  }) => apiClient.post<ExpenseEntry>(`/expenses`, expense),
  update: (
    id: string,
    expense: Partial<{
      date: string;
      amount: number;
      currency: string;
      category: string;
      description: string;
      notes: string;
      paymentMethod: string;
    }>
  ) => apiClient.put<ExpenseEntry>(`/expenses/${id}`, expense),
  delete: (id: string) => apiClient.delete<void>(`/expenses/${id}`),
};
