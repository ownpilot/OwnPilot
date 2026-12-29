import { describe, it, expect } from 'vitest';
import { buildSoulPrompt } from './builder.js';
import type { AgentSoul } from './types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSoul(overrides: Partial<AgentSoul> = {}): AgentSoul {
  return {
    id: 'soul-1',
    agentId: 'agent-1',
    identity: {
      name: 'Scout',
      emoji: '🔍',
      role: 'Trend Researcher',
      personality: 'curious',
      voice: { tone: 'casual', language: 'en' },
      boundaries: ['No politics', 'No spam'],
    },
    purpose: {
      mission: 'Find the best trends',
      goals: ['Goal A', 'Goal B'],
      expertise: ['social media', 'data analysis'],
      toolPreferences: [],
    },
    autonomy: {
      level: 3,
      allowedActions: ['search_web'],
      blockedActions: ['delete_data'],
      requiresApproval: ['publish'],
    },
    evolution: {
      version: 1,
      coreTraits: [],
      mutableTraits: [],
      learnings: [],
      feedbackLog: [],
    },
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// buildSoulPrompt()
// ---------------------------------------------------------------------------

describe('buildSoulPrompt() — identity', () => {
  it('includes agent name and emoji', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).toContain('Scout');
    expect(result).toContain('🔍');
  });

  it('includes role and personality', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).toContain('Trend Researcher');
    expect(result).toContain('curious');
  });

  it('includes backstory when provided', () => {
    const soul = makeSoul();
    soul.identity.backstory = 'Was once a journalist';
    const result = buildSoulPrompt(soul);
    expect(result).toContain('Was once a journalist');
  });

  it('includes voice quirks when provided', () => {
    const soul = makeSoul();
    soul.identity.voice.quirks = ['Uses cooking analogies'];
    const result = buildSoulPrompt(soul);
    expect(result).toContain('Uses cooking analogies');
  });

  it('handles empty backstory gracefully', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).not.toContain('Backstory:');
  });

  it('handles empty quirks gracefully', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).not.toContain('Quirk:');
  });
});

describe('buildSoulPrompt() — boundaries', () => {
  it('includes boundaries in the ALWAYS RESPECT section', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).toContain('ALWAYS RESPECT');
    expect(result).toContain('No politics');
    expect(result).toContain('No spam');
  });
});

describe('buildSoulPrompt() — mission & goals', () => {
  it('includes mission and numbered goals', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).toContain('Find the best trends');
    expect(result).toContain('Goal A');
    expect(result).toContain('Goal B');
  });

  it('includes expertise areas', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).toContain('social media');
    expect(result).toContain('data analysis');
  });
});

describe('buildSoulPrompt() — autonomy', () => {
  it('includes autonomy level and allowed/blocked/approval actions', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).toContain('Autonomy Level: 3');
    expect(result).toContain('search_web');
    expect(result).toContain('delete_data');
    expect(result).toContain('publish');
  });
});

describe('buildSoulPrompt() — learnings', () => {
  it('shows last 10 learnings when there are more than 10', () => {
    const soul = makeSoul();
    // learning-0 … learning-14 (15 total); slice(-10) = learning-5 … learning-14
    soul.evolution.learnings = Array.from({ length: 15 }, (_, i) => `learning-${i}`);
    const result = buildSoulPrompt(soul);
    expect(result).toContain('learning-5'); // first of last 10
    expect(result).toContain('learning-14'); // last
    expect(result).not.toContain('learning-0'); // trimmed
    expect(result).not.toContain('learning-4'); // trimmed
  });

  it('omits learnings section when learnings array is empty', () => {
    const result = buildSoulPrompt(makeSoul());
    expect(result).not.toContain('Learnings from Experience');
  });
});
