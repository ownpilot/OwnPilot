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
