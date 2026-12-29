/** What the copilot knows on the pages of profiles with an identity. */

export function buildAutonomousCopilotSection(_contextData?: Record<string, unknown>): string {
  return `
### Profiles with an identity

The user looks at the identities (souls) of agents.

- An identity says who an agent is (name, role, personality, boundaries), what it is for (mission, goals, expertise) and what it may do (allowed and blocked actions, skills).
- It is part of the prompt when the user chats with this profile, and of every claw that has it.
- Claws do the work of an identity. A claw keeps to what its identity may do, and uses the model of the identity unless it has its own.
- To run a mission at set times, choose a schedule when the profile is created, or open a claw under Runners and add one under Schedules. Budgets, history and pausing belong to the claw.
- An identity cannot be removed while claws have it.
- Feedback on an identity (praise, correction, directive, tweak) becomes part of what it has learned, and makes a new version.`;
}
