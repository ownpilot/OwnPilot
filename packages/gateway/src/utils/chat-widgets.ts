import {
  chatWidgetKind,
  isRecord,
  splitChatWidgets,
  type ChatWidget,
} from '@ownpilot/core/chat-widgets';

const INVALID_WIDGET = {
  title: 'Widget could not be rendered',
  body: 'The data for this widget was incomplete or malformed, so it was hidden from the chat.',
  tone: 'warning',
};

/** Rewrite a message outside its fenced code blocks (including unclosed ones), which stay as they are. */
function mapOutsideCode(content: string, rewrite: (text: string) => string): string {
  return content
    .split(/(```[\s\S]*?(?:```|$))/)
    .map((part, index) => (index % 2 === 1 ? part : rewrite(part)))
    .join('');
}

/** Replace every widget tag; a tag that names no widget is left out of `render`. */
function replaceWidgets(
  content: string,
  render: (widget: ChatWidget | null, tag: string) => string
): string {
  return splitChatWidgets(content)
    .map((part) => (part.type === 'text' ? part.text : render(part.widget, part.text)))
    .join('');
}

function encodeAttributeValue(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderWidgetTag(widget: ChatWidget): string {
  const { name, data } =
    widget.invalidSource === undefined ? widget : { name: 'callout', data: INVALID_WIDGET };
  return `<widget name="${encodeAttributeValue(name)}" data="${encodeAttributeValue(JSON.stringify(data))}" />`;
}

/** Bring every widget of an answer into the one form `<widget name="..." data="..." />`. */
export function normalizeChatWidgets(content: string): string {
  return mapOutsideCode(content, (text) =>
    replaceWidgets(text, (widget, tag) => (widget ? renderWidgetTag(widget) : tag))
  );
}

// ============================================================================
// Plain-text flattening for non-web channels (Telegram, WhatsApp, Discord, ...)
// ============================================================================

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function pickString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value) return value;
  }
  return undefined;
}

function pickNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const raw = record[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string') {
      const parsed = Number(raw.replace(/%$/, '').trim());
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function renderMetricGrid(data: Record<string, unknown>): string {
  const lines: string[] = [];
  const title = pickString(data, ['title', 'heading']);
  if (title) lines.push(`**${title}**`);
  for (const raw of asArray(data.items)) {
    if (!isRecord(raw)) continue;
    const label = pickString(raw, ['label', 'name', 'title', 'key']) ?? '';
    const value = pickString(raw, ['value', 'count', 'total', 'amount']) ?? '';
    const detail = pickString(raw, ['detail', 'description', 'change', 'status']);
    if (!label && !value) continue;
    const headline = label && value ? `${label}: **${value}**` : label || value;
    lines.push(detail ? `• ${headline} — ${detail}` : `• ${headline}`);
  }
  return lines.join('\n');
}

function renderTable(data: Record<string, unknown>): string {
  // A pipe or a line break inside a cell would add a column / split the row in a markdown table.
  const cell = (value: unknown): string =>
    (asString(value) ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
  const headers = asArray(data.headers).map(cell);
  const rawRows = asArray(data.rows);
  const rows: string[][] = rawRows
    .map((row) => {
      if (Array.isArray(row)) return row.map(cell);
      if (isRecord(row)) return asArray(data.headers).map((h) => cell(row[asString(h) ?? '']));
      return [];
    })
    .filter((row) => row.length > 0);

  if (headers.length === 0 && rows.length === 0) return '';

  const lines: string[] = [];
  const title = pickString(data, ['title', 'heading']);
  if (title) lines.push(`**${title}**`);
  if (headers.length > 0) {
    lines.push(`| ${headers.join(' | ')} |`);
    lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
  }
  for (const row of rows) lines.push(`| ${row.join(' | ')} |`);
  return lines.join('\n');
}

function renderList(data: Record<string, unknown>): string {
  const lines: string[] = [];
  const title = pickString(data, ['title', 'heading']);
  if (title) lines.push(`**${title}**`);
  for (const raw of asArray(data.items)) {
    let text: string | undefined;
    let done: boolean | undefined;
    if (isRecord(raw)) {
      text =
        pickString(raw, ['text', 'title', 'label', 'name']) ??
        pickString(raw, ['detail', 'description', 'body']);
      done = typeof raw.done === 'boolean' ? raw.done : raw.status === 'done' || undefined;
    } else {
      text = asString(raw);
    }
    if (!text) continue;
    const check = done === true ? '[x] ' : done === false ? '[ ] ' : '';
    lines.push(`• ${check}${text}`);
  }
  return lines.join('\n');
}

function renderKeyValue(data: Record<string, unknown>): string {
  const lines: string[] = [];
  const title = pickString(data, ['title', 'heading']);
  if (title) lines.push(`**${title}**`);
  for (const raw of asArray(data.items)) {
    if (!isRecord(raw)) continue;
    const key = pickString(raw, ['key', 'label', 'name', 'title']);
    const value = pickString(raw, ['value', 'text', 'detail', 'description']);
    if (key && value) lines.push(`• **${key}:** ${value}`);
    else if (key) lines.push(`• ${key}`);
    else if (value) lines.push(`• ${value}`);
  }
  return lines.join('\n');
}

function renderCards(data: Record<string, unknown>): string {
  const lines: string[] = [];
  const title = pickString(data, ['title', 'heading']);
  if (title) lines.push(`**${title}**`);
  for (const raw of asArray(data.items)) {
    if (!isRecord(raw)) continue;
    const cardTitle = pickString(raw, ['title', 'label', 'name']);
    const body = pickString(raw, ['description', 'detail', 'body', 'text']);
    if (cardTitle && body) lines.push(`**${cardTitle}** — ${body}`);
    else if (cardTitle) lines.push(`**${cardTitle}**`);
    else if (body) lines.push(body);
  }
  return lines.join('\n\n');
}

function renderSteps(data: Record<string, unknown>): string {
  const lines: string[] = [];
  const title = pickString(data, ['title', 'heading']);
  if (title) lines.push(`**${title}**`);
  let index = 1;
  for (const raw of asArray(data.items)) {
    if (!isRecord(raw)) continue;
    const stepTitle = pickString(raw, ['title', 'label', 'name']);
    const detail = pickString(raw, ['detail', 'description', 'body', 'text']);
    if (!stepTitle && !detail) continue;
    if (stepTitle && detail) lines.push(`${index}. **${stepTitle}** — ${detail}`);
    else lines.push(`${index}. ${stepTitle ?? detail!}`);
    index += 1;
  }
  return lines.join('\n');
}

function renderCallout(data: Record<string, unknown>): string {
  const title = pickString(data, ['title', 'heading']);
  const body = pickString(data, ['body', 'detail', 'description', 'text', 'message', 'summary']);
  if (title && body) return `**${title}**\n${body}`;
  return title ?? body ?? '';
}

function renderProgress(data: Record<string, unknown>): string {
  const label = pickString(data, ['label', 'title', 'heading', 'name']) ?? 'Progress';
  const value = pickNumber(data, ['value', 'percent', 'progress', 'current']) ?? 0;
  const max = pickNumber(data, ['max', 'total', 'target']) ?? 100;
  return `${label}: ${value}/${max}`;
}

function renderBarChart(data: Record<string, unknown>): string {
  const lines: string[] = [];
  const title = pickString(data, ['title', 'heading']);
  if (title) lines.push(`**${title}**`);
  for (const raw of asArray(data.items)) {
    if (!isRecord(raw)) continue;
    const label = pickString(raw, ['label', 'name', 'title']) ?? '';
    const value =
      pickString(raw, ['displayValue', 'display']) ??
      pickNumber(raw, ['value', 'count', 'total', 'amount'])?.toString() ??
      '';
    if (!label && !value) continue;
    lines.push(label && value ? `• ${label}: ${value}` : `• ${label || value}`);
  }
  return lines.join('\n');
}

function renderTimeline(data: Record<string, unknown>): string {
  const lines: string[] = [];
  const title = pickString(data, ['title', 'heading']);
  if (title) lines.push(`**${title}**`);
  for (const raw of asArray(data.items)) {
    if (!isRecord(raw)) continue;
    const time = pickString(raw, ['time', 'date', 'when']);
    const label = pickString(raw, ['label', 'title', 'name']);
    const detail = pickString(raw, ['detail', 'description', 'body', 'text']);
    const head = [time, label].filter(Boolean).join(' — ');
    if (!head && !detail) continue;
    lines.push(head && detail ? `• ${head}: ${detail}` : `• ${head || detail!}`);
  }
  return lines.join('\n');
}

function renderWidgetAsText(widget: ChatWidget): string {
  if (widget.invalidSource !== undefined) return renderCallout(INVALID_WIDGET);
  const { data } = widget;
  if (!isRecord(data)) return asString(data) ?? '';
  switch (chatWidgetKind(widget.name)) {
    case 'metric_grid':
      return renderMetricGrid(data);
    case 'table':
      return renderTable(data);
    case 'list':
      return renderList(data);
    case 'key_value':
      return renderKeyValue(data);
    case 'cards':
      return renderCards(data);
    case 'steps':
      return renderSteps(data);
    case 'progress':
      return renderProgress(data);
    case 'bar_chart':
      return renderBarChart(data);
    case 'timeline':
      return renderTimeline(data);
    default:
      return renderCallout(data);
  }
}

/**
 * Flatten `<widget>` tags to plain-text markdown for non-web channels
 * (Telegram, WhatsApp, Discord, Slack). Web channels keep the canonical
 * `<widget>` tags and render them visually in MarkdownContent; this
 * function exists so chat apps don't get raw XML.
 */
export function flattenChatWidgetsToText(content: string): string {
  return mapOutsideCode(content, (text) =>
    replaceWidgets(text, (widget) => (widget ? renderWidgetAsText(widget).trim() : ''))
      // A removed widget leaves its surrounding blank lines behind.
      .replace(/\n{3,}/g, '\n\n')
  );
}
