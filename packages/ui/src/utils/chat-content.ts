import { findIncompleteWidget } from '@ownpilot/core/chat-widgets';

/** Cut the message at a widget that is still being written, so that no half tag shows. */
export function hideIncompleteStreamingWidgets(content: string): string {
  const start = findIncompleteWidget(content);
  return start === -1 ? content : content.slice(0, start).trimEnd();
}

// Marker patterns (streaming-friendly, unambiguous)
const MARKER_WIDGET_REGEX = /<!--WIDGET#(\d+)#([\s\S]*?)<!--WIDGET#\1#END-->/g;
const MARKER_SUGGESTIONS_REGEX = /<!--SUGGESTIONS#START-->([\s\S]*?)<!--SUGGESTIONS#END-->/g;

export interface ParsedMarkerWidget {
  type: 'widget';
  id: number;
  name: string;
  data: unknown;
  markerText: string;
}

interface ParsedMarkerSuggestion {
  type: 'suggestion';
  items: Array<{ title: string; detail: string }>;
  markerText: string;
}

const parseMarkerData = (inner: string): Array<{ title: string; detail: string }> => {
  try {
    const parsed = JSON.parse(inner);
    if (Array.isArray(parsed)) {
      // A `null` item makes the map below throw inside the try above, so the
      // WHOLE array falls back to line-parsing: one garbage suggestion whose
      // title is the raw JSON text replaces every real suggestion. Drop
      // nulls instead — they carry no content. (round 64)
      return parsed
        .filter((item) => item != null)
        .map((item) => ({
          title: typeof item === 'string' ? item : (item.title ?? String(item)),
          detail: typeof item === 'object' ? (item.detail ?? item.description ?? '') : '',
        }));
    }
  } catch {
    /* fall through to line parsing */
  }
  return inner
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        const obj = JSON.parse(line);
        return { title: obj.title ?? line, detail: obj.detail ?? obj.description ?? '' };
      } catch {
        return { title: line, detail: '' };
      }
    });
};

const parseMarkerWidgetData = (dataStr: string): unknown => {
  try {
    return JSON.parse(dataStr);
  } catch {
    return dataStr;
  }
};

/** Parse widget and suggestion markers — returns clean text and interactive elements */
export function parseMarkers(content: string): {
  widgets: ParsedMarkerWidget[];
  suggestions: ParsedMarkerSuggestion[];
} {
  const widgets: ParsedMarkerWidget[] = [];
  const suggestions: ParsedMarkerSuggestion[] = [];

  let match: RegExpExecArray | null;

  MARKER_WIDGET_REGEX.lastIndex = 0;
  while ((match = MARKER_WIDGET_REGEX.exec(content)) !== null) {
    const id = parseInt(match[1]!, 10);
    const inner = match[2]!;
    const sep = inner.indexOf('#');
    if (sep === -1) continue;
    const name = inner.slice(0, sep).trim();
    const dataStr = inner.slice(sep + 1);
    widgets.push({
      type: 'widget',
      id,
      name,
      data: parseMarkerWidgetData(dataStr),
      markerText: match[0],
    });
  }

  MARKER_SUGGESTIONS_REGEX.lastIndex = 0;
  while ((match = MARKER_SUGGESTIONS_REGEX.exec(content)) !== null) {
    suggestions.push({
      type: 'suggestion',
      items: parseMarkerData(match[1]!),
      markerText: match[0],
    });
  }

  return { widgets, suggestions };
}

/** Remove all marker tags — returns pure text */
export function stripMarkerTags(content: string): string {
  return content.replace(MARKER_WIDGET_REGEX, '').replace(MARKER_SUGGESTIONS_REGEX, '').trim();
}

/**
 * What the user wrote, without what the app added for the model: the context of
 * the picked tools, and the text of files (see `services/documents.ts` of the gateway).
 */
export function stripHiddenBlocks(content: string): string {
  const own = content
    .replace(/\n---\n\[ATTACHED CONTEXT[\s\S]*$/, '')
    .replace(/\n---\n\[TOOL CATALOG[\s\S]*$/, '')
    .replace(/^\[File "[^\n]*\]\n[\s\S]*?\n\[End of file\]\n*/gm, '')
    .trim();
  return own || (content.split('\n', 1)[0] ?? '');
}

export function stripChatInternalTags(content: string): string {
  return content
    .replace(/<(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>\s*/gi, '')
    .replace(/<(?:think|thinking)>[\s\S]*$/gi, '')
    .replace(/<memories>[\s\S]*?<\/memories>\s*/gi, '')
    .replace(/<memories>[\s\S]*$/gi, '')
    .replace(/<suggestions>[\s\S]*(?:<\/suggestions>)?\s*$/gi, '')
    .trimEnd();
}

export function cleanStreamingChatContent(content: string): string {
  return hideIncompleteStreamingWidgets(stripChatInternalTags(content));
}
