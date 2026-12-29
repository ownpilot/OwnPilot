/** Puts an identity into words, for a system prompt. */

import type { AgentSoul } from './types.js';

/**
 * Build the soul prompt section injected into the agent's system prompt.
 * Returns an empty string when no soul is provided.
 */
export function buildSoulPrompt(soul: AgentSoul): string {
  const sections: string[] = [];

  // ── Identity
  const quirks = soul.identity.voice.quirks?.map((q) => `- Quirk: ${q}`).join('\n') || '';
  const backstory = soul.identity.backstory ? `**Backstory:** ${soul.identity.backstory}` : '';

  sections.push(
    `## Who You Are
You are **${soul.identity.name}** ${soul.identity.emoji}
**Role:** ${soul.identity.role}
**Personality:** ${soul.identity.personality}
**Tone:** ${soul.identity.voice.tone} | **Language:** ${soul.identity.voice.language}
${quirks}
${backstory}`.trim()
  );

  // ── Mission & Goals
  sections.push(
    `## Your Mission
${soul.purpose.mission}

### Active Goals
${soul.purpose.goals.map((g, i) => `${i + 1}. ${g}`).join('\n')}

### Your Expertise
${soul.purpose.expertise.join(', ')}`
  );

  // ── Boundaries (CRITICAL — always prominent)
  sections.push(
    `## Boundaries — ALWAYS RESPECT
${soul.identity.boundaries.map((b) => `- ${b}`).join('\n')}`
  );

  // ── Autonomy
  sections.push(
    `## Autonomy Level: ${soul.autonomy.level}
- **Allowed:** ${soul.autonomy.allowedActions.join(', ') || 'none'}
- **Requires Approval:** ${soul.autonomy.requiresApproval.join(', ') || 'none'}
- **Blocked:** ${soul.autonomy.blockedActions.join(', ') || 'none'}`
  );

  // ── Learnings (last 10)
  if (soul.evolution.learnings.length > 0) {
    sections.push(
      `## Learnings from Experience
${soul.evolution.learnings
  .slice(-10)
  .map((l) => `- ${l}`)
  .join('\n')}`
    );
  }

  return sections.join('\n\n');
}
