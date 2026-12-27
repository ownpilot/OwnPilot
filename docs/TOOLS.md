<!-- Written by packages/gateway/src/docs-reference.test.ts. Do not edit it: run `pnpm docs:reference`. -->

# Tools

Every tool that comes with OwnPilot. Tools of channels, plugins, extensions, MCP servers and your own ones are added at run time.

**How the model reaches them.** A request holds only `search_tools`, `get_tool_help`, `use_tool` and `batch_use_tool`. With these the model finds a tool, reads its parameters and calls it.

**Names.** A prefix tells where a tool comes from: `core.`, `custom.`, `plugin.<id>.`, `skill.<id>.`, `ext.<id>.` or `mcp.<server>.`. The names below are without `core.`, and work without it too.

**In the chat** says what happens in a new installation when the assistant calls the tool with nothing unusual. A call that looks riskier, for example with many recipients, can need a yes as well.

- **asks**: it needs your yes, in the web chat or on Telegram. Where nobody can be asked, it is refused.
- **depends**: on what it runs. The check looks at the tools inside.
- Empty: it runs at once. You change this under **Autonomy**.
- `execute_javascript`, `execute_python`, `execute_shell`, `compile_code` and `package_manager` have permissions of their own, which are all off at first.

A parameter with `?` can be left out.

## Artifacts

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `create_artifact` | Create an interactive artifact — rendered HTML, SVG, Markdown, form, or chart. | `title`, `type`, `content`, `data_bindings`?, `pin_to_dashboard`?, `dashboard_size`?, `tags`? |  |
| `list_artifacts` | List artifacts with optional filters by type, pinned status, or search query. | `type`?, `pinned`?, `search`?, `limit`? |  |
| `update_artifact` | Update an existing artifact. | `artifact_id`, `title`?, `content`?, `data_bindings`?, `pinned`?, `tags`? |  |

## Automation

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `create_heartbeat` | Create a periodic task using natural language scheduling. | `schedule`, `task`, `name`?, `enabled`? |  |
| `create_trigger` | Create a proactive trigger that automates actions on schedule, event, or condition. | `name`, `description`?, `type`, `at`?, `cron`?, `event_type`?, `condition`?, `threshold`?, `action_type`, `action_payload`, `enabled`?, `priority`? |  |
| `create_workflow` | Save an automation of several steps as a workflow, which the user can see and change in the editor. | `name`, `description`?, `steps` |  |
| `cron_from_natural_language` | Convert a natural language schedule description into a cron expression and create a trigger. | `description`, `name`?, `action_type`?, `action_payload`?, `priority`? |  |
| `delete_heartbeat` | Delete a heartbeat and its backing trigger permanently. | `heartbeat_id` |  |
| `delete_trigger` | Delete a trigger permanently. | `trigger_id` |  |
| `delete_workflow` | Delete a workflow for good. | `workflow_id` |  |
| `enable_trigger` | Enable or disable a trigger by its ID. | `trigger_id`, `enabled` | depends |
| `fire_trigger` | Manually fire a trigger immediately, regardless of its schedule or conditions. | `trigger_id` | depends |
| `get_pulse_history` | Get recent pulse cycle logs showing signals detected, actions taken, and outcomes. | `limit`? |  |
| `get_pulse_status` | Get the current status of the Autonomy Engine: whether it is running, its settings, and information about the last pulse cycle. |  |  |
| `get_workflow` | Show the steps and inputs of a workflow and its last runs, with the result of each step of the newest one. | `workflow_id` |  |
| `list_heartbeats` | List all heartbeat periodic tasks with their schedules, status, and linked triggers. | `enabled`? |  |
| `list_triggers` | List all triggers with their status, type, and last fired time. | `type`?, `enabled`? |  |
| `list_workflows` | List the workflows with their id, description and last run. |  |  |
| `run_pulse_now` | Manually trigger a pulse cycle. |  |  |
| `run_workflow` | Run a workflow and return the results of its steps. | `workflow_id`, `inputs`? | depends |
| `send_user_notification` | Send a proactive notification to the user in the web interface and over a connected channel, such as Telegram. | `message`, `urgency`? |  |
| `stop_workflow` | Stop the running run of a workflow. | `workflow_id` |  |
| `trigger_stats` | Get statistics about triggers: total count, enabled count, fires this week, success rate. |  |  |
| `update_heartbeat` | Update an existing heartbeat. | `heartbeat_id`, `schedule`?, `task`?, `name`?, `enabled`? |  |
| `update_pulse_settings` | Update Autonomy Engine settings. | `enabled`?, `min_interval_minutes`?, `max_interval_minutes`?, `max_actions`?, `quiet_hours_start`?, `quiet_hours_end`? | asks |

## Browser

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `browse_web` | Opens a URL in a headless browser, waits for the page to load (including JavaScript), and returns the page title and visible text content. | `url` |  |
| `browser_accessibility_tree` | Returns the current page as an accessibility tree — a compact, indented outline of roles and names (button, link, textbox, heading, …) instead of raw HTML. | `selector`? |  |
| `browser_click` | Clicks an element matching the given CSS selector on the current browser page. | `selector` |  |
| `browser_extract` | Extracts content from the current browser page. | `selector`?, `dataSelectors`? |  |
| `browser_fill_form` | Fills multiple form fields on the current page. | `fields` |  |
| `browser_get_state` | Returns the active page's current URL and title without performing any action. |  |  |
| `browser_hover` | Moves the pointer over an element to reveal hover-gated UI — dropdown menus, tooltips, and controls that only appear on hover — before you click or read them. | `selector` |  |
| `browser_navigate_back` | Navigates back to the previous page in history — the standard way to return from a detail/article page to the list you came from, so you can continue with the next item without re-running a search or re-applying filters. |  |  |
| `browser_press_key` | Sends a keyboard key press to the active page. | `key`, `selector`? |  |
| `browser_screenshot` | Captures a PNG screenshot of the current browser page. | `fullPage`?, `selector`? |  |
| `browser_scroll` | Scrolls the current page by a pixel amount. | `direction`, `pixels`? |  |
| `browser_select` | Selects an option by its value attribute in a native <select> dropdown. | `selector`, `value` |  |
| `browser_type` | Types text into an input element matching the given CSS selector. | `selector`, `text` |  |
| `browser_wait_for` | Pauses until a CSS selector becomes present on the page (preferred), or waits a fixed timeout if no selector is given. | `selector`?, `timeoutMs`? |  |

## CLI Tools

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `install_cli_tool` | Install a missing CLI tool globally via npm or pnpm. | `name`, `method` | depends |
| `list_cli_tools` | List all available CLI tools (built-in catalog + custom providers) with their installation status, version, npx availability, risk level, and execution policy. |  |  |
| `run_cli_tool` | Execute an installed CLI tool and return its output. | `name`, `args`, `cwd`, `timeout_seconds`? | depends |

## Canvas

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `canvas_add_element` | Add an element to the Live Canvas — a spatial visual workspace the user sees update in real time. | `type`, `content`?, `x`?, `y`?, `w`?, `h`?, `z`?, `style`?, `canvas_id`? |  |
| `canvas_clear` | Remove all elements from a canvas. | `canvas_id`? |  |
| `canvas_list_elements` | List all elements currently on a canvas, with their positions and content. | `canvas_id`? |  |
| `canvas_move_element` | Move a canvas element to a new (x, y) position. | `element_id`, `x`, `y` |  |
| `canvas_remove_element` | Remove a single element from the canvas. | `element_id` |  |
| `canvas_update_element` | Update an existing canvas element — change its content, size, position, stacking, or style. | `element_id`, `type`?, `content`?, `x`?, `y`?, `w`?, `h`?, `z`?, `style`? |  |

## Claw

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `claw_complete_report` | Send a comprehensive final report when your mission is complete or a major milestone is reached. | `title`, `report`, `summary` |  |
| `claw_create_tool` | Create an ephemeral tool from generated code and immediately execute it. | `name`, `description`, `parameters`?, `code` |  |
| `claw_emit_event` | Emit a custom event to the OwnPilot EventBus. | `event_type`, `payload`? |  |
| `claw_execute` | Run JavaScript that calls multiple tools programmatically in ONE step, instead of one tool call per cycle. | `code`, `args`? |  |
| `claw_get_context` | Read your full Working Memory (persistentContext). |  |  |
| `claw_install_package` | Install a package into your workspace using npm, pip, or pnpm. | `package_name`, `manager`? |  |
| `claw_list_subclaws` | List all sub-claws spawned by this claw with their current status. |  |  |
| `claw_list_tasks` | Return the current structured task plan. |  |  |
| `claw_plan` | Set or replace the structured task plan for your mission. | `tasks` |  |
| `claw_publish_artifact` | Publish an output as a persistent artifact visible in the UI. | `title`, `content`, `type`? |  |
| `claw_recall_skill` | Search previously learned skills for ones relevant to your current task and load their procedures. | `query`, `limit`? |  |
| `claw_reflect` | Evaluate your own performance and decide whether to continue, adjust strategy, or complete the mission. | `question` |  |
| `claw_request_escalation` | Request an environment upgrade or permission grant. | `type`, `reason`, `details`? |  |
| `claw_run_script` | Write and execute a script in your workspace. | `script`, `language`?, `timeout_ms`? |  |
| `claw_save_skill` | Capture a reusable skill from what you just accomplished, so future claws (including you, on later runs) can follow it instead of reasoning from scratch. | `title`, `procedure`? |  |
| `claw_send_agent_message` | Send a direct message to another claw or agent. | `target_claw_id`, `subject`, `content`, `message_type`? |  |
| `claw_send_output` | Send a message/result to the user via all available channels (Telegram, WebSocket notification). | `message`, `urgency`? |  |
| `claw_set_context` | Persist structured data in your Working Memory that will be injected into every future cycle. | `updates` |  |
| `claw_set_next_intent` | Record what you will do in the NEXT cycle. | `intent` |  |
| `claw_spawn_subclaw` | Spawn a child Claw agent to handle a subtask. | `name`, `mission`, `mode`?, `provider`?, `model`? |  |
| `claw_split_task` | Atomically split a stalled or too-big task into smaller subtasks. | `task_id`, `subtasks` |  |
| `claw_stop_subclaw` | Stop a running sub-claw that was spawned by this claw. | `subclaw_id` |  |
| `claw_think` | Record an explicit reasoning step without taking any side-effecting action. | `thought` |  |
| `claw_update_config` | Update your own configuration while running. | `mission`?, `mode`?, `sandbox`?, `interval_ms`?, `stop_condition`?, `auto_start`?, `priority`? |  |
| `claw_update_task` | Update a single task's status or notes without rewriting the whole plan. | `id`, `status`?, `notes`?, `evidence`? |  |

## Claws

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `apply_claw_fixes` | Apply auto-fixable patches recommended by get_claw_doctor. | `claw_id` |  |
| `create_claw` | Create a new Claw autonomous agent. | `name`, `mission`, `mode`?, `sandbox`?, `provider`?, `model`?, `coding_agent`?, `auto_start`?, `skills`? |  |
| `delete_claw` | Permanently delete a Claw agent and its session data. | `claw_id`, `confirm`? |  |
| `get_claw_doctor` | Run diagnostic checks on a Claw agent and get recommended fixes. | `claw_id` |  |
| `get_claw_history` | Get recent execution history of a Claw agent — cycle results, tool calls made, costs, and outputs. | `claw_id`, `limit`? |  |
| `get_claw_status` | Get detailed status of a specific Claw agent including session state, cycles, tool calls, cost, last error, and pending escalation. | `claw_id` |  |
| `list_claws` | List all Claw agents with their current status, cycles, tool calls, and cost. |  |  |
| `message_claw` | Send a message to a running Claw agent. | `claw_id`, `message` |  |
| `pause_claw` | Pause a running Claw agent. | `claw_id` |  |
| `restart_claw` | Stop and immediately restart a Claw agent. | `claw_id` |  |
| `resume_claw` | Resume a paused Claw agent. | `claw_id` |  |
| `start_claw` | Start a stopped or newly created Claw agent. | `claw_id` |  |
| `stop_claw` | Stop a running Claw agent. | `claw_id` |  |
| `update_claw` | Update a Claw agent's configuration while it is stopped or paused. | `claw_id`, `name`?, `mission`?, `mode`?, `interval_ms`?, `stop_condition`?, `sandbox`?, `priority`?, `provider`?, `model`?, `coding_agent`?, `skills`?, `auto_start`?, `limits`? |  |

## Code Execution

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `compile_code` | Compile source code using a specified compiler. | `filePath`, `compiler`?, `args`?, `timeout`? |  |
| `execute_javascript` | Execute JavaScript/Node.js code. | `code`, `timeout`? |  |
| `execute_python` | Execute Python code. | `code`, `timeout`? |  |
| `execute_shell` | Execute a shell command. | `command`, `timeout`? |  |
| `package_manager` | Run package manager commands (npm, yarn, pnpm, pip). | `manager`, `command`, `timeout`? |  |

## Coding Agents

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `cancel_orchestration` | Cancel a running or paused orchestration run. | `run_id` |  |
| `check_orchestration` | Check the status of an orchestration run. | `run_id` |  |
| `continue_orchestration` | Continue a paused orchestration run by providing the next instruction. | `run_id`, `response` |  |
| `get_task_result` | Get the result of a previously executed coding agent task by its result ID. | `result_id` |  |
| `list_coding_agents` | List available coding agents (built-in and custom) with their status (installed, configured, version). |  |  |
| `list_orchestrations` | List recent orchestration runs with their status, step count, and goal summary. | `limit`? |  |
| `list_task_results` | List recent coding agent task results. | `limit`? |  |
| `orchestrate_coding_task` | Start a multi-step coding orchestration. | `goal`, `provider`?, `cwd`, `auto_mode`?, `max_steps`?, `model`? |  |
| `run_coding_task` | Delegate a coding task to an external AI coding agent. | `provider`, `prompt`, `cwd`?, `model`?, `max_budget_usd`?, `max_turns`?, `timeout_seconds`? |  |

## Communication & Weather

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `delete_email` | Move an email to the trash, or delete it for good | `id`, `folder`?, `permanent`? | asks |
| `get_weather` | Get current weather conditions for a location. | `location` |  |
| `get_weather_forecast` | Get weather forecast for the next several days. | `location`, `days`? |  |
| `list_emails` | List the newest emails of a folder. | `folder`?, `limit`?, `unreadOnly`?, `from`?, `subject`?, `since`?, `before`? |  |
| `read_email` | Read an email: its text, its addresses and the names of its attachments. | `id`, `folder`?, `downloadAttachments`?, `markAsRead`? |  |
| `reply_email` | Reply to an existing email, in the same conversation | `id`, `folder`?, `body`, `html`?, `attachments`?, `replyAll`? | asks |
| `search_emails` | Search the emails of a folder for words in the headers and the text. | `query`, `folder`?, `hasAttachment`?, `isStarred`?, `limit`? |  |
| `send_email` | Send an email. | `to`, `subject`, `body`, `html`?, `attachments`?, `cc`?, `bcc`?, `replyTo`?, `priority`? | asks |

## Core

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `calculate` | Perform mathematical calculations. | `expression`, `precision`? |  |
| `calculate_statistics` | Calculate statistics for a set of numbers. | `numbers`, `percentile`? |  |
| `generate_uuid` | Generate a unique ID (UUID v4). | `count`?, `format`? |  |
| `get_current_datetime` | Get the current date and time. | `timezone`?, `format`? |  |
| `get_current_time` | Get the current date and time in ISO format | `timezone`? |  |
| `get_system_info` | Get system information: OS platform, architecture, Node.js version, memory usage, and CPU stats. | `include`? |  |

## Custom Data

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `add_custom_record` | Add a new record to a custom data table. | `table`, `data` |  |
| `batch_add_custom_records` | Add multiple records to a custom data table at once. | `table`, `records` |  |
| `create_custom_table` | Create a new custom data table with specified columns. | `name`, `displayName`, `description`?, `columns` |  |
| `delete_custom_record` | Delete a record from a custom table. | `recordId` |  |
| `delete_custom_table` | Delete a custom table and ALL its data. | `table`, `confirm` |  |
| `describe_custom_table` | Get detailed information about a custom table including its columns and data types. | `table` |  |
| `get_custom_record` | Get a single record by its ID. | `recordId` |  |
| `list_custom_records` | List records from a custom data table with optional filtering. | `table`, `limit`?, `offset`?, `filter`? |  |
| `list_custom_tables` | List all custom data tables available for storing user data. |  |  |
| `search_custom_records` | Search for records in a custom table using a text query. | `table`, `query`, `limit`? |  |
| `update_custom_record` | Update an existing record with new data. | `recordId`, `data` |  |

## Custom Tools

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `create_tool` | Create a new reusable tool that can be called in future conversations. | `name`, `description`, `parameters`, `code`, `category`?, `permissions`?, `required_api_keys`? |  |
| `delete_custom_tool` | Delete a custom tool by name. | `name`, `confirm`? |  |
| `inspect_tool_source` | Get the implementation source code of a tool. | `tool_name` |  |
| `list_custom_tools` | List all custom tools that have been created | `category`?, `status`? |  |
| `toggle_custom_tool` | Enable or disable a custom tool | `name`, `enabled` |  |
| `update_custom_tool` | Update an existing custom tool. | `name`, `description`?, `parameters`?, `code`?, `category`?, `permissions`? |  |

## Developer Tools

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `git_add` | Stage files for commit | `path`?, `files`?, `all`? |  |
| `git_blame` | Run git blame on a file to see, for each line, the commit + author that last touched it. | `path`?, `file`, `startLine`?, `endLine`?, `ref`? |  |
| `git_branch` | List, create, or delete branches | `path`?, `action`?, `name`?, `newName`?, `remote`? |  |
| `git_checkout` | Switch branches or restore files | `path`?, `branch`?, `file`?, `createBranch`? |  |
| `git_commit` | Create a new commit with staged changes | `path`?, `message`, `all`?, `amend`? |  |
| `git_diff` | Show changes between commits, working tree, and staging area | `path`?, `file`?, `staged`?, `commit`?, `commitRange`?, `stat`? |  |
| `git_log` | Show commit history | `path`?, `limit`?, `oneline`?, `author`?, `since`?, `until`?, `file`?, `branch`? |  |
| `git_show` | Show the contents of a git object — typically a commit (message + diff) or a file at a given revision. | `path`?, `ref`?, `file`?, `statOnly`? |  |
| `git_stash` | Manage git stashes — a way to set aside working-directory changes without committing them, then bring them back later. | `path`?, `action`?, `message`?, `ref`?, `includeUntracked`? |  |
| `git_status` | Get the current git repository status including staged, modified, and untracked files | `path`?, `short`? |  |

## Docker

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `docker_images` | List local Docker images. | `cwd` |  |
| `docker_inspect` | Inspect a Docker object (container, image, network, volume). | `cwd`, `target` |  |
| `docker_logs` | Fetch logs from a container. | `cwd`, `container`, `tail`?, `timestamps`? |  |
| `docker_ps` | List Docker containers. | `cwd`, `all`? |  |

## Edge Devices

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `control_actuator` | Control a specific actuator on an edge device. | `device_id`, `actuator_id`, `state` |  |
| `get_device_status` | Get detailed status of a specific edge device including all sensor readings and actuator states. | `device_id` |  |
| `list_edge_devices` | List all registered IoT/edge devices. | `status`?, `type`?, `search`? |  |
| `read_sensor` | Read the latest value from a specific sensor on an edge device. | `device_id`, `sensor_id`, `history_limit`? |  |
| `register_edge_device` | Register a new edge device in the system. | `name`, `type`, `protocol`?, `sensors`?, `actuators`?, `firmware_version`? |  |
| `send_device_command` | Send a command to an edge device via MQTT. | `device_id`, `command_type`, `payload`? |  |

## Events

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `emit_event` | Emit a custom event to the EventBus. | `event_type`, `data` |  |
| `list_event_categories` | List all available EventBus event categories and example event types. |  |  |
| `wait_for_event` | Wait for a specific event to occur on the EventBus, with a timeout. | `event_type`, `timeout_ms`? |  |

## File System

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `copy_file` | Copy or move a file or directory. | `source`, `destination`, `move`?, `overwrite`? |  |
| `create_directory` | Create an empty directory at the given path. | `path` |  |
| `create_folder` | Create a folder (directory) in the workspace. | `path` |  |
| `delete_file` | Delete a file or directory. | `path`, `recursive`? | asks |
| `edit_file` | Replace `oldText` with `newText` in a file in-place. | `path`, `oldText`, `newText`, `replaceAll`? |  |
| `get_file_info` | Get detailed information about a file or directory. | `path` |  |
| `list_directory` | List files and directories in a path. | `path`, `recursive`?, `pattern`?, `includeHidden`? |  |
| `list_files` | List files and folders in a directory within the workspace | `path`?, `recursive`? |  |
| `move_file` | Atomically move (or rename) a file or directory from source to destination. | `source`, `destination`, `overwrite`? |  |
| `read_file` | Read the contents of a file. | `path`, `encoding`?, `startLine`?, `endLine`? |  |
| `search_files` | Search for text content in files. | `path`, `query`, `filePattern`?, `caseSensitive`?, `maxResults`? |  |
| `write_file` | Write content to a file. | `path`, `content`, `append`?, `createDirs`? |  |

## Finance

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `add_expense` | Add a new expense entry to the tracker. | `date`?, `amount`, `currency`?, `category`, `description`, `paymentMethod`?, `tags`?, `notes`? |  |
| `batch_add_expenses` | Add up to 100 expenses at once. | `expenses` |  |
| `delete_expense` | Delete an expense entry by ID | `expenseId` |  |
| `expense_summary` | Get the totals of a time period by currency and category. | `period`?, `startDate`?, `endDate`? |  |
| `export_expenses` | Export expenses to a CSV or JSON file in the workspace, for example for Excel. | `format`, `outputPath`, `startDate`?, `endDate`?, `category`? |  |
| `query_expenses` | Find expenses, newest first. | `startDate`?, `endDate`?, `category`?, `minAmount`?, `maxAmount`?, `search`?, `tags`?, `limit`?, `aggregate`? |  |
| `update_expense` | Update an existing expense entry. | `expenseId`, `date`?, `amount`?, `currency`?, `category`?, `description`?, `paymentMethod`?, `tags`?, `notes`? |  |

## GitHub

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `gh_issue_create` | Create a GitHub issue. | `cwd`, `title`, `body`, `labels`? | asks |
| `gh_issue_list` | List GitHub issues for the current repository. | `cwd`, `state`?, `limit`?, `label`?, `author`? |  |
| `gh_issue_view` | View a GitHub issue by number, optionally with comments. | `cwd`, `number`, `comments`? |  |
| `gh_pr_create` | Create a GitHub pull request. | `cwd`, `title`, `body`, `base`?, `draft`? | asks |
| `gh_pr_list` | List GitHub pull requests for the current repository. | `cwd`, `state`?, `limit`?, `author`?, `label`? |  |
| `gh_pr_view` | View a GitHub pull request by number, optionally with comments. | `cwd`, `number`, `comments`? |  |
| `gh_run_list` | List recent GitHub Actions workflow runs. | `cwd`, `workflow`?, `branch`?, `limit`?, `status`? |  |
| `gh_run_view` | View a GitHub Actions run, optionally showing failed-step logs. | `cwd`, `run_id`, `log_failed`? |  |

## Goals

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `complete_step` | Mark a goal step as completed. | `stepId`, `result`? |  |
| `create_goal` | Create a new goal to track long-term objectives. | `title`, `description`?, `priority`?, `dueDate`?, `parentId`? |  |
| `decompose_goal` | Break down a goal into actionable steps. | `goalId`, `steps` |  |
| `get_goal_details` | Get detailed information about a specific goal including its steps. | `goalId` |  |
| `get_goal_stats` | Get statistics about the user's goals. |  |  |
| `get_next_actions` | Get the next actionable steps across all active goals. | `limit`? |  |
| `list_goals` | List current goals, optionally filtered by status. | `status`?, `limit`? |  |
| `update_goal` | Update a goal's status, progress, or details. | `goalId`, `status`?, `progress`?, `title`?, `description`?, `priority`?, `dueDate`? |  |

## Interactive

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `deliver_interactive` | Deliver structured interactive elements (widgets and suggestion chips) alongside a text response. | `widgets`?, `suggestions`? |  |

## Media

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `analyze_image` | Look at an image with the vision model: describe it, extract its text (OCR), detect objects, or answer a question about it. | `source`, `question`?, `task`?, `detailLevel`?, `maxTokens`? |  |
| `create_pdf` | Create a PDF document. | `path`, `content`, `format`?, `title`?, `author`?, `pageSize`? |  |
| `generate_image` | Generate an image from a text description. | `prompt`, `style`?, `size`?, `quality`?, `outputPath`?, `n`? |  |
| `get_audio_info` | Get information about an audio file (duration, codec, sample rate, tags) | `path` |  |
| `get_pdf_info` | Get the page count, title, author and dates of a PDF file without its text. | `path` |  |
| `read_pdf` | Read the text of a PDF file and the values in its form fields. | `path`, `pages`? |  |
| `resize_image` | Resize an image to fit into a width and height. | `source`, `width`?, `height`?, `maintainAspectRatio`?, `outputPath`?, `quality`? |  |
| `speech_to_text` | Transcribe an audio file of up to 25 MB, in the language that is spoken. | `source`, `language`?, `prompt`?, `timestamps`? |  |
| `split_audio` | Split an audio file into segments, for example to transcribe a long recording | `source`, `segmentDuration`?, `outputDir`?, `format`? |  |
| `text_to_speech` | Convert text to spoken audio, in the language of the text. | `text`, `voice`?, `speed`?, `format`?, `outputPath`? |  |

## Memory

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `batch_create_memories` | Store multiple pieces of information in persistent memory at once. | `memories` |  |
| `create_memory` | Store important information in persistent memory for future reference. | `content`, `type`, `importance`?, `tags`? |  |
| `delete_memory` | Remove a specific memory. | `memoryId` |  |
| `get_memory_stats` | Get statistics about stored memories. |  |  |
| `list_memories` | List recent memories, optionally filtered by type. | `type`?, `limit`?, `minImportance`? |  |
| `recall_memory` | Recall what is remembered about a topic and get back a concise, synthesized answer rather than a raw list. | `query`, `limit`? |  |
| `search_memories` | Search persistent memory for relevant information. | `query`, `type`?, `tags`?, `limit`? |  |
| `update_memory_importance` | Increase a memory's importance when it becomes more relevant. | `memoryId`, `amount`? |  |

## Personal Data

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `add_bookmark` | Save a URL as a bookmark. | `url`, `title`?, `description`?, `category`?, `tags`?, `isFavorite`? |  |
| `add_calendar_event` | Create a calendar event. | `title`, `startTime`, `endTime`?, `isAllDay`?, `location`?, `description`?, `category`?, `reminder`? |  |
| `add_contact` | Add a new contact. | `name`, `email`?, `phone`?, `company`?, `jobTitle`?, `relationship`?, `birthday`?, `address`?, `notes`?, `isFavorite`? |  |
| `add_note` | Create a new note. | `title`, `content`, `category`?, `tags`?, `isPinned`? |  |
| `add_task` | Add a new task/todo item. | `title`, `dueDate`?, `reminderAt`?, `priority`?, `category`?, `notes`? |  |
| `batch_add_bookmarks` | Add multiple bookmarks at once. | `bookmarks` |  |
| `batch_add_calendar_events` | Add multiple calendar events at once. | `events` |  |
| `batch_add_contacts` | Add multiple contacts at once. | `contacts` |  |
| `batch_add_notes` | Add multiple notes at once. | `notes` |  |
| `batch_add_tasks` | Add multiple tasks at once. | `tasks` |  |
| `complete_task` | Mark a task as completed. | `taskId` |  |
| `delete_bookmark` | Delete a bookmark. | `bookmarkId` |  |
| `delete_calendar_event` | Delete a calendar event. | `eventId` |  |
| `delete_contact` | Delete a contact. | `contactId` |  |
| `delete_note` | Delete a note permanently. | `noteId` |  |
| `delete_task` | Delete a task permanently. | `taskId` |  |
| `list_bookmarks` | List user's bookmarks with optional filtering. | `category`?, `favorite`?, `search`?, `limit`? |  |
| `list_calendar_events` | List calendar events with optional filtering. | `startAfter`?, `startBefore`?, `category`?, `search`?, `limit`? |  |
| `list_contacts` | List contacts with optional filtering. | `relationship`?, `company`?, `favorite`?, `search`?, `limit`? |  |
| `list_notes` | List user's notes with optional filtering. | `category`?, `pinned`?, `search`?, `limit`? |  |
| `list_tasks` | List user's tasks with optional filtering. | `status`?, `priority`?, `category`?, `search`?, `limit`? |  |
| `update_bookmark` | Update an existing bookmark. | `bookmarkId`, `url`?, `title`?, `description`?, `category`?, `tags`?, `isFavorite`? |  |
| `update_calendar_event` | Update an existing calendar event. | `eventId`, `title`?, `startTime`?, `endTime`?, `isAllDay`?, `location`?, `description`?, `category`?, `reminder`? |  |
| `update_contact` | Update an existing contact's information. | `contactId`, `name`?, `email`?, `phone`?, `company`?, `notes`? |  |
| `update_note` | Update an existing note. | `noteId`, `title`?, `content`?, `category`? |  |
| `update_task` | Update an existing task's details. | `taskId`, `title`?, `dueDate`?, `reminderAt`?, `priority`?, `status`?, `category`?, `notes`? |  |

## Settings

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `config_get_service` | Get full details for a Config Center service: its schema (required fields), current entries/accounts, and status. | `service` |  |
| `config_list_services` | List all available Config Center services (API integrations, email providers, etc.). | `category`? |  |
| `config_set_entry` | Create or update a Config Center entry for a service. | `service`, `data`, `label`? | asks |

## Skills

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `skill_auto_create` | Autonomously create a new skill from a complex workflow or pattern you discovered. | `workflowDescription`, `skillName`, `category`?, `difficulty`? |  |
| `skill_check_updates` | Check for available updates to installed skills. |  |  |
| `skill_compare` | Compare two skills to understand their differences in approach, tools, and techniques. | `skillId1`, `skillId2` |  |
| `skill_get_info` | Get detailed information about an installed skill including its format, instructions, tools, required configuration, and usage instructions. | `skillId` |  |
| `skill_get_learning_stats` | Get statistics about skills you have learned from or used. | `skillId`?, `limit`? |  |
| `skill_install` | Install a skill from npm. | `packageName` |  |
| `skill_list_installed` | List all installed skills/extensions with their status, format, tools, and capabilities. | `status`?, `format`? |  |
| `skill_list_resources` | List all resources (scripts, references, assets) available in an installed skill. | `skillId` |  |
| `skill_parse_content` | Parse the SKILL.md content of an installed Agentskills.io format skill. | `skillId` |  |
| `skill_read_reference` | Read a reference file from an installed skill's references/ directory. | `skillId`, `referencePath` |  |
| `skill_read_script` | Read a script file from an installed skill's scripts/ directory. | `skillId`, `scriptPath` |  |
| `skill_record_usage` | Record that you have used or learned from a skill. | `skillId`, `usageType`, `notes`? |  |
| `skill_search` | Search for available skills in the npm registry. | `query`, `limit`? |  |
| `skill_suggest_learning` | Get suggestions for skills you should learn based on your mission, goals, and current tool usage. | `mission`? |  |
| `skill_toggle` | Enable or disable a skill. | `skillId`, `enabled` |  |

## System

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `batch_use_tool` | Execute multiple tools in parallel. | `calls` | depends |
| `get_extension_info` | Get detailed information about a extension including its tools, triggers, and configuration. | `id` |  |
| `get_tool_help` | Get parameter info for one or more tools. | `tool_name`?, `tool_names`? |  |
| `list_extensions` | List installed extensions with their status, tools, and triggers. | `status`?, `category`? |  |
| `search_tools` | Search for tools. | `query`, `mode`?, `category`?, `include_params`?, `limit`? |  |
| `toggle_extension` | Enable or disable a extension. | `id`, `enabled` | asks |
| `use_tool` | Execute a tool by its qualified name (namespace.tool_name). | `tool_name`, `arguments` | depends |

## Utilities

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `add_to_date` | Add or subtract time from a date | `date`?, `amount`, `unit` |  |
| `array_operations` | Perform operations on a list/array of items. | `array`, `operation`, `options`? |  |
| `base64_decode` | Decode Base64 to text | `encoded` |  |
| `base64_encode` | Encode text to Base64 | `text` |  |
| `calculate_percentage` | Calculate percentage (what % is X of Y, X% of Y, % change) | `operation`, `value1`, `value2` |  |
| `change_case` | Change text case (camelCase, PascalCase, snake_case, kebab-case, CONSTANT_CASE) | `text`, `case_type` |  |
| `compare_text` | Compare two texts and show differences. | `text1`, `text2`, `mode`? |  |
| `compare_texts` | Compare two texts and show differences | `text1`, `text2`, `mode`? |  |
| `convert_color` | Convert between color formats (HEX, RGB, HSL) | `color`, `to`? |  |
| `convert_currency` | Convert between currencies (uses approximate rates) | `amount`, `from`, `to` |  |
| `convert_units` | Convert between units of measurement. | `value`, `from`, `to` |  |
| `count_text` | Count characters, words, sentences, lines, and paragraphs in text. | `text` |  |
| `count_words` | Count word frequency in text | `text`, `top`?, `min_length`? |  |
| `create_table` | Create a formatted table from data | `headers`, `rows`, `format`? |  |
| `csv_to_json` | Convert CSV to JSON array | `csv`, `delimiter`?, `headers`? |  |
| `date_add` | Add or subtract time from a date. | `date`, `amount`, `unit` |  |
| `date_diff` | Calculate the difference between two dates. | `date1`, `date2`, `unit`? |  |
| `deduplicate` | Remove duplicate items from a list | `items`, `case_sensitive`? |  |
| `encode_decode` | Encode or decode text. | `text`, `method`, `operation` |  |
| `extract_emails` | Extract all email addresses from text | `text` |  |
| `extract_entities` | Extract named entities from text (people, organizations, locations, dates, etc.) | `text`, `entityTypes`?, `includeConfidence`? |  |
| `extract_from_text` | Extract structured data from text: URLs, email addresses, phone numbers, dates, numbers, hashtags, or @mentions. | `text`, `pattern` |  |
| `extract_numbers` | Extract all numbers from text | `text`, `include_decimals`? |  |
| `extract_table_data` | Extract tabular data from text or HTML | `content`, `format`?, `hasHeader`?, `delimiter`? |  |
| `extract_urls` | Extract all URLs from text | `text` |  |
| `find_and_replace_bulk` | Find and replace multiple patterns at once | `text`, `replacements` |  |
| `format_date` | Format a date in various formats | `date`, `format`?, `timezone`? |  |
| `format_json` | Format, minify, or query JSON data. | `json`, `operation`, `path`?, `indent`? |  |
| `generate_csv` | Generate CSV text from JSON data. | `data`, `delimiter`?, `includeHeader`? |  |
| `generate_lorem_ipsum` | Generate Lorem Ipsum placeholder text | `type`?, `count`? |  |
| `generate_password` | Generate a secure random password. | `length`?, `includeUppercase`?, `includeLowercase`?, `includeNumbers`?, `includeSymbols`?, `excludeAmbiguous`?, `count`? |  |
| `hash_text` | Generate a cryptographic hash of text. | `text`, `algorithm`? |  |
| `json_to_csv` | Convert JSON array to CSV format | `json`, `delimiter`? |  |
| `markdown_to_html` | Convert Markdown to HTML | `markdown` |  |
| `parse_csv` | Parse CSV/TSV text into structured JSON data. | `csv`, `delimiter`?, `hasHeader`?, `trimValues`? |  |
| `parse_json` | Parse and validate JSON string, optionally extract specific fields | `json`, `path`? |  |
| `random_choice` | Randomly select from a list of options | `options`, `count`? |  |
| `random_number` | Generate random numbers. | `min`?, `max`?, `count`?, `integer`? |  |
| `random_string` | Generate a random string | `length`?, `charset`?, `custom`? |  |
| `run_regex` | Test, match, or replace text using regular expressions. | `text`, `pattern`, `operation`, `replacement`?, `flags`? |  |
| `search_replace` | Search and replace text with support for regex | `text`, `search`, `replace`, `regex`?, `global`? |  |
| `sort_list` | Sort a list of items | `items`, `order`?, `numeric`? |  |
| `strip_markdown` | Remove Markdown formatting and return plain text | `markdown` |  |
| `test_regex` | Test a regular expression against text | `pattern`, `text`, `flags`? |  |
| `text_stats` | Get statistics about text (word count, character count, line count, etc.) | `text` |  |
| `text_transform` | Transform text (uppercase, lowercase, title case, reverse, etc.) | `text`, `operation` |  |
| `to_slug` | Convert text to URL-friendly slug | `text`, `separator`? |  |
| `transform_text` | Transform text format. | `text`, `operation`, `options`? |  |
| `truncate_text` | Truncate text to specified length with ellipsis | `text`, `length`?, `suffix`?, `word_boundary`? |  |
| `url_encode` | URL encode/decode text | `text`, `decode`? |  |
| `validate_data` | Validate data format correctness. | `value`, `type` |  |
| `validate_email` | Validate if a string is a valid email address | `email` |  |
| `validate_url` | Validate if a string is a valid URL | `url` |  |
| `wrap_text` | Wrap text to specified line width | `text`, `width`? |  |

## Web & API

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `call_json_api` | Simplified tool for making JSON API requests. | `url`, `method`?, `data`?, `headers`?, `bearerToken`? |  |
| `http_request` | Make HTTP requests to external APIs and websites. | `url`, `method`?, `headers`?, `body`?, `json`?, `timeout`? |  |

## Web Search

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `download_file` | Download a file from a URL and save it locally. | `url`, `path`, `overwrite`? |  |
| `fetch_web_page` | Fetch a web page and extract its content, metadata, and links | `url`, `extractText`?, `extractLinks`?, `extractMetadata`?, `includeRawHtml`? |  |
| `search_web` | Search the web using DuckDuckGo. | `query`, `maxResults`?, `region`? |  |

## agent_communication

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `broadcast_to_crew` | Send a message to all members of your crew simultaneously. | `type`, `subject`, `content` |  |
| `claim_task` | Claim a task from the crew task queue. | `task_id`? |  |
| `coordinate` | Coordinate with your crew: propose a decision/action (broadcasts to all members), or check the status of the crew task queue. | `action`, `subject`, `content`? |  |
| `delegate_task` | Delegate a specific task to another crew member. | `to_agent`, `task_name`, `task_description`, `context`?, `expected_output`?, `priority`?, `deadline_hours`? |  |
| `get_crew_members` | Get a list of all agents in your crew — their names, roles, and agent IDs. |  |  |
| `get_crew_memory` | Search or list knowledge from your crew shared memory. | `category`?, `query`?, `limit`? |  |
| `read_agent_inbox` | Check your inbox for messages from other agents. | `unread_only`?, `from_agent`? |  |
| `reply_to_agent` | Reply to a message in an existing conversation thread. | `thread_id`, `content` |  |
| `request_review` | Ask a crew member to review your work. | `reviewer`, `subject`, `content`, `task_id`? |  |
| `send_agent_message` | Send a message to another agent in your crew. | `to_agent`, `type`, `subject`, `content`, `priority`?, `requires_response`? |  |
| `share_knowledge` | Share knowledge with your crew by saving it to the crew shared memory. | `category`, `title`, `content` |  |
| `submit_result` | Submit the result for a task you claimed from the crew queue. | `task_id`, `result`, `status` |  |

## channels

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `broadcast_channel_message` | Broadcast a message. | `platform`?, `chat_id`, `text` |  |
| `get_channel_inbox` | Read recent inbound messages from channels (Telegram / Discord / WhatsApp / etc.). | `channel`?, `limit`? |  |
| `list_channels` | List installed channel plugins with their platform and connection status. | `connected_only`? |  |
| `search_conversations` | Search the past conversations with the user, on the web and on channels. | `query`, `limit`? |  |
| `send_channel_message` | Send a text message to a specific channel + chat. | `channel`, `chat_id`, `text`, `reply_to_id`? |  |

## npm

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `npm_install` | Install npm dependencies. | `cwd`, `packages`?, `dev`?, `global`? | asks |
| `npm_outdated` | List outdated npm packages in machine-readable JSON. | `cwd` |  |
| `npm_run` | Run an npm script defined in package.json. | `cwd`, `script`, `args`? | asks |

## productivity

| Tool | What it does | Parameters | In the chat |
| --- | --- | --- | --- |
| `archive_habit` | Archive a habit to hide it from the active list. | `habitId` |  |
| `create_habit` | Create a new habit for daily tracking with streaks. | `name`, `description`?, `frequency`?, `targetDays`?, `targetCount`?, `unit`?, `category`?, `reminderTime`? |  |
| `delete_habit` | Permanently delete a habit and all its completion logs. | `habitId` |  |
| `get_habit_stats` | Get detailed statistics for a habit including current/longest streak, weekly/monthly completion counts, and overall completion rate. | `habitId` |  |
| `get_today_habits` | Returns all habits scheduled for today with their completion status, current streak, and progress toward daily target. |  |  |
| `list_habits` | List habits with current streak, longest streak, and total completions. | `category`?, `isArchived`?, `limit`? |  |
| `log_habit` | Record that a habit was completed. | `habitId`, `date`?, `count`?, `notes`? |  |
| `update_habit` | Update an existing habit. | `habitId`, `name`?, `description`?, `frequency`?, `targetDays`?, `targetCount`?, `unit`?, `category`?, `reminderTime`? |  |
