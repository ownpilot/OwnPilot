/**
 * Tool Name Aliases
 *
 * LLMs reliably hallucinate a few "obvious" tool names that don't exist
 * (e.g. `get_current_time` instead of `get_current_datetime`). Rather
 * than failing the tool call and forcing the model to recover via
 * `search_tools`, we transparently rewrite the call. The map is
 * deliberately conservative — only well-trodden hallucinations land here,
 * because every alias is a permanent contract.
 */

/**
 * Wrong name → correct name. Keys are bare (un-namespaced); both bare and
 * namespaced ("core.get_current_time") forms are resolved by
 * `resolveToolAlias`.
 */
const TOOL_ALIASES: Record<string, string> = {
  // Time/Date
  get_current_time: 'get_current_datetime',
  get_time: 'get_current_datetime',
  current_time: 'get_current_datetime',
  get_date: 'get_current_datetime',
  get_datetime: 'get_current_datetime',

  // Tasks
  get_tasks: 'list_tasks',
  create_task: 'add_task',
  new_task: 'add_task',
  remove_task: 'delete_task',

  // Notes
  get_notes: 'list_notes',
  create_note: 'add_note',
  search_notes: 'list_notes',
  new_note: 'add_note',
  remove_note: 'delete_note',

  // Memory
  get_memories: 'list_memories',
  add_memory: 'create_memory',
  save_memory: 'create_memory',
  remember: 'create_memory',
  recall: 'search_memories',

  // Calendar
  list_events: 'list_calendar_events',
  get_events: 'list_calendar_events',
  add_event: 'add_calendar_event',
  create_event: 'add_calendar_event',
  new_event: 'add_calendar_event',

  // Contacts
  get_contacts: 'list_contacts',
  create_contact: 'add_contact',
  new_contact: 'add_contact',

  // Bookmarks
  get_bookmarks: 'list_bookmarks',
  create_bookmark: 'add_bookmark',
  new_bookmark: 'add_bookmark',

  // Files
  file_read: 'read_file',
  file_write: 'write_file',
  list_files: 'list_directory',
  file_list: 'list_directory',

  // Web
  fetch_url: 'fetch_web_page',
  web_fetch: 'fetch_web_page',
  web_search: 'search_web',
  google: 'search_web',
  search: 'search_web',

  // Email
  send_mail: 'send_email',
  compose_email: 'send_email',

  // Goals
  get_goals: 'list_goals',
  add_goal: 'create_goal',
  new_goal: 'create_goal',

  // Code
  run_code: 'execute_javascript',
  exec_code: 'execute_javascript',
  execute_code: 'execute_javascript',
};

/**
 * Resolve a tool name through the alias map.
 * Returns the canonical name (preserving the caller's namespace prefix), or
 * null if no alias applies.
 */
export function resolveToolAlias(toolName: string): string | null {
  const alias = TOOL_ALIASES[toolName];
  if (alias) return alias;

  // Strip namespace prefix (e.g., "core.get_current_time" → "get_current_time"),
  // resolve, then re-prefix.
  const dotIdx = toolName.indexOf('.');
  if (dotIdx > 0) {
    const prefix = toolName.slice(0, dotIdx + 1);
    const baseName = toolName.slice(dotIdx + 1);
    const baseAlias = TOOL_ALIASES[baseName];
    if (baseAlias) return prefix + baseAlias;
  }

  return null;
}

/** Pairs of a wrong and a right name; a test compares them with the tools that exist. */
export const toolAliases = (): [string, string][] => Object.entries(TOOL_ALIASES);
