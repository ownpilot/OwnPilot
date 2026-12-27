# Architecture

For people who change the code. The rules for each part are in [`CLAUDE.md`](../CLAUDE.md), and the reasons for some decisions in [`ADR`](ADR).

```
 web interface   messengers   API and MCP clients   schedule
        └────────────┴────────────┬─────────────────────┘
                              gateway ─── PostgreSQL
                                 │
                                core ─── AI providers
```

| Package   | Knows                                                                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`    | the agent loop, clients of the AI providers, tool definitions, plugins, events, sandbox, and the interfaces of the services. It has no database |
| `gateway` | HTTP, WebSocket, the database, channels, and everything that makes a tool do something                                                          |
| `ui`      | the web interface. It talks to the gateway only, and takes one module of core: the widgets in answers                                           |
| `cli`     | the `ownpilot` command. It starts the gateway or calls its API                                                                                  |

`core` never imports from `gateway`. Where core needs something of the gateway, it has an interface with `getX()` and `setX()`, and the gateway sets it when it starts.

## Start

`startGateway()` in `packages/gateway/src/boot.ts` is the only way to start, for Docker, development and the command line. `boot/load-env.js` is its first import, because modules read the environment while they load.

## A message

Every chat takes the same way, from the web and from a channel: `getMessageBus().process()` runs these steps (`services/middleware/`).

| Step                 | What it does                                                      |
| -------------------- | ----------------------------------------------------------------- |
| audit                | writes down what happened                                         |
| persistence          | stores the message and the answer                                 |
| post-processing      | takes memories, goals and more out of the conversation afterwards |
| request-preprocessor | finds the tools and skills that fit                               |
| context-injection    | adds memories and the skills to the message                       |
| agent-execution      | runs the agent                                                    |

The agent sends the conversation to the model, runs the tools that the model asks for, and repeats this until there is an answer. Agents are shared, so a turn holds the lane of its agent (`services/agent/agent-lane.ts`) from start to end.

### What the model sees

Providers charge much less for the part of a request that they have seen before, and that part has to be equal from the first character on. So:

- The system prompt of a conversation does not change. What changes, such as the time and the memories, goes into the user's message.
- Old messages are not rewritten. Only when the context gets full, old results of tools are shortened, and the conversation is summed up (`compactContext`).
- The request declares four small tools, or the tools that the chosen CLI or agent needs, and not all of them.

`services/agent/prefix-stability.test.ts` watches this.

## A tool call

1. The model calls `use_tool`. `governedCalls()` in `services/permission/tool-calls.ts` finds out what that runs, also inside of a trigger or a workflow.
2. In a chat, `decideToolCall()` in `services/permission/ask.ts` allows it, refuses it, or asks the user.
3. For claws, souls and Pulse, `DefaultPermissionGate` in `services/permission/gate.ts` checks the limits of that one.
4. The registry checks the parameters and runs the tool.

A path that a tool gets goes through `resolveAllowedPath()`, and an address through `safeFetch()`, which refuses private addresses and checks every redirect.

## A call of a model

`connectProvider()` in `services/provider/connection.ts` joins the catalog with your own settings and the key. The client that it gives checks the budget before each call and records what it cost afterwards. Prices and limits come from the synced catalog, never from code.

## Events

What happens is published on the event bus of core (`core/src/events/`). `ws/legacy-events.ts` sends the events that the web interface needs over the WebSocket, and the interface loads the changed data again.

## Data

See [Database](DATABASE.md). Files are in the data directory (`OWNPILOT_DATA_DIR`): workspaces, extensions, skills, and the key for the secrets in the database.
