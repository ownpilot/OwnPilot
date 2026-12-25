/**
 * Reads the JSON of a widget. Models often write it broken: escaped twice, cut
 * off, or with brackets missing. `parseWidgetData` repairs what still is one
 * JSON value, `recoverWidgetData` collects the readable fields of the rest.
 */

import { chatWidgetKind, type ChatWidgetKind } from './names.js';

type RecoveredData = Record<string, unknown>;

function unescapeQuotes(value: string): string {
  return value.replace(/\\"/g, '"').replace(/\\'/g, "'");
}

function expandWidgetDataCandidates(value: string): string[] {
  const normalized = unescapeQuotes(value);
  return Array.from(
    new Set([
      value,
      normalized,
      repairJsonLikeWidgetData(value),
      repairJsonLikeWidgetData(normalized),
    ])
  ).filter(Boolean);
}

function repairJsonLikeWidgetData(value: string): string {
  let repaired = value.trim();
  if (!repaired) return repaired;

  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (const char of repaired) {
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === '{') {
      stack.push('}');
    } else if (char === '[') {
      stack.push(']');
    } else if ((char === '}' || char === ']') && stack[stack.length - 1] === char) {
      stack.pop();
    }
  }

  if (escaped) repaired = repaired.slice(0, -1);
  if (inString) repaired += '"';

  while (stack.length > 0) {
    repaired = repaired.replace(/,\s*$/, '');
    repaired += stack.pop();
  }

  return repaired.replace(/,\s*([}\]])/g, '$1');
}

export function parseWidgetData(value: string): unknown {
  const candidates = expandWidgetDataCandidates(value);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (typeof parsed === 'string' && /^[\s[{]/.test(parsed)) {
        return JSON.parse(parsed);
      }
      return parsed;
    } catch {
      // Try next candidate.
    }
  }

  return undefined;
}

function decodeJsonString(value: string): string {
  try {
    return JSON.parse(`"${value.replace(/"/g, '\\"')}"`) as string;
  } catch {
    return value.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
}

/** `keys` can be the headers of a table, so they are any text the model wrote. */
function recoverStringField(source: string, keys: string[]): string | undefined {
  for (const name of keys) {
    const key = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const closed = source.match(
      new RegExp(`"${key}"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`)
    )?.[1];
    if (closed) return decodeJsonString(closed);

    const partial = source.match(new RegExp(`"${key}"\\s*:\\s*"([\\s\\S]*)$`))?.[1];
    if (partial) return decodeJsonString(partial.replace(/[,\]}]\s*$/, ''));
  }

  return undefined;
}

function recoverStringArray(source: string, key: string): string[] {
  const start = source.search(new RegExp(`"${key}"\\s*:\\s*\\[`));
  if (start === -1) return [];

  const afterKey = source.slice(start);
  const arrayStart = afterKey.indexOf('[');
  if (arrayStart === -1) return [];

  const arrayEnd = afterKey.indexOf(']', arrayStart + 1);
  const arrayBody =
    arrayEnd === -1 ? afterKey.slice(arrayStart + 1) : afterKey.slice(arrayStart + 1, arrayEnd);
  return Array.from(arrayBody.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"/g)).map((match) =>
    decodeJsonString(match[1] ?? '')
  );
}

function parseRecoveredNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return undefined;
  const parsed = Number(value.replace(/%$/, '').trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

function recoverNumberField(source: string, keys: string[]): number | undefined {
  for (const key of keys) {
    const direct = source.match(new RegExp(`"${key}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`))?.[1];
    const parsedDirect = parseRecoveredNumber(direct);
    if (parsedDirect !== undefined) return parsedDirect;

    const quoted = recoverStringField(source, [key]);
    const parsedQuoted = parseRecoveredNumber(quoted);
    if (parsedQuoted !== undefined) return parsedQuoted;
  }

  return undefined;
}

function recoverScalarPairs(
  source: string,
  ignoredKeys = new Set<string>()
): Array<{ key: string; value: string | number | boolean }> {
  const pairs = new Map<string, string | number | boolean>();

  for (const match of source.matchAll(
    /"([^"\\]*(?:\\.[^"\\]*)*)"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g
  )) {
    const key = decodeJsonString(match[1] ?? '');
    const value = decodeJsonString(match[2] ?? '');
    if (key && value && !ignoredKeys.has(key)) pairs.set(key, value);
  }

  for (const match of source.matchAll(
    /"([^"\\]*(?:\\.[^"\\]*)*)"\s*:\s*(-?\d+(?:\.\d+)?|true|false)\b/g
  )) {
    const key = decodeJsonString(match[1] ?? '');
    const rawValue = match[2] ?? '';
    if (!key || ignoredKeys.has(key) || pairs.has(key)) continue;
    pairs.set(key, rawValue === 'true' ? true : rawValue === 'false' ? false : Number(rawValue));
  }

  return Array.from(pairs, ([key, value]) => ({ key, value })).slice(0, 12);
}

function compactRecoveredRecord(
  record: Record<string, string | number | boolean | undefined>
): Record<string, string | number | boolean> {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined && value !== '')
  ) as Record<string, string | number | boolean>;
}

function recoverObjectItems(
  source: string,
  collectionKeys: string[],
  mapItem: (itemSource: string) => Record<string, string | number | boolean>
): Array<Record<string, string | number | boolean>> {
  const collectionStart = source.search(
    new RegExp(`"(?:${collectionKeys.join('|')})"\\s*:\\s*\\[`)
  );
  const collectionSource = collectionStart === -1 ? source : source.slice(collectionStart);

  return collectionSource
    .split('{')
    .slice(1)
    .map((chunk) => mapItem(`{${chunk}`))
    .filter((item) => Object.keys(item).length > 0)
    .slice(0, 12);
}

function recoverTableData(source: string): RecoveredData | null {
  const headers = recoverStringArray(source, 'headers');
  if (headers.length === 0) headers.push(...recoverStringArray(source, 'columns'));
  const rowsSourceStart = source.search(/"rows"\s*:\s*\[/);
  const rowsSource = rowsSourceStart === -1 ? source : source.slice(rowsSourceStart);

  const rows = Array.from(rowsSource.matchAll(/\[([^\[\]]*"[^\[\]]*")\s*\]/g))
    .map((match) =>
      Array.from((match[1] ?? '').matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"/g)).map((cell) =>
        decodeJsonString(cell[1] ?? '')
      )
    )
    .filter((row) => row.length >= Math.max(1, Math.min(headers.length || 1, 2)));

  if (headers.length > 0 && rows.length > 0) return { headers, rows };

  const objectRows = Array.from(rowsSource.split('{').slice(1))
    .map((chunk) => {
      const itemSource = chunk.split('}')[0] ?? chunk;
      const row: Record<string, string> = {};
      for (const pair of itemSource.matchAll(
        /"([^"\\]*(?:\\.[^"\\]*)*)"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g
      )) {
        const key = decodeJsonString(pair[1] ?? '');
        if (key === 'headers' || key === 'columns' || key === 'rows') continue;
        row[key] = decodeJsonString(pair[2] ?? '');
      }
      for (const header of headers) {
        row[header] ??= recoverStringField(itemSource, [header]) ?? '';
      }
      return row;
    })
    .filter((row) => Object.keys(row).length > 0);

  if (objectRows.length > 0) {
    const recoveredHeaders =
      headers.length > 0
        ? headers
        : Array.from(new Set(objectRows.flatMap((row) => Object.keys(row))));
    return { headers: recoveredHeaders, rows: objectRows };
  }

  return null;
}

function recoverMetricData(source: string): RecoveredData | null {
  const title = recoverStringField(source, ['title', 'heading']);
  const items = recoverObjectItems(source, ['items', 'metrics', 'stats', 'values'], (item) =>
    compactRecoveredRecord({
      label: recoverStringField(item, ['label', 'name', 'title', 'key']),
      value:
        recoverStringField(item, ['value', 'count', 'total', 'amount']) ??
        recoverNumberField(item, ['value', 'count', 'total', 'amount']),
      detail: recoverStringField(item, ['detail', 'description', 'change', 'status']),
      tone: recoverStringField(item, ['tone', 'status', 'type']),
    })
  );

  if (items.length > 0) return title ? { title, items } : { items };

  const scalarItems = recoverScalarPairs(
    source,
    new Set(['title', 'heading', 'tone', 'status', 'type', 'items', 'metrics', 'stats', 'values'])
  ).map((item) => ({ label: item.key, value: item.value }));

  if (scalarItems.length > 0) return title ? { title, items: scalarItems } : { items: scalarItems };
  return null;
}

function recoverProgressData(source: string): RecoveredData | null {
  const title = recoverStringField(source, ['title', 'heading']);
  const label = recoverStringField(source, ['label', 'name']) ?? title;
  const recoveredValue = recoverNumberField(source, ['value', 'percent', 'progress', 'current']);
  const max = recoverNumberField(source, ['max', 'total', 'target']);
  const body = recoverStringField(source, [
    'body',
    'detail',
    'description',
    'text',
    'message',
    'summary',
  ]);

  if (recoveredValue !== undefined || label || title) {
    return {
      ...(title ? { title } : {}),
      label: label ?? body ?? 'Progress',
      value: recoveredValue ?? 0,
      max: max ?? 100,
    };
  }

  return null;
}

function recoverBarChartData(source: string): RecoveredData | null {
  const title = recoverStringField(source, ['title', 'heading']);
  const items = recoverObjectItems(source, ['items', 'bars', 'series', 'values'], (item) => {
    const numericValue = recoverNumberField(item, ['value', 'count', 'total', 'amount']);
    return compactRecoveredRecord({
      label: recoverStringField(item, ['label', 'name', 'title', 'key']),
      value: numericValue ?? 0,
      displayValue: recoverStringField(item, ['displayValue', 'display', 'value']),
    });
  });

  if (items.length > 0) return title ? { title, items } : { items };
  return null;
}

function recoverTimelineData(source: string): RecoveredData | null {
  const title = recoverStringField(source, ['title', 'heading']);
  const items = recoverObjectItems(source, ['items', 'events', 'entries'], (item) =>
    compactRecoveredRecord({
      time: recoverStringField(item, ['time', 'date', 'when']),
      label: recoverStringField(item, ['label', 'title', 'name']),
      detail: recoverStringField(item, ['detail', 'description', 'body', 'text']),
      tone: recoverStringField(item, ['tone', 'status', 'type']),
    })
  );

  if (items.length > 0) return title ? { title, items } : { items };
  return null;
}

function recoverListData(source: string, isKeyValue: boolean): RecoveredData | null {
  const title = recoverStringField(source, ['title']);
  const collectionStart = source.search(/"(?:items|entries|facts|cards|steps)"\s*:\s*\[/);
  const collectionSource = collectionStart === -1 ? source : source.slice(collectionStart);
  const items: Array<Record<string, string | undefined>> = [];

  for (const chunk of collectionSource.split('{').slice(1)) {
    const itemSource = `{${chunk}`;
    if (isKeyValue) {
      const key = recoverStringField(itemSource, ['key', 'label', 'name', 'title']);
      const value = recoverStringField(itemSource, [
        'value',
        'detail',
        'description',
        'body',
        'text',
      ]);
      if (key || value) items.push({ key, value });
      continue;
    }

    const itemTitle = recoverStringField(itemSource, ['title', 'label', 'name', 'key']);
    const detail = recoverStringField(itemSource, [
      'detail',
      'description',
      'body',
      'text',
      'value',
    ]);
    if (itemTitle || detail) items.push({ title: itemTitle, detail });
  }

  if (items.length > 0) return title ? { title, items } : { items };
  return null;
}

function recoverGenericCalloutData(source: string): RecoveredData | null {
  const title = recoverStringField(source, ['title', 'heading', 'label', 'name']);
  const body = recoverStringField(source, [
    'body',
    'detail',
    'description',
    'text',
    'message',
    'summary',
    'value',
  ]);

  if (title || body) {
    return {
      title: title ?? 'Recovered widget content',
      body: body ?? title ?? '',
      tone: 'info',
    };
  }

  const ignoredKeys = new Set(['headers', 'columns', 'rows', 'items', 'entries', 'data']);
  const extracted = Array.from(
    source.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g)
  )
    .map((match) => ({
      key: decodeJsonString(match[1] ?? ''),
      value: decodeJsonString(match[2] ?? ''),
    }))
    .filter((item) => item.key && item.value && !ignoredKeys.has(item.key))
    .slice(0, 5);

  if (extracted.length === 0) return null;

  return {
    title: 'Recovered widget content',
    body: extracted.map((item) => `${item.key}: ${item.value}`).join('\n'),
    tone: 'info',
  };
}

function recoverCalloutData(source: string): RecoveredData | null {
  const title = recoverStringField(source, ['title']);
  const body = recoverStringField(source, ['body', 'detail', 'description', 'text']);
  if (!title && !body) return null;
  return {
    title,
    body,
    tone: recoverStringField(source, ['type', 'tone', 'status']) ?? 'info',
  };
}

function recoverByKind(kind: ChatWidgetKind | undefined, source: string): RecoveredData | null {
  switch (kind) {
    case 'table':
      return recoverTableData(source);
    case 'metric_grid':
      return recoverMetricData(source);
    case 'progress':
      return recoverProgressData(source);
    case 'bar_chart':
      return recoverBarChartData(source);
    case 'timeline':
      return recoverTimelineData(source);
    case 'key_value':
      return recoverListData(source, true);
    case 'list':
    case 'cards':
    case 'steps':
      return recoverListData(source, false);
    default:
      return null;
  }
}

/** Data that is mostly its rows: without a readable row, nothing useful is left. */
const ROWS_ONLY = new Set<ChatWidgetKind>(['table', 'list', 'key_value', 'cards', 'steps']);

/**
 * Collect the readable fields of data that is not JSON. What does not have the
 * shape of its widget any more becomes a callout; null when it cannot be read.
 */
export function recoverWidgetData(
  name: string,
  value: string
): { name: string; data: RecoveredData } | null {
  const source = unescapeQuotes(value);
  const kind = chatWidgetKind(name);
  const data = recoverByKind(kind, source);
  if (data) return { name, data };
  if (kind && ROWS_ONLY.has(kind)) return null;

  const callout =
    (kind === 'callout' ? recoverCalloutData(source) : null) ?? recoverGenericCalloutData(source);
  return callout && { name: 'callout', data: callout };
}
