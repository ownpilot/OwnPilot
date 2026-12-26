/**
 * Shared message utilities for channel plugins.
 */

/**
 * The id that the platform gave a message. Ours has the plugin in front, as in
 * `channel.discord:123`, and an id of a platform may have a colon itself (Matrix).
 */
export function toPlatformMessageId(id: string): string {
  return id.replace(/^channel\.[\w-]+:/, '');
}

// ============================================================================
// Platform message length limits
// ============================================================================

export const PLATFORM_MESSAGE_LIMITS: Record<string, number> = {
  telegram: 4096,
  discord: 2000,
  whatsapp: 4096,
  slack: 4000,
  // SMS: Twilio accepts up to 1600 chars per message (auto-segmented).
  sms: 1600,
  // Matrix: events cap at ~64KB total; keep a generous body limit as a safety
  // net so a runaway response still gets chunked rather than rejected.
  matrix: 32768,
  // email is intentionally absent — bodies are effectively unbounded, and
  // splitting one reply into several emails is worse than a long single one.
};

// ============================================================================
// Message splitting
// ============================================================================

/**
 * Split a long message into parts that fit within `maxLength`.
 *
 * Splitting preference: newline → space → hard cut.
 * Hard cuts only happen when no suitable break point is found
 * in the last 50 % of the chunk.
 */
export function splitMessage(text: string, maxLength: number): string[] {
  if (text.length <= maxLength) {
    return [text];
  }

  const parts: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= maxLength) {
      parts.push(remaining);
      break;
    }

    // Try to split at newline or space
    let splitIndex = remaining.lastIndexOf('\n', maxLength);
    if (splitIndex === -1 || splitIndex < maxLength * 0.5) {
      splitIndex = remaining.lastIndexOf(' ', maxLength);
    }
    if (splitIndex === -1 || splitIndex < maxLength * 0.5) {
      splitIndex = maxLength;
      // Never hard-cut between a UTF-16 surrogate pair (emoji, rare CJK) —
      // that would send a lone surrogate at the end of one part and the start
      // of the next.
      const before = remaining.charCodeAt(splitIndex - 1);
      if (before >= 0xd800 && before <= 0xdbff && splitIndex > 1) {
        splitIndex -= 1;
      }
    }

    parts.push(remaining.slice(0, splitIndex));
    remaining = remaining.slice(splitIndex).trimStart();
  }

  return parts;
}
