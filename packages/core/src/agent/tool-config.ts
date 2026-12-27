/**
 * Tool Configuration
 *
 * Defines which tool groups are enabled and manages tool loading.
 * This allows customizing which tools are available to the AI.
 *
 * Tool names here MUST match real tool definitions in tools/*.ts files.
 * Phantom/aspirational names are not allowed.
 */

import { getBaseName } from './tool-namespace.js';

export interface ToolGroupConfig {
  /** Group identifier */
  id: string;
  /** Human-readable name */
  name: string;
  /** Description */
  description: string;
  /** Whether enabled by default */
  defaultEnabled: boolean;
  /** Tool names in this group */
  tools: readonly string[];
  /** Whether this group can be disabled by the user */
  alwaysOn?: boolean;
}

/**
 * Tool groups organized by functionality.
 * Consolidated from 27 → 14 groups. All tool names verified against real implementations.
 */
export const TOOL_GROUPS: Record<string, ToolGroupConfig> = {
  // =========================================================================
  // ALWAYS-ON GROUPS (8) — essential for a personal assistant
  // =========================================================================
  core: {
    id: 'core',
    name: 'Core',
    description: 'Time, math, UUID, system info',
    defaultEnabled: true,
    alwaysOn: true,
    tools: [
      'get_current_time',
      'get_current_datetime',
      'calculate',
      'calculate_statistics',
      'generate_uuid',
      'get_system_info',
    ],
  },

  filesystem: {
    id: 'filesystem',
    name: 'File System',
    description: 'Read, write, and manage files in workspace',
    defaultEnabled: true,
    alwaysOn: true,
    tools: [
      'read_file',
      'write_file',
      'edit_file',
      'copy_file',
      'move_file',
      'delete_file',
      'get_file_info',
      'list_directory',
      'create_directory',
      'search_files',
      'list_files',
      'create_folder',
    ],
  },

  personalData: {
    id: 'personalData',
    name: 'Personal Data',
    description: 'Tasks, notes, bookmarks, calendar, contacts',
    defaultEnabled: true,
    alwaysOn: true,
    tools: [
      // Tasks
      'add_task',
      'list_tasks',
      'complete_task',
      'update_task',
      'delete_task',
      'batch_add_tasks',
      // Notes
      'add_note',
      'list_notes',
      'update_note',
      'delete_note',
      'batch_add_notes',
      // Bookmarks
      'add_bookmark',
      'list_bookmarks',
      'update_bookmark',
      'delete_bookmark',
      'batch_add_bookmarks',
      // Calendar
      'add_calendar_event',
      'list_calendar_events',
      'update_calendar_event',
      'delete_calendar_event',
      'batch_add_calendar_events',
      // Contacts
      'add_contact',
      'list_contacts',
      'update_contact',
      'delete_contact',
      'batch_add_contacts',
    ],
  },

  customData: {
    id: 'customData',
    name: 'Custom Data',
    description: 'Create dynamic tables for any data structure',
    defaultEnabled: true,
    tools: [
      'create_custom_table',
      'list_custom_tables',
      'describe_custom_table',
      'delete_custom_table',
      'add_custom_record',
      'batch_add_custom_records',
      'list_custom_records',
      'get_custom_record',
      'update_custom_record',
      'delete_custom_record',
      'search_custom_records',
    ],
  },

  memory: {
    id: 'memory',
    name: 'Memory',
    description: 'Persistent AI memory for user context',
    defaultEnabled: true,
    alwaysOn: true,
    tools: [
      'create_memory',
      'batch_create_memories',
      'search_memories',
      'recall_memory',
      'list_memories',
      'update_memory_importance',
      'delete_memory',
      'get_memory_stats',
    ],
  },

  goals: {
    id: 'goals',
    name: 'Goals',
    description: 'Long-term objective tracking',
    defaultEnabled: true,
    tools: [
      'create_goal',
      'list_goals',
      'get_goal_details',
      'update_goal',
      'decompose_goal',
      'get_next_actions',
      'complete_step',
      'get_goal_stats',
    ],
  },

  utilities: {
    id: 'utilities',
    name: 'Utilities',
    description: 'Date/time, text processing, conversion, validation, data extraction',
    defaultEnabled: true,
    tools: [
      // Date/time
      'date_diff',
      'date_add',
      // Text processing
      'format_json',
      'count_text',
      'transform_text',
      'run_regex',
      'compare_text',
      // Conversion & encoding
      'convert_units',
      'encode_decode',
      'hash_text',
      // CSV/data
      'parse_csv',
      'generate_csv',
      'array_operations',
      // Generation
      'random_number',
      'generate_password',
      // Extraction & validation
      'extract_from_text',
      'validate_data',
      // Data extraction (regex-based NER + table parser)
      'extract_entities',
      'extract_table_data',
      // Simple ones of the core plugin
      'add_to_date',
      'format_date',
      'calculate_percentage',
      'convert_color',
      'convert_currency',
      'base64_encode',
      'base64_decode',
      'url_encode',
      'parse_json',
      'json_to_csv',
      'csv_to_json',
      'create_table',
      'sort_list',
      'deduplicate',
      'random_choice',
      'random_string',
      'generate_lorem_ipsum',
      'text_stats',
      'text_transform',
      'count_words',
      'compare_texts',
      'search_replace',
      'find_and_replace_bulk',
      'test_regex',
      'change_case',
      'to_slug',
      'truncate_text',
      'wrap_text',
      'markdown_to_html',
      'strip_markdown',
      'extract_emails',
      'extract_numbers',
      'extract_urls',
      'validate_email',
      'validate_url',
    ],
  },

  customTools: {
    id: 'customTools',
    name: 'Custom Tools',
    description: 'Create and manage user-created tools',
    defaultEnabled: true,
    tools: [
      'create_tool',
      'list_custom_tools',
      'delete_custom_tool',
      'toggle_custom_tool',
      'inspect_tool_source',
      'update_custom_tool',
    ],
  },

  // =========================================================================
  // TOGGLEABLE GROUPS (6) — disabled by default, user enables in Settings
  // =========================================================================
  codeExecution: {
    id: 'codeExecution',
    name: 'Code Execution',
    description: 'Execute JavaScript, Python, or shell commands (sandboxed)',
    defaultEnabled: false,
    tools: [
      'execute_javascript',
      'execute_python',
      'execute_shell',
      'compile_code',
      'package_manager',
    ],
  },

  // Part of webFetch as well: whoever enabled that group keeps its tools, and
  // search can be on without the tools that send requests of any kind.
  webSearch: {
    id: 'webSearch',
    name: 'Web Search',
    description: 'Search the web, read pages and download files',
    defaultEnabled: true,
    tools: ['search_web', 'fetch_web_page', 'download_file'],
  },

  webFetch: {
    id: 'webFetch',
    name: 'Web & API',
    description: 'Everything in Web Search, plus HTTP requests and API calls to any site',
    defaultEnabled: false,
    tools: ['http_request', 'fetch_web_page', 'search_web', 'call_json_api', 'download_file'],
  },

  media: {
    id: 'media',
    name: 'Media',
    description: 'Image analysis/generation, audio TTS/STT, PDF read/create',
    defaultEnabled: false,
    tools: [
      // Image
      'analyze_image',
      'generate_image',
      'resize_image',
      // Audio
      'text_to_speech',
      'speech_to_text',
      'get_audio_info',
      'split_audio',
      // PDF
      'read_pdf',
      'create_pdf',
      'get_pdf_info',
    ],
  },

  communication: {
    id: 'communication',
    name: 'Communication & Weather',
    description: 'Email (SMTP/IMAP) and weather forecasts',
    defaultEnabled: false,
    tools: [
      // Email
      'send_email',
      'list_emails',
      'read_email',
      'delete_email',
      'search_emails',
      'reply_email',
      // Weather
      'get_weather',
      'get_weather_forecast',
    ],
  },

  devTools: {
    id: 'devTools',
    name: 'Developer Tools',
    description: 'Git version control operations',
    defaultEnabled: false,
    tools: [
      'git_status',
      'git_diff',
      'git_log',
      'git_commit',
      'git_add',
      'git_branch',
      'git_checkout',
      'git_show',
      'git_blame',
      'git_stash',
    ],
  },

  finance: {
    id: 'finance',
    name: 'Finance',
    description: 'Expense tracking and reports',
    defaultEnabled: false,
    tools: [
      'add_expense',
      'batch_add_expenses',
      'query_expenses',
      'export_expenses',
      'expense_summary',
      'update_expense',
      'delete_expense',
    ],
  },
};

/**
 * Default tool configuration — what's enabled for a personal assistant
 */
export const DEFAULT_ENABLED_GROUPS: string[] = [
  'core',
  'filesystem',
  'personalData',
  'customData',
  'memory',
  'goals',
  'utilities',
  'customTools',
  'webSearch',
];

/**
 * Groups that contain a tool. It is available when any of them is enabled.
 */
export function getGroupsForTool(toolName: string): ToolGroupConfig[] {
  const baseName = getBaseName(toolName);
  return Object.values(TOOL_GROUPS).filter((group) => group.tools.includes(baseName));
}
