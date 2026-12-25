/**
 * AI Helper for Wizards
 *
 * Uses isolated text generation for wizard suggestions. Provider/model resolution
 * stays in the gateway; availability hints use a short-lived settings snapshot.
 */

import { chatApi } from '../../api/endpoints/chat';
import { settingsApi } from '../../api/endpoints/settings';
import { apiClient } from '../../api/client';

let cachedDefaults: {
  provider: string;
  model: string;
  available: boolean;
  fetchedAt: number;
} | null = null;

/** Cache TTL — refetch after 5 minutes. */
const DEFAULTS_TTL_MS = 5 * 60 * 1000;

/** Fetch and cache default provider/model + availability from settings. */
async function getDefaults(): Promise<{
  provider: string;
  model: string;
  available: boolean;
}> {
  if (cachedDefaults && Date.now() - cachedDefaults.fetchedAt < DEFAULTS_TTL_MS) {
    return cachedDefaults;
  }
  try {
    const settings = await settingsApi.get();
    const provider = settings.defaultProvider || '';
    const model = settings.defaultModel || '';
    cachedDefaults = {
      provider,
      model,
      available: Boolean(provider && model),
      fetchedAt: Date.now(),
    };
    return cachedDefaults;
  } catch {
    // Don't cache failure — retry on next call
    return { provider: '', model: '', available: false };
  }
}

/**
 * Synchronous availability hint based on the last cache snapshot.
 * Falls back to `undefined` (= unknown) if not yet fetched — callers can
 * await `isAiAvailable()` for a definitive answer.
 */
export function isAiAvailableSync(): boolean | undefined {
  if (!cachedDefaults) return undefined;
  if (Date.now() - cachedDefaults.fetchedAt > DEFAULTS_TTL_MS) return undefined;
  return cachedDefaults.available;
}

/** True when a default provider + model are configured. */
export async function isAiAvailable(): Promise<boolean> {
  const d = await getDefaults();
  return d.available;
}

/**
 * Send a prompt to the AI and get a text response.
 * Uses the default provider/model configured in settings.
 */
export async function aiGenerate(prompt: string, signal?: AbortSignal): Promise<string> {
  const defaults = await getDefaults();
  // CLI subscriptions use the existing CLI chat runtime, which also owns their
  // native tool and login behavior. Do not send them to the API agent factory.
  if (['cli-claude', 'cli-codex', 'cli-gemini'].includes(defaults.provider)) {
    const res = await apiClient.post<{ message?: string; response?: string }>(
      '/chat',
      {
        message: prompt,
        provider: defaults.provider,
        model: defaults.model,
        stream: false,
        historyLength: 0,
      },
      { signal }
    );
    return (res.message || res.response || '').trim();
  }
  const res = await chatApi.generate({ message: prompt }, { signal });
  return res.message.trim();
}

/**
 * Extract a JSON array from an AI response that might contain markdown fences.
 */
export function extractJsonArray<T>(text: string): T[] {
  // Strip markdown code fences
  let cleaned = text
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .trim();

  // Find the first [ ... ] block
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start !== -1 && end > start) {
    cleaned = cleaned.slice(start, end + 1);
  }

  try {
    const parsed = JSON.parse(cleaned);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
