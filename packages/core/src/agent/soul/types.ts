/**
 * An identity (soul): who an agent is, what it is for and what it may do. It is part of the
 * prompt of a chat profile, and of each claw that has it.
 */

// ============================================================
// AGENT SOUL — persistent identity, injected into every prompt
// ============================================================

export interface AgentSoul {
  id: string;
  agentId: string;

  identity: SoulIdentity;
  purpose: SoulPurpose;
  autonomy: SoulAutonomy;
  evolution: SoulEvolution;

  /** AI Provider configuration */
  provider?: {
    /** Primary provider ID */
    providerId: string;
    /** Primary model ID */
    modelId: string;
    /** Fallback provider if primary fails */
    fallbackProviderId?: string;
    /** Fallback model if primary fails */
    fallbackModelId?: string;
  };

  /** Skill access configuration */
  skillAccess?: {
    /** Skill/extension IDs this agent can access */
    allowed: string[];
    /** Skill/extension IDs explicitly blocked */
    blocked: string[];
  };

  createdAt: Date;
  updatedAt: Date;
}

// ── Identity ────────────────────────────────────────

export interface SoulIdentity {
  /** Display name: "Scout", "Ghost", "Forge", "Radar" */
  name: string;
  /** Emoji identifier: "🔍", "✍️", "⚒️", "📡" */
  emoji: string;
  /** Role description: "X/Twitter Trend Researcher" */
  role: string;
  /** Personality description */
  personality: string;
  /** Voice configuration */
  voice: SoulVoice;
  /** Hard boundaries the agent must always respect */
  boundaries: string[];
  /** Optional backstory for richer personality */
  backstory?: string;
}

export interface SoulVoice {
  /** Tone: "casual-professional" | "analytical" | "creative" */
  tone: string;
  /** Language preference */
  language: 'tr' | 'en' | 'both';
  /** Personality quirks: "Uses cooking analogies", "Ends reports with haiku" */
  quirks?: string[];
}

// ── Purpose ─────────────────────────────────────────

export interface SoulPurpose {
  /** Single-sentence mission statement */
  mission: string;
  /** Active goals (can link to Goals system) */
  goals: string[];
  /** Domain expertise areas */
  expertise: string[];
  /** Preferred tools (weighted in search_tools results) */
  toolPreferences: string[];
  /** Knowledge domains for memory search */
  knowledgeDomains?: string[];
}

// ── Autonomy ────────────────────────────────────────

export interface SoulAutonomy {
  /** From 0 (asks for everything) to 4 (acts on its own) */
  level: 0 | 1 | 2 | 3 | 4;

  /** Actions the agent can perform freely */
  allowedActions: string[];
  /** Actions permanently blocked */
  blockedActions: string[];
  /** Actions requiring user approval */
  requiresApproval: string[];
}

// ── Evolution ───────────────────────────────────────

export interface SoulEvolution {
  /** Current version number */
  version: number;

  /** Immutable core traits (agent's DNA) */
  coreTraits: string[];
  /** Traits that evolve through experience */
  mutableTraits: string[];

  /** Lessons learned from experience (capped at 50) */
  learnings: string[];
  /** User feedback history (capped at 100) */
  feedbackLog: SoulFeedback[];
}

export interface SoulFeedback {
  id: string;
  timestamp: Date;
  type: 'praise' | 'correction' | 'directive' | 'personality_tweak';
  content: string;
  appliedToVersion: number;
  source: 'user' | 'self_reflection' | 'peer_feedback';
}

// ============================================================
// SOUL VERSION
// ============================================================

export interface SoulVersion {
  id: string;
  soulId: string;
  version: number;
  /** Null when the snapshot column is corrupt or missing in the DB row. */
  snapshot: AgentSoul | null;
  changeReason?: string;
  changedBy?: string;
  createdAt: Date;
}
