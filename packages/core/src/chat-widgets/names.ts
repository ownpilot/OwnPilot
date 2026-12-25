/** Every tag the model may write for a widget. `<widget name="...">` is the canonical form. */
export const CHAT_WIDGET_TAG_NAMES = [
  'widget',
  'metric',
  'metrics',
  'metric_grid',
  'stats',
  'table',
  'list',
  'checklist',
  'key_value',
  'key_values',
  'facts',
  'details',
  'properties',
  'card',
  'cards',
  'card_grid',
  'step',
  'steps',
  'plan',
  'callout',
  'note',
  'progress',
  'bar',
  'bar_chart',
  'timeline',
  // Code & Media
  'code',
  'code_block',
  'image',
  'images',
  'video',
  'audio',
  'file',
  'files',
  // Advanced
  'chart',
  'pie_chart',
  'line_chart',
  'map',
  'embed',
  'iframe',
  'html',
  'json',
  'raw',
] as const;

export type ChatWidgetTag = (typeof CHAT_WIDGET_TAG_NAMES)[number];
export type ChatWidgetName = Exclude<ChatWidgetTag, 'widget'>;

const WIDGET_KINDS = {
  metric: 'metric_grid',
  metrics: 'metric_grid',
  metric_grid: 'metric_grid',
  stats: 'metric_grid',
  table: 'table',
  list: 'list',
  checklist: 'list',
  key_value: 'key_value',
  key_values: 'key_value',
  facts: 'key_value',
  details: 'key_value',
  properties: 'key_value',
  card: 'cards',
  cards: 'cards',
  card_grid: 'cards',
  step: 'steps',
  steps: 'steps',
  plan: 'steps',
  callout: 'callout',
  note: 'callout',
  progress: 'progress',
  bar: 'bar_chart',
  bar_chart: 'bar_chart',
  timeline: 'timeline',
} as const satisfies Partial<Record<ChatWidgetName, string>>;

export type ChatWidgetKind = (typeof WIDGET_KINDS)[keyof typeof WIDGET_KINDS];

export function canonicalWidgetName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/** The kind of data a widget name stands for; undefined for media, charts and unknown names. */
export function chatWidgetKind(name: string): ChatWidgetKind | undefined {
  return Object.hasOwn(WIDGET_KINDS, name)
    ? WIDGET_KINDS[name as keyof typeof WIDGET_KINDS]
    : undefined;
}
