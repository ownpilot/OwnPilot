/**
 * Soul Deploy Route
 *
 * POST /deploy — Atomic agent + soul + trigger creation.
 */

import { Hono } from 'hono';
import { randomUUID, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { HeartbeatTask } from '@ownpilot/core';
import { validateCronExpression } from '@ownpilot/core/scheduler';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import { agentsRepo } from '../../db/repositories/agents/index.js';
import { createTriggersRepository } from '../../db/repositories/triggers.js';
import { getAdapter } from '../../db/adapters/index.js';
import { apiResponse, apiError, ERROR_CODES, getErrorMessage } from '../helpers.js';

const DEFAULT_HEARTBEAT_INTERVAL = '0 */6 * * *';
const numericPriority = z
  .number()
  .int()
  .min(1)
  .max(5)
  .transform((value) => value as 1 | 2 | 3 | 4 | 5);
const heartbeatTaskSchema: z.ZodType<HeartbeatTask> = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .default(() => randomUUID()),
    name: z.string().trim().min(1),
    description: z.string().trim().min(1),
    schedule: z.enum(['every', 'daily', 'weekly', 'condition']).default('every'),
    dailyAt: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    weeklyOn: z.number().int().min(0).max(6).optional(),
    condition: z.string().trim().min(1).optional(),
    tools: z.array(z.string().trim().min(1)).default([]),
    prompt: z.string().trim().min(1).optional(),
    outputTo: z
      .discriminatedUnion('type', [
        z.object({ type: z.literal('memory') }),
        z.object({ type: z.literal('note'), category: z.string().optional() }),
        z.object({ type: z.literal('inbox'), agentId: z.string().min(1) }),
        z.object({
          type: z.literal('channel'),
          channel: z.string().min(1),
          chatId: z.string().optional(),
        }),
        z.object({ type: z.literal('task'), listId: z.string().optional() }),
        z.object({ type: z.literal('artifact'), dashboardPin: z.boolean().optional() }),
        z.object({ type: z.literal('broadcast'), crewId: z.string().min(1) }),
      ])
      .optional(),
    priority: z
      .union([z.enum(['low', 'medium', 'high', 'critical']), numericPriority])
      .default('medium'),
    numericPriority: numericPriority.optional(),
    retryBudget: z
      .object({
        maxRetries: z.number().int().nonnegative(),
        retryDelayMs: z.number().nonnegative(),
        backoffMultiplier: z.number().min(1).optional(),
        maxRetryDelayMs: z.number().nonnegative().optional(),
      })
      .optional(),
    stalenessHours: z.number().nonnegative().default(0),
    lastRunAt: z.coerce.date().optional(),
    lastResult: z.enum(['success', 'failure', 'skipped']).optional(),
    lastError: z.string().optional(),
    consecutiveFailures: z.number().int().nonnegative().optional(),
  })
  .refine((task) => task.schedule !== 'condition' || Boolean(task.condition), {
    message: 'Conditional tasks require a condition',
  });
const CRON_REGEX =
  /^[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+\s+[\*0-9,\-\/]+$/;

export const soulDeployRoutes = new Hono();

soulDeployRoutes.post('/deploy', async (c) => {
  try {
    const body = await c.req.json<{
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
        maxCostPerCycle?: number;
        maxCostPerDay?: number;
        maxCostPerMonth?: number;
      };
      heartbeat?: {
        enabled?: boolean;
        interval?: string;
        checklist?: unknown[];
        selfHealingEnabled?: boolean;
        maxDurationMs?: number;
      };
      relationships?: {
        delegates?: string[];
        peers?: string[];
        channels?: string[];
      };
      evolution?: {
        evolutionMode?: 'manual' | 'supervised' | 'autonomous';
        coreTraits?: string[];
        mutableTraits?: string[];
      };
      bootSequence?: {
        onStart?: string[];
        onHeartbeat?: string[];
        onMessage?: string[];
      };
      provider?: string;
      model?: string;
      skillAccess?: {
        allowed: string[];
        blocked?: string[];
      };
    }>();

    // Validate autonomy.level range
    const autonomyLevel = body.autonomy?.level;
    if (
      autonomyLevel !== undefined &&
      (typeof autonomyLevel !== 'number' ||
        !Number.isInteger(autonomyLevel) ||
        autonomyLevel < 0 ||
        autonomyLevel > 4)
    ) {
      return apiError(
        c,
        { code: ERROR_CODES.VALIDATION_ERROR, message: 'autonomy.level must be an integer 0–4' },
        400
      );
    }

    // Validate the heartbeat schedule BEFORE anything is persisted — a 400 must
    // not leave an orphan agent + soul behind. The interval checked here is the
    // one the soul stores and the trigger uses (blank/omitted = the default).
    const heartbeatEnabled = body.heartbeat?.enabled ?? false;
    const heartbeatInterval = body.heartbeat?.interval?.trim() || DEFAULT_HEARTBEAT_INTERVAL;
    if (
      heartbeatEnabled &&
      (!CRON_REGEX.test(heartbeatInterval) || !validateCronExpression(heartbeatInterval).valid)
    ) {
      return apiError(
        c,
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'heartbeat.interval must be a valid cron expression (e.g. "0 */6 * * *")',
        },
        400
      );
    }

    // A new profile must carry executable work, not merely a timer and a mission label.
    const mission = typeof body.purpose?.mission === 'string' ? body.purpose.mission.trim() : '';
    const providedTasks = body.heartbeat?.checklist;
    const taskInput =
      (Array.isArray(providedTasks) && providedTasks.length === 0) || providedTasks === undefined
        ? mission
          ? [
              {
                name: 'Profile mission',
                description: mission,
                tools: body.purpose?.toolPreferences ?? body.autonomy?.allowedActions ?? [],
              },
            ]
          : []
        : providedTasks;
    const parsedTasks = z.array(heartbeatTaskSchema).safeParse(taskInput);
    if (!parsedTasks.success || (heartbeatEnabled && parsedTasks.data.length === 0)) {
      return apiError(
        c,
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: !parsedTasks.success
            ? `Invalid heartbeat.checklist: ${parsedTasks.error.issues.map((issue) => issue.message).join('; ')}`
            : 'A scheduled profile requires a mission or an executable heartbeat checklist.',
        },
        400
      );
    }

    // Get default provider/model if not specified
    const { settingsRepo } = await import('../../db/repositories/index.js');
    const defaultProvider = settingsRepo.get<string>('default_ai_provider');
    const defaultModel = settingsRepo.get<string>('default_ai_model');

    const agentProvider = body.provider || defaultProvider || 'default';
    const agentModel = body.model || defaultModel || 'default';

    const agentId = randomUUID();
    let agentName = body.identity?.name ?? 'Unnamed Agent';

    // Create profile identity, executable tasks, and its trigger in one transaction.
    // Retries up to 5 times on duplicate name conflict.
    let soul;
    let attempts = 0;
    let lastError: unknown = null;
    const adapter = await getAdapter();

    while (!soul && attempts < 5) {
      try {
        const soulRepo = getSoulsRepository();
        soul = await adapter.transaction(async () => {
          await agentsRepo.create({
            id: agentId,
            name: agentName,
            systemPrompt: '',
            provider: agentProvider,
            model: agentModel,
          });
          const createdSoul = await soulRepo.create({
            agentId,
            identity: {
              name: agentName,
              emoji: body.identity?.emoji ?? '🤖',
              role: body.identity?.role ?? 'Agent',
              personality: body.identity?.personality ?? 'Helpful and professional',
              voice: {
                tone: body.identity?.voice?.tone ?? 'neutral',
                language: (body.identity?.voice?.language as 'en' | 'tr' | 'both') ?? 'en',
                quirks: body.identity?.voice?.quirks ?? [],
              },
              boundaries: body.identity?.boundaries ?? [],
            },
            purpose: {
              mission: body.purpose?.mission ?? 'Assist with tasks',
              goals: body.purpose?.goals ?? [],
              expertise: body.purpose?.expertise ?? [],
              toolPreferences: body.purpose?.toolPreferences ?? [],
            },
            autonomy: {
              level: (body.autonomy?.level as 0 | 1 | 2 | 3 | 4) ?? 3,
              allowedActions: body.autonomy?.allowedActions ?? [
                'search_web',
                'create_note',
                'fetch_web_page',
                'search_memories',
              ],
              blockedActions: body.autonomy?.blockedActions ?? ['delete_data', 'execute_code'],
              requiresApproval: body.autonomy?.requiresApproval ?? ['send_message_to_user'],
              maxCostPerCycle: body.autonomy?.maxCostPerCycle ?? 0.5,
              maxCostPerDay: body.autonomy?.maxCostPerDay ?? 5.0,
              maxCostPerMonth: body.autonomy?.maxCostPerMonth ?? 100.0,
              pauseOnConsecutiveErrors: 5,
              pauseOnBudgetExceeded: true,
              notifyUserOnPause: true,
            },
            heartbeat: {
              enabled: heartbeatEnabled,
              interval: heartbeatInterval,
              checklist: parsedTasks.data,
              selfHealingEnabled: body.heartbeat?.selfHealingEnabled ?? false,
              maxDurationMs: body.heartbeat?.maxDurationMs ?? 120000,
            },
            relationships: {
              delegates: body.relationships?.delegates ?? [],
              peers: body.relationships?.peers ?? [],
              channels: body.relationships?.channels ?? [],
            },
            evolution: {
              version: 1,
              evolutionMode: body.evolution?.evolutionMode ?? 'supervised',
              coreTraits: body.evolution?.coreTraits ?? [],
              mutableTraits: body.evolution?.mutableTraits ?? [],
              learnings: [],
              feedbackLog: [],
            },
            bootSequence: {
              onStart: body.bootSequence?.onStart ?? [],
              onHeartbeat: body.bootSequence?.onHeartbeat ?? ['read_inbox'],
              onMessage: body.bootSequence?.onMessage ?? [],
            },
            provider: {
              providerId: agentProvider,
              modelId: agentModel,
            },
            skillAccess: {
              allowed: body.skillAccess?.allowed ?? [],
              blocked: body.skillAccess?.blocked ?? [],
            },
          });
          if (heartbeatEnabled) {
            await createTriggersRepository().create({
              name: `${agentName} Heartbeat`,
              type: 'schedule',
              config: { cron: heartbeatInterval },
              action: { type: 'run_heartbeat', agentId, payload: { agentId } } as never,
              enabled: true,
            });
          }
          return createdSoul;
        });
      } catch (txErr) {
        lastError = txErr;
        const errorMessage = getErrorMessage(txErr).toLowerCase();
        if (errorMessage.includes('duplicate') && errorMessage.includes('name')) {
          attempts++;
          const randomSuffix = randomBytes(3).toString('hex');
          agentName = `${body.identity?.name ?? 'Unnamed Agent'} (${randomSuffix})`;
        } else {
          break; // Non-name error — don't retry
        }
      }
    }

    if (!soul) {
      return apiError(
        c,
        {
          code: ERROR_CODES.INTERNAL_ERROR,
          message: `Failed to deploy agent: ${getErrorMessage(lastError)}`,
        },
        500
      );
    }

    return apiResponse(
      c,
      {
        agentId,
        soul,
        provider: agentProvider,
        model: agentModel,
        triggerCreated: heartbeatEnabled,
      },
      201
    );
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});
