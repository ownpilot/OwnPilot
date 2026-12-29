# Automation

What OwnPilot does without you, from simple to large.

| You want                                          | Take                        |
| ------------------------------------------------- | --------------------------- |
| to be told something at a certain time            | a **reminder**              |
| one thing at a certain time or after an event     | a **trigger**               |
| several steps that are always the same            | a **workflow**              |
| a larger task, whose steps are not known before   | a **claw**                  |
| a role that keeps coming back, like a news editor | a claw with an **identity** |
| that it notices things by itself                  | **Pulse**                   |
| changes in a code project                         | a **coding agent**          |

You can ask for most of these in the chat: "remind me every weekday at nine", "make a workflow that …", "start a claw that …".

## Reminders

A task can have a time to remind you, an event a number of minutes before its start, and a habit a time of the day. Say "remind me at six to call mom", or set it in the form. OwnPilot checks once a minute. After a time without the gateway, it still tells you about tasks of the last day, and about events until half an hour after their start. The reminder of an event that takes the whole day counts from nine o'clock.

A reminder comes in the web interface and over one channel: the first of Telegram, WhatsApp, Discord, Slack, Matrix, email and SMS that is connected and where you are the owner. So do the notifications of triggers, workflows and the assistant.

**Your Google Calendar** can remind you as well: on the Calendar page, choose **Connect Google** and enter the “Secret address in iCal format” from the settings of that calendar. The iCal address of another calendar works, too. OwnPilot reads the events of the last 30 days and the next year every 15 minutes, and does not write to the calendar. An invitation that you declined is left out when Google names the calendar after your email address, as it does with the main one. Whoever has the address can read the calendar: if it gets out, reset it in Google.

The time is that of the computer where the gateway runs. Docker runs in UTC: set `TZ`, for example `TZ=Europe/Istanbul`, in `.env`. Schedules go by the same clock.

## Triggers

| Type        | Runs                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| `schedule`  | at the times of a cron expression, or once at a time that you choose                                        |
| `event`     | after an event, such as `message_received` or `goal_completed`                                              |
| `condition` | when a check is true: `stale_goals`, `upcoming_deadline`, `memory_threshold`, `low_progress`, `no_activity` |
| `webhook`   | when another program calls it                                                                               |

It then runs a prompt, a tool or a workflow, or sends a notification. The answer to a prompt comes to you like a notification when **Send me the answer** is on, and stays in the history of the trigger otherwise. For triggers from before this option, it is off.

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

## Identities

An identity gives a claw a name, a role, a personality and a mission, and says what it may do. You make one under **Agents → Profiles**. With a schedule, OwnPilot also makes the claw that does the mission at these times: a single run each time, with a budget for the day and the month. Find it under **Agents → Runners**, where you can pause it, change its times and read what it did.

- The claw keeps to the allowed and blocked actions of its identity, and so do the claws that it starts. When the identity cannot be read, it does not run.
- It uses the model of the identity, unless it has its own.
- You can chat with the same profile. An identity that a claw has cannot be removed.

## Pulse

Pulse looks at goals, memories and other data every 5 to 15 minutes, more often when much happens, and acts when it finds a reason. It is off at first. Under **Autonomy** you turn it on, choose its rules and block actions.

## Coding agents

OwnPilot starts Claude Code, Codex or Gemini CLI on your computer, shows the terminal and keeps the result. They have to be installed, and use their own login or an API key from the Config Center. They may work in the workspace only, unless you set `OWNPILOT_CODING_AGENT_ANY_DIR=true`.

## What needs a yes

- **A tool that you put into a trigger or a workflow runs as you wrote it**, without a question. Add an approval step where you want one. Code execution and command line tools whose own permission is to ask are refused there. When the assistant writes it in the chat, it asks you first if there is an action with consequences in it.
- **When the assistant decides itself what to do** in a trigger with a prompt or in Pulse, nobody is there to ask, so an action with consequences is refused.
- Claws have limits of their own, see above.

[Tools](TOOLS.md) shows which ones ask.
