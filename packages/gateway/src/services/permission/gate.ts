/**
 * DefaultPermissionGate — initial gateway implementation of IPermissionGate.
 *
 * Phase A scope: this gate encapsulates the per-call tool authorization logic
 * that previously lived inline in soul-heartbeat's onBeforeToolCall callback:
 *
 *   1. skillAccessBlocked — hard-deny any tool from a blocked extension/skill
 *   2. skillAccessAllowed — if set, ext./skill. tools must come from an
 *      allowed extension ID
 *   3. allowedTools — task-level / claw-level explicit allowlist
 *
 * Phase B will absorb approval-middleware (action categories +
 * human-in-the-loop) and claw autonomyPolicy (destructive-action defaults
 * per sandbox tier).  For now those continue to live in their existing
 * call sites; this gate is the canonical replacement for *fine-grained
 * per-call filters* across runtimes.
 */

import { getLog } from '@ownpilot/core/services';
import { GIT_TOOL_NAMES } from '@ownpilot/core/tools';
import type {
  IPermissionGate,
  PermissionRequest,
  PermissionDecision,
  ClawAutonomyPolicy,
  ActionCategory,
  AutonomyDisposition,
} from '@ownpilot/core/services';
import {
  setPermissionGate,
  getExtensionService,
  hasExtensionService,
  getToolService,
  hasToolService,
} from '@ownpilot/core/services';
import { AI_META_TOOL_NAMES } from '../../config/defaults.js';
import { resolveToolAlias } from '../../tools/registry/aliases.js';

const log = getLog('PermissionGate');

/**
 * Meta-tools that run another tool by name (tools/registry/meta-executors.ts).
 * The inner dispatch goes straight to the registry and never comes back
 * through this gate, so the gate must authorize the dispatched tools itself.
 */
const META_DISPATCH_TOOLS = new Set<string>(['use_tool', 'batch_use_tool']);

const META_TOOL_NAMES = new Set<string>(AI_META_TOOL_NAMES);

/**
 * Extension ids that own `tool`. A qualified `ext.<id>.x` / `skill.<id>.x`
 * name carries its owner in the prefix. An un-namespaced name is resolved by
 * the ToolRegistry to its single qualified tool via the base-name index, so it
 * is attributed to every installed extension exposing a tool of that name.
 * Returns null when the owners cannot be determined (fail closed).
 */
function extensionOwners(tool: string): string[] | null {
  const prefixed = /^(?:ext|skill)\.([^.]+)\./.exec(tool);
  if (prefixed) return [prefixed[1]!];
  if (tool.includes('.') || META_TOOL_NAMES.has(tool) || !hasExtensionService()) return [];
  try {
    const defs = getExtensionService().getToolDefinitions() as Array<{
      name?: unknown;
      extensionId?: unknown;
    }>;
    return defs
      .filter((d) => d.name === tool && typeof d.extensionId === 'string')
      .map((d) => d.extensionId as string);
  } catch (err) {
    log.warn(`Could not resolve extension owner of "${tool}": ${String(err)}`);
    return null;
  }
}

/**
 * Whether `name` is a tool the registry resolves: true when the ToolService
 * (shared registry) has it or an extension exposes it, false when both lookups
 * positively say no, null when that cannot be determined.
 */
function isRegisteredTool(name: string): boolean | null {
  if (!hasToolService()) return null;
  try {
    if (getToolService().has(name)) return true;
  } catch {
    return null;
  }
  const owners = extensionOwners(name);
  return owners === null ? null : owners.length > 0;
}

/**
 * The spellings of a meta-dispatched tool an allowlist must admit. The
 * dispatcher (tools/registry/meta-executors.ts) runs `toolName` when it is
 * registered and only otherwise its alias — so only the spelling that will run
 * needs to be listed (`write_file` is both a real tool and an alias key for the
 * non-existent `file_write`; `send_mail` is no tool and runs `send_email`).
 * When registration cannot be determined, both spellings must be listed.
 */
export function spellingsToAllow(toolName: string, alias: string | null): string[] {
  if (!alias) return [toolName];
  const registered = isRegisteredTool(toolName);
  if (registered === true) return [toolName];
  if (registered === false) return [alias];
  return [toolName, alias];
}

// ============================================================================
// Autonomy-policy enforcement (PermissionGate "Phase B")
//
// Turns the declared `ClawAutonomyPolicy` into real per-tool-call enforcement.
// Before this, destructiveActionPolicy / filesystemScopes / allowSelfModify /
// allowSubclaws were only *described* to the model in the claw system prompt —
// nothing intercepted a tool call to enforce them. These pure helpers inspect
// the tool name + arguments and are exported for direct unit testing.
// ============================================================================

/** Base (un-namespaced) name of a tool id, e.g. `core.delete_file` -> `delete_file`. */
function toolBaseName(tool: string): string {
  const idx = tool.lastIndexOf('.');
  return idx >= 0 ? tool.slice(idx + 1) : tool;
}

/** Tools whose effect is always irreversible / outbound regardless of args. */
const ALWAYS_DESTRUCTIVE_TOOLS = new Set<string>([
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
  'send_email',
  'reply_email',
  'send_channel_message',
  'broadcast_channel_message',
  'broadcast_to_crew',
  'delete_email',
  'git_push',
  'git_reset',
  'git_clean',
  'publish_package',
  'deploy',
]);

/** Tools that execute arbitrary code — destructive only if their args match a pattern. */
const SHELL_TOOLS = new Set<string>([
  'claw_run_script',
  'run_script',
  'execute_command',
  'run_command',
  'execute_code',
  'bash',
  'shell',
]);

/** File tools whose path args are subject to `filesystemScopes` containment. */
export const FILE_TOOLS = new Set<string>([
  'read_file',
  'write_file',
  'edit_file',
  'append_file',
  'create_file',
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
  'copy_file',
  'list_directory',
  'search_files',
  'get_file_info',
  'download_file',
  'create_directory',
  'compile_code',
  'read_pdf',
  'create_pdf',
  'get_pdf_info',
  'export_expenses',
  'analyze_image',
  'resize_image',
  'get_audio_info',
  'speech_to_text',
  'translate_audio',
  'split_audio',
  'generate_image',
  'text_to_speech',
  ...GIT_TOOL_NAMES,
]);

/** These use the workspace, or a place in it that they choose, when they get no path. */
const OPTIONAL_PATH_TOOLS = new Set<string>([
  'generate_image',
  'text_to_speech',
  ...GIT_TOOL_NAMES,
]);

/** Tools gated by `allowSelfModify`. */
const SELF_MODIFY_TOOLS = new Set<string>(['claw_update_config', 'update_config']);

/** Tools gated by `allowSubclaws`. */
const SUBCLAW_TOOLS = new Set<string>(['claw_spawn_subclaw', 'spawn_subclaw', 'start_claw']);

// --- Action-category mapping (for per-category autonomy dispositions) --------
// Each destructive base name maps to an ActionCategory so a policy can treat,
// say, filesystem mutations differently from outbound communication or a deploy.

const FILESYSTEM_DESTRUCTIVE_TOOLS = new Set<string>([
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
]);

const COMMUNICATION_TOOLS = new Set<string>([
  'send_email',
  'reply_email',
  'send_channel_message',
  'broadcast_channel_message',
  'broadcast_to_crew',
  'delete_email',
]);

const VCS_TOOLS = new Set<string>(['git_push', 'git_reset', 'git_clean']);

const DEPLOY_TOOLS = new Set<string>(['publish_package', 'deploy']);

/**
 * Map a destructive tool (already determined to be destructive) to its action
 * category. Shell tools that matched a destructive arg pattern are `shell`.
 * Returns undefined when the base name has no known category (treated as the
 * generic destructive bucket governed by `destructiveActionPolicy`).
 */
function categorizeDestructiveAction(base: string): ActionCategory | undefined {
  if (FILESYSTEM_DESTRUCTIVE_TOOLS.has(base)) return 'filesystem';
  if (COMMUNICATION_TOOLS.has(base)) return 'communication';
  if (VCS_TOOLS.has(base)) return 'vcs';
  if (DEPLOY_TOOLS.has(base)) return 'deploy';
  if (SHELL_TOOLS.has(base)) return 'shell';
  return undefined;
}

/** Map an autonomy disposition + context to a permission decision. */
function dispositionToDecision(
  disposition: AutonomyDisposition,
  base: string,
  category: ActionCategory | undefined
): PermissionDecision {
  const suffix = category ? ` [${category}]` : '';
  switch (disposition) {
    case 'block':
      return {
        type: 'deny',
        reason: `Destructive action "${base}"${suffix} blocked by autonomy policy`,
      };
    case 'ask':
      return {
        type: 'require_approval',
        reason: `Destructive action "${base}"${suffix} requires approval`,
      };
    default:
      return { type: 'allow' };
  }
}

/** Irreversible / dangerous shell-command signatures. */
const DESTRUCTIVE_ARG_PATTERNS: readonly RegExp[] = [
  /\brm\s+-[a-z]*r/i, // rm -r / -rf
  /\brmdir\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{/, // fork bomb
  /\bgit\s+push\b[^\n]*(--force|\s-f\b)/i,
  /\bgit\s+reset\s+--hard/i,
  /\bdrop\s+(table|database)\b/i,
  /\btruncate\s+table\b/i,
  />\s*\/dev\/(sd|nvme|disk)/i,
  /\b(shutdown|reboot|halt|poweroff)\b/i,
  /\bcurl\b[^\n|]*\|\s*(sh|bash|zsh)\b/i,
  /\bwget\b[^\n|]*\|\s*(sh|bash|zsh)\b/i,
];

const PATH_ARG_KEYS = [
  'path',
  'file_path',
  'filepath',
  'filePath',
  'target_path',
  'target',
  'destination',
  'dest',
  'source',
  'src',
  'dir',
  'directory',
  'outputPath',
  'outputDir',
];

/** Normalize a path: forward slashes, collapse `.`/`..`, drop trailing slash. */
function normalizePath(p: string): string {
  const unified = p.replace(/\\/g, '/');
  const isAbs = unified.startsWith('/') || /^[a-zA-Z]:/.test(unified);
  const segs: string[] = [];
  for (const seg of unified.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (segs.length && segs[segs.length - 1] !== '..') segs.pop();
      else if (!isAbs) segs.push('..');
    } else {
      segs.push(seg);
    }
  }
  const joined = segs.join('/');
  return unified.startsWith('/') ? `/${joined}` : joined;
}

/** Resolve `p` against `base` when `p` is relative. */
function resolveAgainst(base: string, p: string): string {
  const unified = p.replace(/\\/g, '/');
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) return normalizePath(unified);
  return normalizePath(base ? `${base.replace(/\\/g, '/')}/${unified}` : unified);
}

/** True when `child` is `parent` or nested under it. */
function isWithin(child: string, parent: string): boolean {
  if (!parent) return false;
  const c = normalizePath(child);
  const par = normalizePath(parent);
  return c === par || c.startsWith(par.endsWith('/') ? par : `${par}/`);
}

/** Collect path-like argument values from a tool-call args object. */
function extractPaths(args: Record<string, unknown> | undefined): string[] {
  if (!args) return [];
  const out: string[] = [];
  for (const key of PATH_ARG_KEYS) {
    const v = args[key];
    if (typeof v === 'string' && v.trim()) out.push(v.trim());
  }
  return out;
}

/** Concatenated string-valued args — the surface a destructive-pattern scan runs over. */
function argText(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  const parts: string[] = [];
  for (const v of Object.values(args)) {
    if (typeof v === 'string') parts.push(v);
  }
  return parts.join('\n');
}

/**
 * Evaluate a single tool call against a claw autonomy policy. Pure — returns
 * the decision without side effects so it can be unit-tested directly.
 */
export function evaluateAutonomyPolicy(
  tool: string,
  args: Record<string, unknown> | undefined,
  policy: ClawAutonomyPolicy,
  workspaceDir?: string
): PermissionDecision {
  const base = toolBaseName(tool);

  // 1. Self-modification — hard deny when explicitly disabled.
  //
  // Plan 04 Step 6 normalization: we use a strict `=== false` check so that
  // the three possible values of `allowSelfModify` have distinct, documented
  // semantics:
  //   - `undefined` (field omitted) — default; not denied by this gate
  //   - `false`                    — operator explicitly opted out, deny
  //   - `true`                     — operator explicitly opted in, no gate deny
  // The strict check makes the default-allow behavior visible at the call
  // site and prevents an accidental `if (!policy.allowSelfModify)` from
  // silently denying self-modify when the field is unset.
  if (policy.allowSelfModify === false && SELF_MODIFY_TOOLS.has(base)) {
    return { type: 'deny', reason: 'Self-modification is disabled by autonomy policy' };
  }

  // 2. Sub-claw spawning — hard deny when explicitly disabled.
  // Same strict-false semantic as self-modify above (Plan 04 Step 6).
  // Note: the claw runner currently treats `require_approval` decisions as
  // a hard deny (silent fallback) — surfacing them as a real
  // pending_approval queue is a Plan 04 Step 6 follow-up that requires
  // runner-side changes to enqueue via execution-approval.ts and expose a
  // poll handle to the caller.
  if (policy.allowSubclaws === false && SUBCLAW_TOOLS.has(base)) {
    return { type: 'deny', reason: 'Sub-claws are disabled by autonomy policy' };
  }

  // 3. Filesystem scope containment for file tools.
  const scopes = policy.filesystemScopes ?? [];
  if (FILE_TOOLS.has(base) && (scopes.length > 0 || workspaceDir)) {
    const roots: string[] = [];
    if (workspaceDir) roots.push(resolveAgainst('', workspaceDir));
    for (const s of scopes) roots.push(resolveAgainst(workspaceDir ?? '', s));
    if (roots.length > 0) {
      const paths = extractPaths(args);
      // Fail-closed: a known file tool is operating under filesystem containment
      // but exposes no recognizable path argument (PATH_ARG_KEYS), so we cannot
      // verify it stays within scope. Require approval rather than silently allow
      // it. No built-in file tool hits this — they all use recognized path keys —
      // so this is a no-op today; it guards future/custom file tools whose path
      // argument uses an unrecognized key from becoming a silent scope bypass.
      if (paths.length === 0 && !OPTIONAL_PATH_TOOLS.has(base)) {
        return {
          type: 'require_approval',
          reason: `File tool "${base}" runs under a filesystem scope but exposes no verifiable path argument`,
        };
      }
      for (const p of paths) {
        const resolved = resolveAgainst(workspaceDir ?? '', p);
        if (!roots.some((r) => isWithin(resolved, r))) {
          return {
            type: 'deny',
            reason: `Path "${p}" is outside the allowed filesystem scope`,
          };
        }
      }
    }
  }

  // 4. Destructive-action policy, with optional per-category overrides.
  const isDestructive =
    ALWAYS_DESTRUCTIVE_TOOLS.has(base) ||
    (SHELL_TOOLS.has(base) && DESTRUCTIVE_ARG_PATTERNS.some((re) => re.test(argText(args))));

  if (isDestructive) {
    const category = categorizeDestructiveAction(base);
    // Per-category override wins when present; otherwise fall back to the
    // single destructiveActionPolicy knob (fully backward compatible).
    const disposition: AutonomyDisposition =
      (category && policy.categoryPolicies?.[category]) ?? policy.destructiveActionPolicy;
    return dispositionToDecision(disposition, base, category);
  }

  return { type: 'allow' };
}

export class DefaultPermissionGate implements IPermissionGate {
  async check(request: PermissionRequest): Promise<PermissionDecision> {
    const { tool, context } = request;

    // No context = nothing to enforce. Allow by default; sandbox/approval
    // layers (Phase B) will tighten this when they migrate.
    if (!context) {
      return { type: 'allow' };
    }

    const { skillAccessBlocked, skillAccessAllowed, allowedTools, autonomyPolicy, workspaceDir } =
      context;

    const hasBlocked = !!skillAccessBlocked && skillAccessBlocked.length > 0;
    const hasAllowed = !!skillAccessAllowed && skillAccessAllowed.length > 0;
    const owners = hasBlocked || hasAllowed ? extensionOwners(tool) : [];
    if (owners === null) {
      return {
        type: 'deny',
        reason: `Cannot verify which extension provides ${tool}; call it by its qualified name`,
      };
    }

    // 1. Blocked extension/skill — hard deny.
    if (hasBlocked && owners.some((id) => skillAccessBlocked!.includes(id))) {
      return {
        type: 'deny',
        reason: `Extension ${tool} is blocked for this actor`,
      };
    }

    // 2. Allowed extensions — if set, ext./skill. tools must match one.
    if (hasAllowed && owners.some((id) => !skillAccessAllowed!.includes(id))) {
      return {
        type: 'deny',
        reason: `Extension ${tool} not in actor's allowed skills`,
      };
    }

    // 3. Task-level allowedTools — if set, the tool must match exactly or by
    //    base name (e.g. `core.delete` / `custom.delete` / `ext.foo.delete`
    //    all match an allowed entry of `delete`). Compare base names so that
    //    an allowlist entry of `delete` does NOT silently grant `db.delete_file`
    //    via the old `endsWith('.delete')` suffix check.
    if (allowedTools && allowedTools.length > 0) {
      const toolBase = toolBaseName(tool);
      const allowed = allowedTools.some((t) => toolBaseName(t) === toolBase);
      if (!allowed) {
        return {
          type: 'deny',
          reason: `Tool ${tool} not in actor's allowed tools`,
        };
      }
    }

    // 4. Claw autonomy policy — destructive actions, filesystem scope, and
    //    self-modify / subclaw gates. Enforced for claw / soul-heartbeat actors
    //    that carry an autonomyPolicy in context.
    if (autonomyPolicy) {
      const decision = evaluateAutonomyPolicy(tool, context.args, autonomyPolicy, workspaceDir);
      if (decision.type !== 'allow') return decision;
    }

    // 5. Meta-tool dispatch — authorize every tool the meta-tool will run.
    if (META_DISPATCH_TOOLS.has(toolBaseName(tool))) {
      return this.checkDispatched(request);
    }

    return { type: 'allow' };
  }

  /**
   * Check the tools a `use_tool` / `batch_use_tool` call dispatches, under the
   * same context with the inner arguments. The executor rewrites an unknown
   * name through the alias map, so both spellings are checked. Any deny wins,
   * then any require_approval.
   */
  private async checkDispatched(request: PermissionRequest): Promise<PermissionDecision> {
    const args = request.context?.args;
    const calls: unknown[] | null =
      toolBaseName(request.tool) === 'use_tool'
        ? [args]
        : Array.isArray(args?.calls)
          ? (args.calls as unknown[])
          : null;
    if (!calls || calls.length === 0) {
      return { type: 'deny', reason: `${request.tool} call has no verifiable target tool` };
    }

    let pending: PermissionDecision | null = null;
    for (const call of calls) {
      const c = (call ?? {}) as { tool_name?: unknown; arguments?: unknown };
      if (typeof c.tool_name !== 'string' || !c.tool_name) {
        return { type: 'deny', reason: `${request.tool} call has no verifiable target tool` };
      }
      const innerArgs =
        c.arguments && typeof c.arguments === 'object' && !Array.isArray(c.arguments)
          ? (c.arguments as Record<string, unknown>)
          : undefined;
      const alias = resolveToolAlias(c.tool_name);
      const names = alias ? [c.tool_name, alias] : [c.tool_name];
      if (names.some((name) => META_DISPATCH_TOOLS.has(toolBaseName(name)))) {
        return {
          type: 'deny',
          reason: `${c.tool_name} cannot be dispatched through ${request.tool}`,
        };
      }
      // The allowlist must admit the spelling the executor will run (see
      // spellingsToAllow). Every other filter applies to both spellings; a
      // deny on either wins.
      const allowedTools = request.context?.allowedTools;
      if (allowedTools && allowedTools.length > 0) {
        const unlisted = spellingsToAllow(c.tool_name, alias).find(
          (name) => !allowedTools.some((t) => toolBaseName(t) === toolBaseName(name))
        );
        if (unlisted) {
          return { type: 'deny', reason: `Tool ${unlisted} not in actor's allowed tools` };
        }
      }
      for (const name of names) {
        const decision = await this.check({
          ...request,
          tool: name,
          context: { ...request.context, args: innerArgs, allowedTools: undefined },
        });
        if (decision.type === 'deny') return decision;
        if (decision.type === 'require_approval') pending ??= decision;
      }
    }
    return pending ?? { type: 'allow' };
  }
}

let _defaultGate: DefaultPermissionGate | null = null;

/**
 * Install the default permission gate on the core singleton.  Idempotent —
 * safe to call multiple times at startup.
 */
export function installPermissionGate(): DefaultPermissionGate {
  if (!_defaultGate) {
    _defaultGate = new DefaultPermissionGate();
    setPermissionGate(_defaultGate);
    log.info('PermissionGate installed');
  }
  return _defaultGate;
}
