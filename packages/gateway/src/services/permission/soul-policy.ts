/**
 * What the owner has forbidden an identity (soul) to do. It holds for a run without anybody
 * there to ask, whatever runtime it is: a heartbeat or a claw.
 */

import type { SoulAutonomy } from '@ownpilot/core/agent';
import { AI_META_TOOL_NAMES } from '../../config/defaults.js';
import { spellingsToAllow } from './gate.js';
import { governedCalls, toolBaseName, toolSpellings } from './tool-calls.js';

/** They only pass a call on, and that call is judged. */
const META_TOOLS = new Set<string>(AI_META_TOOL_NAMES);

/** Tools that send or destroy mail. */
const MAIL_TOOLS = new Set(['send_email', 'reply_email', 'delete_email']);

const RUNS_CODE = new Set([
  'compile_code',
  'package_manager',
  'claw_execute',
  'claw_run_script',
  'claw_create_tool',
  'claw_install_package',
]);
const CHANGES_FILES = new Set([
  'write_file',
  'edit_file',
  'delete_file',
  'move_file',
  'copy_file',
  'create_directory',
]);

const runsCode = (tool: string) => tool.startsWith('execute_') || RUNS_CODE.has(tool);

/** An action is the name of a tool, or one of these for a group of tools. */
const GROUPS: Record<string, (tool: string) => boolean> = {
  execute_code: runsCode,
  code_execution: runsCode,
  delete_data: (tool) => tool.startsWith('delete_'),
  modify_files: (tool) => CHANGES_FILES.has(tool),
  send_email: (tool) => tool === 'send_email' || tool === 'reply_email',
  send_message: (tool) => tool.startsWith('send_') || tool.startsWith('broadcast_'),
};

function matches(toolName: string, actions: string[]): boolean {
  const tool = toolBaseName(toolName);
  return actions.some((action) => toolBaseName(action) === tool || GROUPS[action]?.(tool));
}

/**
 * Why the identity may not make this call, or undefined.
 * `always` are tools that a list of allowed actions does not have to name, such as those a claw
 * needs to keep its own plan.
 */
export async function soulForbids(
  autonomy: Partial<SoulAutonomy> | undefined,
  toolName: string,
  args: Record<string, unknown> | undefined,
  always: ReadonlySet<string> = new Set()
): Promise<string | undefined> {
  const { allowedActions = [], blockedActions = [], requiresApproval = [] } = autonomy ?? {};
  const calls = await governedCalls(toolName, args);
  if (!calls) return `Tool '${toolName}' call has no verifiable target tool`;
  const tools = calls
    .map((call) => toolSpellings(call.name))
    .filter((names) => !names.some((name) => META_TOOLS.has(toolBaseName(name))));

  // What forbids matches any spelling of the name.
  const names = tools.flat();
  const blocked = names.find((name) => matches(name, blockedActions));
  if (blocked) {
    return `Tool '${blocked}' is blocked by this soul's autonomy policy (blockedActions)`;
  }
  const asks = names.find((name) => matches(name, requiresApproval));
  if (asks) {
    return `Tool '${asks}' requires approval and cannot be auto-approved in an unattended run`;
  }
  // Mail cannot be taken back and leaves the machine.
  const mail = names.find(
    (name) => MAIL_TOOLS.has(toolBaseName(name)) && !matches(name, allowedActions)
  );
  if (mail) {
    return `Tool '${mail}' must be listed in this soul's allowedActions to run unattended`;
  }
  if (allowedActions.length === 0) return undefined;
  // What allows has to match the spelling that will run.
  const unlisted = tools
    .flatMap(([name, alias]) => spellingsToAllow(name!, alias ?? null))
    .find((name) => !matches(name, allowedActions) && !always.has(toolBaseName(name)));
  return unlisted && `Tool '${unlisted}' is not in this soul's allowedActions`;
}
