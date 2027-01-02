# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.1] - 2026-06-17

### Refactoring

- Split `claw/manager.ts` (1739→30 LOC) into `manager/` sub-directory with constants, events, singleton, and manager modules. Backward-compatible barrel re-exports all public exports.
- Split `workflow/workflow-service.ts` (1704→1068 LOC) — extracted `workflow-dispatch.ts` with dispatchNode, executeWithRetryAndTimeout, helpers, and ApprovalPauseError.
- Split `agent/service.ts` (1200→806 LOC) — extracted `agent-session-info.ts` and `agent-context.ts` to break circular deps.
- Split `db/repositories/workflows/index.ts` (959→~485 LOC) — extracted `workflow-types.ts` with all domain types and row mappers.
- **Net: −3213 LOC extracted across 9 new modules.**

### Added

- Added sub-path exports to `core/package.json`: `@ownpilot/core/services/claw`, `@ownpilot/core/services/coding-agent`, `@ownpilot/core/services/registry`.
- Added ESLint `no-restricted-imports` rule flagging claw/coding-agent symbol imports from bare `@ownpilot/core/services`.
- Added 91 tests across 10 new test files for previously untested services.

### Fixed

- **False positive resolved**: The flagged "4 eval() calls in production" were all `page.$eval()` (Puppeteer DOM API) — not JavaScript's `eval()`. All real eval() usage is correctly blocked by the security layer.

## [Unreleased]

### Security

- **Chats through Claude Code and Codex ask before actions with consequences**, like every other
  chat. Until now a tool that such a program called, for example to delete a file, ran without a
  question. Claude Code also had its own shell and file tools in these chats, with all permission
  checks off. Both now use the tools of OwnPilot, without their own shell, file and web tools. MCP
  servers that you have set up in Codex itself stay, with the approvals set there.
- The token that gives these programs the tools is no longer written to a file, and is good only
  while a chat is being answered.

### Fixed

- **Chats through Codex work with tools.** Each tool ran twice and the chat ended with "Maximum
  turns exceeded (1)". Codex also did not get the instructions, the profile and the list of tools.
  Gemini has the same new way to the tools, but it was not tried with the real program.
- **Codex starts again**, in chats and as a coding agent: the current version refuses the option
  `--full-auto`. As a coding agent it now keeps to the file access of the session.
- On Linux, in Docker and on macOS, Codex waited for the end of its input until the time was up.
- When a command-line program fails, for example because nobody is signed in there, the chat shows
  the reason instead of an empty answer or raw output.
- On Windows, options with a comma or a space reached these programs damaged, and letters such as
  "ğ" could break in an answer.
- Tools of a Claude Code chat were missing on Telegram and other channels when the gateway does not
  listen on port 8080. The same goes for the tools of coding agents.
- The cost limit of a Claude Code session uses the option that the program knows.
- The MCP page is no longer wider than a phone while it loads.

### Changed

- Answers through Claude Code appear while they are written, and these chats show the token counts
  of the program instead of an estimate.
- An answer of a command-line program may take ten minutes instead of two.

## [0.11.0] - 2027-01-01

### Security

- The token that a coding agent gets for the tools of OwnPilot ends with its session; before, it stayed valid for 30 days. A token that is left after a crash ends when the gateway starts again.
- The chats with a command-line provider share one token, which ends with the gateway. Each message made a new one, valid for 30 days, and none was ever taken back.

### Added

- The Captures page shows the quick thoughts from "Capture", and makes a task, a note or a bookmark of each one. They were saved, but could be seen nowhere.
- The assistant can sort the captures: `list_captures` and `process_capture`.
- The model and the reasoning level of a coding agent session can be changed between two turns.

### Changed

- `POST /captures/:id/process` makes the task, the note or the bookmark itself; it only marked the capture, and took the id of an item made elsewhere.

### Removed

- `GET /captures/stats`, which failed on every call; the setting `Webhook Path` of SMS and `demoMode` in the answer of `GET /settings`, which nothing read.
- The rest of the SQLite support: at startup, the gateway no longer copies a `data/` folder with a `gateway.db` from its working directory, and `GET /settings/data-info` no longer has `database` and `migration`.

### Fixed

- The progress messages of a coding agent and its final answer stay apart when it calls tools in between, also after a reconnect.
- A new coding agent session offers the reasoning levels of the chosen model, not those of the default one.
- The API Keys page lists each model of a local provider once.
- An email, SMS or Matrix channel without settings, or with refused ones, no longer says that it is connected. Every channel names the settings that are missing (a 400, it was a 500), and the Channels page shows the reason.
- The list of allowed directories for coding agents can be emptied again. The page said that an empty list allows every directory; it now names the one where agents can be started then.
- Without a provider, the API Keys page no longer speaks of a demo mode, which does not exist any more.

## [0.10.2] - 2026-12-31

### Added

- **More coding agents, over the Agent Client Protocol (ACP).** Antigravity and WrongStack are there beside Claude Code, Codex and Gemini CLI, and you can add an agent of your own that speaks ACP, under Settings → Coding Agents. Sign in to an agent on the machine of the gateway first; "Test ACP" shows whether it answers.
- When such an agent asks for permission during a session that you started, the session page shows the question with its choices. You can choose the model and the reasoning effort that the agent offers, and send further messages, which are stored only if you say so.
- With a ChatGPT account, the models of that account are listed with their limits, instead of one entry for the default of the plan.

### Fixed

- **Tools in channels are remembered.** What a tool returned in a Telegram, Discord or other channel chat, or in an answer without streaming, was not stored with the answer. After a restart the assistant knew what it had said, but not what it had found. It is stored now, the chat history shows it, and the audit log and the request log count the tools that ran instead of always saying 0. Tools that a command-line provider runs by itself are still only stored for the web chat.
- **Pages on a phone.** Headers, filters and tabs wrap or scroll instead of leaving the screen, and a long name or address no longer makes a page wider than the phone. The chat history, workspaces and custom data show the list or the opened entry, with a way back; channels show the two below each other, and the log list keeps its height.
- **The files of a skill can be opened and changed again.** The editor came from another server, which the security rules of the page forbid, so it only said "Loading...". It is a plain text field now, and nothing is loaded from outside.
- **An event that you delete in a connected calendar goes here as well.** One event that could not be read, for example because it repeats every hour, was enough to keep every deleted event, with its reminder. Now only the copies of that one event stay.
- **Local models are enough.** With only a local provider, such as Ollama, the web chat worked, but channels, claws, triggers, the briefing and the AI helpers said that no provider was set up. They take the local provider now, and the first enabled model that was found on it. The briefing offers local models as well.
- History, costs, logs and other pages show the name of a local provider instead of its id, and the conversation of a claw has the name of the claw instead of "Untitled".
- **The first message without an AI provider says what to do.** It was answered with "An unexpected error occurred". Now the chat, and the "AI assist" buttons, say that a provider is missing and where to add it.
- A table of a plugin under Custom Data says that it belongs to the plugin. It looked empty, and an error came with each click.
- The event monitor shows events again when you leave it and come back at once.
- The text that you typed into the chat of the side panel is still there after a look at the other tab.
- `ownpilot config list` and `ownpilot setup` name the PostgreSQL database that they use. They showed the path of an SQLite file that does not exist.

### Removed

- **The demo answers.** Without a provider, a channel got an answer that only repeated the message. It now says that a provider is missing, like the web chat.
- **The move from SQLite.** `POST /api/v1/db/migrate`, `legacyData` in the answer of `GET /api/v1/db/status`, the script `migrate:postgres` and the package `better-sqlite3` are gone. They moved the data of an installation from before PostgreSQL. If you still have such a `gateway.db`, move it with the source of v0.10.1 first.

### Security

- A coding agent that uses ACP gets a token for the tools of OwnPilot only. It got the first API key of the gateway, which opens the whole API. Its adapter no longer starts in the folder of the project, which could have brought a package of its own in its place.
- `minimatch` and `glob`, which the build tools use, are at their patched versions.

## [0.10.1] - 2026-12-30

**Before you update**

- With Docker, set `TZ` in `.env` to your time zone, for example `TZ=Europe/Istanbul`, and take the new `docker-compose.yml`. Without it, reminders and schedules go by UTC.
- A workflow, a trigger or a claw of yours that uses a tool of the Pomodoro timer, the Live Canvas, the edge devices or the pipelines of coding agents (`*_orchestration`) fails at that step now. Take the step out. See "Removed" below.
- The scheduled tasks of your profiles become claws at the first start, each with a schedule and its share of the budget. Look at them under Agents → Runners: a task that a claw cannot do in the same way does not run by itself, and you get a message that says why. A workflow or a trigger that uses a tool for teams or agent messages fails at that step.
- If you ran the MQTT broker with `--profile mqtt`: leave the profile out, and stop the old container with `docker stop ownpilot-mosquitto` if you do not need it. Its volumes stay.

### Changed

- **The assistant asks before it does something with consequences, and goes on when you say yes.** The web chat shows a window and Telegram two buttons, with everything that would run. So far such an action, like sending an email or deleting a file, was only refused. On other channels, in scheduled tasks and in Pulse nobody can be asked, so it is still refused there.
- It asks now as well before it changes a setting, switches an extension on or off, installs an npm package or runs an npm script, or opens an issue or a pull request on GitHub.

- **One kind of agent works for you: the claw.** A profile gives it a name, a mission and limits. When you make a profile with a schedule, a claw does its mission at these times, with a history, a budget and a pause of its own. Before, profiles had a second scheduler. `POST /api/v1/souls/deploy` takes `schedule: { cron, dailyBudgetUsd, monthlyBudgetUsd }` instead of `heartbeat`.
- A claw uses the model of its identity, unless it has its own.
- An identity cannot be deleted while claws have it, because they would not run without it.
- The README and the documents are new and much shorter. The lists of tools, endpoints and tables are written from the code, so they are complete and stay right. Older reports and descriptions are in `docs/archive`.

### Security

- **A claw with an identity (soul) keeps to what the owner has forbidden it.** The lists of blocked and allowed actions were only text in its prompt. Now each tool call is checked, also those of the claws that it starts, and it does not run when its identity cannot be read.
- **A claw cannot get around its limits with the help of another one.** `create_claw`, `update_claw`, `delete_claw` and `apply_claw_fixes` are refused to it, and one whose identity has limits cannot start or message other claws, or schedule a prompt, unless that is allowed by name; `claw_spawn_subclaw` hands them on. What its subclaws and its cancelled cycles cost counts for its budget.
- **An MCP server that runs on your computer no longer gets the keys of the gateway.** It was started with the whole environment, with the API keys of your providers and the password of the database in it. Now it gets the environment without secrets, and what you enter in its own settings. If a server needs a key that it took from there, enter it under Settings → MCP Servers.
- **The git tools no longer give the keys of the gateway to the hooks of a repository.** A commit or a checkout runs them, and they got the whole environment. A hook of yours that needs a key has to read it from somewhere else.
- The daily briefing runs no tools. All that it needs is in its prompt, and that can have text of others in it.
- When an address is refused, the log and the error name only its host, because the rest can be a secret.

### Added

- **Sign in with ChatGPT** and use the models of your plan instead of an API key, under **API Keys → OAuth Sign-in**. It needs a current Codex CLI on the computer of the gateway, which keeps the login in `~/.ownpilot/chatgpt`. The Docker image does not have the Codex CLI. Speech, images and embeddings still need an API key.
- The context bar shows how much of the input came from the prompt cache of the provider, for the whole conversation and with every tool round. “Cache unknown” means that the provider does not report it.
- **A claw can run at set times**: open it, go to **Schedules** and choose a time. Each one is a trigger that you also find on the Triggers page. When you delete the claw, its schedules go with it.
- **A claw can have a budget for a day and for a month**, beside the one for its whole life. A repeating claw waits until the next day; a single run is not started.
- **Your Google Calendar is in OwnPilot.** On the Calendar page, choose **Connect Google** and enter the secret iCal address of the calendar. Its events are read every 15 minutes, with a reminder if you want one, and the assistant and the briefing know them. Pulse sees only when there is one, because anybody can send an invitation. Calendars of Outlook, Apple and others with an iCal address work as well. They are only read: change an event where it comes from.
- An event that takes several days is in the calendar, the briefing and the answers of the assistant on each of them, not only on the first.
- A schedule trigger can run once at a time that you choose, in the form or by the chat: "tomorrow at three, look up the weather and tell me". It is switched off afterwards.
- The answer to a scheduled prompt can come to you as a message, with **Send me the answer** in the form of the trigger. New triggers have it on. Triggers that you have already stay as they are: open one and switch it on if you want its answers.

### Removed

Parts that no page, no tool and no command used. Their tables stay in the database. If a program of yours calls one of these addresses, tell us in an issue.

- The bridges that copied messages from one channel to another (`/api/v1/bridges`). They could only be made over the API.
- The API for the browser and its stored workflows (`/api/v1/browser`). The browser tools of the assistant stay.
- The commands of `/api/v1/agent-command`, except `overview`.
- Heartbeats written in words (`/api/v1/heartbeats` and the four `*_heartbeat` tools). They only made schedule triggers, which the assistant can make itself. What you made with them goes on, and is on the Triggers page.

These had a page, but have little to do with a personal assistant. Their tables stay as well, and a menu that you arranged yourself leaves the missing pages out:

- **Pipelines of coding agents**: the tab, the API `/api/v1/coding-agents/orchestrate` and the tools `orchestrate_coding_task`, `check_orchestration`, `continue_orchestration`, `cancel_orchestration` and `list_orchestrations`. Sessions with Claude Code, Codex and Gemini CLI and `run_coding_task` stay; a claw does a task in several steps.
- **Pomodoro**: the page, the API `/api/v1/pomodoro`, the plugin and its three tools. For a timer, ask for a reminder.
- **Live Canvas**: the page, the API `/api/v1/canvas` and the `canvas_*` tools. Artifacts and widgets show what the assistant draws.
- **Edge devices**: the page, the API `/api/v1/edge`, the tools and the MQTT broker in `docker-compose.yml`. A broker that you run goes on without us; its container is yours to stop, and its volumes stay.

These did what claws, workflows and triggers do as well:

- **Teams (crews)**: the page, their templates, shared memory and tasks, the API `/api/v1/crews`, the command `ownpilot crew` and nine tools (`delegate_task`, `broadcast_to_crew` and others). A claw starts others for a part of its work.
- **Messages between agents**: the API `/api/v1/agent-messages`, the command `ownpilot msg` and the tools `send_agent_message`, `read_agent_inbox` and `reply_to_agent`. Claws write to each other with `claw_send_agent_message`.
- **The heartbeat of profiles**: its schedule, tasks, quiet hours and run log, the API `/api/v1/heartbeat-logs`, the command `ownpilot heartbeat`, and of `/api/v1/souls/:id` the addresses `logs`, `tasks`, `goals`, `mission`, `test`, `command` and `stats`. The “claw mode” of a profile is gone, too: a claw keeps to the limits of its identity in any case.

### Fixed

- **The canvas of the workflow editor shows on a phone.** It had no height, so the tab was empty.
- A conversation that you find with the search (Ctrl+K) opens. It led to an empty chat before, and a found workflow led to the list. A slow answer to an older search does not replace the newer one any more.
- The main menu stays open when you point at its button and click, and when a page is still loading. The click closed what the pointer had just opened.
- The button that adds a local AI provider can be reached with the keyboard and by a screen reader on its own.
- Live updates no longer stop when you open or reload the web interface more than ten times in a minute. The limit against guessed keys counted every connection, and with Docker or a proxy all your tabs and devices share it. It counts only refused logins now.
- A program that uses the API with a key or a JWT reaches the voice routes, single records of your own tables and the sandbox status. They refused every client but the browser.
- CSV files on the System page: what you export comes back as it was. A refund with a negative amount was lost, and texts and phone numbers that start with `-`, `=`, `+` or `@` came back with an apostrophe. A file without an `id` column, for example from a bank, can be imported, and the page says which rows were refused and why; it reported success also when it had taken none.
- The files of a claw can be created, edited and put into folders in the web interface, and HTML, CSS and JavaScript files open. Its Chat tab shows the conversation. All of that ended in an error or stayed empty.
- On a phone, a restored version of a workflow is shown in the editor. Before, the next save brought the newer version back.
- Files of a workspace can be downloaded one by one, and its folders have the right path above the list.
- The Debug Logs tab asks for the admin key. In Docker it was always empty, without a word.
- Links to an extension, the log of a workflow, a channel and a plugin on the dashboard and at the end of the wizards lead there, and not to the home page.
- **Backups work.** The Docker image had no `pg_dump`, so none was written there. A restore into a database with data in it changed nothing or half of it, and was reported as a success; now it replaces everything, or changes nothing and says why. The buttons to restore and delete did nothing, the download was refused, and the page stayed empty because it asked without the admin key. Set `ADMIN_API_KEY` in `.env` and enter it on `System → Database`. Backups from before can be restored too.
- The page and the backup wizard wait for the end of a backup, a restore or an import, and show how it ended. Before, they only said that it had started. The JSON export of the web interface works as well: it always ended in an error that nobody saw.
- **The JSON export has your workflows, expenses, projects, reminders and older artifact versions now.** They were missing, and nothing said so. If you keep such a file as a backup, make a new one. The Config Center, MCP servers, permissions, channel pairings and running work stay out on purpose, and the file names each table that it leaves out; a database backup has everything. Keep the file private: workflows and settings can hold keys.
- A JSON import takes files over 1 MB, and brings back a task, goal or claw that is under another one, whatever their order in the file. When it replaces your data, it no longer empties tables that only refer to it, such as the sessions of your channels. The page says when an export or import fails.
- **Triggers and workflows can use the tools for claws, channel messages, notifications, habits, artifacts, events and Pulse.** They answered “not found”, so a schedule could not start a claw, and the text of a trigger with its own channel was not sent. The code of a custom tool and programs connected over MCP cannot start or change claws, change Pulse, or send messages, also not with the tools of a single channel such as `channel_telegram_send`.
- **A new profile can write notes.** It was allowed `create_note`, but the tool is called `add_note`, so the call was refused. Both names count now in the lists of a profile.
- A budget that the assistant gives to a claw counts. It was stored under a name that nothing read. A budget can also be taken away again in the settings of the claw; before, an empty field left it as it was.
- A schedule that starts a claw while its last run still goes on is no failure, and the history of the trigger says when a single run failed.
- **Reminders arrive.** The time of a reminder for an event or a habit was stored, but nothing looked at it, and a task could not have one from the chat. Now you are told in the web interface and over your channel, once, also after a restart. "Remind me at six to call mom" makes such a task, and the forms of tasks and events have a field for it.
- **A notification of a trigger or a workflow arrives.** That of a trigger was only written to the log, and that of a workflow showed up only in an open browser window. They now take the same way as reminders, over the first channel that works and not only Telegram. When nobody was reached, the history says so.
- The daily briefing gives the time of an event as the calendar shows it. It was wrong by the distance to UTC.
- The calendar shows events on their day. It read the day and the time from fields that the server does not send.
- Quiet hours for notifications go by the time of the server, not by UTC.
- **Webhook triggers work.** They were refused, because nothing gave them a secret, and the form asked for a path that nobody listens to. Now each has an address and a secret, which you see when you open the trigger. All actions run, not only workflows. A prompt and a workflow get what the caller sent. With such a prompt the assistant can only look things up, add something and notify you, because the text is not yours. Open and save a webhook trigger of before once.
- A tool group that is off is off for all of its tools. About 60 tools were in no group, so for example `git_stash` stayed available with the developer tools off. Turn a group on under Settings → Tool Groups if you miss a tool.
- A tool that you have blocked stays blocked also when it is a command line tool with a policy of its own.
- The Enter key no longer approves in the approval window: it could belong to a message that you were typing.
- **Workflows**: a loop that is tried again goes on where it failed, and does not repeat the steps that worked. Cancelling or a timeout also stops a loop, a sub-workflow and the pause before another try. A step that a condition and a switch both leave out is skipped. `data` is the output of the step before, also after a restart, and “first completed” takes the one that was first. A failed message to the browser or a failed read no longer turns a finished run into a failed one, and a step that is delivered twice runs once.
- A sub-workflow with an approval fails before it asks. Nobody could continue it afterwards.
- A long conversation stays within the context window. The oldest turn was kept whole even when it did not fit, and an agent with its own output limit could leave no room for the history.
- The tokens of Gemini answers are counted when they arrive after the last part of the text, and an answer that ends in several parts counts once.
- The same calendar cannot be connected twice by a double click. When an event of a calendar cannot be read, the copied events stay and the page says so.
- A schedule with a wrong part in a list or a range, for example `1-99,5`, is refused. It was saved, and ran at other times or never.
- Smaller errors in the tools: CSV files with empty quoted fields or a separator of several characters, “tomorrow” when the clocks change, the most frequent value of a list, comparing texts with repeated words, and emoji that were counted or cut as two characters.

## [0.10.0] - 2026-12-27

**Before you update**

- Move the database to PostgreSQL 18 once, with `docker compose -f docker-compose.upgrade.yml up`: see [From PostgreSQL 16 to 18](https://github.com/ownpilot/OwnPilot/blob/main/docs/DATABASE.md#113-from-postgresql-16-to-18). If you run your own PostgreSQL, there is nothing to do.
- Keep `credentials/data-encryption.key` of the data directory together with your backups. API keys in the database can only be read with it.

### Security

- **What the code of an extension may call was checked with a list of names that no tool has any more.** An extension without any permission could add tasks, read files, change settings, start claws and send messages. Now each tool needs its permission, and a tool that is not in the list is closed. The same goes for `claw_execute`. A trigger of an extension that sends a message to the assistant, or runs what the extension may not, is switched off until you switch it on.
- **API keys and logins of providers, the keys of the gateway, and the environment and headers of MCP servers are encrypted in the database** (AES-256-GCM), as the documentation said already. The first start encrypts what is stored. The key is in `credentials/data-encryption.key` of the data directory: a backup of the database needs that file, or your `OWNPILOT_ENCRYPTION_KEY`. Before you go back to an older version, start once with `OWNPILOT_DISABLE_DATA_ENCRYPTION=1`, which writes them as plain text again.
- The `ownpilot` command does not save a secret when it has another encryption key than the server, which could not read it.
- Before a claw, a soul or Pulse runs a workflow, the tools, code and requests inside it are checked against its limits. `execute_shell`, `execute_javascript` and `execute_python` count as shell commands for the limits of a claw; only the other names did.
- An action that is blocked or needs your approval could be put into a trigger, which ran it later. The check now looks at the tool inside a trigger or a workflow as well, for the chat, Pulse, claws, souls, custom tools and extensions.

### Added

- **The assistant can write and run workflows**: `create_workflow` takes a list of steps (tools, AI, approvals), and `run_workflow` gives back the result of each. You see and change them in the editor. A trigger can run a workflow on a schedule.

### Changed

- **PostgreSQL 18** is the database of the compose files and the setup scripts. An existing database has to be moved once; until then PostgreSQL 18 refuses to start and leaves the data alone. `docker-compose.upgrade.yml` does it and keeps the old data: see [From PostgreSQL 16 to 18](https://github.com/ownpilot/OwnPilot/blob/main/docs/DATABASE.md#113-from-postgresql-16-to-18). A PostgreSQL of your own can stay at 16.

### Removed

- The six extensions that came with OwnPilot (Daily Briefing, Knowledge Base, Project Tracker, Smart Search, Automation Builder, Contact Enricher). No installation could load them, and the assistant does the same with its own tools.
- **Plans**: the page, the API `/api/v1/plans` and the tools. Workflows do the same and more. Your plans are copied into workflows that are switched off. A plan that asks a question, jumps, repeats or runs another plan has no equal workflow; the server log names it. The tables stay as they are, and `/plans` leads to the workflows. A trigger that calls `execute_plan` has to be changed to the action `workflow`.

### Fixed

- **Extensions and skills could not be installed**: the database lacked a column, and the log did not say so. The nine example skills are there now, switched off. Permissions that you give an extension count at once, and stay after a restart.
- **Agents could not send each other messages**, delegate tasks or ask for a review: the database refused every message.
- Names that models often get wrong, such as `add_memory`, `web_search` or `list_events`, led to tools that do not exist.
- `ownpilot config get` and `config list` showed every setting as "(not set)".
- In a container without a volume for `/app/data`, the settings in the Config Center were lost with every update, because their encryption key was in the container. They are stored as plain text there now, with a warning in the log. The example on the website had no volume.
- **`list_tasks`, `complete_task` and `list_bookmarks` in workflows, triggers and the API** looked at files of an old version instead of your data, and failed in Docker. The old `create_task`, `create_note`, `create_bookmark` and `search_notes` are gone as well: workflows run `add_task`, `add_note`, `add_bookmark` and `list_notes` in their place, and a trigger needs the new name.
- `GET /chat/logs` gave the length of the page as `total`.
- `scripts/setup.ps1` named an image that does not exist, so it could not create the database.
- The setup scripts opened the database to the whole network, with a password that everybody can read in this repository. It listens on this computer only. A container that exists already keeps its port: remove it and run the script again.

## [0.9.0] - 2026-12-27

### Security

- **An `AUTH_TYPE` that is empty or misspelled, such as `api_key`, switched authentication off.** It means `api-key` now, with a warning in the log.
- Slack: the bot token goes only to Slack when a file of a message is downloaded. A file that is kept on another host got it too.
- A custom tool or extension without the `network` permission can no longer have a PDF, image or audio file read from a web address.
- The Config Center API and tool masked only the secrets that the current form knows. A password stored by an earlier form was returned in plain text.
- A model can no longer choose the program that the gateway runs for local speech; only the user can, in Settings.
- After a redirect to another host, a request keeps only headers that hold no secret. Before, keys in headers other than `Authorization` went along, also those of an HTTP Request node.
- A web page or a mail made for it could stop the gateway for minutes while its HTML was turned into text.
- Deleting a claw checks who owns it before it stops the claw.
- The email webhook no longer accepts a sender of a bare top-level domain, such as `admin@com`, because any other domain passed its check.
- The workflow copilot no longer sends the token or password of an HTTP Request node to the model, and an exported workflow file no longer holds them. Values that are `{{templates}}` stay. Secrets typed into headers, a body, tool arguments or variables are still in both. An imported workflow needs its secrets typed in again; the editor names the HTTP nodes.
- A workflow node whose output alias was the id of an approval node made the workflow skip that approval.
- When an approval could not be asked for, a workflow with an error handler that continues ran the nodes after it. They are skipped now.
- minimatch 11.0.12 and glob 14.0.9 close four reports of moderate severity about file patterns.
- The WebSocket no longer accepts everybody when the authentication type is `api-key` but no key is set and the server listens on the network. The HTTP API already refused. An empty `HOST`, which opens every interface, no longer counts as local.
- Pulse and the decision steps of plans now follow your autonomy settings. They ran tools without looking at blocked tools, the confirmation list or the risk level; chat, channels and triggers already did. The check is now the default of every chat agent, so other callers cannot miss it either. Where nobody can be asked, a tool that needs confirmation is refused. With the default settings Pulse can therefore no longer send email: to permit it, add `core.send_email` and `send_email` to the allowed tools on the Autonomy page.

### Changed

- Packages are at their newest releases, among them Hono 5, Nodemailer 11, puppeteer-core 26, React Flow 13 and Inquirer 10. Node.js 22 must be 22.22.2 or later.
- Sending mail refuses an address that is not valid; before, Nodemailer tried to repair it. The answer names the recipients that the mail server refused. The browser tool reports an element that is covered by another one and does not click the one on top.
- Telegram answers are always formatted as HTML; the setting "Message Parse Mode" is gone. `/clear` does the same as `/new`, and `/history` the same as `/status`.
- **`AUTH_TYPE=none` is ignored on a server on the network**, which the compose file of 0.8 set by default: anybody who reached the port owned the server. After the update the web UI asks for a password, and its setup code is in the log (`docker logs ownpilot`). Programs that call the API need `API_KEYS`.
- A new server on the network asks for its first password when you open the web UI. The setup code for it is in the server log; `BOOTSTRAP_TOKEN` still works. `JWT_SECRET` is only needed for `AUTH_TYPE=jwt`.
- `docker-compose.yml` reads settings for OwnPilot from `.env` only, no longer from the variables of your shell.
- Workflow editor: all config panels look and work the same. Every node that runs shows its result, duration and error; filter, map, merge, approval, claw and seven others showed little or nothing.
- **Cheaper long conversations** — requests now keep a stable prefix, so providers can serve most of the history from their cache. History is capped at 60K tokens and older messages are summarized automatically, in web chat, channels and autonomous agents.
- **Channels** — conversations continue after a restart, and agents get everyday tools directly and the rest through search.
- **Web search** and page reading are on by default. They are a tool group of their own now; sending HTTP requests and API calls stays off until you enable **Web & API**. Installations with saved tool groups keep their settings.
- **Model catalog** resynced from models.dev; the default model changes for 168 providers.

- **Autonomous agents** declare about 60 tools per request instead of all of them, and one-shot helpers none.
- **Pulse** is off on new installations until you turn it on. Installations where it has been running keep it on.
- **Tasks page** (Agents > Tasks) runs a one-off task as a single-shot claw. Results, costs and errors are stored, so they survive a restart.
- `POST /claws/:id/start` and `ownpilot claw start` return as soon as a single-shot claw is running instead of waiting for it to finish.

### Fixed

- **Speech with OpenAI goes on after 6 January 2027**, when OpenAI turns off its speech API with `tts-1` and `gpt-4o-mini-tts`. The default is `gpt-audio-1.5` now, a chat model that is told to read the text aloud; what it said is compared with the text. Speaking costs more with it, about $0.08 a minute.
- **Transcription with OpenAI uses `gpt-transcribe`**, because `whisper-1` ends on 26 February 2027. It gives no timestamps. Settings that name a model that ends use the new one. Servers of your own keep their models.
- **Removed the `translate_audio` tool**, whose API ends too: the assistant transcribes the audio and translates the text, into any language.
- **Image generation** uses `gpt-image-2.6-sunburst` by default.
- **Images and speech count toward costs and budgets**: they were left out, so a limit did not stop them and the usage pages did not show them. What the provider reports counts, or else the number of images, characters or seconds. The prices come from the price list of LiteLLM and are updated together with the model catalog. Behind an address of your own there is no known price, and the call is listed without a cost.
- **Stability AI**: when one of several images fails, you get the others.
- **Files in the web chat**: besides images you can attach PDF and text files, and the assistant reads them. Each file is also saved in the workspace of the conversation (`uploads/`), where the tools find the rest of a long one and files such as spreadsheets.
- **Images above about 750 KB can be sent in the web chat**: the server refused every request over 1 MB, although the page offered up to 14 MB. The same limit stopped longer voice recordings, larger extension packages and database imports.
- **The text of a file no longer names a conversation, starts a trigger or becomes a memory**, also in channels.
- **What a claw is to do next survives a restart**, whether you or the claw itself wrote it.
- **A copy of a workflow works**: it got new node ids, but templates such as `{{node_2.output}}` still named the old ones, and two branches to the same node became one.
- **Replaying a run** uses the inputs that it had then.
- **The history of a channel conversation** shows each message once, also when the answer took longer than two seconds, with the tools that the assistant used; a long one shows its latest messages.
- **Writing to a channel from the web UI** no longer renames you to "Web UI" there, and also works for Discord and Slack.
- **The assistant can search past conversations**: the search failed in every installation. It now looks for the words in the messages, whatever their language, and gives the passage that it found.
- **Deleting all conversations** deletes more than the first 10,000.
- **Answers on Discord and Slack**: they were sent as an answer to a message id that the platform does not know, and refused. Email answers stay in their thread.
- **Telegram loses no messages**: what you write while the bot is disconnected waits for the next connection, long answers are no longer cut inside their formatting, a part that Telegram refuses or slows down is sent again, and a late "tool done" cannot replace the answer.
- **Disconnecting Telegram** also works while it waits to reconnect.
- **SMS sends long answers whole**, in several messages; the rest after 1600 characters was dropped. On every channel, a long answer gets no extra blank lines.
- **Files on channels**: the assistant is told of a file that it cannot open; before, it got an empty message.
- **The file tools work in the Docker image**: the workspace is below the folder of the app there, and the protection of the app's own files refused all of it.
- **The assistant cannot install extensions for itself**: it could write one into the folder of the workspace from which they are loaded at startup. Extensions and custom tools can no longer write files through the download, PDF, image and audio tools.
- **Git, the compiler, the shell and the package manager run in the workspace**: the git tools accepted a repository anywhere on the computer, and the others ran in the folder of the gateway. Extensions and custom tools need the filesystem permission to read PDF, image and audio files, to search files and to read a repository.
- **A file in the workspace cannot become a command**: the file tools cannot open `.git`, whose settings can run programs, and on Windows a `git.exe` or `npm.cmd` in the workspace is no longer started in place of the real one. `compile_code` takes only plain arguments, and none that runs another program.
- **PDF tools work**: `read_pdf`, `create_pdf` and `get_pdf_info` needed packages that were never installed, and `read_pdf` reported success without any text. It reads page ranges, long documents in parts, and the fields of forms. `create_pdf` writes Markdown with headings, lists and tables, in Turkish and other European languages.
- **Files in channels**: the assistant reads the text of PDF and text files that you send, up to about 40,000 characters. Files, images and voice messages on Discord and Slack are downloaded; before, the assistant saw only their names, and Slack messages with a file were ignored. Slack needs the permission `files:read` for it.
- **Costs and budgets** used a price list from January before the synced catalog, and took "gpt-5.5-pro" for "gpt-5". 27 current models had a wrong price; that one was counted at a 24th of its cost, so a budget did not stop it. It also hid the lower price of cached tokens for OpenAI. The catalog is the only source now. Costs that were recorded before stay as they are.
- **`/model` in channels** finds the provider of every current model. The old list had no current Claude model, so the name went to the provider that was in use.
- **"Context is full" in channels** took every model that was not in the old list for one with 128K tokens.
- **Image generation**: the default model was `dall-e-3`, which OpenAI switched off in May 2026. The default is a current GPT Image model. fal.ai, Replicate and Stability AI get requests in the form that they document today. The image is stored with the extension of its real format. `size` is now square, portrait or landscape.
- **Images from a URL** were not seen by Gemini, which described them anyway. The gateway downloads them now, and converts formats that vision models do not take. A resized photo of a phone is no longer turned.
- **Speech**: ElevenLabs used a model that it removed and voice names that it does not have. Without an audio service the key of an Anthropic or Google provider was used for speech and failed; the OpenAI provider is used then, if there is one. `split_audio` can change the format and no longer counts parts of an earlier run. `get_audio_info` tells the duration. The models and the voice can be set in Config Center → Audio Service.
- **Mail tools use the right mail**: `read_email` and `reply_email` took the id of a mail for its position in the folder. In a mailbox where a mail was ever deleted they opened another mail and answered another person. The filters of `list_emails` and `search_emails` had the same fault.
- **Sending mail with the default settings**: port 587 with encryption switched on failed with "wrong version number". Ports 25 and 587 now use STARTTLS.
- **Mail tools**: text in other charsets, nested mails and HTML mails are readable; attachments are named and can be saved; `reply_email` follows Reply-To, keeps the conversation and works in every folder; "sent", "trash" and similar names find the folder in any language; `delete_email` reports a move to the trash that failed. A connection that breaks no longer stops the gateway.
- **SMTP and IMAP settings** had three definitions with different field names, so a password entered in one form could be unknown to the tools. There is one now, and entries of the earlier form still work.
- **Image, audio and mail tools keep to the workspace**: `analyze_image` and `translate_audio` sent any image or audio file of the computer to the provider, and `generate_image` could write anywhere. All of them now also find relative paths in the workspace of the chat or claw.
- **The assistant answers for the dates you ask about**: when it looked up expenses, it left out the dates and answered for all of them. It also checks what it saves, and an export has all expenses instead of the first 100.
- **Expenses in different currencies are no longer added up** in totals, averages and charts. A click on a month from January to September shows that month.
- **Removed the `parse_receipt` tool**, which never read a receipt: send the photo to the assistant instead.
- **Claws that wait for you keep waiting after a restart**: one that asked for approval either ran on without it or could no longer be approved. A claw that has used up its cycles of the hour goes on with the next one also after a restart, a deleted claw never runs again, and a failed database write no longer blocks a claw.
- **A claw's budget includes cycles that were stopped or timed out**; their model calls were billed but not counted.
- **A WhatsApp message you write to somebody else is never taken for one to the assistant**; it could be when WhatsApp named the chat by an internal ID.
- **WhatsApp reads disappearing messages and documents with a caption**, which it ignored, and knows your own chat when WhatsApp names it by an internal ID only. It keeps trying to connect after a long outage, and disconnecting while it connects works.
- **Removed the endpoints for messages and history of WhatsApp groups**: group messages are never stored, so they had nothing to return.
- **Malformed requests get a 400** instead of a 500, or of being saved, in all routes that read a request body.
- **Reasoning no longer ends up in the answer**: when a model writes it as `<think>` text, it stayed in the chat before a tool call, in answers without streaming, and when it was cut off.
- **Tool calls that run side by side show their own results**: two calls of the same tool could show each other's result and duration.
- **The model and provider lists open without a pause**: they asked the database once per provider, and started a process for each AI command-line tool, which stopped the whole gateway for about a second.
- **Providers you added yourself, and aggregators, are reached at their own address**; their models were offered but could not be used.
- **A provider you signed in to counts as configured**, and three provider endpoints no longer report every provider as configured.
- **Event data no longer overrides what a trigger is configured to do**: a field of the trigger's action, such as the workflow or tool to run, wins over a field of the same name in the event.
- **A trigger fired by hand does not run twice at the same time**.
- **Approvals**: a remembered approval no longer covers an action at the highest risk, and a blocked action stays blocked when it is also in the allowed list.
- **Workflow API**: a run without a body is refused when inputs are required, and a run log is only found under its own workflow.
- **Channels**: a failed Slack or Discord connection leaves nothing running; Telegram downloads have a time limit and stop early when the file is too large.
- **Skills whose requirements are not met** no longer reach the prompt when selected for a request.
- **Local code execution says when the time was up**: a second timer could end the process first, and the result then gave no reason.
- Settings > Providers: the base URL and the provider type you set are used for every model call. They were stored and shown, but requests went to the address in the catalog. **Check your providers:** a base URL that was saved earlier takes effect now. If it cannot be read, the call fails instead of going to the provider itself, and a private address needs `OWNPILOT_ALLOW_LOCAL_LLM_URL=true`.
- The search in memories and the CLI bot use the base URL of the OpenAI provider as well. An OpenAI key of its own in the Config Center keeps its own address.
- The gateway no longer tries the API keys from its environment at every start.
- A chat answer that was delivered is no longer replaced by an error message, and the end of a workflow run is shown when its last event has no line break.
- A provider that is turned off no longer shows up in the model selection and is not picked as the default. What names it, such as a claw or a trigger, still works.
- Natural-language schedules and the skills a claw learns work with a local provider. They sent the request to OpenAI.
- Voice replies and transcription with the default provider use the right address; it had `/v1` twice.
- Providers with a login instead of an API key also work for workflows, image analysis, the workflow copilot and extension generation.
- Edit Model: clearing a field brings the default of the model back; it silently kept the old value. Saving stores only what you changed, so prices and limits you did not touch keep following the model catalog.
- **Discover models** adds only models that are not known yet. It reset the prices, limits and on/off state of all others, also of built-in models, to guessed values (32K context, price 0).
- Clearing the monthly cost of a subscription provider works.
- Channels answer only their owner: `/clear` no longer replies to others, and an internal error no longer sends a message to a group or to a stranger.
- A group message that a channel delivers twice is shown once.
- While the database is down, the gateway no longer sends it a query for every price or limit it looks up.
- A single-shot claw that was paused, or that asked for a decision, was marked as completed. It stays paused now, and runs when you resume it or answer; it used to say `Running` forever without doing anything.
- Widgets in a code block that is not closed yet stay as they are, and an apostrophe in the data of a widget no longer breaks it.
- Claws page: the buttons for the number of LLM slots work. They sent their request to the wrong address.
- Claws page: selecting a card with its checkbox no longer opens it, and a key press on a button of a row no longer does either. The list can deny an escalation, a paused claw can be stopped, and the actions of the list can be reached with the keyboard and on touch screens.
- A cloned claw keeps the limits and the priority of the original. A bulk action that failed for some claws says so.
- A Claw node of a workflow that waits for its agent ends when the agent does. It waited forever in every mode but single-shot.
- A workflow step that finishes after its run was cancelled no longer changes the result of the run.
- An HTTP Request node stops reading an answer that is too large, also when the server does not say how large it is.
- An agent that was being built while its settings changed is not kept with the old settings.
- Workflow editor: adding a node can be undone, and an HTTP Request node made by the copilot shows its authentication.
- Live updates work when you open a server that asks for a login by its LAN address, its domain or another published port, without `WS_ALLOWED_ORIGINS`.
- The first start with Docker works (#122). `docker-compose.yml` needs only a `POSTGRES_PASSWORD`, passes every setting of `.env` on, no longer turns authentication off, and no longer depends on the file permissions of the checkout.
- Applying an answer of the workflow copilot no longer removes API keys, tokens and the maximum response size from the nodes. A node that now calls another host or provider, or a host that comes from a template, does not get the old secret; the editor names the HTTP nodes that need theirs again, and the copilot cannot replace a token or password that it cannot see; change those in the panel. Applying, importing or using a template can be undone, and a template asks before it replaces your nodes.
- Workflow editor: a tool test run or a late list of models no longer overwrites what was typed in the meantime.
- Workflow editor: selecting another approval, claw or sub-workflow node kept the values of the previous one, and typing wrote them into the new node.
- Workflow editor: undo takes back a whole edit of a field instead of one letter.
- A widget with an apostrophe in cut off data, or with other attributes after its data, is drawn, and sent to channels as text, instead of showing up as a raw tag.
- A long message with many broken widget tags is read in under a second; it could block the gateway for minutes.
- A cut off table widget with a header such as `Price (USD` can no longer make the answer fail.
- A `cards` widget with a title lost its cards, and a `key_value` widget with an extra field lost its rows.
- Workflows run much faster: a step starts at once instead of waiting up to a second for the queue. A workflow of five short steps took 5.2 seconds and now takes 0.2.
- The retries and the timeout of a workflow node work. They were ignored for most nodes.
- A dry run of a workflow shows a result for every node and changes nothing. It showed most nodes not at all.
- A loop in a workflow runs its body only once per item. It ran the body once more after the loop, and the workflow ended as failed. Every node type works in a loop now, except an approval, which is refused with a clear error.
- A workflow that waits for an approval, or that a restart interrupted, still has its inputs when it goes on. An approval is asked for after the nodes beside it are done.
- After a restart, interrupted workflows go on with every node type; the node that was running runs again. Dry runs, nested runs and runs older than a day are marked as failed instead.
- A sub-workflow gets the values of its input mapping.
- Text that starts and ends with a template, such as `{{a}} {{b}}`, is filled in. It stayed empty.
- These settings work from a `.env` file as well: `WS_ALLOWED_ORIGINS`, and `CORS_ORIGINS` for the WebSocket, `TRUSTED_PROXY`, `TRUSTED_PROXY_IPS`, `JWT_MAX_TOKEN_AGE`, `JWT_CLOCK_TOLERANCE_SEC`, `PUBLIC_BASE_URL`, `UI_PORT`, `DB_KEEPALIVE` and `DB_BACKUP_TIMEOUT_MS`. The file was read after they had been looked up, so only real environment variables counted, as Docker sets them. With `ownpilot start` this holds for the `.env` of the current folder. Check your `.env` for old values.
- Outside production, the UI on `UI_PORT` of the same computer may call the HTTP API from its own address, as `.env.example` says, and with `CORS_ORIGINS` set it may still open the WebSocket. Before, no other origin than those in `CORS_ORIGINS` could.
- The gateway ends within 15 seconds when a service hangs while it stops.
- Pages that waited for events the gateway never sent now refresh by themselves: the dashboard, the statistics panel and a running plan after a tool has run, pending approvals when one is added or decided, the Teams page after a heartbeat, the list of claws when one is created or removed, the count of busy model slots, and memories and goals after Pulse changed them. The live output of a claw's panel stayed empty, and its reports arrived without title and summary.
- `ownpilot claw watch` works. The gateway refused every connection because the command named no origin, and the command ended without a word. It now also says so when the gateway closes the connection.
- The web UI can open its live connection when the gateway serves it without `PORT` being set, for example after `ownpilot start --port`. The gateway knew its own address from `PORT` only; it now goes by the port the connection came in on.
- A CLI command that fails prints its error in one line and exits with 1, instead of a stack trace.
- `ownpilot start` starts the whole gateway. It had a startup of its own that left out most services, so chat, memories, goals, tools and channels answered with an error and there was no WebSocket. `ownpilot server` is now another name for it. Without authentication and without `--host` or `HOST` it listens on this computer only, and in production it refuses to open such a server to the network; before, it opened an unprotected port on every interface. The `--no-bot` option, which did nothing, is gone.
- A message sent to a web conversation while an answer is still running now waits for its turn. It failed with "Agent is already processing a request", or the answers were saved in the wrong order and the first question twice.
- Decision steps of plans no longer run inside the last channel conversation; they use an agent of their own.
- Channels are for the owner only, everywhere. `ownpilot bot` answered anyone on Telegram when started without `--users`, in one shared conversation; it now answers the paired owner, or refuses to start. The Telegram channel no longer reacts to other people's commands, stores their files, or lets them press an approval button in a group.
- `ownpilot bot` ignored the spending limits.
- The claw stop condition `on_report` never fired.
- Autonomy settings (level, allowed and blocked tools, budget) were lost at every restart, so a blocked tool became allowed again. "Reset to defaults" reset nothing.
- The owner of a channel such as Telegram was told to wait for an admin's approval, although they had paired it with `/connect`.
- Spending limits were lost at every restart, and so was the amount already spent, so a monthly limit started from zero again. Costs > Budget can now also remove a limit and stop model calls when one is reached; before, it only warned. The limit and the spend cover every model call: before, only chat was counted, so agents, triggers, heartbeats and workflows spent money that no limit saw.
- The workflow Data Store node forgot its values at every restart, and dropped a whole namespace when it was full. Values are now stored in the database, and a full store reports an error.
- Pulse settings were not saved either, and Pulse switched itself back on at every start.
- A chat reloaded into a new agent lost its workspace and code execution instructions.
- Pulse called the model on every run while a signal such as a stale goal lasted. It now does so once a day for the same signals.
- Without a configured model, requests fall back to the provider's catalog default instead of GPT-4o.
- "AI assist" for claw missions never showed its suggestion and left a chat in the history each time.
- WebChat messages were never saved to the channel inbox.
- `MEMORY_SALT` is no longer required in production; nothing used it.
- Documentation claimed encrypted memories, PII redaction and plugin isolation. Only credentials in the Config Center are encrypted, redaction and isolation are not wired in, and prompts go to the AI provider you choose.

### Removed

- The WebSocket messages `chat:*`, `channel:*`, `workspace:*`, `agent:*` and `tool:cancel` that a client could send. No client sent them, and most only pretended: `chat:stop` stopped nothing and `workspace:create` created nothing. They are answered with `UNKNOWN_EVENT` now. Chat goes through `POST /api/v1/chat`, channels through `/api/v1/channels`.
- The in-memory workspace service (`getWorkspaceService` in core). Nothing used it; file and container workspaces are not affected.
- The old task scheduler, about 1,600 lines. Nothing could add a task to it, and only the broken `ownpilot server` started it. Scheduled work runs on triggers.
- The second chat path that ran without the message pipeline, and the request tracing that only it used. The pipeline is always present, so nothing reached them.
- Code that nothing used, about 15,000 lines without its tests: the plugin marketplace and plugin isolation, the vault, keychain and credential stores (`@ownpilot/core/crypto`, `/credentials`), the encrypted memory store, a second permission system, the unused channel pipeline and adapters, the PII redactor, a second rate limiter and the old CLI tunnel command. `@ownpilot/core` no longer has the `./crypto`, `./credentials`, `./assistant`, `./plugin` and `./gateway` sub-paths. The README, the security page and the guides described some of it as if it were active; they now say what really runs.
- Letting other people use your channels: join codes, verification tokens, approval codes and approve/deny. None of it worked, since only the owner ever gets an answer. API routes removed: `/channels/dm-pairing/*`, and under `/channels/auth`: `generate-token`, `status`, `users/:id/approve`, `users/:id/unverify`, and block/unblock by platform (use `users/:id/block` and `users/:id/unblock`). The tables `dm_pairing_requests` and `channel_verification_tokens` stay, unused.
- `@ownpilot/core` exports that nothing used: `AgentOrchestrator`, `AgentBuilder`, `MultiAgentOrchestrator`, `CodeGenerator`, `ProviderRouter`, `PROVIDER_PRESETS`, `CrewManager`, the memory oversight tools and the `@ownpilot/core/data-gateway` entry point.
- **Breaking:** the `/agentic` API, the `ownpilot agentic` command and the `@ownpilot/core/agentic` entry point. Use a single-shot claw instead: `POST /claws` with `mode: "single-shot"`, then `POST /claws/:id/start`. The daily briefing no longer lists agentic executions.

### Security

- **Sandbox memory limits enforced** — dynamic tools and LLM-generated agentic/trigger code can run on a Worker-thread sandbox that enforces `maxMemory` (the in-process vm path could not). Opt in per-tool with `OWNPILOT_TOOL_SANDBOX=worker`.
- **WebSocket auth source fixed** — `/ws` now uses the same resolved API keys as the HTTP API; previously gateway keys configured via the UI/DB left the WebSocket open while HTTP was protected.
- **No-password warning** — the gateway now warns loudly at startup when an API key / JWT is configured but no UI password is set (the web UI / WebSocket otherwise run as the implicitly-authenticated owner).
- **Health endpoint gating** — `/health/sandbox*` and `/health/tool-dependencies` (host disclosure + state-mutating POSTs) now require authentication; liveness/readiness probes stay public.
- **Extension host access gated** — an extension manifest can no longer opt out of the sandbox (`runtime.sandbox:'none'` → host fs/exec) without `OWNPILOT_ENABLE_EXTENSION_HOST_ACCESS=true`.
- **MCP serve gating** — tools called over the MCP serve surface now run as a non-interactive source (approval-required tools are blocked, not auto-passed), and `batch_use_tool` now enforces per-call permissions.
- **Coding-agent cwd** — coding agents are confined to the workspace root by default (`OWNPILOT_CODING_AGENT_ANY_DIR=true` to allow any directory); the Windows `cmd.exe` launch path no longer lets prompt/arg metacharacters inject.
- **Autonomous tool gates** — soul-heartbeat and Claw tool calls are now always gated; policy-less claws block destructive actions + self-modification by default, and soul `blockedActions`/`allowedActions` are enforced (were prompt-only).
- **SSRF hardening** — the embedding and openai-compatible LLM-provider fetches are SSRF-guarded (private/internal hosts blocked; `OWNPILOT_ALLOW_LOCAL_EMBEDDING_URL` / `OWNPILOT_ALLOW_LOCAL_LLM_URL` to allow local models). The `config_set_entry` AI tool can no longer point a service URL field at a private address.
- **Opt-in strict `callTool`** — `OWNPILOT_STRICT_CALLTOOL=true` makes custom/extension `utils.callTool` default-deny (read-only + permissioned tools only).
- **Workflow hardening** — the jobified node path rejects unknown node types instead of falling through to the tool executor; sub-workflow recursion depth is capped.
- **CLI** — warns when an API key / JWT would be sent in cleartext to a non-loopback `http://` gateway; the tunnel wizard no longer echoes the Basic-Auth password to stdout.

### Fixed

- Streaming: forward per-tool-call `index` in the openai-compatible provider (parallel tool calls could be corrupted); flush the final SSE line on a newline-less EOF.
- Custom-data: filtered record queries used integer literals instead of bound `$N` placeholders and always returned zero rows.

## [0.8.3] - 2026-06-23

### Security

- **Authenticated the entire `/api/v2/*` API surface (CWE-306)** — the auth and UI-session middleware were scoped to `/api/v1/*`, while the v2 router mounts the same handlers at `/api/v2/*`, leaving the full v2 API (memories, config/credentials, chat, claws/agentic, coding-agents, MCP, extensions, browser) reachable without credentials when the gateway is network-exposed. Broadened both middlewares to `/api/*`; the unprefixed `/health` route stays public. (#105)
- **SSRF: web tools re-validate every redirect hop** — `http_request`, `fetch_web_page`, `call_json_api`, and `download_file` now follow redirects manually via a new `safeFetch()` that checks each hop against the private-IP/metadata block-list, instead of validating only the final URL. (#105)
- **XSS: `FileWidget` download URL is protocol-gated** — LLM/tool-controlled file URLs pass through a new `safeDownloadHref()` (allows http/https/blob and same-origin relative paths; rejects `javascript:`/`data:`/`vbscript:`/`file:` and control-char smuggling), so a malicious URL can no longer execute on click. (#106)
- **Additional hardening** — expense amount validation (rejects NaN/Infinity/negative on create and update), session cookie `Secure` forced under `HTTPS_ONLY`, prototype-pollution-safe SKILL.md frontmatter parsing (`__proto__`/`constructor`/`prototype` skipped), shell-less migration spawn on Windows, unified `ADMIN_API_KEY` (with `ADMIN_KEY` fallback), least-privilege `release.yml` token, pinned dev-image pnpm, and a new "Deployment Hardening" section in `SECURITY.md`. (#105)
- **Dependencies** — patched undici 8.0.0 → 8.5.0, nodemailer 8 → 9.0.1, dompurify 3.4.0 → 3.4.11.

### Added

- Agentic cancellation propagation: `DispatchResult` now has `cancelled?: boolean` field.
  `dispatch()` does a pre-flight abort check — returns `{ cancelled: true }` immediately
  if the AbortSignal is already aborted before starting any work.
  WebSocket events emit `agentic.step.fail` with `cancelled: true` on pre-flight abort.
- Added 3 cancellation tests to `agentic-executor.test.ts` (pre-flight abort, WS event, normal dispatch).
- `dispatchDirectLlm` now populates `costUsd` and `tokensUsed` in `DispatchResult`
  by extracting usage from `CompletionResponse` and computing cost via `calculateCost()`.
- Real-VM integration test for agentic `sandbox_code` (runs the actual core sandbox
  through `dispatchSandbox`, not a mock) and 13 tests for the secure-memory encryption
  primitives (`encryption.ts`) — both previously uncovered.

### Fixed

- **Claw lifecycle wired into server boot/shutdown** — `ClawManager.start()` was never
  invoked, so `autoStart` claws never started and running claws never resumed after a
  restart; `stop()` (graceful session persist) was a dead no-op. Now started after the
  Autonomy Engine and stopped (awaited) in `gracefulShutdown`.
- **Plan `parallel`/`loop` steps now enforce the tool permission gate** — they called
  `executeTool` without an execution context, bypassing the tool-group, CLI-policy, and
  custom-tool-approval checks the `tool_call` step enforces.
- **Agentic `dispatchTool` now enforces the tool permission gate** (same class as the
  plan fix; the `tool_catalog` step previously bypassed it).
- **Agentic executor now uses the correct single-tenant owner** (`LOCAL_OWNER_ID`)
  instead of a stray `'local'` — agentic-dispatched claws/workflows could not find
  resources owned by `default`, and triggers were created orphaned.
- **Agentic `sandbox_code` now honors Execution Security settings** (master switch +
  `execute_javascript`/`execute_python` category) — it previously ran code regardless.
- **Agentic `sandbox_code` now actually executes the submitted code** — an
  `as unknown as` cast inverted `runInSandbox`'s `(pluginId, code, options)` signature,
  so the code was passed as the pluginId and never ran.
- **Core `AgenticOrchestrator` preserves a `cancelled` status** — the post-run status
  recompute clobbered a mid-execution cancel (and `escalated`) to
  `completed`/`partially_completed`.
- **Core `AgenticOrchestrator` records the executor's real cost** instead of a per-kind
  estimate (`dispatchStep` dropped the reported `costUsd`).
- **Bounded the `AgenticOrchestrator` shared execution store** — a process-wide static
  Map that grew unbounded; capped to the most recent 500 executions.

> **Theme**: Break up oversized files, harden type safety, expand test coverage.
> Target: no public API changes — all splits preserve barrel re-exports.
> See `refactor-next.md` §2 for full dependency graphs and rollout plan.

### Phase 2A — Large file splits (6 targets)

Each split leaves a thin re-export so all call sites work unchanged.

- [x] `services/claw/manager.ts` (1739→30 LOC barrel) — split into `manager/` sub-directory:
      `manager/constants.ts`, `manager/events.ts`, `manager/singleton.ts`, `manager/manager.ts`.
      Backward-compatible barrel re-exports all public exports.
- [x] `services/workflow/workflow-service.ts` (1704→1068 LOC) — extracted `workflow-dispatch.ts`
      (717 LOC) with dispatchNode, executeWithRetryAndTimeout, helpers, and ApprovalPauseError.
      Uses DispatchCallbacks interface for sub-workflow recursion.
- [x] `services/agent/service.ts` (1200→806 LOC) — extracted `agent-session-info.ts` and
      `agent-context.ts` (394 LOC). Breaking circular deps by extracting getSessionInfo first.
- [--] `services/tool/templates.ts` (914 LOC) — skipped: pure data file (single exported array
  of static template definitions). No logic to extract; splitting would scatter data with
  no architectural benefit.
- [ ] `services/claw/runner.ts` (895 LOC) — deferred: 7 prompt-building methods deeply coupled
      to instance state (config, runtime, session). Extraction creates large context objects
      with marginal benefit.
- [x] `db/repositories/workflows/index.ts` (959→~485 LOC) — extracted `workflow-types.ts`
      (515 LOC) with all domain types, node data variants, row types, and row mappers.
      Barrel re-exports all types unchanged; consumers can now import types without loading
      the full repository class.

**Progress**: 5 targets complete (−3213 LOC), 1 skipped, 1 deferred.
**Exit criteria**: No file > 800 LOC in `gateway/src/services/` and `gateway/src/db/repositories/`.

### Phase 2B — Barrel export cleanup

- [x] Added sub-path exports to `core/package.json`: `@ownpilot/core/services/claw`,
      `@ownpilot/core/services/coding-agent`, `@ownpilot/core/services/registry`.
- [x] Added ESLint `no-restricted-imports` rule flagging claw/coding-agent symbol imports
      from bare `@ownpilot/core/services` (105 warnings → migration enforced per-file via
      pre-commit hook).
- [x] Migrated all flagged files to narrow sub-paths — gateway `no-restricted-imports`
      warnings 82 → 0 (claw + coding-agent symbols now import from
      `@ownpilot/core/services/{claw,coding-agent}`); `detect-mock-mismatch` clean.
- [ ] Split `core/agent/tools/index.ts` (34 exports) into category sub-barrels.

### Type safety hardening

- [x] **False positive resolved**: The flagged "4 eval() calls in production" were all
      `page.$eval()` (Puppeteer DOM API) — not JavaScript's `eval()`. All real eval() usage
      is correctly blocked by the security layer (`code-validator.ts`, `code-analyzer.ts`).
      Updated `refactor-next.md` §0 accordingly.
- [~] Audited `as unknown as` casts in production source — found one function-signature
  inverting cast (agentic `runInSandbox`, fixed; see Fixed above); no other
  signature-inverting `as unknown as (fn)` casts remain. Remaining casts are ordinary
  object/type narrowing.
- [x] Audited `as any` in production source — 5 occurrences, at the ≤5 target. All
      justified: ESM↔CJS default-interop (`pdf-parse`, `DOMPurify`) and a
      `crypto.randomUUID` global polyfill (`ui/main.tsx`). No unsafe casts to remove.
- [x] Audited TODO/FIXME in production source — not actionable defects. The 3 literal
      markers are an "out of scope for this MVP" note (`acp/acp-server.ts`) and TODO/FIXME
      _strings_ inside a `.claw` scaffold template (`manager-helpers.ts`) and a copilot
      prompt that teaches the agent to grep for them. Same false-positive class as the
      eval() item above.

### Test coverage expansion

- [x] Added 63 tests across 9 new test files for previously untested services:
      `manager-failure.ts`, `manager-helpers.ts`, `retention-service.ts`, `provider/health.ts`,
      `usage-tracking.ts`, `manager-task-plan.ts`, `llm/semaphore.ts`, `metric/service.ts`,
      `shutdown-cleanup.ts`.
- [ ] Add tests for remaining untested gateway services (refactor-next.md Appendix A).
- [ ] Add integration test suite for agent → tool → LLM → response pipeline.

### Agentic Capability Layer hardening

- [x] Added 28 integration tests for AgenticGatewayExecutor dispatch covering:
      claw (persistent, single-shot, chat agent fallback, system prompt, error propagation),
      workflow (executeWorkflow params, failure propagation), coding-agent (runTask, defaults,
      failure propagation), trigger (scheduled/interval, event, condition, continuous Claw,
      one-shot fallback), tool_catalog (executeTool params, error propagation), sandbox_code,
      unknown executor kind, singleton access, event emission (start/complete/fail).
- [x] Add cancellation propagation through AgenticOrchestrator → step executors
      (pre-flight abort check implemented; co-operative mid-execution cancellation
      can be wired up when executor methods add signal checking)
- [x] Add cost tracking to DispatchResult
      (`dispatchDirectLlm` now populates `costUsd` and `tokensUsed` from
      `CompletionResponse.usage` via `calculateCost()`)
- [ ] WebSocket event delivery verification tests

## [0.7.3] - 2026-06-16

### Security

- **Resolved all production dependency vulnerabilities.** Bumped 6 vulnerable dependencies via pnpm overrides: hono 4.12.21 → 4.12.25 (CORS wildcard reflection, Windows path traversal, Lambda cookie/header issues), ws → ≥8.21.0 (memory exhaustion DoS), form-data → ≥4.0.6 (CRLF injection), protobufjs → ≥8.6.0 (DoS via unbounded Any expansion), nodemailer → ≥8.0.9 (CRLF header injection), dompurify → ≥3.4.9 (multiple XSS bypasses). Also bumped @babel/core to ≥7.29.6 (arbitrary file read via sourceMappingURL) and removed a stale vite 7.3.3 override that caused 19 phantom Dependabot alerts. `pnpm audit` now reports 0 vulnerabilities.

### Fixed

- **Dashboard AI briefing tests** now match the 5-argument `getOrCreateChatAgent` signature (includes `conversationId` for briefing isolation).
- **Rate limit middleware tests** now set `TRUSTED_PROXY=true` + `TRUSTED_PROXY_IPS` via `vi.hoisted()` so the rate-limit code path is exercised instead of short-circuited for local/direct connections.
- **Workflow notification test** replaced `vi.doMock` with a top-level `vi.mock` — the dynamic import of `ws/server.js` was cached from prior tests, so `vi.doMock` never intercepted it.

### Changed

- **Synced 18 provider catalogs** from models.dev (new models: Kimi K2.7 Code, GLM-5.2, Gemma 4 E4B/E2B, MiniMax M3, Nemotron 3 Ultra, Grok Build 0.1; default rotations, price corrections, capability metadata, delisted models).

### Styles

- **Applied Prettier formatting** to 22 unformatted files across the agentic layer (core, gateway, cli, ui) and related dashboard/UI files.

## [0.7.2] - 2026-06-05

### Fixed

- **Plan cancellation is now prompt during parallel wave execution.** When every concurrency slot was full of slow steps, a cancelled plan kept spinning the `maxConcurrent` slot-wait until a step happened to finish — the wave-top abort check couldn't fire while the inner scheduling loop held control. The slot-wait (and the step-scheduling loop) now re-check `signal.aborted` and stop scheduling new steps immediately. Already-scheduled steps are still awaited via `Promise.all` before the abort is surfaced, so no in-flight promise is orphaned (which would otherwise become an unhandled rejection).

## [0.7.1] - 2026-06-05

### Fixed

- **Job-queue worker no longer leaks unhandled promise rejections on DB errors.** `JobQueueService` runs `executeJob` and `pollWorker` fire-and-forget from three callsites; only `pollAll` isolated rejections (via `allSettled`). A transient DB failure while finalizing a job (`repo.complete`/`repo.fail`) or claiming one (`repo.claimJob`) therefore surfaced as an unhandled rejection — a misleading "Unhandled Promise Rejection" log with no job context. `executeJob` now swallows + logs its own persistence errors (never rejects), and the immediate-start and per-job re-poll go through a `safePoll` wrapper that catches `pollWorker` rejections. The worker still frees the slot and re-polls in every case.

## [0.7.0] - 2026-06-05

### Added

- **Personal memory now has an always-on retention schedule.** Previously, personal-memory decay and cleanup ran only via manual REST calls or user-enabled triggers — there was no default daily enforcement (unlike the autonomous Claw runtime, which already trims its own tables daily). A new daily scheduler runs importance decay + dead-memory cleanup automatically. It is pure hygiene — no LLM calls, no conversation extraction, no semantic consolidation — and only removes already-dead entries (importance below 0.1, older than 90 days, and untouched for 90 days), so it runs by default while the LLM-driven `memory_extract` / `memory_consolidate` triggers stay opt-in. Cleanup (an idempotent delete) runs on startup and daily; the compounding decay step runs only on the daily tick, so it stays independent of how often the process restarts.

### Fixed

- **UI shipped unstyled when the Tailwind native scanner fell back to WASM.** Tailwind v4 scans sources with the native `@tailwindcss/oxide` addon; when its platform binary fails to load (a corrupt `@tailwindcss/oxide-win32-x64-msvc` install — missing `package.json` — on Windows), oxide silently falls back to its WASM build, which scans nothing and emits a utility-less ~13 KB stylesheet instead of ~250 KB, with no error. A new build-only `css-size-guard` Vite plugin now **fails the build** if total emitted CSS is under 80 KB, so this can never silently ship (including in Docker images) again.
- **Skills uninstall now hard-deletes files from disk.** Skills were stored both as a `user_extensions` row and as files in a scanned directory; uninstall only removed the row, so the boot scan re-imported them. Managed/personal/workspace-tier skills now have their directory removed on uninstall (bundled skills stay marker-only).
- **Compiled `vite.config` no longer shadows the source.** `tsconfig.node.json` was emitting `vite.config.js`/`.d.ts` next to the source and both were committed; Vite resolves `.js` before `.ts`, so `pnpm dev` silently loaded the stale compiled config. The emit is redirected to a cache dir and the artifacts are gitignored — `vite.config.ts` is now the single source for both dev and build.

### Changed

- **Maintainability sweep (internal, no behavior change).** A Knip-driven pass removed 15 unused files, 4 dead functions, and a long tail of unused type/value exports across core, cli, gateway, ui, and the website; `knip.json` was made accurate across all workspaces (unused-files 63 → 0). Two genuine runtime import cycles were broken in core (costs, plugins). Several oversized files were split into focused co-located modules — `ChatPage`, `TemplateGallery` (1379 → 122 lines), `CodingAgentsPage`, `McpServersPage` (1425 → 1089), `SystemPage`, and `ProfilePage` (1641 → ~1270) — extracting pure data, constants, URL-safety helpers (with new tests), and self-contained presentational components.

## [0.6.0] - 2026-06-04

### Security

A sustained hardening campaign (manual audits 2026-05-30 → 2026-06-04) across all four packages. Highlights:

- **Core sandbox host-Function RCE escape closed.** A second escape path (beyond the 0.5.1 constructor-chain fix) let sandboxed code reach the host `Function` constructor; now blocked at both the context-injection and code-validator layers.
- **Critical RCE + High findings remediated** from the 2026-06-01 scan (CI actions pinned to commit SHAs, OpenAPI docs disabled in production by default, persisted error-stack length capped, dev UI container hardened).
- **IDOR sweep.** Owner-scoping enforced on previously-unscoped endpoints: notification send + preferences, CLI providers `PUT`/`DELETE`/`test`, channel-user management (`approve`/`block`/`unblock`/`unverify`/`delete`), plus IDOR-004 through IDOR-019. The single-user `default` owner guard no longer 401-loops legitimate access.
- **SSRF.** Sandbox network `fetch` now defaults to an SSRF-safe wrapper instead of raw `globalThis.fetch`; IPv4-mapped IPv6 addresses are treated as private; RSS feed fetches routed through `safeFetch` to close a redirect-based SSRF.
- **Filesystem sandbox.** Scoped-fs workspace jail resolves symlinks (including for non-existent paths); PDF and image tool I/O confined to the workspace; local-executor output bounded during streaming.
- **Channels.** `/connect` single-use tokens claimed atomically (TOCTOU); redelivered inbound webhooks deduplicated before paid AI routing; bridge filter patterns rejected when ReDoS-prone; Telegram tool-approval clicks must originate from the prompt's own chat; pairing key no longer disclosed to unclaimed-bot messagers; Discord/Slack/Matrix `connect()` guarded against double-connect handle leaks.
- **Auth / transport.** WebSocket auth key-length timing side-channel closed (timing-safe compare); password-change cutoff enforced on the session cache-hit path; WS self-origins forced to HTTPS with a production origin warning.
- **Coding agents / CLI.** Gateway secrets no longer leak into spawned CLI environments (both `child_process` and Claude Code SDK paths); Windows `cmd.exe` arguments escaped to prevent command injection.
- **Privacy.** PII detector match loop guarded against infinite loops; overlapping matches coalesced so redaction can't leak through gaps.
- **Plugins / skills.** Isolated-fetch response size cap enforced while streaming; npm skill installer redirects capped to prevent infinite recursion; a loud warning is emitted when a signed manifest is verified without an integrity check.
- **Budget.** Pre-spend enforcement added on the chat route (BUDGET-001/002); soul monthly budget cap now enforced (previously only the daily cap was).

## [0.7.4] - 2026-06-17

### Phase 2A — Large file splits

Substantial structural refactoring. All splits preserve barrel re-exports so no call sites change.

- **`services/claw/manager.ts`** (1739→30 LOC barrel, −1709 LOC): split into `manager/` sub-directory:
  `manager/constants.ts` (constants, enum maps, lifecycle state machine), `manager/events.ts` (event helpers),
  `manager/singleton.ts` (singleton factory with reset), `manager/manager.ts` (remaining orchestration).
  Backward-compatible barrel re-exports all public exports.
- **`services/workflow/workflow-service.ts`** (1704→1068 LOC, −636 LOC): extracted `workflow-dispatch.ts`
  (dispatchNode with all 20 node-type branches, executeWithRetryAndTimeout, ApprovalPauseError).
  Uses DispatchCallbacks interface for sub-workflow recursion.
- **`services/agent/service.ts`** (1200→806 LOC, −394 LOC): extracted `agent-session-info.ts` and
  `agent-context.ts`. Circular deps broken by extracting getSessionInfo first; compactContext
  and related helpers now in their own module.
- **`db/repositories/workflows/index.ts`** (959→~485 LOC, −474 LOC): extracted `workflow-types.ts`
  (domain types, node data variants, row types, row mappers). Barrel re-exports all types unchanged.

**Net: −3213 LOC across 9 new modules.** No public API changes.

### Phase 2B — Sub-path exports

- Added sub-path exports to `core/package.json`: `@ownpilot/core/services/claw` (24 exports),
  `@ownpilot/core/services/coding-agent` (21 exports), `@ownpilot/core/services/registry` (7 exports).
- Added ESLint `no-restricted-imports` rule flagging claw/coding-agent symbol imports from bare
  `@ownpilot/core/services`. Migration enforced per-file via pre-commit hook.
- Migrated 6 files as pattern examples (`claw/manager.ts`, `claw/routes/claws.ts`, and 4 extracted modules).

### Type safety

- **`stringifyToolResult(undefined)` type bug fixed**: JSON.stringify returns `undefined` (not the
  string `'undefined'`). Function now correctly returns `string | undefined` and handles null/undefined
  inputs by returning `undefined`.
- **eval() investigation closed**: Flagged "4 eval() calls in production" were all `page.$eval()`
  (Puppeteer DOM API) — not JavaScript's eval(). All real eval() usage correctly blocked by
  the security layer. Updated `refactor-next.md`.

### Test coverage expansion

- Added 63 tests across 9 new test files for previously untested services:
  `claw/manager-failure.ts`, `claw/manager-helpers.ts`, `retention-service.ts`, `provider/health.ts`,
  `usage-tracking.ts`, `claw/manager-task-plan.ts`, `llm/semaphore.ts`, `metric/service.ts`,
  `shutdown-cleanup.ts`.
- All 10 highest-priority untested gateway services now covered.

### Dependencies

- **`ws`** → `>=8.21.0` (memory exhaustion DoS from tiny fragments — exploitable on exposed WebSocket servers).
- **`form-data`** → `>=4.0.6` (CRLF injection via multipart fields — via `@slack/web-api`).
- **`hono`** → `4.12.25` (5 advisories: CORS origin reflection, Windows path traversal, body limit bypass,
  Lambda cookie/header issues — most impactful was CORS reflect-anything with credentials).
- **`protobufjs`** → `>=8.6.0` (DoS via unbounded Any expansion, schema name shadowing — via `@whiskeysockets/baileys`).
- **`nodemailer`** → `>=8.0.9` (CRLF header injection, jsonTransport file access bypass).
- **`dompurify`** → `>=3.4.9` (mXSS bypass, mutation XSS, namespace confusion — 9 advisories cleared).
- **`@babel/core`** → `>=7.29.6` (low-severity arbitrary code execution in template literals).
- Removed stale **`vite`** `7.3.3` override — UI already uses `vite@8.0.16` which is not vulnerable.
  This eliminated 108 phantom lockfile entries and their transitive dependency tree.

**Result**: `pnpm audit` reports 0 production vulnerabilities (was 20).

### Testing

- Fixed `rate-limit/middleware.test.ts`: added `TRUSTED_PROXY=true` + `TRUSTED_PROXY_IPS` via
  `vi.hoisted()` before module eval — rate-limit code path was bypassed because getClientIp returned
  `'direct'` without trusted proxy config.
- Fixed `dashboard/index.test.ts`: updated `getOrCreateChatAgent` call assertions to match 5-argument
  signature (`provider, model, undefined, null, tag`).
- Fixed `workflow/executors/node-executors.test.ts`: replaced `vi.doMock` (no-op after module load)
  with `vi.mock` for WebSocket broadcast mock. All 98 workflow executor tests now pass.

### Refactored

- **`refactor-next.md`** updated: Phase 2A progress (5/6 targets complete), Phase 2B sub-path exports
  added and ESLint migration rule active, eval() false positive resolved.

### Added

- **Capability accessor architecture.** Every `Services.X` registry token now has a matching `getXService()` / `setXService()` / `hasXService()` accessor (30/30). A new `RuntimeContext` bundles the horizontal capabilities (LLM router, channels, config, events, permissions, memory, audit) that every autonomous runtime needs; Claw and Soul Heartbeat consume it explicitly for mockable dependencies.
- **Dynamic provider discovery.** Provider listings now read the `data/providers/` directory (140 synced model catalogs from models.dev) instead of a hardcoded list, so newly-synced providers surface without code changes.
- **Claw guardrail enforcement + learning loop.** `ClawAutonomyPolicy` is now enforced at tool-call time (was prompt-only); completed runs are auto-distilled into reusable `claw-learned` skills (`claw_save_skill` / `claw_recall_skill`), with ShareGPT trajectory export, browser accessibility-tree mode, and programmatic tool calling (`claw_execute`).
- **Startup security enforcement.** `enforceSecurityConfig()` is wired into server boot — mode-aware Docker requirement (hard-fails only when `EXECUTION_MODE=docker`) plus dangerous-env-var checks in production.
- **Browser tools** — `browser_navigate_back` and `browser_hover`.
- **Cross-channel bridges** — UCP bridges wired into the live message pipeline with bot-origin + self-target loop guards.

### Changed

- **Single-tenant model.** Gateway route handlers use a fixed `LOCAL_OWNER_ID` (`'default'`) instead of per-request user resolution; residual ownership guards are retained so cross-owner resources still 404.
- **Cost pricing** falls back to synced provider-JSON pricing for models absent from the static table (so e.g. Cohere bills at real price instead of $0); the static table stays primary.
- **Source tree reorganized** into family subdirectories under `services/`, `routes/`, `tools/`, and `db/repositories/`; file prefixes dropped inside each family.

### Fixed

- **Extensions** — removal-marker queries cast params to `::text` to fix Postgres "could not determine data type of parameter" errors (the feature was silently non-functional).
- **Plans** — a user-aborted running plan is persisted as `cancelled`, not overwritten to `failed`.
- **Autonomy** — the pulse timer re-arms when a scheduled tick overlaps a manual pulse (previously the autonomous loop silently died until restart).
- **Workflow** — approval pauses are no longer finalized as `failed` (approvals were entirely broken); conditional/switch skips no longer swallow downstream rejoin/merge nodes; the execution lock is released when run setup throws.
- **Triggers** — schedule and condition triggers advance their cursor on failure too, so a throwing trigger no longer hot-loops every poll.
- **Channels** — error paths replace the dangling "Thinking…" placeholder instead of orphaning it; SMS/Matrix long replies are split instead of truncated; `/model` and cost tracking use the real resolved model.
- **Coding agents** — `terminateSession` fires completion callbacks (waiters no longer hang); the PTY is disposed on error/timeout, not just clean exit; ACP terminal state is guarded against overwrite; cancellation is honored instead of being overwritten with `completed`.
- **ACP** — `AcpClient.close()` and `TerminalManager` now have working SIGKILL fallbacks.
- **WebSocket** — idle-session reaping unsubscribes EventBus listeners (was leaking up to 50 listeners per dropped client); the UI no longer auto-reconnects after an intentional close.
- **Edge** — MQTT `+` wildcard requires a present level; reconnect ends the prior client and guards stale handlers.
- **Claw** — mid-cycle inbox messages are preserved when the inbox is at its cap.
- **Concurrency** — the scheduler never runs the same task concurrently with itself; the job pool serializes `pollWorker` so a worker can't exceed its concurrency; batch embeddings enforce a 1:1 input/output count.
- **Compaction** — the DB mirror is skipped when there's nothing older to summarize.
- **Postgres** — per-connection timeouts are applied via libpq `options` startup params instead of a racing `SET`.
- **Extensions** — `recover()` clears the error state after a successful reload.

### Removed

- **Fleet, Subagent, and Orchestra subsystems removed.** These three autonomous-agent surfaces overlapped with existing primitives without adding unique value: Fleet's "worker army" was covered by Claw's concurrent cycles + `claw_spawn_subclaw` and Workflow's `parallelNode`; Subagent's ephemeral spawn was covered by `claw_spawn_subclaw` and Crew's `delegate_task`; Orchestra was tightly coupled to Subagent and couldn't survive its removal. Migration 038 drops `fleets`, `fleet_sessions`, `fleet_tasks`, `fleet_worker_history`, `subagent_history`, and `orchestra_executions`. The mental model is now **Agent (base) → Claw (unified runtime) → Soul/Crew/Heartbeat (persistent team identity)** with Workflow and Coding Agents as separate paradigms.
- **Dead-code sweep** — a Knip-driven pass removed ~1,700 lines of unused exports, dead singletons, and phantom dependencies (gateway unused exports: 225 → 27).

### Dependencies

- `react-router-dom` → `^7.16.0` (resolves 5 CVEs).

## [0.5.1] - 2026-05-22

### Security

Forensic audit pass on `packages/core`. 11 CRITICAL+HIGH findings; all closed.

- **CRITICAL — sandbox host-realm RCE via constructor chain.** Verified end-to-end: before this fix, plugin code running in `WorkerSandbox` could execute `new URL('http://x').constructor.constructor('return process.versions.node')()` and obtain real host-realm `process` access. The injected host `URL` (and `URLSearchParams`, `TextEncoder`, `TextDecoder`, `Response`, `Request`, `Headers`) walked into the host `Function` constructor, which compiles strings in the host realm and is NOT governed by `vm.createContext`'s `codeGeneration.strings:false`. Three-layer fix in `core/sandbox/context.ts` + `core/sandbox/code-validator.ts`: (a) stop injecting V8-already-provided constructors (`Date`, `RegExp`, `Error`, `JSON`, `Math`, typed arrays, `DataView`) — the VM context provides its own safe versions; (b) Proxy-wrap the Node-only host constructors V8 doesn't supply, returning a sandbox-realm stub Proxy from `.constructor` that recursively returns itself and throws on call; (c) extend the static code-validator regex to catch the `'construct'+'or'` string-concat bypass.
- **CRITICAL — `SecurePluginRuntime` removed.** The legacy runtime in `core/plugins/runtime.ts` advertised plugin isolation but provided none: its worker had `eval: true` with full Node access, `pluginModule` was never assigned (so every `call()` returned "Method not found"), and the entire API had zero callers in gateway/cli/ui. Deleted the file, its 1,500-line test, and the corresponding re-exports from `core/plugins/index.ts`. The functional plugin system is `PluginRegistry`.
- **CRITICAL — WorkerSandbox concurrency race.** Two concurrent `execute()` calls both passed the `state !== 'idle'` check after the lazy-init `await`; the second overwrote `currentResolve`/`currentReject`/`executionTimeout` — the first promise hung forever. Now serialized via a sync busy-flag + queue; uncontended calls still run inline so the synchronous `worker.postMessage` side-effect is preserved.
- **HIGH — Plugin network SSRF (no DNS resolution).** `PluginIsolatedNetwork.fetch` only checked literal IPv4 octets, so `evil.com` whose A record points at `169.254.169.254` (cloud-metadata endpoint) sailed past the guard. Added DNS resolution via `node:dns/promises` with 1-minute block cache, IPv4-mapped-IPv6 and CGNAT (`100.64.0.0/10`) ranges in the static check, redirect-target re-check, and fail-closed on unresolvable hostnames.
- **HIGH — Unbounded parallel tool execution.** `ToolRegistry.executeToolCalls` did `Promise.allSettled` with no concurrency cap; an LLM (possibly driven by prompt injection) could return 100+ tool calls in a turn and spawn sandboxes, hit paid APIs, and drain rate limits in parallel. Capped at 8 concurrent via an index-based worker pool.
- **HIGH — HookBus has no per-handler timeout.** A handler that never resolves used to block the entire chain and every awaiting caller (e.g. `tool:before-execute` blocked every tool call). Each handler is now raced against a 5-second timeout; the chain continues with the offender skipped.
- **HIGH — Memory store path traversal via userId.** `ConversationMemoryStore` and `PersonalMemoryStore` joined `userId` directly into the storage path; a caller passing `../../../etc/foo` escaped the per-user partition. Added `assertSafeUserId(/^[A-Za-z0-9_.-]{1,128}$/)` in both constructors.
- **HIGH — `SecureMemoryStore` empty salt default.** `loadOrCreateSalt()` resolved the salt and used it to derive the encryption key, but never propagated it back to `config.installationSalt` — so `hashUserId()` and `hashContent()` silently used the empty-string default, making both hashes deterministic and identical across every OwnPilot install on earth. Defeats the per-installation isolation property. Now propagated.
- **HIGH — `CredentialContext` plaintext cache TTL.** Decrypted credential plaintext used to linger in the cache forever in long-lived services (background workers, soul heartbeat). Entries now expire after 5 minutes.
- **HIGH — Silent random encryption key.** `createInMemoryCredentialStore` silently generated a random key when none was configured. If a persistent backend was swapped in, all credentials would be unreadable after restart. Now throws in `NODE_ENV=production`; emits a loud warning otherwise.
- **HIGH — Worker exit cross-plugin pending-call leak.** When one plugin's worker exited, the runtime iterated the global `pendingCalls` map and rejected EVERY in-flight call, including those belonging to other plugins. Now tagged with `pluginId` and scoped to the exiting plugin only.

### Fixed

- **WhatsApp channel resilience (440 displace storm).** `consecutive440Count` was reset on every successful `'open'` event, which defeated `MAX_CONSECUTIVE_440=3` during brief-reconnect storms. Now deferred behind a 2-minute stable-connection window so a flapping connection cannot zero the counter on every cycle.
- **Telegram channel resilience (409 conflict storm).** Symmetric to the WhatsApp fix: `reconnectAttempts = 0` in `onStart` was deferred behind the same 2-minute stable-connection window, so `RECONNECT_CONFIG.maxAttempts=10` can no longer be defeated by a 409 conflict bouncing the poller between brief successes.

### Removed

- `SecurePluginRuntime`, `createPluginRuntime`, `getDefaultRuntime`, `resetDefaultRuntime`, `type PluginState`, `type PluginInstance`, `type LoadOptions`, `type RuntimeConfig`, `type RuntimeEvents`, and class `PluginSecurityBarrier` from `@ownpilot/core/plugins`. Net diff: -2,489 lines. External consumers should migrate to `PluginRegistry` (already used internally).

## [0.5.0] - 2026-05-22

### Added

- **Tunnel system** — Full tunnel wizard, service, routes, and UI for exposing local services securely.
- **OpenAPI 3.1 spec** — Auto-generated OpenAPI document with embedded Swagger UI explorer for gateway endpoints.
- **Pulse Engine: claw monitoring** — Claw runtime state surfaced through the Pulse Engine.
- **Heartbeat: full feature set** — Circuit breaker, retries, metrics, and forecasting layered onto the soul heartbeat service.
- **Claws: 8 new management tools** — `pause_claw`, `resume_claw`, `update_claw`, `delete_claw`, `doctor_claw`, `apply_fixes_claw`, `restart_claw`, plus one additional management primitive.
- **Claws: LLM concurrency slot limiter** — Bounded provider parallelism with live UI feedback in `ClawsPage`.
- **Claws UI rework** — Sidebar tabs, header start/stop/pause controls, dedicated Runs tab, Schedules tab for interval/mode monitoring, enriched Overview/Stats/Skills/Config/Doctor/Audit/Conversation/Output tabs (search, filters, expanded views, JSON export), bulk start/pause and escalations batch approve/deny, needs-attention badge in header, live output feed, interval config in CreateClawModal and ClawCard, AI mission assist in CreateClawModal and SettingsTab.
- **FileBrowser enrichment** — In-tree search, folder creation, and folder toggle.
- **ClawCard enrichment** — Skills, coding agent, and preset badges surfaced on each card.

### Changed

- Bumped OwnPilot workspace packages from `0.4.0` to `0.5.0` for the next minor release.

### Fixed

- **Channel resilience** — Both WhatsApp (`consecutive440Count`) and Telegram (`reconnectAttempts`) now defer the on-success counter reset behind a 2-minute stable-connection window. A 409/440 displace storm with brief successful opens between conflicts can no longer zero the counter on every cycle and loop past `maxAttempts`.
- **8 CRITICAL gateway findings** — Transaction boundaries, semaphore correctness, retention sweeps, and schema/DB mismatches across hot paths.
- **Database hardening** — Authorization scoping, deterministic ordering, missing row locks, JSONB tag handling, OFFSET caps, and batch-insert correctness across multiple repositories.
- **Multi-tenant authz** — `conversations.getAll` scoped by `userId`, claws scans capped, three additional cross-tenant leaks closed, SSE cancel signals propagated, bridges route updated to `repo.listForUser(userId)`.
- **Chat** — Accurate context-window resolution via `resolveContextWindow` / `resolveMaxOutput` / `computeMemoryMaxTokens` (synced from models.dev, no hardcoded limits). Durable auto-compact mirrors compaction to the database so it survives gateway restart / agent eviction; concurrency guard rechecks message count after summarization to refuse mid-flight collisions.
- **Concurrency** — Singleton timers now stop in graceful shutdown; race-safe conversation create with dead cache deletes removed; orchestrator cancel propagated through stream tear-down; single `--disallowed-tools` flag; pre-flight LLM API-key check.
- **WebSocket** — Backpressure guard on broadcast/send drops slow clients instead of unbounded queueing.
- **Fleet / MQTT** — Orphan detection, true round-robin scheduling, MQTT host fallback.
- **Tunnel routes** — `apiResponse`/`apiError` envelope normalization and input validation.
- **Gateway routing** — Route ordering fix, dead code removed, load all env files.
- **UI** — WS event names, trigger validation, subagents nav; artifact card view truncates long markdown with scroll; ArtifactDetailModal iframe auto-height for HTML/SVG and fills full height; skip-home targets `tools` tab (not `customtools`); FleetPage refetch coalescing; radix and v2 copy polish; ZoneEditor docs.

### Security

- **Token hygiene** — `pg_dump` output redaction, bootstrap token minimum length raised to 32, API-key comparison via timing-safe SHA-256 digest, JWT lifetime bounded with `requiredClaims: ['iat']` + `maxTokenAge`.
- **SSRF DNS-rebinding** — Shared `utils/ssrf.ts` (`isBlockedUrl` + `isPrivateUrlAsync` with 1-minute cache) covers `browser-service`, `/chat/fetch-url`, and `web-fetch` executors; `call_json_api` now in `PERMISSION_GATED_TOOLS` with the `network` permission.
- **Sandbox / signing** — Sandbox constructor escape closed; webhook signing hardened (HMAC + timestamp freshness).
- **Trusted-proxy gating** — `getRequestOrigin` / `getRequestUrl` / `isSecureRequest` honor `X-Forwarded-*` only when `TRUSTED_PROXY=true` and the connection IP is in `TRUSTED_PROXY_IPS`.
- **Extension privilege boundaries** — Skill script bridges gated behind `OWNPILOT_ENABLE_SKILL_SCRIPTS`; `git_branch` added to `BLOCKED_CALLABLE_TOOLS`.
- **Access control** — AUTH-001 through AUTH-003 closed.

### Performance

- **N+1 collapse** — `GET /acc/analytics` and `GET /acc/status` batch heartbeat lookups (N+1 → 1).
- **Hot-path indexes** — Composite indexes for `channel_messages` hot queries; composite + partial indexes for two additional polling queries.

### Dependencies

- `vite` → `7.3.3` (postcss XSS + path traversal/file read; also collapses duplicate `rollup` in UI build).
- `postcss` → `8.5.10` (CVE-2026-41305 XSS in `website`).
- `hono` → `4.12.21` (2 medium CVEs).
- `axios` → `1.16.1` (13 medium CVEs).
- `turbo` → `2.9.14` (2 medium CVEs).
- `protobufjs` → `7.6.0`.
- All vulnerable dependencies pinned to exact fixed versions via `pnpm.overrides`.

### CI

- Added a `Build @ownpilot/core` step before the migration smoke test so the smoke test can resolve `@ownpilot/core/dist/index.js`.

### Tests

- `bridges.test.ts` mock updated to match the user-scoped `repo.listForUser(userId)` route signature; added coverage for cross-tenant filtering.

## [0.4.0] - 2026-05-17

### Added

- **Release scripts** - Added root `pnpm run` commands for version inspection, semver bumps, release preflight checks, release notes extraction, verification, tagging, and publishing.
- **Cross-platform release helpers** - Added Node-based scripts for version bumping, release checks, changelog-based notes, and annotated Git tag creation.
- **Release documentation** - Documented the expanded command list and the minor release workflow in the README.

### Changed

- Bumped OwnPilot workspace packages from `0.3.2` to `0.4.0` for the next minor release.
- Updated architecture metadata and release documentation to match the `0.4.0` release train.

### Fixed

- Avoided passing an explicit `undefined` stream options argument when executing workflows without an abort signal.
- Aligned extension uninstall responses and middleware persistence tests with current gateway behavior.

### Release

- `pnpm release:check` validates workspace version alignment, changelog coverage, and release workflow presence.
- `pnpm release:verify` runs release preflight, production audit, build, typecheck, lint, and tests before tagging.
- `pnpm release:verify:strict` adds the full repository format check for CI parity.
- `pnpm release:notes` prints the current version's changelog section for GitHub release notes.

### Security

- Updated pnpm overrides for `fast-uri` and `protobufjs` to patched versions required by the production audit gate.

## [0.2.9] - 2026-03-16

### Added

- **Mini Pomodoro Timer** — Compact countdown widget in the global header bar, visible on all pages when a Pomodoro session is active. Shows progress ring, session type icon, and countdown. Click to navigate to Pomodoro page. Auto-hides when no session is running or when on the Pomodoro page itself.
- **MiniPomodoro component** (`packages/ui/src/components/MiniPomodoro.tsx`) — Self-contained component with WebSocket updates and independent countdown

### Fixed

- **Pomodoro Timer Broken on Non-UTC Machines** — Root cause: PostgreSQL `TIMESTAMP` (without timezone) columns + `pg` driver's default parser interprets stored values as local time. On non-UTC machines, `startedAt` was shifted backward, causing `fetchState()` to calculate `remaining = 0` and immediately auto-complete every session. Fix: `pg.types.setTypeParser(1114)` forces UTC interpretation for all timestamp columns.
- **Pomodoro Timer Effect** — Removed `timeLeft` from the timer `useEffect` dependency array, which was needlessly recreating the interval every second
- **CI: notification-router.test.ts** — Test was hitting real PostgreSQL (port 25432) instead of mocks after preferences were migrated to DB-backed storage. Added `settingsRepo` mock with in-memory Map.
- **Code Formatting** — Fixed 88 files with Prettier formatting issues that were failing `format:check` in CI

## [0.1.10] - 2026-03-14

### Added

- **6 Workflow Node UI Components** — DataStore (cyan), SchemaValidator (orange), Filter (emerald), Map (sky), Aggregate (amber), WebhookResponse (rose) with color-coded canvas nodes, status indicators, and execution timing
- **6 Node Config Panels** — Full right-panel editors for each new node type with field editors, template validation, output alias, retry/timeout
- **LLM Conversation Context Editor** — Add/edit/remove multi-turn messages with role selector before main user message
- **LLM Response Format UI** — Text/JSON selector with JSON badge on canvas node
- **Execution Progress Bar** — Real-time toolbar showing running node name, completed/total count, retry counter
- **Execution Timeline Labels** — Node labels instead of raw IDs in both live and historical log views
- **9 Workflow Integration Tests** — Template resolution, condition branching, ForEach body, error propagation, filter/map/aggregate, DataStore persistence

### Fixed

- **Workflow Execution** — `node_complete` event now includes `retryAttempts`; cancelled workflows logged as 'cancelled' instead of 'failed'
- **Circular Dependencies (core)** — Broke fragile `tool-validation ↔ tools` cycle with lazy import (was last remaining dangerous cycle)
- **Circular Dependencies (gateway)** — Broke 45+ cycles across 4 root causes: `agents↔ws/server` (lazy import), `tool-providers↔routes` (cached lazy executors), `webchat-handler↔server` (lazy import), `normalizers barrel` (extracted types.ts)

### Changed

- ToolPalette sidebar now shows all 23 node types
- NodeSearchPalette includes 6 new node types
- Node config router dispatches to 23 panel types
- All normalizers import from `types.ts` instead of barrel `index.ts`

### Removed

- Deleted orphan `services/_gen.js` (console.log stub, unused)

## [0.1.9] - 2026-03-14

### Added

- **6 New Workflow Nodes** — DataStore (key-value persistence), SchemaValidator (JSON schema validation), Filter (array filtering), Map (array transformation), Aggregate (sum/count/avg/min/max/groupBy/flatten/unique), WebhookResponse (HTTP response for webhook triggers)
- **LLM Node Improvements** — `responseFormat: 'json'` for auto-parsed JSON output, `conversationMessages` for multi-turn context
- **5 Workflow Templates** — GitHub Issue Triage, Data Pipeline, Scheduled Report, Multi-Source Merge, Approval Workflow
- **Webhook Trigger Integration** — `POST /webhooks/workflow/:path` endpoint with HMAC-SHA256 signature validation
- **Approval Recovery** — `resumeFromApproval()` auto-resumes paused workflows when approval is decided
- **Fleet Command Tests** — 68 comprehensive tests covering lifecycle, scheduling, task execution, budgets, concurrency
- **Fleet Event-Driven Scheduling** — Fleets can now trigger cycles on EventBus events
- **Fleet Shared Context Feedback** — Worker outputs automatically feed back into shared context for downstream workers
- **Fleet Session Cleanup** — Old completed/failed sessions automatically cleaned on boot

### Fixed

- **Cost Tracking (all systems)** — `calculateExecutionCost()` shared utility now populates `costUsd` in BackgroundAgentRunner, SubagentRunner, FleetWorker, and SoulHeartbeatService; budget enforcement is now functional
- **Fleet Dependency Cascade** — Failed tasks now propagate failure to all dependent tasks (no more deadlocked task chains)
- **Fleet Shared Context Mutation** — `structuredClone()` prevents cross-worker context corruption
- **Fleet Cron Scheduling** — Now uses `getNextRunTime()` from core instead of stub 60s fallback
- **Fleet Orphaned Tasks** — Tasks stuck in 'running' from crashes are re-queued on fleet start
- **Fleet `executed_at` Timestamp** — Worker execution time now properly saved to DB
- **Workflow DataStore Memory Leak** — Added 10K entry limit with LRU eviction and `clearDataStore()` export
- **Workflow SubWorkflow Auth** — Added userId ownership check (prevents cross-user access)
- **Workflow SubWorkflow Abort** — Parent abort signal now propagates to child workflow execution
- **Workflow Node Limit** — Max 500 nodes per workflow (DoS prevention)
- **Workflow Copilot Prompt** — All 23 node types documented with correct short names matching `convertDefinitionToReactFlow`
- **Workflow Wizard Templates** — Rewritten with valid node types (previously used non-existent `start`/`ai`/`end` types)
- **Merge Node `firstCompleted`** — Mode parameter now functional (was no-op returning same as `waitAll`)
- **Notification Node** — Awaits broadcast instead of fire-and-forget, surfaces delivery warnings
- **Code Node** — Validates language input (rejects unsupported languages instead of silent fallback)
- **Delay Node** — Logs warning when 1-hour safety cap is applied
- **Agent Concurrent Guard** — `cycleInProgress` flag prevents double cycle execution
- **Agent Rate Limit Retry** — Re-schedules with backoff after throttling (was silently stopping)
- **Agent Crew Context Cache** — 30-second TTL cache reduces N\*3 DB queries per heartbeat to 1
- **getCommunicationBus()** — Throws descriptive error instead of unsafe non-null assertion crash
- **Subagent spawnCounts** — Cleaned up when conversations have no active sessions (was growing unbounded)
- **Workspace Creation** — Warning logged instead of silent debug on failure

### Changed

- Extracted `agent-runner-utils.ts` — shared tool registration, agent factory, model resolution, timeout, JSON parsing (~360 LOC dedup)
- Centralized scheduling constants (`config/defaults.ts`) — `MANAGER_MAX_CONSECUTIVE_ERRORS`, `MANAGER_SESSION_PERSIST_INTERVAL_MS`, per-system delay bounds
- `AutonomousAgentResult` base interface for unified result types across all runners
- Fleet mission context included in all worker types (coding-cli, mcp-bridge were missing it)

### Security

- Bump hono 4.12.3 → 4.12.8 (arbitrary file access, prototype pollution, cookie/SSE injection)
- Bump @hono/node-server 1.19.9 → 1.19.11 (authorization bypass via encoded slashes)
- Bump undici override >=6.23.0 → >=6.24.1 (WebSocket DoS, CRLF injection, request smuggling)

### Testing

- 26,650+ tests total (core: 9,832; gateway: 16,236; ui: 141; cli: 293; channels: 148)
- New: 68 Fleet Command tests, workflow node executor improvements

## [0.1.8] - 2026-03-14

### Added

- **Unified Channel System** — Extensible channel SDK with UnifiedBus event router and UCP (Unified Channel Protocol) adapters; channels register via builder pattern with standardized lifecycle hooks
- **Web Chat Channel Plugin** — Embeddable floating chat widget for websites with real-time WebSocket messaging, session management, and customizable appearance
- **SMS Channel Plugin** — SMS messaging channel via Twilio integration with send/receive support
- **Email Channel Plugin** — Email channel via SMTP/IMAP with inbound parsing and outbound delivery
- **Matrix Channel Plugin** — Matrix protocol channel for federated messaging support
- **Cross-Channel Notification System** — Unified notification dispatching across all connected channels with priority routing, delivery tracking, and fallback chains
- **Fleet System** — Multi-worker fleet management with worker assignment, budget configuration, schedule parameters, real-time status events, and full admin UI with detail panels
- **Claw Mode (Autonomy L5)** — Enhanced crew orchestration mode with elevated autonomy capabilities for coordinated multi-agent operations
- **Crew UI Panels** — Shared memory and task queue panels for crew collaboration visibility
- **Dashboard Enhancements** — Claw badges and crew metrics widgets on the main dashboard
- **ACP for Coding Agents** — Agent Communication Protocol enabled for all coding agent providers with critical bug fixes
- **Autonomy Logging** — Comprehensive structured logging across all autonomous systems (pulse, heartbeat, triggers, background agents)
- **Database Backup Endpoints** — Backup listing and download via REST API
- **Setup Wizard Documentation** — Interactive setup wizard docs with type safety improvements

### Fixed

- **Fleet Boot/Lifecycle** — Fixed critical bugs preventing fleet system from starting: worker config snake_case→camelCase mapping, race condition guard, missing tool registrations
- **Autonomous Agent Scheduling** — Fixed provider fallback, duration calculation, and scheduling bugs in background agents
- **Session Shutdown Cleanup** — Removed hardcoded `limit:100` truncation and added proper session cleanup on shutdown
- **Production Hardening** — Fixed shutdown ordering, memory leaks in timers, security edge cases, and logging gaps
- **Autonomy Performance** — Skip LLM call when no signals detected; skip high-frequency tool events in trigger engine
- **Silent Failures** — Upgraded swallowed errors to warn-level logging across autonomous systems
- **CLI Provider Endpoints** — Added CLI provider support to detail and models API endpoints
- **Docker Monorepo Build** — Fixed Dockerfile for correct monorepo structure
- **UI Wizard Scroll** — Fixed wizard buttons scrolling out of view
- **Husky Pre-Commit Hook** — Added missing shebang line
- **WebSocket Server Test** — Fixed circular import TDZ error and missing mock exports

### Changed

- Comprehensive complexity reduction refactoring across the codebase
- Database API path changed from `/database` to `/db`
- Removed unused dependencies and dead code cleanup

### Performance

- Skip LLM call when no autonomy signals detected
- Skip high-frequency tool events in trigger engine evaluation

## [0.1.6] - 2026-03-06

### Added

- **Conversation Sidebar** — Persistent conversation sidebar with ID-based session persistence, inline rename support, and auto-refresh on channel events
- **Pairing Key Ownership** — Per-channel rotating pairing keys for channel access control with revoke support; pairing key banner on Channels page
- **WhatsApp Group Support** — Group message storage, group messages API endpoint, group/chat listing endpoints, and passive history sync with on-demand fetch
- **WhatsApp Anti-Ban Hardening** — P0 anti-ban safety filters, auto-reply protection, history sync race condition fixes, and 440 connectionReplaced reconnect loop fix
- **WhatsApp Auto-Claim Owner** — Automatically claim channel ownership on first self-chat message, removing the need for manual `/connect`
- **Crew Orchestration Engine** — Runtime crew orchestration with Plans tab integration and agent lifecycle fixes
- **Debug System Prompt Breakdown** — Full system prompt section breakdown logged on every request with DebugDrawer UI showing per-section drill-down
- **Perplexity Agent API** — Added Perplexity Agent API provider configuration

### Fixed

- **Anthropic Prompt Caching** — Moved orchestrator to static cache block; round time context to hour boundary to prevent cache invalidation; moved extensions before cache split point
- **Provider Empty Content** — Send `null` content instead of `""` for assistant messages with tool_calls (fixes Anthropic validation errors)
- **Composio Integration** — Fixed `getAvailableApps` flat-array response handling, meta field mapping, and invalid `'google'` slug
- **Chat Double-Persistence** — Extracted ConversationService, fixed messages being persisted twice
- **WhatsApp QR Code** — Fixed QR code not appearing when session is stale/expired
- **WhatsApp Self-Chat** — Fixed intermittent self-chat send failures
- **Channel Owner Flow** — Reply with `/connect` instructions when no owner claimed; sidebar auto-refresh on channel events
- **UI Logout Button** — Show Logout button in both connected and disconnected channel states
- **Extension Creator DOM Error** — Resolved `insertBefore` DOM error in extension creator (#8)
- **Debug Log Truncation** — Removed truncation from debug log entries, store full section content
- **Soul Agent Pipeline** — 17 FIXPLAN fixes across heartbeat pipeline and extension creator (commit `12e996d`)

### Changed

- Extracted `ConversationService` from chat route for cleaner separation of concerns
- Channel history improvements for better message threading
- Removed unused code and improved type safety in resource tools
- Removed generated `models-dev-full.json` artifact, updated `.gitignore`

### Security

- **SSRF / DNS Rebinding Protection** — `isBlockedUrl()` sync hostname check + `isPrivateUrlAsync()` with DNS rebinding detection and 1-min cache; applied to browser service, `/fetch-url`, and web-fetch executors
- **Rate Limiter TTL Cleanup** — Fixed memory leak in sliding window rate limiter
- **XSS Escaping** — Added output escaping for user-controlled content in HTML responses

### Testing

- 389+ test files, 22,100+ tests total
- New: soul agent unit tests (127 core tests across 6 files), gateway soul coverage (souls repo, communication tools, heartbeat service)

## [0.1.5] - 2026-03-02

### Added

- **Soul Agent System** — Rich agent identity framework with personality, mission, role, relationships, heartbeat-driven lifecycle, evolution tracking, and boot sequences; gateway service with full CRUD and heartbeat execution
- **Autonomous Hub** — Unified command center consolidating soul agents, background agents, crews, messaging, and activity into a single tabbed dashboard with search, filters, and real-time WebSocket status
- **AI Agent Creator** — Conversational agent creation via SSE streaming chat with a dedicated designer agent; describe what you need in plain language, refine through conversation, preview the JSON config, and create in one click
- **Crew System** — Multi-agent crews with role assignments, delegation protocols, and crew templates for coordinated multi-agent workflows
- **Agent Communication** — Inter-agent messaging system with inbox, compose, and message history; CommsPanel for viewing and sending messages between agents
- **Activity Feed** — Unified timeline of heartbeat logs and agent messages with aggregate stats (total runs, success rate, avg duration, total cost)
- **16+ Agent Templates** — Pre-built agent configurations (Morning Briefer, News Monitor, Code Reviewer, Budget Tracker, Social Media Manager, Health & Wellness Coach, etc.) with one-click creation
- **Agent Profile Page** — Detailed agent view with identity display, inline soul editor, heartbeat configuration, action controls (pause/resume/delete), and error/not-found handling
- **Global Status Bar** — Compact header showing live agent count, running/paused/error breakdown, daily cost, WebSocket connection state, and autonomy settings link
- **77 new AI providers** — Updated provider model data with 77 providers and 1 new addition

### Fixed

- **AI Creator chatbot behavior** — Fixed AI Agent Creator acting like a regular chatbot instead of designing agent configs; root cause was `BASE_SYSTEM_PROMPT` overriding the inline designer instruction; now uses a dedicated `__ai_agent_designer` agent with proper system prompt via `agentId` routing
- **Autonomous Hub modal backgrounds** — Replaced invalid `bg-surface` with valid `bg-bg-primary` Tailwind token
- **WebSocket connection status** — Fixed `useAgentStatus` hook to properly return `isConnected` state for live/offline indicator
- **Empty state UX** — Added differentiated empty state buttons (Browse Templates / Chat with AI / Create Manually) with separate `wizardInitialStep` tracking
- **Agent profile error handling** — Distinguished between loading errors (with retry) and agent-not-found (with navigation back) in AgentProfilePage
- **Activity feed error state** — Added inline error display with retry button in ActivityFeed
- **Template fetch errors** — Added toast notification when crew template loading fails on hub mount
- **CommsPanel improvements** — Fixed "from" field population in compose form and added loading spinner during data fetch
- **TemplateCatalog search** — Added clear button to search input for better UX
- **Silent catches** — Replaced empty catch blocks with user-facing error toasts in CrewSection, CommsPanel, and SoulEditor
- **Accessibility** — Added `aria-label` to all icon-only buttons across the autonomous hub (back button, stop generating, tag remove, close creator)
- **Type safety** — Removed unsafe `as any` and `as unknown` type assertions across all autonomous hub components
- **Structured logging** — Converted template-literal error logs to structured context objects in gateway observability
- **Fetch security** — Added fetch timeout and download size limits with budget enforcement tests
- **12 bugs from BUGS.md** — Resolved P0 through P3 priority bugs plus SEC-001 security finding

### Changed

- Provider model data updated (77 providers)
- Soul tools registered in gateway providers with formatted structured log context
- Cleaned up unused imports, dead code, and repo artifacts

### Testing

- 389+ test files, 22,100+ tests total

## [0.1.4] - 2026-02-28

### Added

- **Background Agents** — Persistent autonomous agents that run independently on interval, continuous, or event-driven schedules with rate limiting, budget tracking, auto-pause on errors, and graceful shutdown
- **Background Agent Full Tool Access** — Background agents now have the same capabilities as chat agents: all 170+ tools, extension/skill tools, plugin tools, MCP tools, memory injection, and configurable provider/model selection
- **Background Agent Workspace Isolation** — Each background agent gets an isolated file workspace for safe file operations
- **WhatsApp Baileys Integration** — Replaced Meta Cloud API with Baileys library for WhatsApp; QR code authentication (no Meta Business account needed), self-chat mode with loop prevention, session persistence in app data directory
- **Channel User Approval System** — Multi-step verification for channel users: approval code flow, manual admin approval, user blocking/unblocking with real-time notifications
- **EventBus Deep Integration** — Unified event backbone across the entire system; EventBusBridge translates dot-notation events to WebSocket colon-notation for real-time UI updates
- **Event Monitor UI** — Live event stream viewer for debugging EventBus events in the web UI
- **Extension SDK** — Extensions can call any of 150+ built-in tools via `utils.callTool()`, with `utils.listTools()`, Config Center access, and blocked tool enforcement
- **6 Default Extensions** — Daily Briefing, Knowledge Base, Project Tracker, Smart Search, Automation Builder, Contact Enricher bundled out-of-the-box
- **Extension Security Audit** — LLM-powered security analysis for skills and extensions before installation
- **Selective Extension Injection** — Request-preprocessor routing for targeted extension injection per conversation
- **Channel Soft Disconnect / Hard Logout** — `disconnect()` preserves session for instant reconnect; `logout()` clears session data requiring re-authentication (e.g. new QR scan)
- **Workflow Enhancements** — 7 new node types, input_schema column, workflow versioning and approvals

### Changed

- Extension tools synced into shared ToolRegistry with `ext.*`/`skill.*` namespace prefixes
- Channel user events (`first_seen`, `blocked`, `unblocked`, `pending`) emitted via EventBus with complete WS forwarding
- Channels reduced to Telegram + WhatsApp (Discord/Slack/LINE/Matrix removed)

### Fixed

- **Scheduler Day Boundary** — `getNextRunTime` test failed on month-end dates (e.g. Feb 28 → Mar 1) due to incorrect rollover arithmetic
- **Vitest Constructor Mocks** — Fixed test stability issues with constructor mocking patterns across gateway tests
- **Test Helpers Build Error** — Added explicit return types to test-helpers to fix TS2742 build error

### Testing

- 366+ test files, 21,500+ tests total
- New: background-agent-manager, background-agent-runner, background-agent-tools, service-impl logout tests

## [0.1.3] - 2026-02-26

### Added

- **Model Routing** — Per-process model selection (chat, telegram, pulse) with provider fallback chains, configurable via API and UI
- **Extended Thinking** — Anthropic extended thinking support with configurable budget tokens for deeper reasoning
- **Sidebar Reorganization** — Navigation menus reordered by usage frequency: daily items at top, power-user features in collapsible groups, settings ordered by domain

### Fixed

- **Telegram FK Constraint** — Second message after server restart failed with `channel_sessions_conversation_id_fkey` violation; conversation recovery now persists to DB before updating FK (fixes #7)
- **Dashboard Streaming** — Null model parameter caused TypeScript build failures in `generateAIBriefingStreaming`
- **Expenses Page** — Feb-31 date bug when filtering by month; added edit support with modal form
- **SystemPage Polling** — Database operation status polling leaked timers on unmount; added ref-based cleanup
- **ApiKeysPage** — Default model save silently swallowed errors; now shows toast feedback
- **AutonomyPage** — `Promise.all` → `Promise.allSettled` so partial API failures don't blank the page
- **ModelsPage** — Settings link pointed to `/settings` instead of `/settings/api-keys`
- **WorkspacesPage** — Empty workspace badge showed for workspaces with 1 file (should be 0)
- **CalendarPage** — No validation when end date/time was before start
- **TasksPage** — Missing `cancelled` status in filter and visual styling
- **SKILL.md Parser** — Improved YAML metadata parsing for block sequences and nested maps

### Changed

- Config Center: removed 5 orphaned seed services (Deepgram, DeepL, Tavily, Serper, Perplexity) with no built-in consumer code
- Gateway routes: `parseJsonBody` helper adopted across all route modules
- Dev dependencies bumped: ESLint 10.0.2, Turbo 2.8.11, typescript-eslint 8.56.1
- `.gitignore`: broader protection patterns for stray generated files

## [0.1.2] - 2026-02-26

### Added

- **CLI Tools Platform** — 40+ discoverable CLI tools with automatic PATH-based binary detection, categorization (linters, formatters, build tools, package managers, security scanners, databases, containers), and version detection
- **Per-Tool Security Policies** — `allowed` (auto-execute), `prompt` (require approval), `blocked` (reject) per user per tool, with batch policy updates via API
- **Dynamic Risk Scoring** — Catalog-based risk levels (low/medium/high/critical) feed into the autonomy risk engine, overriding generic tool risk scores
- **Custom CLI Tool Registration** — Register any binary as a CLI tool with category and risk metadata via `POST /cli-tools/custom`
- **CLI Policy Approval Integration** — Per-tool policies wired into the real-time approval flow in the orchestrator, dynamic risk scoring based on catalog risk levels
- **Coding Agents** — Orchestrate external AI coding CLIs (Claude Code, Codex, Gemini CLI) with session management, real-time terminal output streaming, and result persistence
- **Dual Execution Modes** — Auto mode (headless `child_process.spawn`) and interactive mode (PTY terminal) for coding agents
- **Custom Coding Agent Providers** — Register any CLI binary as a coding agent provider via the CLI Providers API
- **Model Routing** — Per-process model selection (chat, telegram, pulse) with fallback chains, configurable via API and UI
- **Extended Thinking** — Anthropic extended thinking support for deeper reasoning in complex tasks

### Changed

- Gateway route modules: 40 → 43 top-level (added `coding-agents.ts`, `cli-tools.ts`, `cli-providers.ts`, `model-routing.ts`)
- Repositories: 37 → 41 (added `coding-agent-results`, `cli-providers`, `cli-tool-policies`, `autonomy-log`)
- UI pages: 41 → 47 (added CodingAgentsPage, CodingAgentSettingsPage, CliToolsSettingsPage, ModelRoutingPage, SecurityPage, AboutPage)
- WebSocket events: added `coding-agent:session:*` for coding agent lifecycle

### Testing

- 315+ test files, 19,200+ tests total
- New: coding-agent-service, coding-agent-sessions, cli-providers, cli-tool-policies, coding-agent-results repository tests

## [0.1.1] - 2026-02-23

### Added

- **Pulse System** — Autonomous AI-driven engine that proactively gathers context, evaluates signals, invokes the LLM, executes actions, and reports results on an adaptive timer (5–15 min)
- **Pulse Directives** — Configurable evaluation rules, action cooldowns, blocked actions, custom instructions, and 4 preset templates (Balanced, Conservative, Proactive, Minimal)
- **Pulse Execution Lock** — Prevents concurrent pulse execution; manual and auto pulses share the same lock
- **Pulse Activity Broadcasting** — Real-time WebSocket `pulse:activity` events with stage progression (starting → gathering → evaluating → deciding → executing → reporting → done)
- **Pulse Activity Monitor (UI)** — Live activity banner with stage name and elapsed time, "Run Now" button disables during pulse, 409 toast on concurrent attempts
- **Pulse History & Stats** — Paginated pulse log with signal IDs, urgency scores, action results, and expandable details
- **Pulse Route Guard** — `POST /pulse/run` returns 409 `ALREADY_RUNNING` when a pulse is in progress

### Changed

- `AutonomyEngine.getStatus()` now includes `activePulse` field (null when idle)
- Broadcaster in `server.ts` routes `pulse:activity` events separately from `system:notification`

### Testing

- 315 test files, 19,100+ tests total
- New: 5 engine execution lock tests + 2 route guard tests

## [0.1.0] - 2026-02-22

Initial release of OwnPilot.

### Added

- **Multi-Provider AI** — 4 native providers (OpenAI, Anthropic, Google, Zhipu) + 8 aggregators (Together AI, Groq, Fireworks, DeepInfra, OpenRouter, Perplexity, Cerebras, fal.ai) + any OpenAI-compatible endpoint
- **Local AI Support** — Auto-discovery for Ollama, LM Studio, LocalAI, and vLLM
- **Smart Provider Routing** — Cheapest, fastest, smartest, balanced, and fallback strategies
- **Anthropic Prompt Caching** — Static system prompt caching to reduce input token costs
- **Context Management** — Real-time token tracking, detail breakdown, and AI-powered context compaction
- **170+ Built-in Tools** across 28 categories (personal data, files, code execution, web, email, media, git, translation, weather, finance, automation, vector search, data extraction, utilities)
- **Meta-tool Proxy** — Only 4 meta-tools sent to the LLM; all tools available via dynamic discovery
- **Tool Namespaces** — Qualified tool names (`core.`, `custom.`, `plugin.`, `skill.`, `mcp.`)
- **MCP Integration** — Client (connect to external MCP servers) and Server (expose tools to MCP clients)
- **User Extensions** — Installable tool bundles with custom tools, triggers, services, and configs
- **Skills** — Open standard SKILL.md format (AgentSkills.io) for instruction-based AI knowledge packages
- **Custom Tools** — Create new tools at runtime via LLM (sandboxed JavaScript)
- **Connected Apps** — 1000+ OAuth integrations via Composio
- **Personal Data** — Notes, Tasks, Bookmarks, Contacts, Calendar, Expenses with full CRUD
- **Productivity** — Pomodoro timer, habit tracker, quick capture inbox
- **Memories** — Long-term persistent memory with importance scoring, vector search, AES-256-GCM encryption
- **Goals** — Goal creation, decomposition, progress tracking, next-action recommendations
- **Custom Data Tables** — User-defined structured data with AI-determined schemas
- **5 Autonomy Levels** — Manual, Assisted, Supervised, Autonomous, Full
- **Triggers** — Schedule-based (cron), event-driven, condition-based, webhook
- **Heartbeats** — Natural language to cron conversion for periodic tasks
- **Plans** — Multi-step autonomous execution with checkpoints and retry logic
- **Workflows** — Visual multi-step automation with drag-and-drop builder and Workflow Copilot
- **Web UI** — React 19 + Vite 7 + Tailwind CSS 4 with 41 pages, 60+ components, dark mode
- **Telegram Bot** — Grammy-based bot with user/chat filtering and message splitting
- **WebSocket** — Real-time broadcasts for all data mutations
- **REST API** — 40 route modules with standardized responses, pagination, and error codes
- **Sandboxed Code Execution** — Docker isolation, VM, Worker threads with 4-layer security
- **PII Detection & Redaction** — 15+ categories
- **Zero-Dependency Crypto** — AES-256-GCM + PBKDF2 using only Node.js built-ins
- **Authentication** — None, API Key, or JWT modes
- **Rate Limiting** — Sliding window with burst support
- **Tamper-Evident Audit** — Hash chain verification for audit logs

### Infrastructure

- TypeScript 5.9 monorepo with Turborepo
- 307 test files with 19,200+ tests (Vitest)
- GitHub Actions CI/CD pipeline
- Docker multi-arch image (amd64 + arm64) published to `ghcr.io/ownpilot/ownpilot`
- PostgreSQL with pgvector for vector search

[0.7.4]: https://github.com/ownpilot/ownpilot/releases/tag/v0.7.4
[0.6.0]: https://github.com/ownpilot/ownpilot/releases/tag/v0.6.0
[0.5.1]: https://github.com/ownpilot/ownpilot/releases/tag/v0.5.1
[0.5.0]: https://github.com/ownpilot/ownpilot/releases/tag/v0.5.0
[0.4.0]: https://github.com/ownpilot/ownpilot/releases/tag/v0.4.0
[0.2.9]: https://github.com/ownpilot/ownpilot/releases/tag/v0.2.9
[0.1.10]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.10
[0.1.9]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.9
[0.1.8]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.8
[0.1.6]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.6
[0.1.5]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.5
[0.1.4]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.4
[0.1.3]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.3
[0.1.2]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.2
[0.1.1]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.1
[0.1.0]: https://github.com/ownpilot/ownpilot/releases/tag/v0.1.0
