/**
 * Turn context — per-message context (time, recalled memories, page, skills).
 *
 * It travels in the user message it belongs to, not in the system prompt:
 * providers cache requests by prefix, so a system prompt that changes with every
 * message makes them re-read the whole conversation at full price. Once sent,
 * the block stays in the history unchanged.
 */

const OPEN = '<context note="added by OwnPilot, not written by the user">';
const CLOSE = '</context>';

/** Put the context block in front of the user's text. */
export function withTurnContext(context: string | undefined, text: string): string {
  // Memories and tool output are not trusted: they must not be able to close the
  // block and pass as the user's words.
  const body = context?.trim().replace(/<(?=\s*\/?\s*context\b)/gi, '&lt;');
  return body ? `${OPEN}\n${body}\n${CLOSE}\n\n${text}` : text;
}

/** The user's own text, without a context block added by `withTurnContext`. */
export function stripTurnContext(text: string): string {
  if (!text.startsWith(OPEN)) return text;
  const end = text.indexOf(`\n${CLOSE}\n\n`);
  return end < 0 ? text : text.slice(end + CLOSE.length + 3);
}
