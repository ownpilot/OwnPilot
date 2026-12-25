/**
 * Automatic conversation compaction, shared by every agent path (web chat,
 * channels, claws, heartbeats). The Agent decides when to run it; this
 * summarizes the messages about to be replaced.
 */

import type { Agent, IProvider, Message } from '@ownpilot/core/agent';
import { getErrorMessage } from '@ownpilot/core/services';
import { truncate } from '../../utils/common.js';
import { getLog } from '../log.js';

const log = getLog('Compaction');

const COMPACTION_INSTRUCTIONS = `You are compacting the earlier part of an assistant's conversation so it fits in context. The assistant continues from your summary alone. Produce a dense, factual summary under these headers:
GOAL: what is ultimately being accomplished
DONE: key results, decisions, and tool outcomes so far
ARTIFACTS: files, URLs, IDs, commands — verbatim
USER PREFERENCES: language, tone and constraints the user stated
OPEN: pending items and next steps
Omit empty sections. Keep it compact. Do not invent information. Output only the summary.`;

/**
 * Render messages for the summary model. Tool payloads are shortened: it needs
 * to see what happened, not every byte. A transcript over `maxChars` has its
 * long messages cut to an equal share, so that none is left out.
 */
export function renderTranscriptForSummary(
  messages: readonly Message[],
  maxChars = Infinity
): string {
  const lines: string[] = [];
  for (const m of messages) {
    let text =
      typeof m.content === 'string'
        ? m.content
        : m.content.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join(' ');
    for (const tc of m.toolCalls ?? []) text += ` [tool:${tc.name} ${tc.arguments.slice(0, 200)}]`;
    for (const tr of m.toolResults ?? []) text += ` [result:${tr.content.slice(0, 200)}]`;
    const trimmed = text.trim();
    if (trimmed) lines.push(`${m.role.toUpperCase()}: ${trimmed}`);
  }
  const transcript = lines.join('\n');
  if (transcript.length <= maxChars) return transcript;
  // 4 = the ellipsis and the line break
  const share = Math.max(100, Math.floor(maxChars / lines.length) - 4);
  return lines.map((line) => truncate(line, share)).join('\n');
}

/**
 * Install the summarizer on an agent. Fails open: without a summary the agent
 * keeps its history and the memory window still makes the request fit.
 */
export function installCompactor(
  agent: Agent,
  opts: { name: string; model: string; provider: Pick<IProvider, 'complete'> }
): void {
  agent.setPreflightCompactor(
    async (older) => {
      const transcript = renderTranscriptForSummary(older, agent.getMemory().getMaxTokens() * 4);
      if (!transcript.trim()) return null;
      // Spends tokens without the user asking, so make it visible in the logs.
      log.info(`[${opts.name}] Summarizing ${older.length} older messages (${opts.model})`);
      const result = await opts.provider.complete({
        messages: [
          { role: 'system', content: COMPACTION_INSTRUCTIONS },
          { role: 'user', content: transcript },
        ],
        model: { model: opts.model, maxTokens: 1500, temperature: 0.2 },
      });
      if (!result.ok) {
        log.warn(`[${opts.name}] Compaction failed: ${getErrorMessage(result.error)}`);
        return null;
      }
      if (result.value.usage) agent.addRunUsage(result.value.usage);
      const summary = result.value.content.trim();
      if (!summary) log.warn(`[${opts.name}] Compaction produced an empty summary — skipping`);
      return summary || null;
    },
    { threshold: 0.75, keepRecent: 6 }
  );
}
