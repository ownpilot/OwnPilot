import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  getProviderConfig,
  type ModelJsonConfig,
  type ModelCapability,
} from '@ownpilot/core/agent';
import { chatGptHome, object, openCodex } from '../auth/chatgpt-rpc.js';

type Client = ReturnType<typeof openCodex>;
type Data = Record<string, unknown>;
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
const positive = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined;

// Only model/list determines visibility. The same Codex installation's cache
// supplies limits missing from the RPC. Never copy instructions or hidden models.
export function accountModels(rows: Data[], limits: unknown, fallback: ModelJsonConfig) {
  const bySlug = new Map(
    (Array.isArray(limits) ? limits : []).map((value) => {
      const row = object(value);
      return [row.slug, row] as const;
    })
  );
  const models = new Map<string, ModelJsonConfig>();
  for (const row of rows) {
    const id = typeof row.model === 'string' && row.model ? row.model : row.id;
    if (row.hidden || typeof id !== 'string' || !id || models.has(id)) continue;
    const info = bySlug.get(id);
    const contextWindow = positive(row.contextWindow) ?? positive(info?.context_window);
    const percent = positive(info?.effective_context_window_percent);
    const maxOutput = positive(row.maxOutputTokens) ?? positive(info?.max_output_tokens);
    const inputModalities = strings(row.inputModalities);
    const reasoningEfforts = strings(
      Array.isArray(row.supportedReasoningEfforts)
        ? row.supportedReasoningEfforts.map((v) => object(v).reasoningEffort)
        : []
    );
    const capabilities: ModelCapability[] = ['chat', 'streaming', 'function_calling'];
    if (inputModalities.includes('image')) capabilities.push('vision');
    if (reasoningEfforts.length) capabilities.push('reasoning');
    models.set(id, {
      ...fallback,
      id,
      name: typeof row.displayName === 'string' ? row.displayName : id,
      default: row.isDefault === true,
      capabilities,
      aliases: row.isDefault ? ['chatgpt-default'] : [],
      ...(contextWindow && { contextWindow }),
      ...(maxOutput && { maxOutput }),
      chatGpt: {
        description: typeof row.description === 'string' ? row.description : undefined,
        maxContextWindow: positive(row.maxContextWindow) ?? positive(info?.max_context_window),
        effectiveContextWindow:
          contextWindow && percent && percent <= 100
            ? Math.floor((contextWindow * percent) / 100)
            : undefined,
        reasoningEfforts,
        defaultReasoningEffort:
          typeof row.defaultReasoningEffort === 'string' ? row.defaultReasoningEffort : undefined,
        inputModalities,
        speedTiers: strings(row.additionalSpeedTiers),
      },
    });
  }
  return [...models.values()];
}

async function discover(client: Client, fallback: ModelJsonConfig) {
  const rows: Data[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const result = await client.request('model/list', { includeHidden: false, cursor, limit: 100 });
    if (!Array.isArray(result.data)) throw new Error('Invalid Codex model list');
    rows.push(...result.data.map(object));
    cursor = typeof result.nextCursor === 'string' ? result.nextCursor : undefined;
    if (cursor && seen.has(cursor)) throw new Error('Repeated Codex model cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  let limits: unknown;
  try {
    limits = object(
      JSON.parse(await readFile(join(chatGptHome(), 'models_cache.json'), 'utf8'))
    ).models;
  } catch {
    /* Older Codex versions may have no local limits. */
  }
  return accountModels(rows, limits, fallback);
}

// OwnPilot has one owner. Publish in the in-memory provider config so model
// selectors, token accounting and compaction all read the same snapshot.
let original: ModelJsonConfig[] | undefined;
let expires = 0;
let pending: Promise<ModelJsonConfig[]> | undefined;
let generation = 0;
export function resetChatGptModels() {
  generation++;
  const config = getProviderConfig('chatgpt');
  if (config && original) config.models = original;
  original = undefined;
  pending = undefined;
  expires = 0;
}

export async function chatGptModels(force = false): Promise<ModelJsonConfig[]> {
  const config = getProviderConfig('chatgpt');
  if (!config) return [];
  if (pending) return pending;
  if (!force && Date.now() < expires && (config.models === original || config.models[0]?.chatGpt))
    return config.models;
  original ??= config.models;
  const fallback = original[0];
  if (!fallback) return [];
  const version = generation;
  pending = (async () => {
    const client = openCodex(
      () => {},
      () => {}
    );
    const timer = setTimeout(client.close, 10000);
    try {
      await client.initialize();
      if (
        object((await client.request('account/read', { refreshToken: false })).account).type !==
        'chatgpt'
      ) {
        if (version === generation) resetChatGptModels();
        return [];
      }
      const models = await discover(client, fallback);
      if (version !== generation) return [];
      if (models.length) {
        config.models = models;
        expires = Date.now() + 300000;
      }
      if (!models.length && force) return [];
      return config.models;
    } finally {
      clearTimeout(timer);
      client.close();
    }
  })()
    .catch(() => {
      if (version !== generation) return [];
      expires = Date.now() + 30000;
      return force ? [] : config.models;
    })
    .finally(() => {
      if (version === generation) pending = undefined;
    });
  return pending;
}
