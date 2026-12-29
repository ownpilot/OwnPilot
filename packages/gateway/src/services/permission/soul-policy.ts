/**
 * What the owner has forbidden an identity (soul) to do. It holds for a run without anybody
 * there to ask, such as a claw.
 */

import type { SoulAutonomy } from '@ownpilot/core/agent';
import { AI_META_TOOL_NAMES } from '../../config/defaults.js';
import { resolveToolAlias } from '../../tools/registry/aliases.js';
import { spellingsToAllow } from './gate.js';
import { governedCalls, toolBaseName, toolSpellings, type DispatchedCall } from './tool-calls.js';

/** They only pass a call on, and that call is judged. */
const META_TOOLS = new Set<string>(AI_META_TOOL_NAMES);

/** Tools that send or destroy mail. */
const MAIL_TOOLS = new Set(['send_email', 'reply_email', 'delete_email']);

/**
 * They reach what does not know the limits of this identity: code that calls tools itself, or a
 * claw that may have another identity or none. (`claw_spawn_subclaw` hands it on.)
 */
const LEAVES_LIMITS = new Set([
  'claw_execute',
  'claw_create_tool',
  'create_tool',
  'update_custom_tool',
  // A coding agent gets the tools of the gateway over MCP.
  'run_coding_task',
  'create_claw',
  'update_claw',
  'apply_claw_fixes',
  'start_claw',
  'restart_claw',
  'resume_claw',
  'message_claw',
  'claw_send_agent_message',
  'skill_install',
  'skill_toggle',
  'skill_auto_create',
  'toggle_extension',
]);

/** What a trigger may do on behalf of this identity. A prompt would run as the assistant. */
const JUDGED_ACTIONS = new Set<unknown>(['tool', 'workflow', 'notification']);

const leavesLimits = ({ name, args }: DispatchedCall): boolean =>
  toolSpellings(name).some((spelling) => {
    const tool = toolBaseName(spelling);
    return (
      LEAVES_LIMITS.has(tool) ||
      ((tool === 'create_trigger' || tool === 'cron_from_natural_language') &&
        !JUDGED_ACTIONS.has(args?.action_type))
    );
  });

const RUNS_CODE = new Set([
  'compile_code',
  'package_manager',
  'npm_install',
  'run_cli_tool',
  'install_cli_tool',
  'run_coding_task',
  'create_tool',
  'update_custom_tool',
  'skill_install',
  'skill_auto_create',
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
  return actions.some(
    (action) =>
      GROUPS[action]?.(tool) ||
      toolBaseName(action) === tool ||
      // Older profiles name some tools as models do, such as `create_note` for `add_note`.
      spellingsToAllow(action, resolveToolAlias(action)).some((name) => toolBaseName(name) === tool)
  );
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
  const allowedNames = new Set(allowedActions.map(toolBaseName));
  const escape = calls.find(
    (call) =>
      leavesLimits(call) &&
      !toolSpellings(call.name).some((name) => allowedNames.has(toolBaseName(name)))
  )?.name;
  if (escape && allowedActions.length + blockedActions.length + requiresApproval.length > 0) {
    return `Tool '${escape}' could do what this soul may not; it must be listed in allowedActions`;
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
