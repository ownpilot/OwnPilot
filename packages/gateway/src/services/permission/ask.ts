/**
 * The decision about a tool call in a chat: allowed, refused, or up to the person who is there.
 * Where nobody can be asked (WhatsApp, a schedule), a call that needs a yes is refused.
 */

import { checkToolCallApproval } from '../../assistant/index.js';
import type { DispatchedCall } from './tool-calls.js';

export interface ApprovalQuestion {
  /** Names of the tools that need the yes. */
  tools: string;
  /** The same tools with what they are called with, secrets left out. */
  details: string;
}

export type AskPerson = (question: ApprovalQuestion) => Promise<boolean>;

const SECRET = /pass(word|phrase)?|secret|token|api_?key|credential|private_?key/i;

/** The arguments as text, in full: what is cut or hidden here would be approved unseen. */
function describe({ name, args = {} }: DispatchedCall): string {
  const text = JSON.stringify(
    args,
    (key, value: unknown) =>
      typeof value === 'string' && value && SECRET.test(key) ? '(hidden)' : value,
    2
  );
  return `${name} ${text}`;
}

export function questionFor(calls: readonly DispatchedCall[]): ApprovalQuestion {
  return {
    tools: [...new Set(calls.map((call) => call.name))].join(', '),
    details: [...new Set(calls.map(describe))].join('\n\n'),
  };
}

export async function decideToolCall(
  userId: string,
  toolCall: Parameters<typeof checkToolCallApproval>[1],
  context: Record<string, unknown>,
  ask?: AskPerson
): Promise<{ approved: boolean; reason?: string }> {
  const { approved, reason, ask: calls } = await checkToolCallApproval(userId, toolCall, context);
  if (approved || !calls) return { approved, reason };
  if (!ask) {
    return {
      approved: false,
      reason: `${reason} Nobody can be asked here: the user can do it in the web chat or on Telegram.`,
    };
  }
  if (await ask(questionFor(calls))) return { approved: true };
  return {
    approved: false,
    reason: 'The user did not approve it. Do not try it again unless they ask for it.',
  };
}
