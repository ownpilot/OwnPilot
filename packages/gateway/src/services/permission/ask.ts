/**
 * The decision about a tool call in a chat: allowed, refused, or up to the person who is there.
 * Where nobody can be asked (WhatsApp, a schedule), a call that needs a yes is refused.
 */

import { checkToolCallApproval } from '../../assistant/index.js';
import { refusedWithOutsideData } from './outside-data.js';
import { dispatchedCalls, toolArgs, type DispatchedCall } from './tool-calls.js';

export interface ApprovalQuestion {
  /** Names of the tools that need the yes. */
  tools: string;
  /** All that runs with a yes, and with which arguments. Secrets are left out. */
  details: string;
}

export type AskPerson = (question: ApprovalQuestion) => Promise<boolean>;

/** Rather one key too many than a secret in a chat. */
const SECRET =
  /pass(word|wd|phrase|code)|secret|token|(api|access|private|encryption|signing)[_-]?key|credential|authorization|cookie/i;
/** These only describe a secret: `token_url`, `max_tokens`. */
const HARMLESS = /[_-]?(url|uri|type|count|limit|expiry)$|^max[_-]?(\w+[_-])?tokens$/i;

const isSecret = (key: string) => SECRET.test(key) && !HARMLESS.test(key);

/** Tools take objects as JSON text too. */
function parsed(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function hideSecrets(given: unknown, hidden = false): unknown {
  const value = parsed(given);
  if (Array.isArray(value)) return value.map((item) => hideSecrets(item, hidden));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, hideSecrets(item, hidden || isSecret(key))])
    );
  }
  return hidden && value ? `(hidden, ${String(value).length} characters)` : value;
}

/** In full, but for secrets: what is cut here would be approved unseen. */
const describe = ({ name, args = {} }: DispatchedCall) =>
  `${name} ${JSON.stringify(hideSecrets(args), null, 2)}`;

/** @param made What the assistant calls. @param need What needs the yes, also inside of a call. */
export function questionFor(
  made: readonly DispatchedCall[],
  need: readonly DispatchedCall[]
): ApprovalQuestion {
  const shown = new Set(made.map(describe));
  const inside = [...new Set(need.map(describe))].filter((text) => !shown.has(text));
  return {
    tools: [...new Set(need.map((call) => call.name))].join(', '),
    details: [...shown, ...(inside.length > 0 ? ['This runs, now or later:', ...inside] : [])].join(
      '\n\n'
    ),
  };
}

/** @param context `outsideData`: the prompt has text of somebody else in it. */
export async function decideToolCall(
  userId: string,
  toolCall: Parameters<typeof checkToolCallApproval>[1],
  context: Record<string, unknown>,
  ask?: AskPerson
): Promise<{ approved: boolean; reason?: string }> {
  if (context.outsideData) {
    const refusal = await refusedWithOutsideData(toolCall);
    if (refusal) return { approved: false, reason: refusal };
  }
  const { approved, reason, ask: calls } = await checkToolCallApproval(userId, toolCall, context);
  if (approved || !calls) return { approved, reason };
  if (!ask) {
    return {
      approved: false,
      reason: `${reason} Nobody can be asked here: the user can do it in the web chat or on Telegram.`,
    };
  }
  // All that a yes lets run, such as the schedule of a trigger that sends an email.
  const made = dispatchedCalls(toolCall.name, toolArgs(toolCall.arguments)) ?? [];
  if (await ask(questionFor(made, calls))) return { approved: true };
  return {
    approved: false,
    reason: 'The user did not approve it. Do not try it again unless they ask for it.',
  };
}
