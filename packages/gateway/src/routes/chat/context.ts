/** What a chat agent holds in memory: show it, compact it, forget it. */

import { Hono } from 'hono';
import { z } from 'zod';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { modelConfigsRepo } from '../../db/repositories/model-configs.js';
import { readBody } from '../../middleware/validation.js';
import { MAX_KEEP_RECENT_MESSAGES } from '../../services/agent/compaction-policy.js';
import { promptInitializedConversations } from '../../services/chat/state.js';
import { fallbackModel } from '../../services/llm/fallback-model.js';
import { clearInjectionCache } from '../../services/middleware/context-injection.js';
import {
  clearAllChatAgentCaches,
  compactContext,
  getContextBreakdown,
  getDefaultModel,
  resetChatAgentContext,
} from '../agents/index.js';
import { apiError, apiResponse, ERROR_CODES, getErrorMessage } from '../helpers.js';
import { getDefaultProvider } from '../settings.js';

const DEFAULT_KEEP_RECENT = 6;

const modelSchema = z.object({ provider: z.string().optional(), model: z.string().optional() });
const resetSchema = modelSchema.extend({ clearAll: z.boolean().optional() });
const compactSchema = modelSchema.extend({
  // The agent of a web chat is cached for its conversation.
  conversationId: z.string().optional(),
  keepRecentMessages: z.number().int().min(0).max(MAX_KEEP_RECENT_MESSAGES).optional(),
});

/** What is asked for, or the default of the user. */
async function resolveModel(asked: z.infer<typeof modelSchema>) {
  const provider = asked.provider || (await getDefaultProvider()) || 'openai';
  const model = asked.model || (await getDefaultModel(provider)) || fallbackModel(provider);
  return { provider, model };
}

/** The context window that the user set for a model, if any. */
async function userContextWindow(provider: string, model: string): Promise<number | undefined> {
  const config = await modelConfigsRepo.getModel(LOCAL_OWNER_ID, provider, model).catch(() => null);
  return config?.contextWindow ?? undefined;
}

export const chatContextRoutes = new Hono();

/** For a new chat: the agent forgets the old one. */
chatContextRoutes.post('/reset-context', async (c) => {
  const body = await readBody(c, resetSchema);
  promptInitializedConversations.clear();
  clearInjectionCache();

  if (body.clearAll) {
    const cleared = clearAllChatAgentCaches();
    return apiResponse(c, { cleared, message: `Cleared ${cleared} chat agent caches` });
  }

  const { provider, model } = await resolveModel(body);
  const { reset, newSessionId } = resetChatAgentContext(provider, model);
  const message = reset
    ? `Context reset for ${provider}/${model}`
    : `No cached agent found for ${provider}/${model}`;
  return apiResponse(c, { reset, newSessionId, provider, model, message });
});

chatContextRoutes.get('/context-detail', async (c) => {
  const { provider, model } = await resolveModel(c.req.query());
  const contextWindow = await userContextWindow(provider, model);
  const conversationId = c.req.query('conversationId') || undefined;
  return apiResponse(c, {
    breakdown: getContextBreakdown(provider, model, contextWindow, conversationId),
  });
});

/** Replace the older messages with a summary. */
chatContextRoutes.post('/compact', async (c) => {
  const body = await readBody(c, compactSchema);
  const { provider, model } = await resolveModel(body);
  const contextWindow = await userContextWindow(provider, model);
  try {
    const result = await compactContext(
      provider,
      model,
      body.keepRecentMessages ?? DEFAULT_KEEP_RECENT,
      contextWindow,
      LOCAL_OWNER_ID,
      body.conversationId || undefined
    );
    return apiResponse(c, result);
  } catch (error) {
    // The chat shows it: the summary comes from a model, which can fail in many ways.
    const message = getErrorMessage(error);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message }, 500);
  }
});
