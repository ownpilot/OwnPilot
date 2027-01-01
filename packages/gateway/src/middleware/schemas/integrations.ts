/**
 * Integration & infrastructure schemas — everything that wires the platform
 * to the outside world or to long-running identity:
 *
 *  - config services       (createConfigService)
 *  - costs                 (costEstimate, costBudget, costRecord)
 *  - local providers       (create/updateLocalProvider)
 *  - provider config       (providerConfig)
 *  - MCP                   (mcpToolCall, createMcpServer, mcpToolSettings)
 *  - plugins               (pluginSettings)
 *  - settings              (default provider/model, api key, allowed dirs,
 *                           tool groups)
 *  - souls                 (createSoul, deploySoul, soulTools, soulFeedback)
 *  - voice                 (synthesizeVoice)
 *  - notifications         (sendNotification, sendChannelNotification,
 *                           broadcastNotification, notificationPreferences)
 */

import { z } from 'zod';

// ─── Config Services ─────────────────────────────────────────────

export const createConfigServiceSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(200)
    .regex(
      /^[a-z][a-z0-9_]*$/,
      'Must start with lowercase letter, only lowercase/numbers/underscores'
    ),
  displayName: z.string().min(1).max(200),
  category: z.string().min(1).max(100),
  description: z.string().max(2000).optional(),
  configSchema: z
    .array(
      z.object({
        name: z.string().min(1).max(100),
        label: z.string().max(200).optional(),
        type: z.enum(['text', 'string', 'secret', 'url', 'number', 'boolean', 'select', 'json']),
        description: z.string().max(1000).optional(),
        required: z.boolean().optional(),
        defaultValue: z.unknown().optional(),
        envVar: z.string().max(200).optional(),
        placeholder: z.string().max(500).optional(),
        options: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
        order: z.number().int().min(0).max(1000).optional(),
      })
    )
    .max(50)
    .optional(),
  requiredBy: z
    .array(
      z.union([
        z.string().max(200),
        z.object({
          type: z.enum(['tool', 'plugin']),
          name: z.string().min(1).max(200),
          id: z.string().min(1).max(200),
        }),
      ])
    )
    .optional(),
  docsUrl: z.string().max(2000).optional(),
  multiEntry: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

const configFieldDefinitionSchema = z.object({
  name: z.string().min(1).max(100),
  label: z.string().min(1).max(200),
  type: z.enum(['text', 'string', 'secret', 'url', 'number', 'boolean', 'select', 'json']),
  description: z.string().max(1000).optional(),
  required: z.boolean().optional(),
  defaultValue: z.unknown().optional(),
  envVar: z.string().max(200).optional(),
  placeholder: z.string().max(500).optional(),
  options: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
  order: z.number().int().min(0).max(1000).optional(),
});

export const updateConfigServiceSchema = z.object({
  displayName: z.string().min(1).max(200).optional(),
  category: z.string().min(1).max(100).optional(),
  description: z.string().max(2000).optional(),
  docsUrl: z.string().max(2000).optional(),
  configSchema: z.array(configFieldDefinitionSchema).max(50).optional(),
  multiEntry: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const createConfigEntrySchema = z.object({
  label: z.string().max(200).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const updateConfigEntrySchema = z.object({
  label: z.string().max(200).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

// ─── Costs ───────────────────────────────────────────────────────

export const costEstimateSchema = z.object({
  provider: z.string().min(1).max(100),
  model: z.string().min(1).max(200),
  inputTokens: z.number().int().min(0).optional(),
  outputTokens: z.number().int().min(0).optional(),
  text: z.string().max(200000).optional(),
});

export const costBudgetSchema = z.object({
  // null removes a limit
  dailyLimit: z.number().positive().nullable().optional(),
  weeklyLimit: z.number().positive().nullable().optional(),
  monthlyLimit: z.number().positive().nullable().optional(),
  alertThresholds: z.array(z.number().min(0).max(100)).max(10).optional(),
  limitAction: z.enum(['warn', 'block']).optional(),
});

export const costRecordSchema = z.object({
  provider: z.string().min(1).max(100),
  model: z.string().min(1).max(200),
  inputTokens: z.number().int().min(0).optional(),
  outputTokens: z.number().int().min(0).optional(),
  totalTokens: z.number().int().min(0).optional(),
  latencyMs: z.number().int().min(0).optional(),
  requestType: z.enum(['chat', 'completion', 'embedding', 'image', 'audio', 'tool']).optional(),
  sessionId: z.string().max(200).optional(),
  cached: z.boolean().optional(),
  error: z.string().max(5000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

// ─── Local providers ─────────────────────────────────────────────

export const createLocalProviderSchema = z.object({
  name: z.string().min(1).max(200),
  providerType: z.enum(['lmstudio', 'ollama', 'localai', 'vllm', 'custom']),
  baseUrl: z.string().min(1).max(2048),
  apiKey: z.string().max(500).optional(),
  discoveryEndpoint: z.string().max(500).optional(),
});

export const updateLocalProviderSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  baseUrl: z.string().max(2048).optional(),
  apiKey: z.string().max(500).optional(),
  discoveryEndpoint: z.string().max(500).optional(),
  isEnabled: z.boolean().optional(),
});

// ─── Provider config ─────────────────────────────────────────────

export const providerConfigSchema = z.object({
  // Empty = the default of the provider
  baseUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (url) => url === '' || /^https?:\/\/[^/]/.test(url),
      'Must start with http:// or https://'
    )
    .optional(),
  providerType: z.string().max(100).optional(),
  isEnabled: z.boolean().optional(),
  apiKeyEnv: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
  billingType: z.enum(['pay-per-use', 'subscription', 'free']).optional(),
  subscriptionCostUsd: z.number().min(0).max(10000).nullable().optional(),
  subscriptionPlan: z.string().max(200).optional(),
});

// ─── MCP ─────────────────────────────────────────────────────────

export const mcpToolCallSchema = z.object({
  tool_name: z.string().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

export const createMcpServerSchema = z.object({
  name: z.string().min(1).max(200),
  displayName: z.string().min(1).max(200),
  transport: z.enum(['stdio', 'sse', 'streamable-http']),
  command: z.string().max(2000).optional(),
  args: z.array(z.string().max(2000)).max(50).optional(),
  url: z.string().max(2048).optional(),
  env: z.record(z.string(), z.string()).optional(),
  description: z.string().max(5000).optional(),
  autoConnect: z.boolean().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().optional(),
});

// PUT /mcp/servers/:id — every field is optional (partial update), and
// `name`/`displayName` MUST NOT be changed through the update endpoint
// because the routing layer caches by them. Stripped from the partial
// so a client cannot quietly break the routing key.
export const updateMcpServerSchema = createMcpServerSchema
  .omit({ name: true, displayName: true })
  .partial();

export const mcpToolSettingsSchema = z.object({
  toolName: z.string().min(1).max(200),
  workflowUsable: z.boolean(),
});

// ─── Plugins ─────────────────────────────────────────────────────

export const pluginSettingsSchema = z.object({
  settings: z.record(z.string(), z.unknown()),
});

// ─── Settings ────────────────────────────────────────────────────

export const setDefaultProviderSchema = z.object({
  provider: z.string().min(1).max(64),
});

export const setDefaultModelSchema = z.object({
  model: z.string().min(1).max(128),
});

export const setApiKeySchema = z.object({
  provider: z.string().min(1).max(100),
  apiKey: z.string().min(1).max(1000),
});

export const setAllowedDirsSchema = z.object({
  // An empty list goes back to the default, see getDefaultAllowedDirs().
  dirs: z.array(z.string().max(1000)).max(50),
});

export const setToolGroupsSchema = z.object({
  enabledGroupIds: z.array(z.string().max(200)).max(100),
});

// ─── Souls ───────────────────────────────────────────────────────

const autonomyLevel = z
  .number()
  .int()
  .min(0)
  .max(4)
  .transform((level) => level as 0 | 1 | 2 | 3 | 4);
const names = z.array(z.string().max(200)).max(200);

export const createSoulSchema = z.object({
  agentId: z.string().min(1).max(200),
  identity: z.record(z.string(), z.unknown()),
  purpose: z.record(z.string(), z.unknown()),
  autonomy: z.object({ level: autonomyLevel.optional() }).passthrough(),
  evolution: z.record(z.string(), z.unknown()),
  provider: z.string().max(100).optional(),
  skillAccess: z.record(z.string(), z.unknown()).optional(),
});

/** A chat profile with an identity, and a claw for its mission when it has a schedule. */
export const deploySoulSchema = z.object({
  identity: z.object({
    name: z.string().trim().min(1).max(100),
    emoji: z.string().max(20).default('🤖'),
    role: z.string().max(500).default('Agent'),
    personality: z.string().max(5000).default('Helpful and professional'),
    voice: z
      .object({
        tone: z.string().max(200).default('neutral'),
        language: z.enum(['en', 'tr', 'both']).default('en'),
        quirks: z.array(z.string().max(500)).max(50).default([]),
      })
      .prefault({}),
    boundaries: z.array(z.string().max(2000)).max(50).default([]),
  }),
  purpose: z
    .object({
      mission: z.string().trim().max(9000).default(''),
      goals: z.array(z.string().max(5000)).max(50).default([]),
      expertise: z.array(z.string().max(500)).max(50).default([]),
      toolPreferences: names.default([]),
    })
    .prefault({}),
  autonomy: z
    .object({
      level: autonomyLevel.default(3),
      allowedActions: names.default([
        'search_web',
        'add_note',
        'fetch_web_page',
        'search_memories',
      ]),
      blockedActions: names.default(['delete_data', 'execute_code']),
      requiresApproval: names.default([]),
    })
    .prefault({}),
  coreTraits: z.array(z.string().max(5000)).max(50).default([]),
  provider: z.string().max(100).optional(),
  model: z.string().max(200).optional(),
  skillAccess: z.object({ allowed: names.default([]), blocked: names.default([]) }).prefault({}),
  schedule: z
    .object({
      cron: z.string().trim().min(1).max(100),
      dailyBudgetUsd: z.number().min(0).max(10_000).optional(),
      monthlyBudgetUsd: z.number().min(0).max(10_000).optional(),
    })
    .optional(),
});

export const soulToolsSchema = z.object({
  allowed: z.array(z.string().max(200)).max(200).optional(),
  blocked: z.array(z.string().max(200)).max(200).optional(),
});

export const soulFeedbackSchema = z.object({
  type: z.enum(['praise', 'correction', 'directive', 'personality_tweak']),
  content: z.string().min(1).max(5000),
  context: z.record(z.string(), z.unknown()).optional(),
  source: z.string().max(50).optional(),
});

// ─── Voice ───────────────────────────────────────────────────────

export const synthesizeVoiceSchema = z.object({
  text: z.string().min(1).max(4096),
  voice: z.string().max(100).optional(),
  speed: z.number().min(0.25).max(4).optional(),
  format: z.enum(['mp3', 'wav', 'opus', 'aac', 'flac']).optional(),
});

// ─── Notifications ───────────────────────────────────────────────

const notificationPriorityEnum = z.enum(['low', 'normal', 'high', 'urgent']);

export const sendNotificationSchema = z.object({
  userId: z.string().max(200).optional(),
  title: z.string().min(1).max(500),
  body: z.string().min(1).max(10_000),
  priority: notificationPriorityEnum.optional(),
  source: z.string().max(200).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const sendChannelNotificationSchema = z.object({
  channelId: z.string().min(1).max(200),
  chatId: z.string().min(1).max(200),
  title: z.string().min(1).max(500),
  body: z.string().min(1).max(10_000),
  priority: notificationPriorityEnum.optional(),
  source: z.string().max(200).optional(),
});

export const broadcastNotificationSchema = z.object({
  title: z.string().min(1).max(500),
  body: z.string().min(1).max(10_000),
  priority: notificationPriorityEnum.optional(),
  source: z.string().max(200).optional(),
});

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export const notificationPreferencesSchema = z.object({
  channelPriority: z.array(z.string().max(200)).max(100).optional(),
  quietHoursStart: z.string().regex(HHMM_REGEX, 'expected HH:MM').optional(),
  quietHoursEnd: z.string().regex(HHMM_REGEX, 'expected HH:MM').optional(),
  quietHoursMinPriority: notificationPriorityEnum.optional(),
  minPriority: notificationPriorityEnum.optional(),
});
