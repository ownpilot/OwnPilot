import { canonicalWidgetName, chatWidgetKind } from './names.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The names models use for the item list of a widget; `items` is the canonical one. */
const ITEM_KEYS = {
  metric_grid: ['items', 'metrics', 'stats', 'values'],
  list: ['items', 'entries', 'list', 'tasks', 'todos', 'recommendations', 'suggestions'],
  key_value: ['items', 'entries', 'facts', 'properties', 'details'],
  cards: ['items', 'cards', 'entries'],
  steps: ['items', 'steps', 'plan', 'tasks'],
  bar_chart: ['items', 'bars', 'series', 'values'],
  timeline: ['items', 'events', 'entries'],
};

const CARD_KEYS = ['title', 'label', 'name', 'detail', 'description', 'body', 'text'];
const NOT_A_ROW = new Set(['title', 'tone', 'status', 'type', ...ITEM_KEYS.key_value]);

function firstArray(data: Record<string, unknown>, keys: string[]): unknown[] | undefined {
  for (const key of keys) {
    const value = data[key];
    if (Array.isArray(value)) return value;
  }
  return undefined;
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** `{ key, value }` is one row; otherwise every scalar field is a row. */
function normalizeKeyValue(data: Record<string, unknown>): Record<string, unknown> {
  const key = data.key ?? data.label ?? data.name;
  const value = data.value ?? data.text ?? data.detail ?? data.description;
  if ((typeof key === 'string' || typeof key === 'number') && isScalar(value)) {
    return { title: data.title, items: [{ key, value }] };
  }

  const items = Object.entries(data)
    .filter(([name, entry]) => !NOT_A_ROW.has(name) && isScalar(entry))
    .map(([name, entry]) => ({ key: name, value: entry }));
  return items.length > 0 ? { title: data.title, items } : data;
}

/**
 * Bring the data of a widget into its canonical shape (`items`, or `headers` and
 * `rows` for a table). Data that has that shape already comes back unchanged.
 */
export function normalizeWidgetData(name: string, data: unknown): unknown {
  if (!isRecord(data)) return data;
  const kind = chatWidgetKind(canonicalWidgetName(name));

  if (kind === undefined || kind === 'progress') return data;
  if (kind === 'callout') return data.type && !data.tone ? { ...data, tone: data.type } : data;
  if (kind === 'table') {
    const rows = firstArray(data, ['rows', 'items', 'entries', 'data']);
    const headers = firstArray(data, ['headers', 'columns', 'fields']);
    return { ...data, ...(rows && { rows }), ...(headers && { headers }) };
  }

  const items = firstArray(data, ITEM_KEYS[kind]);
  if (items) return { ...data, items };
  if (kind === 'key_value') return normalizeKeyValue(data);
  if (kind === 'cards' && CARD_KEYS.some((key) => data[key] !== undefined))
    return { items: [data] };
  return data;
}
