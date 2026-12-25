# Agent Workspace Consolidation

The Agents workspace groups existing execution services and their configuration in one place. Existing profiles, team membership, runtime identifiers, and history remain in their original stores.

| Workspace section | Responsibility                                                                     |
| ----------------- | ---------------------------------------------------------------------------------- |
| Runners           | Persistent Claw execution, tools, workspaces, schedules, budgets, and escalation   |
| Code              | Coding provider sessions and coding pipelines                                      |
| Profiles          | Chat configuration and scheduled profile identity, permissions, tasks, and budgets |
| Teams             | Membership, shared tasks, messages, and profile activity                           |
| Tasks             | Task planning and dispatch through gateway execution adapters                      |
| Activity          | Operations monitoring and detailed runtime metrics                                 |

Profiles and teams are configuration and coordination features. They do not represent additional general-purpose execution engines. Scheduled profile tasks continue to use the existing heartbeat service, including its per-agent runner selection.

## Execution Results

- An orchestrator without a runtime dispatcher fails execution. Planning remains available.
- Direct model tasks call a configured agent and return the actual completion or provider failure.
- One-shot tool-enabled tasks create an isolated conversation instead of mutating the shared chat agent.
- An explicit model/provider preference stays on the model-backed runtime. It is not passed to an external coding CLI as though a model provider were a coding runner identifier.
- Persistent Claw tasks preserve the cycle's success, error, and cost.
- Scheduled profile execution reports individual task failures and real cycle usage.
- Team dispatch runs the members' configured profile tasks in membership order. Pipeline and hierarchical teams stop after a failed member. Other patterns collect member outcomes sequentially. This adapter does not interpret arbitrary text as a new team mission or implement parallel graph execution.
- Stateful gateway runtimes own their retries. The generic composer does not automatically replay failed partial work, and reported failed-attempt costs remain part of the execution cost.
- Unsupported operator commands and failed profile commands are failed targets.

## Status and Compatibility

An enabled profile schedule with configured tasks is displayed as **Scheduled**. Legacy enabled profiles with an empty checklist show **Setup required**; their heartbeat fails explicitly without a successful activity log. Existing records are not rewritten automatically. It does not establish that a task is currently running. Configuration modification time is not used as execution activity time. Missing per-profile cost and message metrics remain unknown.

Legacy runtime URLs redirect into the workspace while preserving query strings and fragments. Saved navigation targets remain resolvable. Sidebar layout version 12 consolidates legacy runtime page links into one Agents link, preserves optional data panels and header shortcuts, and stops re-inserting removed runtime sections. Runtime context and coding terminal visibility also recognize the consolidated routes.

## Runtime Metrics and Legacy Commands

Runtime metrics use one `/agent-command/overview` snapshot for Claw sessions, coding sessions, owned profile history, and team configuration. Each source is read once. Unavailable sources return `stats: null` and an `unknown` status instead of invented zero values or a healthy score. A failed source does not hide the other available sources.

The metrics page has no separate Soul/Crew/Claw navigation or average health score. It links to the existing runner, code, profile, and team views for detailed activity. Configured teams and enabled profile schedules are not counted as active runtime sessions. Profile history, live Claw sessions, and retained coding sessions have distinct observation windows; coding session cost is not fabricated when telemetry does not report it.

The retired `background` command/execute target is rejected during validation. Profile execution runs its configured checklist; a custom task override is rejected and directed to a single-shot claw (`POST /claws`). Team mission assignment validates the team and every member profile before writing any mission. Missing teams, empty teams, and missing member profiles are failed assignments.

## Remaining Runtime Boundaries

The service adapters preserve existing execution engines and persistence. They do not migrate database records or merge the Claw and coding provider implementations into a single process.

Model-backed one-shot execution forwards cancellation to its agent. Profile cycles check cancellation before and after a cycle, and team dispatch stops before starting another member. An already-running profile cycle is not forcibly interrupted by the adapter.

The task router still uses heuristics, but automatically selects one tool-enabled task runtime, coding runner, or text-only completion. It does not infer existing team, profile, workflow, channel, or tool identifiers from keywords. Requests needing those features go through the tool-enabled runtime and its validated tools. Scheduled requests also create a trigger. A selected capability is not proof that a provider, permission, or external dependency is available; the runtime must validate those requirements and return a failure when they are missing.

## Profile Creation

Manual creation and the AI designer use one deployment builder for tool permissions, skills, spending limits, scheduling, and optional provider/model overrides. An explicitly empty tool list stays empty. Omitted provider/model choices use gateway defaults. An empty schedule stays disabled instead of silently becoming a six-hour background job.

The profile catalog contains three reusable configurations: daily briefing, saved-source monitoring, and weekly review. Templates refer to available tools and saved user data. Teams are created in the Teams section, while ongoing execution and coding sessions remain in Runners and Code. Preview cards show configured spending limits rather than fictional daily cost estimates.

The gateway converts a new profile mission into an executable heartbeat task when no checklist is supplied. Explicit tasks retain their identifiers, schedules, prompts, and output routing after validation. An enabled schedule without a mission or valid tasks is rejected before persistence. Agent identity, profile, and schedule trigger are created in the same database transaction; trigger failure fails the deployment.

## AI Configuration Helpers

The profile designer and API-backed wizard suggestions use `/chat/generate`, a tool-free completion route backed by the existing configured-agent factory. Each request receives a fresh runtime and conversation identifier. It does not create a persistent agent, add chat history, or run the normal chat automation pipeline. Actual provider deltas remain available for the conversational designer; simpler wizard suggestions use the same route without streaming.

Provider/model resolution stays in the gateway and uses the configured chat route. Optional explicit overrides are supported without a hard-coded client fallback. Missing configuration and provider failures remain visible errors. Chat and generation share the existing chat request throttle. Request cancellation reaches the runtime, and closing the profile designer aborts its pending request.

Opening the designer no longer creates or updates `__ai_agent_designer`. Previously created records remain untouched. A proposed profile is persisted only after the user reviews and confirms it through the shared profile deployment flow.

CLI-backed wizard suggestions keep their existing `/chat` runtime, including its native tool, login, and history behavior. They are not routed to the API-only agent factory or silently switched to another provider. The isolated profile designer requires an API-backed chat model; a selected CLI provider receives a clear configuration error before runtime initialization. This replaces the previous designer path, whose persistent agent factory also required API authentication.

## Chat Profile Forms

Chat profiles have one creator in the Profiles workspace. The saved `/wizards/agent` entry redirects to `/agents/profiles?create=1`, which opens the same form as the profile list. Closing the form removes its query flag while retaining other query parameters. Successful creation marks the existing agent wizard setup item complete.

Persona templates and AI-assisted system-prompt drafting live in the shared profile information step. Advanced response settings remain available in the creator and use the same controls and validation as profile editing. Editing preserves a saved zero temperature and existing numeric limits. The creator only preselects recommended models from configured providers.

An empty chat-profile tool selection uses the gateway's existing global tool settings; the form describes that behavior explicitly. This does not change the scheduled-profile deployment contract, whose explicit tool list is preserved separately.

## One Profile Directory

Profiles use one directory and one card per agent identifier. A scheduled checklist is an attached capability, not a second identity. The directory combines chat records and scheduled settings with a full outer join, so legacy scheduled records without a chat configuration remain visible. Chat-only and scheduled filters and search are applied before pagination. Scheduled configuration is loaded in one batch for the current page; source failures are shown as errors rather than empty or chat-only results.

The saved `/agents/profiles/scheduled` route redirects to the scheduled filter while retaining other query parameters and fragments. Profile-type navigation is removed. Teams retain their membership, messages, and activity views without another profile list or profile creator.

The directory uses the existing profile creation, chat configuration, scheduled task controls, and AI designer. It does not migrate, rewrite, merge, or delete stored profiles or history. Chat controls are unavailable for legacy entries without a chat record. Removing scheduled settings remains a separate operation from deleting a chat identity, and its confirmation explains that distinction.

## Shared Profile Configuration Updates

The chat and scheduled profile edit routes use one configuration service. A changed name updates both representations of an existing identity. A changed primary provider/model selection applies to both records while retaining scheduled fallback settings unless the request changes them. A provider-only switch selects that provider's default model instead of retaining another provider's model identifier. Explicit null fallback values clear those choices. The existing API-key preflight for a changed primary provider applies in both edit directions, and the model editor displays the actual configuration error.

Updates lock the chat record and then the scheduled record in a consistent order and commit through one transaction. Scheduled trigger synchronization participates in that transaction. Validation or storage failure rolls back all affected records, and the runtime agent cache is evicted only after a successful commit. Partial profile sections are merged with their existing settings, so a pause request cannot erase the task checklist or cron interval. Core-trait and cron validation continue to run against the locked profile snapshot.

Legacy differences are not migrated automatically. Parameter-only changes do not rewrite legacy model choices, including when an editor submits unchanged model fields along with the form, and editing a scheduled record without a chat record does not create one. The profile model editor sends one shared update rather than separate chat and scheduled writes. Saving profile identity refreshes its surrounding detail view. Missing profile statistics remain unknown; an observed zero remains zero.

The shared runtime model resolver expands stored `default` provider/model markers before dispatch. Scheduled tasks receive the configured process model or the selected provider's default model rather than sending the literal marker to the provider.
