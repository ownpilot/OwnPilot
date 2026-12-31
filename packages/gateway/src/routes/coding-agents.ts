/**
 * Coding Agents Routes
 *
 * API for managing and running external AI coding agents
 * (Claude Code, OpenAI Codex, Google Gemini CLI).
 */

import { LOCAL_OWNER_ID } from '../config/defaults.js';
import { Hono } from 'hono';
import type { CodingAgentProvider } from '@ownpilot/core/services/coding-agent';
import { getCodingAgentService } from '../services/coding-agent/service.js';
import { codingAgentResultsRepo } from '../db/repositories/coding-agent/results.js';
import { codingAgentPermissionsRepo } from '../db/repositories/coding-agent/permissions.js';
import { codingAgentSkillAttachmentsRepo } from '../db/repositories/coding-agent/skill-attachments.js';
import { codingAgentSubscriptionsRepo } from '../db/repositories/coding-agent/subscriptions.js';
import {
  apiResponse,
  apiError,
  ERROR_CODES,
  getErrorMessage,
  parseJsonBody,
  getPaginationParams,
} from './helpers.js';

const VALID_BUILTIN_PROVIDERS = ['claude-code', 'codex', 'antigravity', 'wrongstack', 'gemini-cli'];

/** Validate provider string: built-in name or 'custom:name' */
function isValidProvider(p: string): boolean {
  return VALID_BUILTIN_PROVIDERS.includes(p) || p.startsWith('custom:');
}

export const codingAgentsRoutes = new Hono();

// =============================================================================
// GET /status - List all provider statuses
// =============================================================================

codingAgentsRoutes.get('/status', async (c) => {
  try {
    const service = getCodingAgentService();
    const statuses = await service.getStatus();
    return apiResponse(c, statuses);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// POST /run - Run a coding task
// =============================================================================

codingAgentsRoutes.post('/run', async (c) => {
  const userId = LOCAL_OWNER_ID;

  const body = await parseJsonBody(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const { provider, prompt, cwd, model, max_budget_usd, max_turns, timeout_seconds, mode } =
    body as Record<string, unknown>;

  if (!provider || typeof provider !== 'string') {
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'provider is required (claude-code, codex, antigravity, wrongstack)',
      },
      400
    );
  }

  if (!prompt || typeof prompt !== 'string') {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'prompt is required' }, 400);
  }

  if (!isValidProvider(provider)) {
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Invalid provider "${provider}". Must be a built-in (${VALID_BUILTIN_PROVIDERS.join(', ')}) or custom:name`,
      },
      400
    );
  }

  if (
    timeout_seconds !== undefined &&
    (typeof timeout_seconds !== 'number' ||
      !Number.isFinite(timeout_seconds) ||
      timeout_seconds <= 0)
  ) {
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'timeout_seconds must be a positive finite number',
      },
      400
    );
  }

  try {
    const service = getCodingAgentService();
    const timeoutSec = timeout_seconds as number | undefined;
    const result = await service.runTask(
      {
        provider: provider as CodingAgentProvider,
        prompt: prompt as string,
        cwd: cwd as string | undefined,
        model: model as string | undefined,
        maxBudgetUsd: max_budget_usd as number | undefined,
        maxTurns: max_turns as number | undefined,
        timeout: timeoutSec ? timeoutSec * 1000 : undefined,
        mode: mode as 'auto' | 'sdk' | 'pty' | undefined,
      },
      userId
    );

    return apiResponse(c, result, result.success ? 200 : 422);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// POST /test - Quick connectivity test for a provider
// =============================================================================

codingAgentsRoutes.post('/test', async (c) => {
  const body = await parseJsonBody(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const { provider, checkAcp, loadOptions, model } = body as Record<string, unknown>;
  if (!provider || typeof provider !== 'string') {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'provider is required' },
      400
    );
  }

  if (!isValidProvider(provider)) {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: `Invalid provider: ${provider}` },
      400
    );
  }

  try {
    const service = getCodingAgentService();
    if (
      model !== undefined &&
      (checkAcp !== true ||
        loadOptions !== true ||
        typeof model !== 'string' ||
        !model.trim() ||
        model.length > 512)
    ) {
      return apiError(
        c,
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Model discovery requires a model ID and both checkAcp and loadOptions.',
        },
        400
      );
    }
    const available = await service.isAvailable(provider as CodingAgentProvider);
    const statuses = await service.getStatus();
    const status = statuses.find((s) => s.provider === provider);
    let acp;
    if (checkAcp === true && status?.acpMode) {
      try {
        acp = await service.testAcp(
          provider as CodingAgentProvider,
          LOCAL_OWNER_ID,
          loadOptions === true,
          model as string | undefined
        );
      } catch {
        return apiError(
          c,
          {
            code: ERROR_CODES.VALIDATION_ERROR,
            message: model
              ? 'Could not load settings for this model. Retry or select the agent default.'
              : loadOptions === true
                ? 'Cannot load agent options. Check the agent login and provider configuration on the gateway.'
                : 'ACP initialization failed. Check the executable, its arguments and the gateway installation.',
          },
          422
        );
      }
    }

    return apiResponse(c, {
      provider,
      available: acp ? true : available,
      acp,
      installed: status?.installed ?? false,
      configured: status?.configured ?? false,
      version: status?.version,
      ptyAvailable: status?.ptyAvailable ?? false,
    });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// GET /sessions - List active sessions for the authenticated user
// =============================================================================

codingAgentsRoutes.get('/sessions', (c) => {
  const userId = LOCAL_OWNER_ID;
  const service = getCodingAgentService();
  const sessions = service.listSessions(userId);
  return apiResponse(c, sessions);
});

// =============================================================================
// POST /sessions - Create a new PTY session
// =============================================================================

codingAgentsRoutes.post('/sessions', async (c) => {
  const userId = LOCAL_OWNER_ID;

  const body = await parseJsonBody(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const {
    provider,
    prompt,
    cwd,
    model,
    acp_effort,
    save_follow_ups,
    mode,
    timeout_seconds,
    max_turns,
    max_budget_usd,
    skill_ids,
    permissions,
  } = body as Record<string, unknown>;

  if (!provider || typeof provider !== 'string' || !isValidProvider(provider)) {
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `provider must be a built-in (${VALID_BUILTIN_PROVIDERS.join(', ')}) or custom:name`,
      },
      400
    );
  }

  if (!prompt || typeof prompt !== 'string') {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'prompt is required' }, 400);
  }

  if (save_follow_ups !== undefined && typeof save_follow_ups !== 'boolean') {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'save_follow_ups must be a boolean' },
      400
    );
  }
  if (
    [model, acp_effort].some(
      (value) => value !== undefined && (typeof value !== 'string' || value.length > 512)
    )
  ) {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid model or reasoning level' },
      400
    );
  }
  if (mode && mode !== 'auto' && mode !== 'interactive') {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'mode must be "auto" or "interactive"' },
      400
    );
  }

  if (
    timeout_seconds !== undefined &&
    (typeof timeout_seconds !== 'number' ||
      !Number.isFinite(timeout_seconds) ||
      timeout_seconds <= 0)
  ) {
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'timeout_seconds must be a positive finite number',
      },
      400
    );
  }

  try {
    const service = getCodingAgentService();
    const timeoutSec = timeout_seconds as number | undefined;
    const session = await service.createSession(
      {
        provider: provider as CodingAgentProvider,
        prompt: prompt as string,
        cwd: cwd as string | undefined,
        model: model as string | undefined,
        acpEffort: acp_effort as string | undefined,
        saveFollowUps: save_follow_ups === true,
        mode: (mode as 'auto' | 'interactive') ?? 'auto',
        timeout: timeoutSec ? timeoutSec * 1000 : undefined,
        maxTurns: max_turns as number | undefined,
        maxBudgetUsd: max_budget_usd as number | undefined,
        skillIds: Array.isArray(skill_ids) ? (skill_ids as string[]) : undefined,
        permissions: (permissions as Record<string, unknown> | undefined)
          ? ({
              outputFormat: (permissions as Record<string, unknown>).output_format as
                string | undefined,
              fileAccess: (permissions as Record<string, unknown>).file_access as
                string | undefined,
              allowedPaths: (permissions as Record<string, unknown>).allowed_paths as
                string[] | undefined,
              networkAccess: (permissions as Record<string, unknown>).network_access as
                boolean | undefined,
              shellAccess: (permissions as Record<string, unknown>).shell_access as
                boolean | undefined,
              gitAccess: (permissions as Record<string, unknown>).git_access as boolean | undefined,
              autonomy: (permissions as Record<string, unknown>).autonomy as string | undefined,
              maxFileChanges: (permissions as Record<string, unknown>).max_file_changes as
                number | undefined,
            } as import('@ownpilot/core').CodingAgentPermissions)
          : undefined,
      },
      userId
    );
    return apiResponse(c, session, 201);
  } catch (err) {
    const message = getErrorMessage(err);
    // Known user-actionable errors — return 422 instead of 500
    if (message.includes('Maximum')) {
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message }, 409);
    }
    if (
      message.includes('not installed') ||
      message.includes('CLI not found') ||
      message.startsWith('Unavailable ACP') ||
      message.includes('node-pty')
    ) {
      return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message }, 422);
    }
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message }, 500);
  }
});

// =============================================================================
// GET /sessions/:id - Get a specific session
// =============================================================================

codingAgentsRoutes.get('/sessions/:id', (c) => {
  const userId = LOCAL_OWNER_ID;
  const sessionId = c.req.param('id');
  const service = getCodingAgentService();
  const session = service.getSession(sessionId, userId);
  if (!session) {
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Session not found' }, 404);
  }

  // Enrich with ACP data if available
  const acpData = service.getAcpData(sessionId, userId);
  if (acpData?.isAcp) {
    return apiResponse(c, {
      ...session,
      acp: {
        enabled: true,
        toolCalls: acpData.toolCalls,
        plan: acpData.plan,
      },
    });
  }

  return apiResponse(c, session);
});

// =============================================================================
// DELETE /sessions/:id - Terminate a session
// =============================================================================

codingAgentsRoutes.delete('/sessions/:id', (c) => {
  const userId = LOCAL_OWNER_ID;
  const sessionId = c.req.param('id');
  const service = getCodingAgentService();
  const success = service.terminateSession(sessionId, userId);
  if (!success) {
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Session not found' }, 404);
  }
  return apiResponse(c, { terminated: true });
});

// =============================================================================
// POST /sessions/:id/input - Send input to a session (REST fallback for WS)
// =============================================================================

codingAgentsRoutes.post('/sessions/:id/input', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const sessionId = c.req.param('id');

  const body = await parseJsonBody(c);
  if (!body || typeof (body as Record<string, unknown>).data !== 'string') {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: '"data" string is required' },
      400
    );
  }

  const service = getCodingAgentService();
  const success = service.writeToSession(
    sessionId,
    userId,
    (body as Record<string, unknown>).data as string
  );
  if (!success) {
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'Session not found or not running' },
      404
    );
  }
  return apiResponse(c, { sent: true });
});

// =============================================================================
// POST /sessions/:id/resize - Resize terminal dimensions
// =============================================================================

// =============================================================================
// GET /sessions/:id/output - Get session output buffer (REST fallback for WS)
// =============================================================================

codingAgentsRoutes.get('/sessions/:id/output', (c) => {
  const userId = LOCAL_OWNER_ID;
  const sessionId = c.req.param('id');
  const service = getCodingAgentService();

  const session = service.getSession(sessionId, userId);
  if (!session) {
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Session not found' }, 404);
  }

  const output = service.getOutputBuffer(sessionId, userId);
  return apiResponse(c, {
    sessionId,
    state: session.state,
    output: output ?? '',
    hasOutput: (output?.length ?? 0) > 0,
  });
});

codingAgentsRoutes.post('/sessions/:id/resize', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const sessionId = c.req.param('id');

  const body = await parseJsonBody(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const { cols, rows } = body as Record<string, unknown>;
  if (typeof cols !== 'number' || typeof rows !== 'number' || cols < 1 || rows < 1) {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: '"cols" and "rows" must be positive numbers' },
      400
    );
  }

  const service = getCodingAgentService();
  const success = service.resizeSession(sessionId, userId, cols, rows);
  if (!success) {
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'Session not found or not running' },
      404
    );
  }
  return apiResponse(c, { resized: true });
});

// =============================================================================
// RESULT ENDPOINTS (persisted task outcomes)
// =============================================================================

// GET /results - List persisted coding agent results
codingAgentsRoutes.get('/results', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const { limit, offset } = getPaginationParams(c);

  try {
    const [results, total] = await Promise.all([
      codingAgentResultsRepo.list(userId, limit, offset),
      codingAgentResultsRepo.count(userId),
    ]);
    const page = Math.floor(offset / limit) + 1;
    const totalPages = Math.ceil(total / limit);
    return apiResponse(c, { data: results, pagination: { page, limit, total, totalPages } });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// GET /results/:id - Get a specific result
codingAgentsRoutes.get('/results/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const resultId = c.req.param('id');

  try {
    const result = await codingAgentResultsRepo.getById(resultId, userId);
    if (!result) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Result not found' }, 404);
    }
    return apiResponse(c, result);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// PERMISSION ENDPOINTS (per-provider permission profiles)
// =============================================================================

// GET /permissions - List all permission profiles
codingAgentsRoutes.get('/permissions', async (c) => {
  const userId = LOCAL_OWNER_ID;
  try {
    const perms = await codingAgentPermissionsRepo.list(userId);
    return apiResponse(c, perms);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// GET /permissions/:providerRef - Get permission profile for a provider
codingAgentsRoutes.get('/permissions/:providerRef', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerRef = c.req.param('providerRef');

  try {
    const perm = await codingAgentPermissionsRepo.getByProvider(providerRef, userId);
    if (!perm) {
      return apiError(
        c,
        { code: ERROR_CODES.NOT_FOUND, message: 'No permissions configured' },
        404
      );
    }
    return apiResponse(c, perm);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// PUT /permissions/:providerRef - Upsert permission profile
codingAgentsRoutes.put('/permissions/:providerRef', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerRef = c.req.param('providerRef');

  const body = await parseJsonBody(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const b = body as Record<string, unknown>;

  try {
    const record = await codingAgentPermissionsRepo.upsert(
      {
        providerRef,
        ioFormat: b.io_format as string | undefined,
        fsAccess: b.fs_access as string | undefined,
        allowedDirs: b.allowed_dirs as string[] | undefined,
        networkAccess: b.network_access as boolean | undefined,
        shellAccess: b.shell_access as boolean | undefined,
        gitAccess: b.git_access as boolean | undefined,
        autonomy: b.autonomy as string | undefined,
        maxFileChanges: b.max_file_changes as number | undefined,
      } as Parameters<typeof codingAgentPermissionsRepo.upsert>[0],
      userId
    );
    return apiResponse(c, record);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// DELETE /permissions/:providerRef - Delete permission profile
codingAgentsRoutes.delete('/permissions/:providerRef', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerRef = c.req.param('providerRef');

  try {
    const deleted = await codingAgentPermissionsRepo.delete(providerRef, userId);
    if (!deleted) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Not found' }, 404);
    }
    return apiResponse(c, { deleted: true });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// SKILL ATTACHMENT ENDPOINTS
// =============================================================================

// GET /skills/:providerRef - List skill attachments for a provider
codingAgentsRoutes.get('/skills/:providerRef', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerRef = c.req.param('providerRef');

  try {
    const skills = await codingAgentSkillAttachmentsRepo.listByProvider(providerRef, userId);
    return apiResponse(c, skills);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// POST /skills/:providerRef - Attach a skill
codingAgentsRoutes.post('/skills/:providerRef', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerRef = c.req.param('providerRef');

  const body = await parseJsonBody(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const b = body as Record<string, unknown>;
  const type = b.type as string;
  if (type !== 'extension' && type !== 'inline') {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'type must be "extension" or "inline"' },
      400
    );
  }

  try {
    const record = await codingAgentSkillAttachmentsRepo.create(
      {
        providerRef,
        type: type as 'extension' | 'inline',
        extensionId: b.extension_id as string | undefined,
        label: b.label as string | undefined,
        instructions: b.instructions as string | undefined,
        priority: b.priority as number | undefined,
      },
      userId
    );
    return apiResponse(c, record, 201);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// PUT /skills/:providerRef/:id - Update a skill attachment
codingAgentsRoutes.put('/skills/:providerRef/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const attachmentId = c.req.param('id');

  const body = await parseJsonBody(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const b = body as Record<string, unknown>;

  try {
    const record = await codingAgentSkillAttachmentsRepo.update(
      attachmentId,
      {
        label: b.label as string | undefined,
        instructions: b.instructions as string | undefined,
        priority: b.priority as number | undefined,
        active: b.active as boolean | undefined,
      },
      userId
    );
    if (!record) {
      return apiError(
        c,
        { code: ERROR_CODES.NOT_FOUND, message: 'Skill attachment not found' },
        404
      );
    }
    return apiResponse(c, record);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// DELETE /skills/:providerRef/:id - Detach a skill
codingAgentsRoutes.delete('/skills/:providerRef/:id', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const attachmentId = c.req.param('id');

  try {
    const deleted = await codingAgentSkillAttachmentsRepo.delete(attachmentId, userId);
    if (!deleted) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Not found' }, 404);
    }
    return apiResponse(c, { deleted: true });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// SUBSCRIPTION ENDPOINTS (budget/tier tracking)
// =============================================================================

// GET /subscriptions - List all subscriptions
codingAgentsRoutes.get('/subscriptions', async (c) => {
  const userId = LOCAL_OWNER_ID;
  try {
    const subs = await codingAgentSubscriptionsRepo.list(userId);
    return apiResponse(c, subs);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// GET /subscriptions/:providerRef - Get subscription for a provider
codingAgentsRoutes.get('/subscriptions/:providerRef', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerRef = c.req.param('providerRef');

  try {
    const sub = await codingAgentSubscriptionsRepo.getByProvider(providerRef, userId);
    if (!sub) {
      return apiError(
        c,
        { code: ERROR_CODES.NOT_FOUND, message: 'No subscription configured' },
        404
      );
    }
    return apiResponse(c, sub);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// PUT /subscriptions/:providerRef - Upsert subscription
codingAgentsRoutes.put('/subscriptions/:providerRef', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerRef = c.req.param('providerRef');

  const body = await parseJsonBody(c);
  if (!body) {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }

  const b = body as Record<string, unknown>;

  try {
    const record = await codingAgentSubscriptionsRepo.upsert(
      {
        providerRef,
        tier: b.tier as string | undefined,
        monthlyBudgetUsd: b.monthly_budget_usd as number | undefined,
        currentSpendUsd: b.current_spend_usd as number | undefined,
        maxConcurrentSessions: b.max_concurrent_sessions as number | undefined,
        resetAt: b.reset_at as string | undefined,
      },
      userId
    );
    return apiResponse(c, record);
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// DELETE /subscriptions/:providerRef - Delete subscription
codingAgentsRoutes.delete('/subscriptions/:providerRef', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const providerRef = c.req.param('providerRef');

  try {
    const deleted = await codingAgentSubscriptionsRepo.delete(providerRef, userId);
    if (!deleted) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Not found' }, 404);
    }
    return apiResponse(c, { deleted: true });
  } catch (err) {
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

// =============================================================================
// ACP (Agent Client Protocol) ENDPOINTS
// =============================================================================

/**
 * GET /sessions/:id/acp - Get ACP-specific data (tool calls, plan)
 */
codingAgentsRoutes.get('/sessions/:id/acp', (c) => {
  const userId = LOCAL_OWNER_ID;
  const sessionId = c.req.param('id');
  const service = getCodingAgentService();

  const acpData = service.getAcpData(sessionId, userId);
  if (!acpData) {
    return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'Session not found' }, 404);
  }

  return apiResponse(c, acpData);
});

codingAgentsRoutes.post('/sessions/:id/acp/settings', async (c) => {
  const body = (await parseJsonBody(c)) as Record<string, unknown> | null;
  if (
    !body ||
    (body.field !== 'model' && body.field !== 'effort') ||
    typeof body.value !== 'string' ||
    !body.value.trim() ||
    body.value.length > 512
  )
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'Choose a model or reasoning level.' },
      400
    );
  try {
    const settings = await getCodingAgentService().configureAcpSession(
      c.req.param('id'),
      LOCAL_OWNER_ID,
      body.field,
      body.value
    );
    if (!settings)
      return apiError(
        c,
        { code: ERROR_CODES.NOT_FOUND, message: 'ACP session is no longer available.' },
        404
      );
    return apiResponse(c, settings);
  } catch (err) {
    const message = getErrorMessage(err);
    if (message === 'ACP session busy')
      return apiError(
        c,
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Wait for the current turn or settings update to finish.',
        },
        409
      );
    if (message === 'ACP settings timed out')
      return apiError(
        c,
        {
          code: ERROR_CODES.INTERNAL_ERROR,
          message: 'The agent did not confirm the change. Start a new session.',
        },
        504
      );
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'The agent could not apply this setting. Check the available options.',
      },
      422
    );
  }
});

codingAgentsRoutes.post('/sessions/:id/acp/permission', async (c) => {
  const body = (await parseJsonBody(c)) as Record<string, unknown> | null;
  if (!body || typeof body.requestId !== 'string' || typeof body.optionId !== 'string')
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: 'requestId and optionId are required' },
      400
    );
  const sent = getCodingAgentService().respondToAcpPermission(
    c.req.param('id'),
    LOCAL_OWNER_ID,
    body.requestId,
    body.optionId
  );
  if (!sent)
    return apiError(
      c,
      { code: ERROR_CODES.NOT_FOUND, message: 'Permission request expired or option unavailable' },
      404
    );
  return apiResponse(c, { sent });
});

/**
 * POST /sessions/:id/acp/prompt - Send a follow-up prompt to an ACP session
 */
codingAgentsRoutes.post('/sessions/:id/acp/prompt', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const sessionId = c.req.param('id');

  const body = await parseJsonBody(c);
  if (!body || typeof (body as Record<string, unknown>).prompt !== 'string') {
    return apiError(
      c,
      { code: ERROR_CODES.VALIDATION_ERROR, message: '"prompt" string is required' },
      400
    );
  }

  try {
    const service = getCodingAgentService();
    const result = await service.promptAcpSession(
      sessionId,
      userId,
      (body as Record<string, unknown>).prompt as string
    );
    return apiResponse(c, result);
  } catch (err) {
    const message = getErrorMessage(err);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message }, 500);
  }
});

/**
 * POST /sessions/:id/acp/cancel - Cancel an ongoing ACP prompt turn
 */
codingAgentsRoutes.post('/sessions/:id/acp/cancel', async (c) => {
  const userId = LOCAL_OWNER_ID;
  const sessionId = c.req.param('id');

  try {
    const service = getCodingAgentService();
    const success = await service.cancelAcpSession(sessionId, userId);
    if (!success) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'ACP session not found' }, 404);
    }
    return apiResponse(c, { cancelled: true });
  } catch (err) {
    const message = getErrorMessage(err);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message }, 500);
  }
});
