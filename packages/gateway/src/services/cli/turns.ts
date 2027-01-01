/**
 * The chat turns that a command-line program answers right now.
 *
 * The program calls tools over MCP and names its turn in a header. So a call is checked and
 * reported like one that the gateway makes itself, and the owner is asked where that is needed.
 */

import { randomUUID } from 'node:crypto';
import type { CompletionRequest } from '@ownpilot/core/agent';

export const CLI_TURN_HEADER = 'X-OwnPilot-Turn';

type ToolHooks = NonNullable<CompletionRequest['toolHooks']>;

const turns = new Map<string, ToolHooks>();

/** Call `end` when the program has ended: after that it may not run anything. */
export function startCliTurn(hooks: ToolHooks = {}): { id: string; end: () => void } {
  const id = randomUUID();
  turns.set(id, hooks);
  return { id, end: () => void turns.delete(id) };
}

export function getCliTurn(id: string): ToolHooks | undefined {
  return turns.get(id);
}
