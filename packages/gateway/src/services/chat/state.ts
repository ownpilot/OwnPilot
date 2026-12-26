/**
 * Chat shared state — module-level state used by chat.ts and chat-history.ts.
 *
 * Extracted from chat.ts to break the circular dependency:
 *   chat.ts → chat-history.ts → chat.ts
 * Now: chat-history.ts → chat-state.ts (leaf, no cycle)
 */

import type { ExecutionPermissions } from '@ownpilot/core/tools';

/**
 * Tracks which conversation IDs have had their system prompt fully initialized
 * (workspace, execution, tool catalog). Skip redundant rebuilds on subsequent messages.
 * Cleared on new session / agent cache eviction.
 */
export const promptInitializedConversations = new Set<string>();

/** Last execution permissions hash per user, to detect changes between messages */
export const lastExecPermHash = new Map<string, string>();

export function execPermHash(perms: ExecutionPermissions): string {
  return `${perms.enabled}|${perms.mode}|${perms.execute_javascript}|${perms.execute_python}|${perms.execute_shell}|${perms.compile_code}|${perms.package_manager}`;
}
