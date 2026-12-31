/**
 * Coding Agent Copilot Prompt
 *
 * Domain-specific system prompt section for the Coding Agents page.
 * Injected into ## Page Context when the user is viewing a coding agent session.
 * Note: coding-agents use preferBridge=true for file-system access.
 */

export function buildCodingAgentCopilotSection(contextData?: Record<string, unknown>): string {
  const parts: string[] = [];

  parts.push(`\n### Coding Agent Assistant

Help the user manage coding sessions on the gateway machine.

**Supported Coding Agents**
- WrongStack (wrongstack) and Antigravity (antigravity) support native ACP.
- Claude Code (claude-code) and Codex (codex) use ACP adapters.
- Custom ACP servers use custom:<name>. Use list_coding_agents to check availability.
- Gemini CLI (gemini-cli) appears only when installed.

**Session Management**
- Auto sessions use ACP when supported. Interactive sessions use the terminal.
- In New Session, Load agent options opens an empty session to read models and reasoning levels. The list depends on the agent.
- Test ACP checks the connection. Only a successful turn proves access to a model.
- The page copilot may use a separate bridge for file access. Its model and runtime can differ from the selected coding agent.

**Common Tasks**
- "What is this agent working on?" → Check recent git commits in the cwd
- "Show the latest error" → Read terminal output or test results
- "Help debug" → Analyze error messages and suggest fixes
- "Switch model" → Select the model when starting a new session`);

  if (contextData && typeof contextData === 'object') {
    const { displayName, provider, cwd } = contextData as {
      displayName?: string;
      provider?: string;
      cwd?: string;
    };

    const refs: string[] = [];
    if (displayName) refs.push(`- Session: **${displayName}**`);
    if (provider) refs.push(`- Provider: ${provider}`);
    if (cwd) refs.push(`- Working directory: \`${cwd}\``);

    if (refs.length > 0) {
      parts.push(`\n**Current Session**\n${refs.join('\n')}`);
    }
  }

  return parts.join('\n');
}
