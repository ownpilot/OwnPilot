import { createNormalizer } from './base.js';

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39|apos);/g, (entity) => HTML_ENTITIES[entity]!);
}

/** `/ask what time is it` is a question for the model; a command alone stays as it is. */
function stripCommand(text: string): string {
  return text.startsWith('/connect') ? text : text.replace(/^\/[^ ]+ /, '');
}

/** The sender of the plugin turns the Markdown into HTML. */
export const telegramNormalizer = createNormalizer('telegram', {
  read: (text) => stripCommand(decodeHtmlEntities(text)),
  write: decodeHtmlEntities,
});
