/**
 * Search Tags Registry for Tool Discovery
 *
 * These tags enable the search_tools meta-tool to find relevant tools
 * even when the user's query doesn't match the tool name or description.
 * Tags include synonyms, related concepts, and common intents that
 * should surface each tool.
 *
 * Format: tool_name → array of search keywords
 */

export const TOOL_SEARCH_TAGS: Record<string, readonly string[]> = {
  // ─────────────────────────────────────────────
  // EMAIL
  // ─────────────────────────────────────────────
  send_email: [
    'mail',
    'email',
    'send',
    'message',
    'smtp',
    'contact',
    'notify',
    'notification',
    'letter',
  ],
  list_emails: ['mail', 'email', 'inbox', 'read mail', 'check mail'],
  read_email: ['mail', 'email', 'open mail', 'message content', 'read message'],
  delete_email: ['mail', 'email', 'remove mail', 'trash', 'delete mail'],
  search_emails: ['mail', 'email', 'find mail', 'filter', 'search mail'],
  reply_email: ['mail', 'email', 'respond', 'answer', 'reply'],

  // ─────────────────────────────────────────────
  // GIT / VERSION CONTROL
  // ─────────────────────────────────────────────
  git_status: ['git', 'version', 'repo', 'changes', 'modified', 'status'],
  git_diff: ['git', 'compare', 'changes', 'diff', 'difference'],
  git_log: ['git', 'history', 'commit list', 'log', 'record'],
  git_commit: ['git', 'save', 'commit', 'version'],
  git_add: ['git', 'stage', 'add files', 'prepare'],
  git_branch: ['git', 'branch', 'branching'],
  git_checkout: ['git', 'switch', 'checkout', 'change branch'],
  git_show: ['git', 'show', 'inspect commit', 'reveal', 'past file'],
  git_blame: ['git', 'blame', 'author', 'attribution', 'who changed', 'annotate'],
  git_stash: ['git', 'stash', 'save wip', 'shelve', 'pop', 'set aside'],

  // ─────────────────────────────────────────────
  // MEMORY
  // ─────────────────────────────────────────────
  create_memory: ['save', 'store', 'note', 'memorize', 'remember', 'keep'],
  batch_create_memories: ['batch', 'bulk save', 'multiple save', 'remember batch'],
  search_memories: ['retrieve', 'search memory', 'remember', 'find', 'query'],
  delete_memory: ['delete memory', 'remove', 'clear', 'forget'],
  list_memories: ['memories', 'records', 'list', 'show'],
  update_memory_importance: ['priority', 'boost', 'highlight', 'important'],
  get_memory_stats: ['stats', 'memory info', 'status', 'statistics'],

  // ─────────────────────────────────────────────
  // TASKS (to-do items)
  // ─────────────────────────────────────────────
  add_task: ['task', 'todo', 'to-do', 'job', 'plan', 'add', 'create', 'new task', 'reminder'],
  list_tasks: ['tasks', 'todos', 'list', 'show', 'pending'],
  complete_task: ['done', 'finish', 'complete', 'close', 'mark', 'check'],
  update_task: ['edit task', 'modify', 'task update', 'change task'],
  delete_task: ['remove task', 'delete', 'cancel'],
  batch_add_tasks: ['bulk tasks', 'batch', 'multiple tasks'],

  // ─────────────────────────────────────────────
  // NOTES
  // ─────────────────────────────────────────────
  add_note: ['write', 'note', 'text', 'document', 'create note'],
  list_notes: ['notes', 'list', 'show', 'writings', 'documents'],
  update_note: ['edit note', 'modify note', 'change note'],
  delete_note: ['remove note', 'delete note'],
  batch_add_notes: ['bulk notes', 'batch notes', 'multiple notes'],

  // ─────────────────────────────────────────────
  // CALENDAR / EVENTS
  // ─────────────────────────────────────────────
  add_calendar_event: [
    'calendar',
    'event',
    'appointment',
    'meeting',
    'plan',
    'schedule',
    'create',
    'date',
  ],
  list_calendar_events: [
    'calendar',
    'events',
    'appointments',
    'schedule',
    'today',
    'tomorrow',
    'week',
  ],
  update_calendar_event: ['edit event', 'reschedule', 'change event', 'move event', 'event update'],
  delete_calendar_event: ['cancel event', 'remove event', 'delete event'],
  batch_add_calendar_events: ['bulk events', 'batch calendar', 'multiple events'],

  // ─────────────────────────────────────────────
  // CONTACTS
  // ─────────────────────────────────────────────
  add_contact: ['contact', 'phone', 'number', 'add', 'save contact', 'person'],
  list_contacts: ['contacts', 'phonebook', 'list', 'show contacts'],
  update_contact: ['contact update', 'edit contact', 'change contact'],
  delete_contact: ['remove contact', 'delete contact'],
  batch_add_contacts: ['bulk contacts', 'multiple contacts'],

  // ─────────────────────────────────────────────
  // BOOKMARKS
  // ─────────────────────────────────────────────
  add_bookmark: ['bookmark', 'favorite', 'save', 'link', 'url', 'site', 'web'],
  list_bookmarks: ['bookmarks', 'favorites', 'links', 'list'],
  update_bookmark: ['edit bookmark', 'modify bookmark', 'change bookmark', 'bookmark update'],
  delete_bookmark: ['remove bookmark', 'delete bookmark'],
  batch_add_bookmarks: ['bulk bookmarks', 'multiple bookmarks'],

  // ─────────────────────────────────────────────
  // EXPENSES / FINANCE
  // ─────────────────────────────────────────────
  add_expense: [
    'expense',
    'money',
    'payment',
    'bill',
    'cost',
    'price',
    'shopping',
    'spend',
    'receipt',
    'invoice',
  ],
  batch_add_expenses: ['bulk expenses', 'multiple expenses'],
  query_expenses: ['expense search', 'filter', 'budget', 'query expenses'],
  export_expenses: ['export', 'report', 'csv', 'excel', 'download expenses'],
  expense_summary: ['summary', 'total', 'statistics', 'analysis', 'budget'],
  update_expense: ['edit expense', 'modify expense', 'change expense', 'expense update'],
  delete_expense: ['remove expense', 'delete expense'],

  // ─────────────────────────────────────────────
  // HABITS
  // ─────────────────────────────────────────────
  create_habit: [
    'habit',
    'routine',
    'daily',
    'streak',
    'tracking',
    'discipline',
    'consistency',
    'build habit',
    'new habit',
  ],
  list_habits: ['habits', 'routines', 'streaks', 'list habits', 'my habits'],
  update_habit: ['edit habit', 'modify habit', 'change habit'],
  delete_habit: ['remove habit', 'delete habit'],
  log_habit: [
    'check in',
    'checkin',
    'log',
    'done',
    'completed',
    'did it',
    'habit done',
    'mark habit',
    'track',
  ],
  get_today_habits: ['today', 'daily habits', 'what habits', 'habit progress', 'today habits'],
  get_habit_stats: ['streak', 'stats', 'habit stats', 'progress', 'completion rate', 'habit info'],
  archive_habit: ['archive habit', 'hide habit', 'stop tracking'],

  // ─────────────────────────────────────────────
  // FILE SYSTEM
  // ─────────────────────────────────────────────
  read_file: ['file read', 'open', 'content', 'view'],
  write_file: ['file write', 'save', 'create file', 'new file'],
  list_directory: ['folder', 'directory', 'ls', 'list', 'files'],
  search_files: ['file search', 'find', 'grep', 'search'],
  download_file: ['download', 'fetch', 'get file'],
  get_file_info: ['file info', 'size', 'detail', 'metadata'],
  delete_file: ['file delete', 'remove file'],
  copy_file: ['file copy', 'duplicate'],
  create_directory: ['mkdir', 'folder', 'directory create'],
  move_file: ['rename', 'move', 'mv'],
  edit_file: ['file edit', 'replace', 'find replace', 'patch'],

  // ─────────────────────────────────────────────
  // WEB / API
  // ─────────────────────────────────────────────
  http_request: ['api', 'http', 'rest', 'request', 'endpoint', 'fetch', 'call'],
  fetch_web_page: ['web', 'page', 'site', 'url', 'scrape', 'read', 'html'],
  search_web: ['search', 'google', 'internet', 'web search', 'find', 'query', 'information'],
  call_json_api: ['json', 'api', 'rest', 'data', 'endpoint', 'service'],

  // ─────────────────────────────────────────────
  // CODE EXECUTION
  // ─────────────────────────────────────────────
  execute_javascript: ['code', 'javascript', 'js', 'run', 'script', 'calculate', 'program'],
  execute_python: ['code', 'python', 'py', 'run', 'script', 'program'],
  execute_shell: ['terminal', 'shell', 'bash', 'command', 'cmd', 'run', 'cli'],
  compile_code: ['compile', 'build', 'code', 'program'],
  package_manager: ['package', 'npm', 'pip', 'install', 'dependency'],

  // ─────────────────────────────────────────────
  // IMAGE
  // ─────────────────────────────────────────────
  analyze_image: ['image', 'photo', 'analyze', 'describe', 'ocr', 'vision'],
  generate_image: ['generate image', 'dall-e', 'ai art', 'draw', 'create image'],
  resize_image: ['resize', 'scale', 'crop'],

  // ─────────────────────────────────────────────
  // AUDIO
  // ─────────────────────────────────────────────
  text_to_speech: ['audio', 'speak', 'tts', 'voice', 'speech synthesis'],
  speech_to_text: ['transcribe', 'stt', 'listen', 'audio to text', 'transcript'],
  translate_audio: ['audio translate', 'language'],
  get_audio_info: ['audio info', 'duration', 'format', 'detail'],
  split_audio: ['audio split', 'cut', 'segment'],

  // ─────────────────────────────────────────────
  // PDF
  // ─────────────────────────────────────────────
  read_pdf: ['pdf', 'document', 'read', 'file', 'extract text'],
  create_pdf: ['create pdf', 'document create', 'report'],
  get_pdf_info: ['pdf info', 'document info', 'page count', 'size'],

  // ─────────────────────────────────────────────
  // GOALS
  // ─────────────────────────────────────────────
  create_goal: ['goal', 'objective', 'target', 'plan', 'vision', 'create'],
  list_goals: ['goals', 'objectives', 'list', 'show'],
  update_goal: ['goal update', 'edit', 'progress'],
  decompose_goal: ['decompose', 'sub-goals', 'steps', 'break down'],
  get_next_actions: ['next action', 'what to do', 'suggestion'],
  complete_step: ['step complete', 'finish', 'mark progress'],
  get_goal_details: ['goal detail', 'info', 'status'],
  get_goal_stats: ['goal stats', 'progress', 'report'],

  // ─────────────────────────────────────────────
  // DATA EXTRACTION
  // ─────────────────────────────────────────────
  extract_entities: ['entity extraction', 'ner', 'name', 'date', 'place'],
  extract_table_data: ['table', 'csv', 'excel', 'parse table'],

  // ─────────────────────────────────────────────
  // CUSTOM DATA
  // ─────────────────────────────────────────────
  list_custom_tables: ['database', 'table', 'list', 'show', 'schema'],
  describe_custom_table: ['table info', 'structure', 'columns'],
  create_custom_table: ['create table', 'database', 'new table'],
  delete_custom_table: ['drop table', 'remove table'],
  add_custom_record: ['add record', 'insert', 'add data', 'row'],
  batch_add_custom_records: ['bulk insert', 'multiple data'],
  list_custom_records: ['records', 'list', 'data', 'rows'],
  search_custom_records: ['search records', 'find', 'filter', 'query'],
  get_custom_record: ['get record', 'detail', 'single record'],
  update_custom_record: ['update record', 'edit', 'change'],
  delete_custom_record: ['delete record', 'remove'],

  // ─────────────────────────────────────────────
  // WEATHER
  // ─────────────────────────────────────────────
  get_weather: ['weather', 'temperature', 'rain', 'sun', 'forecast', 'today'],
  get_weather_forecast: ['forecast', 'tomorrow', 'weekly', 'prediction'],

  // ─────────────────────────────────────────────
  // UTILITY / MATH / TEXT
  // ─────────────────────────────────────────────
  get_current_datetime: [
    'time',
    'date',
    'now',
    'today',
    'what time',
    'current time',
    'get time',
    'clock',
  ],
  calculate: ['calculate', 'math', 'formula', 'operation', 'compute'],
  convert_units: [
    'convert',
    'unit',
    'metre',
    'kilo',
    'fahrenheit',
    'celsius',
    'cm',
    'inch',
    'dollar',
    'euro',
  ],
  generate_uuid: ['uuid', 'id', 'unique', 'identifier'],
  generate_password: ['password', 'secure', 'random'],
  random_number: ['random number', 'luck', 'dice'],
  hash_text: ['hash', 'md5', 'sha', 'encrypt', 'digest'],
  encode_decode: ['encode', 'decode', 'base64', 'url encode'],
  count_text: ['count', 'word count', 'character', 'line'],
  extract_from_text: ['extract', 'regex', 'pattern', 'find', 'parse'],
  validate_data: ['validate', 'check', 'valid', 'email', 'url', 'phone'],
  transform_text: ['transform', 'uppercase', 'lowercase', 'trim', 'replace'],
  date_diff: ['date diff', 'how many days', 'duration', 'difference'],
  date_add: ['date add', 'add days', 'next', 'previous'],
  format_json: ['json format', 'prettify', 'indent'],
  parse_csv: ['csv parse', 'table', 'excel', 'read data'],
  generate_csv: ['csv generate', 'create table', 'export'],
  array_operations: ['array', 'list', 'sort', 'filter', 'unique'],
  calculate_statistics: ['statistics', 'average', 'mean', 'median', 'std', 'sum'],
  compare_text: ['compare', 'diff', 'similarity'],
  run_regex: ['regex', 'regular expression', 'pattern', 'match'],
  get_system_info: ['system', 'info', 'platform', 'os', 'memory', 'cpu'],

  // ─────────────────────────────────────────────
  // DYNAMIC TOOLS (meta)
  // ─────────────────────────────────────────────
  create_tool: ['tool create', 'custom tool', 'new tool'],
  list_custom_tools: ['tools', 'list', 'custom tools'],
  delete_custom_tool: ['tool delete', 'remove tool'],
  toggle_custom_tool: ['tool toggle', 'enable', 'disable'],
  search_tools: ['find tool', 'discover', 'search', 'which tool', 'available tools'],
  get_tool_help: [
    'help',
    'usage',
    'parameters',
    'how to use',
    'docs',
    'documentation',
    'batch help',
    'multiple tools',
  ],
  use_tool: ['execute', 'run tool', 'call tool', 'invoke'],
  batch_use_tool: ['batch', 'parallel', 'multiple tools', 'concurrent', 'bulk execute', 'run many'],

  // ─────────────────────────────────────────────
  // CONFIG CENTER
  // ─────────────────────────────────────────────
  config_list_services: ['settings', 'services', 'config', 'api key', 'list'],
  config_get_service: ['setting', 'config', 'service info', 'api key', 'detail'],
  config_set_entry: ['config set', 'api key add', 'configure'],

  // ─────────────────────────────────────────────
  // TRIGGERS (Automation)
  // ─────────────────────────────────────────────
  create_trigger: ['trigger', 'automation', 'schedule', 'cron', 'event', 'proactive'],
  list_triggers: ['trigger', 'automation', 'list', 'schedule list'],
  enable_trigger: ['trigger', 'enable', 'disable', 'toggle'],
  fire_trigger: ['trigger', 'run', 'execute', 'fire', 'manual'],
  delete_trigger: ['trigger', 'delete', 'remove'],
  trigger_stats: ['trigger', 'stats', 'statistics', 'status'],

  // ─────────────────────────────────────────────
  // PLANS (Automation)
  // ─────────────────────────────────────────────
  create_plan: ['plan', 'workflow', 'automation', 'step', 'process'],
  add_plan_step: ['plan', 'step', 'add step', 'workflow step'],
  list_plans: ['plan', 'workflow', 'list', 'automation list'],
  get_plan_details: ['plan', 'detail', 'workflow detail', 'steps'],
  execute_plan: ['plan', 'execute', 'run', 'start'],
  pause_plan: ['plan', 'pause', 'hold'],
  delete_plan: ['plan', 'delete', 'remove'],

  // ─────────────────────────────────────────────
  // CLAW (Unified Autonomous Agent)
  // ─────────────────────────────────────────────
  claw_install_package: ['claw', 'install', 'package', 'npm', 'pip', 'pnpm', 'dependency'],
  claw_run_script: ['claw', 'script', 'execute', 'run', 'code', 'python', 'javascript', 'shell'],
  claw_create_tool: ['claw', 'tool', 'create', 'forge', 'ephemeral', 'generate'],
  claw_spawn_subclaw: ['claw', 'spawn', 'subclaw', 'delegate', 'child', 'subtask'],
  claw_publish_artifact: ['claw', 'artifact', 'publish', 'output', 'report', 'chart'],
  claw_request_escalation: ['claw', 'escalation', 'permission', 'upgrade', 'sandbox'],
  claw_send_output: ['claw', 'send', 'output', 'notify', 'telegram', 'message', 'update'],
  claw_complete_report: ['claw', 'report', 'complete', 'final', 'deliverable', 'summary'],
  claw_emit_event: ['claw', 'event', 'emit', 'trigger', 'eventbus', 'coordinate', 'signal'],
  claw_update_config: ['claw', 'config', 'update', 'self', 'adapt', 'modify', 'settings'],
  claw_send_agent_message: ['claw', 'message', 'send', 'agent', 'communicate', 'inbox'],
  claw_reflect: ['claw', 'reflect', 'evaluate', 'introspect', 'performance', 'progress'],
  claw_set_context: ['claw', 'context', 'set', 'memory', 'persistent', 'working memory', 'state'],
  claw_get_context: ['claw', 'context', 'get', 'memory', 'retrieve', 'working memory', 'state'],
  claw_plan: ['claw', 'plan', 'tasks', 'todo', 'organize', 'roadmap', 'breakdown', 'steps'],
  claw_update_task: ['claw', 'task', 'update', 'progress', 'mark', 'plan', 'status'],
  claw_list_tasks: ['claw', 'tasks', 'list', 'plan', 'read', 'todo'],
  claw_think: ['claw', 'think', 'reason', 'reflect', 'deliberate', 'scratchpad', 'cot'],
  claw_set_next_intent: ['claw', 'intent', 'next', 'handoff', 'continuity', 'cycle', 'resume'],
  claw_split_task: ['claw', 'split', 'decompose', 'breakdown', 'subtask', 'plan', 'divide'],
  claw_save_skill: ['claw', 'skill', 'learn', 'save', 'procedure', 'capture', 'memory'],
  claw_recall_skill: ['claw', 'skill', 'recall', 'retrieve', 'learn', 'reuse', 'memory'],
  claw_execute: ['claw', 'execute', 'code', 'programmatic', 'pipeline', 'batch', 'tools', 'call'],
  create_claw: ['claw', 'create', 'agent', 'autonomous', 'spawn', 'new'],
  list_claws: ['claw', 'list', 'status', 'agents', 'running'],
  start_claw: ['claw', 'start', 'run', 'begin', 'launch'],
  stop_claw: ['claw', 'stop', 'halt', 'terminate'],
  get_claw_status: ['claw', 'status', 'info', 'details', 'check'],
  message_claw: ['claw', 'message', 'send', 'inbox', 'communicate'],
  get_claw_history: ['claw', 'history', 'results', 'cycles', 'log'],

  // ─────────────────────────────────────────────
  // CHANNELS (Telegram / Discord / WhatsApp / etc.)
  // ─────────────────────────────────────────────
  send_channel_message: [
    'channel',
    'message',
    'send',
    'reply',
    'telegram',
    'discord',
    'whatsapp',
    'slack',
    'sms',
    'chat',
    'notify',
  ],
  broadcast_channel_message: [
    'channel',
    'broadcast',
    'fanout',
    'announce',
    'all channels',
    'multicast',
  ],
  list_channels: ['channels', 'list', 'connected', 'plugins', 'platforms', 'integrations'],
  get_channel_inbox: ['channel', 'inbox', 'incoming', 'messages', 'received', 'read', 'unread'],

  // ─────────────────────────────────────────────
  // LIVE CANVAS (agent-driven spatial visual workspace)
  // ─────────────────────────────────────────────
  canvas_add_element: [
    'canvas',
    'whiteboard',
    'board',
    'sticky note',
    'note',
    'draw',
    'place',
    'add',
    'diagram',
    'visual',
    'layout',
    'workspace',
    'heading',
    'shape',
    'image',
  ],
  canvas_update_element: ['canvas', 'update', 'edit', 'change', 'element', 'board', 'whiteboard'],
  canvas_move_element: ['canvas', 'move', 'reposition', 'drag', 'element', 'board', 'layout'],
  canvas_remove_element: ['canvas', 'remove', 'delete', 'element', 'board', 'whiteboard'],
  canvas_list_elements: ['canvas', 'list', 'elements', 'board', 'whiteboard', 'show', 'what'],
  canvas_clear: ['canvas', 'clear', 'reset', 'empty', 'wipe', 'board', 'whiteboard'],

  // ─────────────────────────────────────────────
  // BROWSER AUTOMATION (puppeteer-driven)
  // ─────────────────────────────────────────────
  browse_web: [
    'browser',
    'browse',
    'web',
    'website',
    'page',
    'navigate',
    'open url',
    'visit',
    'load page',
    'scrape',
  ],
  browser_click: ['browser', 'click', 'button', 'link', 'web', 'page', 'tap', 'press'],
  browser_navigate_back: [
    'browser',
    'back',
    'go back',
    'history',
    'previous page',
    'return',
    'web',
  ],
  browser_hover: ['browser', 'hover', 'mouseover', 'menu', 'tooltip', 'dropdown', 'reveal', 'web'],
  browser_type: ['browser', 'type', 'input', 'text', 'enter', 'fill', 'web', 'form field'],
  browser_fill_form: [
    'browser',
    'form',
    'fill form',
    'submit form',
    'sign up',
    'login',
    'register',
    'fill out',
    'web form',
  ],
  browser_screenshot: ['browser', 'screenshot', 'capture', 'image', 'page', 'snap', 'web'],
  browser_extract: [
    'browser',
    'extract',
    'scrape',
    'read page',
    'get content',
    'web',
    'page content',
    'text',
    'html',
  ],
  browser_accessibility_tree: [
    'browser',
    'accessibility',
    'a11y',
    'tree',
    'structure',
    'roles',
    'navigate',
    'inspect',
    'page structure',
  ],
  run_cli_tool: [
    'cli',
    'command',
    'shell',
    'execute',
    'run',
    'binary',
    'eslint',
    'prettier',
    'tsc',
    'typecheck',
    'vitest',
    'git',
    'gh',
    'docker',
    'npm',
    'pnpm',
    'jq',
    'lint',
    'format',
    'build',
  ],
  list_cli_tools: [
    'cli',
    'discover',
    'list',
    'available',
    'installed',
    'tools',
    'binaries',
    'inventory',
    'status',
  ],
  install_cli_tool: [
    'cli',
    'install',
    'setup',
    'npm install',
    'pnpm add',
    'global',
    'binary',
    'add tool',
  ],
  gh_pr_list: ['github', 'gh', 'pr', 'pull request', 'list', 'open prs'],
  gh_pr_view: ['github', 'gh', 'pr', 'pull request', 'view', 'show', 'inspect'],
  gh_pr_create: ['github', 'gh', 'pr', 'pull request', 'create', 'open', 'new pr', 'submit'],
  gh_issue_list: ['github', 'gh', 'issue', 'list', 'open issues', 'bugs'],
  gh_issue_view: ['github', 'gh', 'issue', 'view', 'show', 'inspect'],
  gh_issue_create: ['github', 'gh', 'issue', 'create', 'open', 'new issue', 'file bug'],
  gh_run_list: ['github', 'gh', 'actions', 'workflow', 'run', 'list', 'ci', 'pipeline'],
  gh_run_view: ['github', 'gh', 'actions', 'workflow', 'run', 'view', 'logs', 'ci', 'failed'],
  docker_ps: ['docker', 'container', 'list', 'running', 'ps', 'processes'],
  docker_images: ['docker', 'image', 'list', 'tags', 'local'],
  docker_logs: ['docker', 'container', 'log', 'logs', 'output', 'stdout'],
  docker_inspect: ['docker', 'inspect', 'detail', 'metadata', 'config'],
  npm_install: ['npm', 'install', 'dependency', 'package', 'add', 'devdependency'],
  npm_run: ['npm', 'run', 'script', 'task', 'package.json'],
  npm_outdated: ['npm', 'outdated', 'dependency', 'update', 'stale'],
};
