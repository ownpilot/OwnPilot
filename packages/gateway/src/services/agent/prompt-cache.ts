import { addCacheSample, type TokenUsage } from '@ownpilot/core/agent';
import type { SessionInfo } from '../../types/index.js';

type Stats = NonNullable<SessionInfo['promptCache']>;
// Agents switch conversations. Bound inactive counters and release all on agent eviction.
const sessions = new WeakMap<object, Map<string, Stats>>();
const MAX_SESSIONS_PER_AGENT = 100;

export function getPromptCache(agent: object, id: string): Stats | undefined {
  return sessions.get(agent)?.get(id);
}

export function recordPromptCache(agent: object, id: string, usage?: TokenUsage): void {
  const counters = sessions.get(agent) ?? new Map<string, Stats>();
  const previous = counters.get(id);
  const sample = addCacheSample(previous, usage);
  const writes = usage?.cacheWriteTokens;
  const writeTokens =
    writes != null && Number.isSafeInteger(writes) && writes >= 0
      ? (previous?.writeTokens ?? 0) + writes
      : previous?.writeTokens;
  counters.delete(id);
  counters.set(id, {
    ...sample,
    writeTokens,
    hitRatio: sample.inputTokens ? sample.readTokens / sample.inputTokens : null,
  });
  if (counters.size > MAX_SESSIONS_PER_AGENT) {
    const oldest = counters.keys().next();
    if (!oldest.done) counters.delete(oldest.value);
  }
  sessions.set(agent, counters);
}
