/**
 * Dynamic Tools — Permission and URL validation
 *
 * Security checks for tool call authorization and SSRF protection.
 */

import { lookup } from 'node:dns/promises';
import type { DynamicToolPermission } from './dynamic-tool-types.js';
import { getBaseName } from '../tool-namespace.js';

// =============================================================================
// SECURITY: CALLTOOL WHITELIST
// =============================================================================

/**
 * They start or change what works alone with the rights of the user, or write to other people.
 * Neither the code of a tool nor a program that is connected over MCP gets them.
 */
const AGENT_CONTROL_TOOLS = [
  'create_claw',
  'start_claw',
  'stop_claw',
  'pause_claw',
  'resume_claw',
  'restart_claw',
  'update_claw',
  'delete_claw',
  'apply_claw_fixes',
  'message_claw',
  'run_pulse_now',
  'update_pulse_settings',
  'send_channel_message',
  'broadcast_channel_message',
  'emit_event',
];

/** Each channel has tools of its own, such as `channel_telegram_send_voice`. */
const SENDS_TO_CHANNEL = /^channel_\w+_send(_\w+)?$/;

export function isAgentControlTool(toolName: string): boolean {
  const name = getBaseName(toolName);
  return AGENT_CONTROL_TOOLS.includes(name) || SENDS_TO_CHANNEL.test(name);
}

/**
 * Tools that are ALWAYS blocked from being called by custom tools.
 * These tools can execute arbitrary code, modify files, or perform
 * dangerous operations that should never be delegated to sandbox code.
 */
const BLOCKED_CALLABLE_TOOLS = new Set([
  'execute_javascript',
  'execute_python',
  'execute_shell',
  'compile_code',
  'package_manager',
  'write_file',
  'edit_file',
  'delete_file',
  'copy_file',
  'move_file',
  'create_directory',
  // These write files as well.
  'export_expenses',
  'download_file',
  'create_pdf',
  'resize_image',
  'split_audio',
  'send_email',
  'reply_email',
  'delete_email',
  'git_commit',
  'git_checkout',
  'git_add',
  'git_push',
  'git_reset',
  // git_stash mutates working-tree state (save can lose untracked work, pop
  // can produce merge conflicts). Read-only git_show / git_blame stay
  // outside the block list — they belong with status/diff/log.
  'git_stash',
  // H-S11: git_branch supports create/delete/rename actions — it's a mutation
  // tool and was missed in the original block list. The git tools that only
  // read need the filesystem permission instead.
  'git_branch',
  'create_tool',
  'delete_custom_tool',
  'toggle_custom_tool',
  // The steps of a workflow run later, with the rights of the user.
  'create_workflow',
  'run_workflow',
  'delete_workflow',
  // Defense-in-depth: `calculate` once shipped a vm-based evaluator; keep it on
  // the hard-block list so a future regression cannot re-introduce a sandbox
  // escape via the `utils.callTool` path.
  'calculate',
]);

/**
 * Returns true if a tool is on the unconditional callTool blocklist.
 * Used by extension and custom-tool sandboxes to guarantee that shell, file
 * mutation, email, git, and code-execution tools are never reachable via
 * `utils.callTool(...)`, regardless of granted permissions.
 */
export function isCallToolHardBlocked(toolName: string): boolean {
  return BLOCKED_CALLABLE_TOOLS.has(getBaseName(toolName)) || isAgentControlTool(toolName);
}

/**
 * Tools that require specific permissions to be called.
 * If the custom tool doesn't have the required permission, the call is blocked.
 */
const PERMISSION_GATED_TOOLS: Record<string, DynamicToolPermission> = {
  http_request: 'network',
  fetch_web_page: 'network',
  call_json_api: 'network',
  search_web: 'network',
  read_file: 'filesystem',
  list_directory: 'filesystem',
  get_file_info: 'filesystem',
  search_files: 'filesystem',
  read_pdf: 'filesystem',
  get_pdf_info: 'filesystem',
  analyze_image: 'filesystem',
  speech_to_text: 'filesystem',
  get_audio_info: 'filesystem',
  // Can save attachments.
  read_email: 'filesystem',
  git_status: 'filesystem',
  git_diff: 'filesystem',
  git_log: 'filesystem',
  git_show: 'filesystem',
  git_blame: 'filesystem',
  generate_image: 'filesystem',
  text_to_speech: 'filesystem',
};

/** Arguments of tools that take a path or the web address of a file. */
const SOURCE_ARGUMENTS: Record<string, string> = {
  read_pdf: 'path',
  get_pdf_info: 'path',
  analyze_image: 'source',
  speech_to_text: 'source',
};

/** Such a call downloads a file, so it needs `network` whatever the tool needs. */
export function readsFromWeb(toolName: string, args: Record<string, unknown> | undefined): boolean {
  const source = args?.[SOURCE_ARGUMENTS[getBaseName(toolName)] ?? ''];
  return typeof source === 'string' && /^\s*https?:/i.test(source);
}

/** Tools whose trigger can run another tool. */
const TRIGGER_CREATORS = new Set(['create_trigger', 'cron_from_natural_language']);

/**
 * Verb prefixes that denote read-only / inspection tools. In strict mode these
 * remain callable without a declared permission; everything else (mutation,
 * outbound messaging, autonomy/agent control, scheduling) is denied by default.
 */
const SAFE_READONLY_PREFIXES = [
  'get_',
  'list_',
  'read_',
  'search_',
  'find_',
  'fetch_',
  'check_',
  'count_',
  'query_',
  'describe_',
  'show_',
  'lookup_',
  'inspect_',
  'preview_',
];

/**
 * Whether strict callTool gating is enabled. In the DEFAULT (non-strict) mode,
 * a custom tool may call any built-in tool that is not hard-blocked and not
 * permission-gated (allow-by-default). Strict mode flips that to default-deny:
 * only read-only-safe and explicitly-permissioned tools are reachable, which
 * closes powerful-but-unblocked tools (memory/goal/
 * trigger mutation, etc.) from being invoked by sandbox code with zero
 * permissions. Opt in with OWNPILOT_STRICT_CALLTOOL=true.
 */
function strictCallToolEnabled(): boolean {
  return process.env.OWNPILOT_STRICT_CALLTOOL === 'true';
}

/**
 * Check if a custom tool is allowed to call a given built-in tool.
 *
 * @param opts.args What the tool is called with: a file from the web needs `network` too.
 * @param opts.strict Force strict mode regardless of env (testing/explicit use).
 */
export function isToolCallAllowed(
  toolName: string,
  permissions: DynamicToolPermission[],
  opts?: { strict?: boolean; args?: Record<string, unknown> }
): { allowed: boolean; reason?: string } {
  // Use base name for security checks (lookup tables use base names)
  const baseName = getBaseName(toolName);

  // Always blocked
  if (isCallToolHardBlocked(baseName)) {
    return {
      allowed: false,
      reason: `Tool '${toolName}' is blocked for security — custom tools cannot invoke code execution, file mutation, email, or git tools`,
    };
  }

  // A trigger runs its tool later, without this check.
  if (TRIGGER_CREATORS.has(baseName)) {
    const payload = opts?.args?.action_payload as { tool?: unknown } | undefined;
    const action = opts?.args?.action_type;
    if (action === 'workflow') return isToolCallAllowed('run_workflow', permissions, opts);
    if (action === 'tool' && typeof payload?.tool === 'string') {
      const { tool, ...args } = payload;
      const inner = isToolCallAllowed(tool, permissions, { ...opts, args });
      if (!inner.allowed) return inner;
    }
  }

  // Permission-gated
  const requiredPerm = PERMISSION_GATED_TOOLS[baseName];
  if (requiredPerm && !permissions.includes(requiredPerm)) {
    return {
      allowed: false,
      reason: `Tool '${toolName}' requires '${requiredPerm}' permission which this custom tool does not have`,
    };
  }

  if (readsFromWeb(toolName, opts?.args) && !permissions.includes('network')) {
    return {
      allowed: false,
      reason: `Tool '${toolName}' requires 'network' permission to read a file from the web`,
    };
  }

  // Strict opt-in default-deny: a tool that is neither permission-gated nor a
  // read-only-safe inspection tool is blocked. Read-only tools (get_/list_/
  // read_/search_/…) and permission-gated tools that passed the check above
  // remain callable; mutating/outbound/autonomy tools do not.
  const strict = opts?.strict ?? strictCallToolEnabled();
  if (strict && !requiredPerm) {
    const isSafeReadOnly = SAFE_READONLY_PREFIXES.some((p) => baseName.startsWith(p));
    if (!isSafeReadOnly) {
      return {
        allowed: false,
        reason: `Tool '${toolName}' is blocked in strict callTool mode (OWNPILOT_STRICT_CALLTOOL): custom tools may only call read-only or explicitly-permissioned tools`,
      };
    }
  }

  return { allowed: true };
}

// =============================================================================
// SECURITY: SSRF PROTECTION
// =============================================================================

// Cache for DNS resolution to prevent rebinding attacks
const dnsCache = new Map<string, { ips: string[]; timestamp: number }>();
const DNS_CACHE_TTL_MS = 60_000; // 1 minute cache

/**
 * Check if an IP address is in a private/internal range.
 * Comprehensive check for IPv4 and IPv6 addresses.
 */
export function isPrivateIp(ip: string): boolean {
  let addr = ip.toLowerCase();

  // IPv4-mapped / IPv4-compatible IPv6 (e.g. ::ffff:169.254.169.254, ::10.0.0.1).
  // Reduce to the embedded IPv4 so the IPv4 rules below catch ANY mapped private
  // address — not just mapped loopback. A hostname can publish an AAAA record of
  // ::ffff:169.254.169.254 and the dual-stack OS will connect it to the IPv4
  // metadata endpoint, so a mapped form must not bypass the private-range check.
  // WHATWG URL serialization writes the embedded IPv4 in hex
  // (http://[::ffff:127.0.0.1]/ → hostname "[::ffff:7f00:1]"), so DNS answers
  // in that form must reduce too.
  const mappedDotted = addr.match(/^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mappedDotted) {
    addr = mappedDotted[1]!;
  } else {
    const mappedHex = addr.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1]!, 16);
      const lo = parseInt(mappedHex[2]!, 16);
      addr = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    }
  }

  // IPv6 loopback, plus the unspecified address ("::" reaches the local host
  // the same way on dual-stack systems)
  if (addr === '::1' || addr === '::') return true;

  // IPv6 unique local addresses (fc00::/7)
  if (addr.startsWith('fc') || addr.startsWith('fd')) return true;

  // IPv6 link-local (fe80::/10)
  if (addr.startsWith('fe80')) return true;

  // IPv4 checks
  const ipv4Match = addr.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!ipv4Match) {
    // Could be IPv6 public address or other format
    return false;
  }

  const a = parseInt(ipv4Match[1]!, 10);
  const b = parseInt(ipv4Match[2]!, 10);

  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;

  // 10.0.0.0/8 (private)
  if (a === 10) return true;

  // 172.16.0.0/12 (private)
  if (a === 172 && b >= 16 && b <= 31) return true;

  // 192.168.0.0/16 (private)
  if (a === 192 && b === 168) return true;

  // 169.254.0.0/16 (link-local)
  if (a === 169 && b === 254) return true;

  // 100.64.0.0/10 (carrier-grade NAT / shared space)
  if (a === 100 && b >= 64 && b <= 127) return true;

  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0) return true;

  // 198.18.0.0/15 (benchmark testing)
  if (a === 198 && b >= 18 && b <= 19) return true;

  // 240.0.0.0/4+ (reserved/multicast)
  if (a >= 240) return true;

  // 0.0.0.0/8 (current network)
  if (a === 0) return true;

  return false;
}

/**
 * Check if a URL targets a private/internal network address (SSRF protection).
 * Blocks: localhost, private IPs, link-local, cloud metadata endpoints, file://, ftp://
 *
 * This function also performs DNS resolution to prevent DNS rebinding attacks
 * where an attacker controls a domain that initially resolves to a public IP
 * but later resolves to a private IP.
 */
export function isPrivateUrl(urlString: string): boolean {
  try {
    const url = new URL(urlString);
    const hostname = url.hostname.toLowerCase();
    const protocol = url.protocol.toLowerCase();

    // Block non-HTTP(S) protocols
    if (protocol !== 'http:' && protocol !== 'https:') {
      return true; // file://, ftp://, etc.
    }

    // Block localhost variants
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]' ||
      hostname === '::1' ||
      hostname === '0.0.0.0'
    ) {
      return true;
    }

    // Block cloud metadata hostnames
    if (
      hostname === 'metadata.google.internal' ||
      hostname === 'metadata.google.internal.' ||
      hostname === '169.254.169.254' || // AWS, Azure, GCP metadata
      hostname === '100.100.100.200' || // Alibaba Cloud
      hostname === '192.0.0.192' // Oracle Cloud
    ) {
      return true;
    }

    // Check if hostname is already an IP address
    const ipv4Match = hostname.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (ipv4Match) {
      return isPrivateIp(hostname);
    }

    return false;
  } catch {
    // If URL parsing fails, block it
    return true;
  }
}

/**
 * Async version of isPrivateUrl that also performs DNS resolution
 * to prevent DNS rebinding attacks. This should be called before
 * making any outbound HTTP request.
 *
 * DNS Rebinding Attack Prevention:
 * - Resolves hostname to IP addresses
 * - Checks if any resolved IP is private
 * - Caches results to prevent TOCTOU issues
 */
export async function isPrivateUrlAsync(urlString: string): Promise<boolean> {
  // First do synchronous check
  if (isPrivateUrl(urlString)) {
    return true;
  }

  try {
    const url = new URL(urlString);
    const hostname = url.hostname.toLowerCase();

    // Skip DNS check for IP literals
    const ipv4Match = hostname.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (ipv4Match) {
      return isPrivateIp(hostname);
    }

    // Check cache first
    const cached = dnsCache.get(hostname);
    if (cached && Date.now() - cached.timestamp < DNS_CACHE_TTL_MS) {
      return cached.ips.some((ip) => isPrivateIp(ip));
    }

    // Perform DNS lookup
    try {
      const addresses = await lookup(hostname, { all: true });
      const ips = addresses.map((a) => a.address);

      // Cache the result
      dnsCache.set(hostname, { ips, timestamp: Date.now() });

      // Check if any resolved IP is private
      return ips.some((ip) => isPrivateIp(ip));
    } catch {
      // DNS lookup failed - block to be safe
      return true;
    }
  } catch {
    // URL parsing failed
    return true;
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/**
 * Resolve a URL without using the DNS cache and return only an entirely public
 * answer set. Socket callers should pin their lookup to these exact addresses.
 */
export async function resolvePublicAddressesFresh(
  urlString: string
): Promise<ResolvedAddress[] | null> {
  try {
    const url = new URL(urlString);
    if (isPrivateUrl(urlString)) return null;

    const addresses = await lookup(url.hostname, { all: true });
    if (addresses.length === 0 || addresses.some((entry) => isPrivateIp(entry.address))) {
      return null;
    }

    const publicAddresses = addresses
      .filter((entry): entry is typeof entry & { family: 4 | 6 } => [4, 6].includes(entry.family))
      .map(({ address, family }) => ({ address, family }));
    if (publicAddresses.length === 0) return null;

    dnsCache.set(url.hostname.toLowerCase(), {
      ips: publicAddresses.map((entry) => entry.address),
      timestamp: Date.now(),
    });
    return publicAddresses;
  } catch {
    return null;
  }
}
