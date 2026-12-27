# Automation

What OwnPilot does without you, from simple to large.

| You want                                          | Take                             |
| ------------------------------------------------- | -------------------------------- |
| one thing at a certain time or after an event     | a **trigger**                    |
| several steps that are always the same            | a **workflow**                   |
| a larger task, whose steps are not known before   | a **claw**                       |
| a role that keeps coming back, like a news editor | a **soul**, or several as a crew |
| that it notices things by itself                  | **Pulse**                        |
| changes in a code project                         | a **coding agent**               |

You can ask for most of these in the chat: "remind me every weekday at nine", "make a workflow that …", "start a claw that …".

## Triggers

| Type        | Runs                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| `schedule`  | at the times of a cron expression                                                                           |
| `event`     | after an event, such as `message_received` or `goal_completed`                                              |
| `condition` | when a check is true: `stale_goals`, `upcoming_deadline`, `memory_threshold`, `low_progress`, `no_activity` |
| `webhook`   | when another program calls it                                                                               |

It then runs a prompt, a tool or a workflow, or sends a notification.

**A webhook** gets an address and a secret when you save it. Open the trigger again under **Triggers** to see them. The caller sends `POST /webhooks/trigger/<id>` with two headers:

- `X-Webhook-Timestamp`: the time in seconds since 1970
- `X-Webhook-Signature`: HMAC-SHA256 of `<timestamp>.<body>` with the secret, in hex

A workflow gets the body of the call as `{{inputs.__webhook.body}}`. A prompt gets it as data, and because somebody else wrote it, the assistant can only look things up, add something and notify you there. Take a workflow for more. A tool runs as you set it up. While the trigger still runs, or the trigger engine is stopped, the answer is 409, and the caller can try again.

## Workflows

The editor joins tools, models, conditions, loops, parallel branches, code, HTTP requests, approvals, claws and more. The copilot in the editor builds one from a description, and the assistant in the chat can write one of tools, AI and approvals. A workflow that waits for an approval, or was cut off by a restart, goes on where it was.

## Claws

A claw works on a mission in cycles. It has a workspace with files, and keeps its instructions, tasks, memory and log there in the folder `.claw/`.

- **Mode:** `single-shot` once, `continuous` without a break, `interval` from time to time, `event` after an event.
- **End:** when the mission is done, or by a condition: `max_cycles:N`, `idle:N`, `on_report`, `on_error`, `plan_complete`.
- **Limits:** turns, tool calls, time and money, for each claw. There is no limit for money until you set one. After five errors in a row it stops.
- **Safety:** it may not delete, push to git, run destructive commands or change itself, unless you allow it for this claw.
- When it needs something from you, it asks for it and waits.

## Souls and crews

A soul is an agent with a personality, a mission and a checklist. It wakes up on a schedule (its heartbeat), does the checklist, and can write to you and to other souls. Each has a budget per run, day and month, lists of what it may do, and quiet hours. A crew is a group of souls that hands work to each other.

## Pulse

Pulse looks at goals, memories and other data every 5 to 15 minutes, more often when much happens, and acts when it finds a reason. It is off at first. Under **Autonomy** you turn it on, choose its rules and block actions.

## Coding agents

OwnPilot starts Claude Code, Codex or Gemini CLI on your computer, shows the terminal and keeps the result. They have to be installed, and use their own login or an API key from the Config Center. They may work in the workspace only, unless you set `OWNPILOT_CODING_AGENT_ANY_DIR=true`.

## What needs a yes

- **A tool that you put into a trigger or a workflow runs as you wrote it**, without a question. Add an approval step where you want one. Code execution and command line tools whose own permission is to ask are refused there. When the assistant writes it in the chat, it asks you first if there is an action with consequences in it.
- **When the assistant decides itself what to do** in a trigger with a prompt or in Pulse, nobody is there to ask, so an action with consequences is refused.
- Claws and souls have limits of their own, see above.

[Tools](TOOLS.md) shows which ones ask.
