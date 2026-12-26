/**
 * Finds the widget tags in a chat message and reads them.
 *
 * The gateway uses this to clean up finished messages and to turn widgets into
 * text for channels, the web UI to draw them, also while a message is streaming.
 * One parser, so that both see the same widgets.
 */

import { CHAT_WIDGET_TAG_NAMES, canonicalWidgetName } from './names.js';
import { normalizeWidgetData } from './normalize.js';
import { parseWidgetData, recoverWidgetData } from './recover.js';

const TAG_START = new RegExp(`<(${CHAT_WIDGET_TAG_NAMES.join('|')})\\b`, 'gi');

export interface ChatWidget {
  name: string;
  data: unknown;
  /** Set when nothing could be read: what the model wrote as data. `data` is null then. */
  invalidSource?: string;
}

function decodeAttributeValue(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function readBalancedAttributeValue(
  source: string,
  startIndex: number
): { value: string; nextIndex: number } | null {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let index = startIndex;

  while (index < source.length) {
    const char = source[index]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      index += 1;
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
      if (stack.length === 0) {
        index += 1;
        return { value: source.slice(startIndex, index), nextIndex: index };
      }
    }

    index += 1;
  }

  return stack.length > 0 ? { value: source.slice(startIndex), nextIndex: index } : null;
}

/**
 * Skip past a single-quoted balanced-JSON attribute value (`='{"…"}'`,
 * `='[…]'`). A same-quote toggle cannot delimit such a value: an apostrophe
 * INSIDE a JSON string ("Don't") would close it early, the JSON's own double
 * quotes would re-open quote mode, and the tag's `/>` / `>` terminator would
 * be swallowed — the widget then fails to parse and its raw markup leaks
 * into chat. Brace-balance the JSON body instead (the same knowledge
 * parseTagAttributes applies to the data attribute) and expect the closing
 * quote right after it. Returns the index just past the closing quote, or
 * null when the value is not this shape, or cut off.
 */
function skipQuotedBalancedValue(source: string, eqIndex: number): number | null {
  let index = eqIndex + 1;
  while (/\s/.test(source[index] ?? '')) index += 1;
  if (source[index] !== "'") return null;
  index += 1;
  while (/\s/.test(source[index] ?? '')) index += 1;
  const open = source[index];
  if (open !== '{' && open !== '[') return null;
  const balanced = readBalancedAttributeValue(source, index);
  if (!balanced) return null;
  let after = balanced.nextIndex;
  while (/\s/.test(source[after] ?? '')) after += 1;
  if (source[after] !== "'") return null;
  return after + 1;
}

function parseTagAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let index = 0;

  while (index < source.length) {
    while (/\s/.test(source[index] ?? '')) index += 1;

    const nameStart = index;
    while (/[a-zA-Z0-9_:.-]/.test(source[index] ?? '')) index += 1;
    const attrName = source.slice(nameStart, index).toLowerCase();
    if (!attrName) break;

    while (/\s/.test(source[index] ?? '')) index += 1;
    if (source[index] !== '=') continue;
    index += 1;
    while (/\s/.test(source[index] ?? '')) index += 1;

    const quote = source[index];
    if (quote !== '"' && quote !== "'") {
      const balanced =
        attrName === 'data' && (quote === '{' || quote === '[')
          ? readBalancedAttributeValue(source, index)
          : null;
      if (balanced) {
        attrs[attrName] = decodeAttributeValue(balanced.value);
        index = balanced.nextIndex;
        continue;
      }

      const valueStart = index;
      while (index < source.length && !/\s/.test(source[index] ?? '')) index += 1;
      attrs[attrName] = decodeAttributeValue(source.slice(valueStart, index));
      continue;
    }
    index += 1;

    let value = '';
    if (attrName === 'data' && quote === "'" && /^[\s]*[\[{]/.test(source.slice(index))) {
      const jsonStart = index + (source.slice(index).match(/^\s*/)?.[0].length ?? 0);
      const balanced = readBalancedAttributeValue(source, jsonStart);
      let closingQuote = -1;
      if (balanced) {
        let after = balanced.nextIndex;
        while (/\s/.test(source[after] ?? '')) after += 1;
        if (source[after] === quote) closingQuote = after;
      }
      if (closingQuote < 0) closingQuote = source.lastIndexOf(quote);
      if (closingQuote >= index) {
        value = source.slice(index, closingQuote);
        index = closingQuote;
      }
    }

    while (index < source.length) {
      const char = source[index]!;
      const next = source[index + 1];
      if (char === '\\' && next === quote) {
        value += char + next;
        index += 2;
        continue;
      }
      if (char === quote) break;
      value += char;
      index += 1;
    }

    attrs[attrName] = decodeAttributeValue(value);
    if (source[index] === quote) index += 1;
  }

  return attrs;
}

/** Whether the text after a quote can only follow the end of an attribute value. */
function endsAttribute(source: string, index: number): boolean {
  return /^(?:\s*(?:\/?>|$)|\s+[\w:.-]+\s*=)/.test(source.slice(index, index + 100));
}

interface OpeningTag {
  /** Index after the attributes. */
  attrsEnd: number;
  /** Index after `>` or `/>`. */
  end: number;
  selfClosing: boolean;
}

/** Find the end of an opening tag; `index` is after the tag name. */
function readOpeningTag(source: string, index: number): OpeningTag | null {
  let quote: string | null = null;
  let quotedJson = false;

  for (; index < source.length; index += 1) {
    const char = source[index]!;
    if (quote) {
      // JSON cut off by the model can hold quotes of its own, or end in a backslash.
      if (char === quote && (!quotedJson || endsAttribute(source, index + 1))) quote = null;
      else if (char === '\\' && !quotedJson) index += 1;
      continue;
    }

    if (char === '=') {
      const skipped = skipQuotedBalancedValue(source, index);
      if (skipped !== null) {
        // Models sometimes close the value twice: data='{...}'' />
        const stray = /^\s*['"](?=\s*\/?>)/.exec(source.slice(skipped, skipped + 100));
        index = skipped + (stray?.[0].length ?? 0) - 1;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      quotedJson = /^\s*[[{]/.test(source.slice(index + 1, index + 100));
    } else if (char === '/' && source[index + 1] === '>') {
      return { attrsEnd: index, end: index + 2, selfClosing: true };
    } else if (char === '>') {
      return { attrsEnd: index, end: index + 1, selfClosing: false };
    }
  }

  return null;
}

function readTag(
  source: string,
  start: number,
  tagName: string
): { end: number; attrs: string; body?: string } | null {
  const attrsStart = start + 1 + tagName.length;
  const opening = readOpeningTag(source, attrsStart);
  if (!opening) return null;
  const attrs = source.slice(attrsStart, opening.attrsEnd).trim();
  if (opening.selfClosing) return { end: opening.end, attrs };

  // Searching a lowercased copy would shift the indices: 'İ' becomes two characters.
  const closing = new RegExp(`</${tagName}>`, 'gi');
  closing.lastIndex = opening.end;
  const match = closing.exec(source);
  if (!match) return null;
  return { end: closing.lastIndex, attrs, body: source.slice(opening.end, match.index) };
}

function readWidget(tagName: string, attrsSource: string, body?: string): ChatWidget | null {
  const attrs = parseTagAttributes(attrsSource);
  const name = canonicalWidgetName(
    tagName.toLowerCase() === 'widget'
      ? (attrs.name ?? attrs.type ?? attrs.widget ?? attrs.kind ?? '')
      : tagName
  );
  if (!name) return null;

  const source = attrs.data ?? body?.trim();
  if (!source) return { name, data: {} };

  const parsed = parseWidgetData(source);
  if (parsed !== undefined) return { name, data: normalizeWidgetData(name, parsed) };

  const recovered = recoverWidgetData(name, source);
  if (!recovered) return { name, data: null, invalidSource: source };
  return { name: recovered.name, data: normalizeWidgetData(recovered.name, recovered.data) };
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  /** `widget` is null for a tag that names no widget. */
  | { type: 'widget'; text: string; widget: ChatWidget | null };

/** Split text into widgets and the text between them. A tag without an end stays text. */
export function splitChatWidgets(content: string): ChatContentPart[] {
  const parts: ChatContentPart[] = [];
  let textStart = 0;
  TAG_START.lastIndex = 0;

  for (let match = TAG_START.exec(content); match; match = TAG_START.exec(content)) {
    const start = match.index;
    const tag = readTag(content, start, match[1]!);
    if (!tag) continue;
    if (start > textStart) parts.push({ type: 'text', text: content.slice(textStart, start) });
    parts.push({
      type: 'widget',
      text: content.slice(start, tag.end),
      widget: readWidget(match[1]!, tag.attrs, tag.body),
    });
    textStart = tag.end;
    TAG_START.lastIndex = tag.end;
  }

  if (textStart < content.length) parts.push({ type: 'text', text: content.slice(textStart) });
  return parts;
}

/** Where the first widget tag without an end starts, or -1. Tags in code fences do not count. */
export function findIncompleteWidget(content: string): number {
  const scanner = new RegExp(`\`\`\`|${TAG_START.source}`, 'gi');
  let inCodeFence = false;

  for (let match = scanner.exec(content); match; match = scanner.exec(content)) {
    if (!match[1]) {
      inCodeFence = !inCodeFence;
    } else if (!inCodeFence) {
      const tag = readTag(content, match.index, match[1]);
      if (!tag) return match.index;
      scanner.lastIndex = tag.end;
    }
  }

  return -1;
}
