# Proposal: fewer ways to run work

Status: proposal, 2026-12-24. Steps 0, 1 and 2 are implemented.

## The problem

OwnPilot can run multi-step or unattended work in six ways: workflows, claws, plans, agentic tasks, Pulse, and profile heartbeats. Each has its own screens, tools, stored data and permission handling. The model has to pick between them, and every fix has to be made several times: the audits repeatedly found a permission check that one runner had and another lacked.

The target is three ideas a user can tell apart:

| Idea         | Answers                              |
| ------------ | ------------------------------------ |
| **Workflow** | "Do these steps, in this order"      |
| **Claw**     | "Reach this goal, work out how"      |
| **Trigger**  | "Start something at this time/event" |

Profiles and teams stay as they are: configuration, not engines (see `AGENT_CONSOLIDATION.md`).

## 1. Agentic tasks: remove, keep a "Run a task" form

_Done on 2026-12-25. Coding sessions stay on the Code page, which the form links to._

About 6,200 lines of code and 2,100 of tests.

- It adds no engine. Every step is handed to an existing one (claw, workflow, coding agent, trigger, channel, model call).
- Execution history lives in one in-process object, so a restart loses it.
- Its router chooses the runtime with keyword heuristics.

**Change:** the Tasks page becomes a form that starts a single-shot claw, or a coding session when the user picks one. Claws already have stored history, an audit log, budgets and a permission gate.

**Users notice:** the Tasks page looks different, and `ownpilot agentic` and `/agentic/*` go away. There is no stored data to migrate.

**Check first:** `POST /agentic/execute` is the documented replacement for custom profile task overrides; point it at claws before removing it.

## 2. Pulse: turn into a trigger that is off by default

_Decided on 2026-12-25: Pulse stays, but is off for new installations, and its settings are now saved. Its rules, blocked actions, cooldowns and history are features people can use, and a plain trigger would lose them. The text below is the original proposal._

About 4,700 lines of code and 8,700 of tests, of which the risk assessment (`autonomy/risk.ts`) and the settings stay, because approvals use them.

- It is on by default and wakes every 5 to 15 minutes outside quiet hours (22:00 to 07:00).
- It used to call the model whenever a signal was present, so one forgotten goal could mean 60 to 180 model calls a day. Since step 0 the same signals cost one call a day.

**Change:** one built-in "Daily check-in" trigger, morning and evening, using the existing `chat` action and the same signals. The user turns it on. The signal rules (about 8 small functions) are worth keeping; the engine, timers, cooldowns and separate log are not.

**Users notice:** fewer unprompted messages, and lower cost. Existing installations with Pulse on get the trigger enabled, so check-ins do not stop silently.

## 3. Plans: convert to workflows

About 4,500 lines of code and 2,100 of tests.

| Plan step      | Workflow node                      |
| -------------- | ---------------------------------- |
| `tool_call`    | `toolNode`                         |
| `llm_decision` | `llmNode`                          |
| `user_input`   | `approvalNode` (needs a text form) |
| `condition`    | `conditionNode`                    |
| `parallel`     | `parallelNode`                     |
| `loop`         | `forEachNode` (needs "until")      |
| `sub_plan`     | `subWorkflowNode`                  |

Two gaps have to be closed in workflows first: asking the user for text, and looping until a condition holds. Plans also have checkpoints and rollback; decide whether anyone uses them before porting them.

**Change:** close the gaps, convert stored plans with a migration, then keep `create_plan` and `execute_plan` as thin tools that write and run a workflow, so existing prompts keep working.

**Users notice:** plans appear under Workflows. This is the only step that moves stored user data, so it comes last and needs a backup and a dry run.

## Order

| Step | What                                    | Risk   | Moves user data |
| ---- | --------------------------------------- | ------ | --------------- |
| 0    | Limit repeated Pulse calls              | Low    | No              |
| 1    | Agentic tasks to claws                  | Low    | No              |
| 2    | Pulse off by default (kept as is)       | Low    | No              |
| 3    | Workflow gaps: text input, loop "until" | Medium | No              |
| 4    | Plans to workflows                      | High   | Yes             |

Steps 1 and 4 remove code; step 2 no longer does.

## Not proposed

- Merging heartbeats into claws. Profiles depend on them, and their settings were consolidated recently.
- Removing coding agents, channels, MCP or skills.

## Decisions needed

1. Are plan checkpoints and rollback used?
