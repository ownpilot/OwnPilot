/**
 * Which tools the code of an extension may call through `utils.callTool()`.
 *
 * A tool that is in none of the lists here is refused, so a new tool is out of reach until
 * somebody puts it into one. permissions.test.ts compares the lists with the tools that exist.
 */

import { isCallToolHardBlocked, readsFromWeb } from '@ownpilot/core/tools';
import type { SkillPermission } from './types.js';
import { toolArgs } from '../permission/tool-calls.js';
import { getLog } from '../log.js';

const log = getLog('ExtPerms');

export const PERMISSION_TOOLS: Record<SkillPermission, readonly string[]> = {
  memories: [
    'create_memory',
    'batch_create_memories',
    'search_memories',
    'recall_memory',
    'list_memories',
    'delete_memory',
    'update_memory_importance',
    'get_memory_stats',
  ],
  goals: [
    'create_goal',
    'list_goals',
    'update_goal',
    'decompose_goal',
    'get_next_actions',
    'complete_step',
    'get_goal_details',
    'get_goal_stats',
  ],
  tasks: [
    'add_task',
    'batch_add_tasks',
    'list_tasks',
    'complete_task',
    'update_task',
    'delete_task',
  ],
  contacts: [
    'add_contact',
    'batch_add_contacts',
    'list_contacts',
    'update_contact',
    'delete_contact',
  ],
  calendar: [
    'add_calendar_event',
    'batch_add_calendar_events',
    'list_calendar_events',
    'update_calendar_event',
    'delete_calendar_event',
  ],
  notes: ['add_note', 'batch_add_notes', 'list_notes', 'update_note', 'delete_note'],
  'custom-data': [
    'list_custom_tables',
    'describe_custom_table',
    'create_custom_table',
    'delete_custom_table',
    'add_custom_record',
    'batch_add_custom_records',
    'list_custom_records',
    'search_custom_records',
    'get_custom_record',
    'update_custom_record',
    'delete_custom_record',
  ],
  // Not fire_trigger and enable_trigger: what a stored trigger does is not known here.
  triggers: [
    'create_trigger',
    'cron_from_natural_language',
    'list_triggers',
    'delete_trigger',
    'trigger_stats',
  ],
  network: [
    'http_request',
    'fetch_web_page',
    'search_web',
    'call_json_api',
    'get_weather',
    'get_weather_forecast',
  ],
  browser: [
    'browse_web',
    'browser_click',
    'browser_type',
    'browser_fill_form',
    'browser_screenshot',
    'browser_extract',
    'browser_wait_for',
    'browser_scroll',
    'browser_select',
    'browser_press_key',
    'browser_navigate_back',
    'browser_hover',
    'browser_get_state',
    'browser_accessibility_tree',
  ],
  // Not config_set_entry: it could send the keys of the user to another address.
  config: ['config_list_services', 'config_get_service'],
  expenses: [
    'add_expense',
    'batch_add_expenses',
    'update_expense',
    'delete_expense',
    'query_expenses',
    'expense_summary',
  ],
  bookmarks: [
    'add_bookmark',
    'batch_add_bookmarks',
    'update_bookmark',
    'delete_bookmark',
    'list_bookmarks',
  ],
  habits: [
    'create_habit',
    'list_habits',
    'update_habit',
    'delete_habit',
    'log_habit',
    'get_today_habits',
    'get_habit_stats',
    'archive_habit',
  ],
};

/** Tools that only work with what they are given. */
export const FREE_TOOLS: ReadonlySet<string> = new Set([
  'get_current_datetime',
  'date_diff',
  'date_add',
  'calculate_statistics',
  'convert_units',
  'generate_uuid',
  'generate_password',
  'random_number',
  'hash_text',
  'encode_decode',
  'count_text',
  'extract_from_text',
  'transform_text',
  'compare_text',
  'format_json',
  'parse_csv',
  'generate_csv',
  'array_operations',
  'validate_data',
]);

const permissionOf = new Map(
  Object.entries(PERMISSION_TOOLS).flatMap(([permission, tools]) =>
    tools.map((tool) => [tool, permission as SkillPermission] as const)
  )
);

/** The name of a tool of OwnPilot itself. Those of plugins, MCP and others have a namespace. */
const coreName = (toolName: string) => toolName.replace(/^core\./, '');

// =============================================================================
// Public API
// =============================================================================

/** The permission a tool needs. Null when it needs none, or when no permission opens it. */
export function getRequiredPermission(
  toolName: string,
  args?: Record<string, unknown>
): SkillPermission | null {
  const name = coreName(toolName);
  if (!name.includes('.') && readsFromWeb(name, args)) return 'network';
  return permissionOf.get(name) ?? null;
}

/** Not `chat`: that is a message to the assistant, which may use all of its tools. */
const HARMLESS_ACTIONS = new Set<unknown>([
  'notification',
  'goal_check',
  'memory_summary',
  undefined, // a notification
]);

/** What a trigger runs later, without this check. */
export function isActionAllowed(
  type: unknown,
  payload: unknown,
  granted: SkillPermission[] | undefined
): boolean {
  if (HARMLESS_ACTIONS.has(type)) return true;
  if (type !== 'tool') return false;
  const { tool, ...rest } = toolArgs(payload) ?? {};
  return typeof tool === 'string' && checkPermission(tool, granted, rest);
}

export function checkPermission(
  toolName: string,
  grantedPermissions: SkillPermission[] | undefined,
  args?: Record<string, unknown>
): boolean {
  if (isCallToolHardBlocked(toolName)) return false;
  const required = getRequiredPermission(toolName, args);
  if (!required) return FREE_TOOLS.has(coreName(toolName));
  if (!grantedPermissions?.includes(required)) return false;
  const creates = ['create_trigger', 'cron_from_natural_language'].includes(coreName(toolName));
  return !creates || isActionAllowed(args?.action_type, args?.action_payload, grantedPermissions);
}

/**
 * Get human-readable description for a permission.
 */
export function getPermissionDescription(permission: SkillPermission): string {
  const descriptions: Record<SkillPermission, string> = {
    memories: 'Access and modify AI memories',
    goals: 'Create and manage goals',
    tasks: 'Create and manage tasks',
    contacts: 'Access and modify contacts',
    calendar: 'Access and modify calendar events',
    notes: 'Create and manage notes',
    'custom-data': 'Create and manage custom data tables',
    triggers: 'Create and manage automation triggers',
    network: 'Make HTTP requests to external services',
    browser: 'Control headless browser for web automation',
    config: 'Access configuration settings',
    expenses: 'Create and manage expense records',
    bookmarks: 'Create and manage bookmarks',
    habits: 'Create and manage habits with streak tracking',
  };
  return descriptions[permission] ?? permission;
}

/**
 * Categorize permissions by sensitivity level.
 */
export function getPermissionSensitivity(permission: SkillPermission): 'low' | 'medium' | 'high' {
  const high: SkillPermission[] = ['network', 'browser', 'config'];
  const medium: SkillPermission[] = ['contacts', 'calendar', 'expenses', 'custom-data', 'triggers'];
  if (high.includes(permission)) return 'high';
  if (medium.includes(permission)) return 'medium';
  return 'low';
}

/**
 * Get all available permission categories.
 */
export function getAllPermissions(): SkillPermission[] {
  return Object.keys(PERMISSION_TOOLS) as SkillPermission[];
}

/**
 * Log a permission denial for debugging.
 */
export function logPermissionDenied(
  extensionId: string,
  toolName: string,
  requiredPermission: SkillPermission
): void {
  log.warn(
    `Permission denied: extension "${extensionId}" tried to call "${toolName}" ` +
      `but lacks "${requiredPermission}" permission`
  );
}
