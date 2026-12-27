/**
 * Trigger action handlers — chat + the built-in gateway actions.
 *
 * Extracted from server.ts so the boot sequence only wires things up; the
 * handler logic lives with the trigger family and is testable on its own.
 * Registered once at startup via registerTriggerActionHandlers().
 *
 * All LLM resolution goes through the LLMRouter capability
 * (getLLMRouter().pick) — the per-process 'pulse' routing applies.
 */

import { fallbackModel } from '../services/llm/fallback-model.js';
import { randomUUID } from 'node:crypto';
import type { ToolCall } from '@ownpilot/core/tools';
import type { NormalizedMessage } from '@ownpilot/core/services';
import type { TriggerEngine } from './engine.js';
import { notifyOwner } from '../services/notification-router.js';
import { dispatchedCalls, toolArgs, toolBaseName } from '../services/permission/tool-calls.js';
import { getErrorMessage } from '../utils/common.js';

/**
 * One-shot, tool-less LLM completion fn for a given user (in-memory
 * conversation — not persisted). Shared by the profile/memory handlers.
 */
function makeComplete(
  userId: string,
  label: string,
  systemPrompt: string
): (prompt: string) => Promise<string> {
  return async (prompt: string) => {
    const { createConfiguredAgent } = await import('../services/agent/runner-utils.js');
    const { getLLMRouter } = await import('@ownpilot/core');
    const { provider, model } = await getLLMRouter().pick({
      process: 'pulse',
      errorContext: label,
    });
    const agent = await createConfiguredAgent({
      name: label,
      provider,
      model,
      systemPrompt,
      userId,
      conversationId: `${label}-${Date.now()}`,
      toolFilter: [],
      maxTurns: 1,
      temperature: 0,
    });
    const res = await agent.chat(prompt);
    if (!res.ok) throw new Error(getErrorMessage(res.error, `${label} completion failed`));
    return res.value.content;
  };
}

/** Clamp requested conversation count to a safe integer in [1, 20]. */
function parseConversationLimit(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.min(Math.floor(value), 20)
    : 5;
}

/** Gather recent conversation text for a user (shared by profile/memory handlers). */
async function gatherConversationText(
  userId: string,
  limit: number,
  maxChars = 12000
): Promise<string> {
  const { ChatRepository } = await import('../db/repositories/chat/index.js');
  const chatRepo = new ChatRepository(userId);
  const recent = await chatRepo.getRecentConversations(limit);
  const parts: string[] = [];
  let total = 0;
  for (const conv of recent) {
    const messages = await chatRepo.getMessages(conv.id, { limit: 50 });
    for (const m of messages) {
      if (m.role !== 'user' && m.role !== 'assistant') continue;
      const line = `${m.role}: ${m.content}`;
      if (total + line.length > maxChars) break;
      parts.push(line);
      total += line.length;
    }
    if (total >= maxChars) break;
  }
  return parts.join('\n');
}

const SILENT = '[SILENT]';
const DELIVERED = `[Nobody is in this chat. Your answer is sent to the user as a message, so write it for them, and do not notify them with a tool as well. When there is nothing that they need to know, answer only ${SILENT}.]`;

const TELLS_USER = new Set([
  'send_user_notification',
  'send_channel_message',
  'broadcast_channel_message',
]);

/** The model told the user itself, so the answer does not have to be sent, too. */
function tellsUser(call: ToolCall): boolean {
  return (dispatchedCalls(call.name, toolArgs(call.arguments)) ?? []).some(({ name }) =>
    TELLS_USER.has(toolBaseName(name))
  );
}

/**
 * Wire the chat handler + built-in action handlers (run_heartbeat,
 * profile_learn, memory_extract, memory_consolidate) onto the trigger engine.
 */
export function registerTriggerActionHandlers(triggerEngine: TriggerEngine): void {
  // Chat handler — routes through the MessageBus pipeline so trigger-initiated
  // chats get context injection, persistence, audit logging, and post-processing.
  triggerEngine.setChatHandler(async (message, payload) => {
    const outsideData = payload.__webhook !== undefined;
    const deliver = payload.deliver === true;
    const { getOrCreateChatAgent } = await import('../services/agent/service.js');
    const { getLLMRouter } = await import('@ownpilot/core');
    const resolved = await getLLMRouter().pick({ process: 'pulse' });
    const provider = resolved.provider ?? 'openai';
    const model = resolved.model ?? fallbackModel(provider);
    // A command line agent has tools of its own, which nothing here can refuse.
    if (outsideData && [provider, resolved.fallbackProvider].some((id) => id?.startsWith('cli-'))) {
      throw new Error(
        'A webhook with a prompt needs a model with an API, not a command line agent'
      );
    }
    const fallback =
      resolved.fallbackProvider && resolved.fallbackModel
        ? { provider: resolved.fallbackProvider, model: resolved.fallbackModel }
        : undefined;
    // Dedicated per-trigger agent instance. The bare (provider, model, fallback)
    // key is shared with the autonomy pulse / scheduler / soul heartbeat, and
    // reset() below swaps the conversation AND clears isProcessing — on a shared
    // agent that hijacks whatever chat another subsystem has in flight.
    const triggerId = typeof payload.triggerId === 'string' ? payload.triggerId : 'adhoc';
    const agent = await getOrCreateChatAgent(
      provider,
      model,
      fallback,
      null,
      `trigger-${triggerId}`
    );

    // Same trigger already chatting (e.g. a manual fire overlapping a scheduled
    // one): refuse instead of resetting the conversation out from under it.
    if (agent.getState().isProcessing) {
      throw new Error('A chat for this trigger is already in progress');
    }

    // Reset conversation for each trigger fire — prevents stale context from
    // previous executions causing "Empty conversation context" errors.
    agent.reset();

    const { getMessageBus } = await import('@ownpilot/core');
    const bus = getMessageBus();
    const conversationId = agent.getConversation().id;
    const normalized: NormalizedMessage = {
      id: randomUUID(),
      sessionId: conversationId,
      role: 'user',
      content: deliver ? `${message}\n\n${DELIVERED}` : message,
      metadata: { source: 'scheduler', provider, model },
      timestamp: new Date(),
    };

    const result = await bus.process(normalized, {
      context: {
        agent,
        userId: 'default',
        agentId: 'chat',
        provider,
        model,
        conversationId,
        outsideData,
      },
    });

    const content = result.response.content;
    // The response holds the calls of the last step only. The conversation was
    // empty before this turn, so it has all of them.
    const { messages } = agent.getConversation();
    const failed = new Set(
      messages.flatMap((m) => m.toolResults ?? []).flatMap((r) => (r.isError ? r.toolCallId : []))
    );
    const calls = messages.flatMap((m) => m.toolCalls ?? []);
    const told = calls.some((call) => !failed.has(call.id) && tellsUser(call));
    if (!deliver || told || !content.trim() || content.includes(SILENT)) {
      return { content, toolCalls: calls.length };
    }
    const delivered = await notifyOwner(content, { source: 'trigger' });
    return { content, toolCalls: calls.length, delivered };
  });

  // 'run_heartbeat' — Soul Heartbeat Runner
  triggerEngine.registerActionHandler('run_heartbeat', async (payload) => {
    const agentId = payload.agentId as string;
    if (!agentId) return { success: false, error: 'Missing agentId in payload' };
    const { runAgentHeartbeat } = await import('../services/heartbeat/soul-service.js');
    return await runAgentHeartbeat(agentId);
  });

  // 'profile_learn' — dialectic user-modeling loop. Reviews recent
  // conversations and writes inferred facts into the personal profile
  // (always source='ai_inferred', never overwriting user-stated data).
  triggerEngine.registerActionHandler('profile_learn', async (payload) => {
    const userId = (payload.userId as string) ?? 'default';
    const conversationLimit = parseConversationLimit(payload.conversations);
    const conversationText = await gatherConversationText(userId, conversationLimit);

    const complete = makeComplete(
      userId,
      'profile_learn',
      'You extract durable user facts as a JSON array. Output only JSON.'
    );

    const { getPersonalMemoryStore, learnProfileFromText } = await import('@ownpilot/core');
    const store = await getPersonalMemoryStore(userId);
    const result = await learnProfileFromText(store, conversationText, complete);

    return {
      success: true,
      message: `Profile learn: +${result.created} new, ${result.updated} updated, ${result.skipped} skipped${result.reason ? ` (${result.reason})` : ''}`,
      data: result,
    };
  });

  const memoryAssistantPrompt =
    'You are a precise memory assistant. Follow the instructions exactly.';

  // 'memory_extract' — distill recent conversations into long-term memories.
  triggerEngine.registerActionHandler('memory_extract', async (payload) => {
    const userId = (payload.userId as string) ?? 'default';
    const limit = parseConversationLimit(payload.conversations);
    const conversationText = await gatherConversationText(userId, limit);
    const { getMemoryEngine } = await import('../services/memory/engine.js');
    const result = await getMemoryEngine().extractFromConversations(
      userId,
      conversationText,
      makeComplete(userId, 'memory_extract', memoryAssistantPrompt)
    );
    return {
      success: true,
      message: `Memory extract: ${result.created} new, ${result.deduplicated} deduplicated (of ${result.extracted})`,
      data: result,
    };
  });

  // 'memory_consolidate' — merge near-duplicate memories + decay/cleanup.
  triggerEngine.registerActionHandler('memory_consolidate', async (payload) => {
    const userId = (payload.userId as string) ?? 'default';
    const { getMemoryEngine } = await import('../services/memory/engine.js');
    const result = await getMemoryEngine().consolidate(
      userId,
      makeComplete(userId, 'memory_consolidate', memoryAssistantPrompt),
      {
        similarityThreshold:
          typeof payload.similarityThreshold === 'number' ? payload.similarityThreshold : undefined,
      }
    );
    return {
      success: true,
      message: `Memory consolidate: merged ${result.merged} cluster(s), removed ${result.removed}, decayed ${result.decayed}, cleaned ${result.cleaned}`,
      data: result,
    };
  });
}
