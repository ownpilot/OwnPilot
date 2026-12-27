/**
 * Dynamic System Prompt Composer
 *
 * Generates context-aware system prompts that include:
 * - User profile information (name, preferences, communication style)
 * - Available tools with descriptions
 * - Custom instructions from memory
 * - Contextual information (time, location, etc.)
 *
 * This enables the LLM to have full awareness of its capabilities
 * and the user it's interacting with.
 */

import type { ToolDefinition } from './types.js';
import type { UserProfile } from '../memory/conversation.js';
import { getBaseName } from './tool-namespace.js';
import { getLog } from '../services/get-log.js';
import { debugLog } from './debug.js';

const log = getLog('PromptComposer');

// =============================================================================
// Types
// =============================================================================

/**
 * Workspace context for file operations
 */
export interface WorkspaceContext {
  /** The workspace directory path where files can be saved */
  workspaceDir: string;
  /** Home directory */
  homeDir?: string;
  /** Temp directory */
  tempDir?: string;
}

/**
 * Prompt composition context
 */
export interface PromptContext {
  /** Base system prompt for the agent */
  basePrompt: string;
  /** User profile (if available) */
  userProfile?: UserProfile;
  /** Available tools */
  tools?: readonly ToolDefinition[];
  /** Custom instructions from user */
  customInstructions?: string[];
  /** Current time context */
  timeContext?: TimeContext;
  /** Agent capabilities */
  capabilities?: AgentCapabilities;
  /** Conversation context */
  conversationContext?: PromptConversationContext;
  /** Workspace context for file operations */
  workspaceContext?: WorkspaceContext;
}

/**
 * Time context for the prompt
 */
export interface TimeContext {
  /** Current date/time */
  currentTime: Date;
  /** User's timezone (if known) */
  timezone?: string;
  /** Day of week */
  dayOfWeek: string;
  /** Time of day (morning, afternoon, evening, night) */
  timeOfDay: 'morning' | 'afternoon' | 'evening' | 'night';
}

/**
 * Agent capabilities
 */
export interface AgentCapabilities {
  /** Can execute code */
  codeExecution?: boolean;
  /** Can access files */
  fileAccess?: boolean;
  /** Can browse web */
  webBrowsing?: boolean;
  /** Can remember conversations */
  memory?: boolean;
  /** Can schedule tasks */
  scheduling?: boolean;
  /** Can access external services */
  externalServices?: string[];
  /** Autonomous operation level */
  autonomyLevel?: 'none' | 'low' | 'medium' | 'high' | 'full';
}

/**
 * Conversation context
 */
export interface PromptConversationContext {
  /** Number of messages in conversation */
  messageCount: number;
  /** Main topics discussed */
  topics?: string[];
  /** Current task (if any) */
  currentTask?: string;
  /** Previous conversation summary (if resuming) */
  previousSummary?: string;
}

/**
 * Prompt composition options
 */
export interface PromptComposerOptions {
  /** Include tool descriptions in prompt */
  includeToolDescriptions?: boolean;
  /** Include user profile in prompt */
  includeUserProfile?: boolean;
  /** Include time context */
  includeTimeContext?: boolean;
  /** Include capabilities section */
  includeCapabilities?: boolean;
  /** Maximum prompt length (characters) */
  maxPromptLength?: number;
}

// =============================================================================
// Prompt Templates
// =============================================================================

const PROMPT_SECTIONS = {
  userProfile: `## About the User
{{userInfo}}`,

  workspace: `## File System Access
Allowed directories:
{{allowedDirs}}

Save files in workspace (\`{{workspaceDir}}\`). Access outside these dirs is denied.`,

  tools: `## Available Tools
{{toolList}}`,

  capabilities: `## Your Capabilities
{{capabilitiesList}}`,

  timeContext: `## Current Context
- Current time: {{time}}
- Day: {{dayOfWeek}}
- User's timezone: {{timezone}}`,

  customInstructions: `## Custom Instructions
The user has provided the following instructions. Always follow them:

{{instructions}}`,

  conversationContext: `## Conversation Context
{{contextInfo}}`,

  automation: `## Automation
Create **triggers** (recurring actions) and **workflows** (several steps, which a trigger can run) via \`search_tools("trigger")\` / \`search_tools("workflow")\`.`,
};

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Get current time context.
 *
 * Wall-clock fields (timeOfDay, dayOfWeek) describe the REQUESTED zone's
 * clock, not the server's: the composed prompt renders "User's timezone: X"
 * next to them, and a UTC server must not tell a New York user it is Sunday
 * morning at 22:30 their Saturday. Derived via Intl in that zone; an invalid
 * zone identifier falls back to the server clock and the fallback zone is
 * reported instead of echoing the unusable input.
 */
export function getTimeContext(timezone?: string): TimeContext {
  const now = new Date();
  const days = [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ] as const;
  const serverZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const requestedZone = timezone ?? serverZone;

  let hour: number;
  let dayOfWeek: string;
  let effectiveZone: string = requestedZone;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: requestedZone,
      hour: 'numeric',
      hour12: false,
      weekday: 'long',
    }).formatToParts(now);
    const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
    hour = parseInt(get('hour'), 10) % 24; // some ICU builds render midnight as '24'
    dayOfWeek = get('weekday') || 'Unknown';
  } catch {
    // Unknown timezone identifier — fall back to the server clock and label
    // the context with the zone actually used.
    hour = now.getHours();
    dayOfWeek = days[now.getDay()] ?? 'Unknown';
    effectiveZone = serverZone;
  }

  let timeOfDay: TimeContext['timeOfDay'];
  if (hour >= 5 && hour < 12) timeOfDay = 'morning';
  else if (hour >= 12 && hour < 17) timeOfDay = 'afternoon';
  else if (hour >= 17 && hour < 21) timeOfDay = 'evening';
  else timeOfDay = 'night';

  return {
    currentTime: now,
    timezone: effectiveZone,
    dayOfWeek,
    timeOfDay,
  };
}

/**
 * Collapse a profile value onto one line. Profile values (some LLM-extracted
 * from conversation text) are rendered as single "- key: value" bullets; an
 * embedded newline would let a value open its own heading or forge a
 * '\n\n---\n\n' section boundary that truncation and the gateway's cache-split
 * marker treat as real.
 */
function oneLine(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/**
 * Indent continuation lines so a multi-line custom instruction stays inside
 * its own bullet instead of starting a new top-level block.
 */
function indentContinuation(value: string): string {
  return value.replace(/\r?\n/g, '\n  ');
}

/**
 * Format user profile for prompt
 */
function formatUserProfile(profile: UserProfile): string {
  const lines: string[] = [];

  if (profile.name) {
    lines.push(`- Name: ${oneLine(profile.name)}`);
  }

  // Add facts
  if (profile.facts.length > 0) {
    const highConfidenceFacts = profile.facts.filter((f) => f.confidence >= 0.7).slice(0, 10);

    for (const fact of highConfidenceFacts) {
      lines.push(`- ${oneLine(fact.key)}: ${oneLine(fact.value)}`);
    }
  }

  // Add communication style
  if (profile.communicationStyle) {
    const style = profile.communicationStyle;
    if (style.formality !== 'mixed') {
      lines.push(`- Prefers ${style.formality} communication`);
    }
    if (style.verbosity !== 'mixed') {
      lines.push(`- Prefers ${style.verbosity} responses`);
    }
    if (style.language) {
      lines.push(`- Primary language: ${oneLine(style.language)}`);
    }
    if (style.timezone) {
      lines.push(`- Timezone: ${oneLine(style.timezone)}`);
    }
  }

  // Add interests
  if (profile.interests.length > 0) {
    const topInterests = profile.interests.slice(0, 5).map(oneLine).join(', ');
    lines.push(`- Interests: ${topInterests}`);
  }

  // Add goals
  if (profile.goals.length > 0) {
    const topGoals = profile.goals.slice(0, 3).map(oneLine).join('; ');
    lines.push(`- Current goals: ${topGoals}`);
  }

  return lines.join('\n');
}

/**
 * Format tools for prompt — compact summary (detailed capabilities are in BASE_SYSTEM_PROMPT)
 */
function formatTools(tools: readonly ToolDefinition[]): string {
  if (tools.length === 0) {
    return 'No tools available.';
  }

  // Count categories
  const categoryCounts = new Map<string, number>();
  for (const tool of tools) {
    const category = tool.category ?? 'General';
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
  }

  return `${tools.length} tools registered across ${categoryCounts.size} categories: ${[...categoryCounts.entries()].map(([cat, n]) => `${cat} (${n})`).join(', ')}.`;
}

/**
 * Format capabilities for prompt
 */
function formatCapabilities(caps: AgentCapabilities): string {
  const lines: string[] = [];

  const capLabels: Record<string, string> = {
    codeExecution: 'Execute code and scripts',
    fileAccess: 'Read and write files',
    webBrowsing: 'Browse the web and fetch content',
    memory: 'Remember information across conversations',
    scheduling: 'Schedule tasks and reminders',
  };

  for (const [key, enabled] of Object.entries(caps)) {
    if (key === 'externalServices' || key === 'autonomyLevel') continue;
    if (enabled && capLabels[key]) {
      lines.push(`- ✓ ${capLabels[key]}`);
    }
  }

  if (caps.externalServices && caps.externalServices.length > 0) {
    const services = caps.externalServices.join(', ');
    lines.push(`- ✓ Access to external services: ${services}`);
  }

  return lines.join('\n');
}

// =============================================================================
// Main Composer Class
// =============================================================================

/**
 * System Prompt Composer
 *
 * Composes dynamic system prompts based on context.
 */
export class PromptComposer {
  private readonly options: Required<PromptComposerOptions>;

  constructor(options: PromptComposerOptions = {}) {
    this.options = {
      includeToolDescriptions: options.includeToolDescriptions ?? true,
      includeUserProfile: options.includeUserProfile ?? true,
      includeTimeContext: options.includeTimeContext ?? true,
      includeCapabilities: options.includeCapabilities ?? true,
      maxPromptLength: options.maxPromptLength ?? 6000,
    };
  }

  /**
   * Compose a complete system prompt
   */
  compose(context: PromptContext): string {
    // Track named sections for debug logging: [name, content]
    const namedSections: Array<[string, string]> = [];

    const push = (name: string, text: string) => namedSections.push([name, text]);

    // 1. Base prompt
    push('base_prompt', context.basePrompt);

    // 2. User profile
    if (this.options.includeUserProfile && context.userProfile) {
      const userInfo = formatUserProfile(context.userProfile);
      if (userInfo) {
        // Replacement must be a FUNCTION: a string replacement interprets
        // $&, $`, $' and $$ inside the value (user/model content!) and
        // corrupts the composed prompt. (round 66)
        push(
          'user_profile',
          PROMPT_SECTIONS.userProfile.replace('{{userInfo}}', () => userInfo)
        );
      }
    }

    // 3. Custom instructions
    if (context.customInstructions && context.customInstructions.length > 0) {
      const instructions = context.customInstructions
        .map((i) => `- ${indentContinuation(i)}`)
        .join('\n');
      push(
        'custom_instructions',
        PROMPT_SECTIONS.customInstructions.replace('{{instructions}}', () => instructions)
      );
    }

    // 4. Available tools
    if (this.options.includeToolDescriptions && context.tools && context.tools.length > 0) {
      const toolList = formatTools(context.tools);
      push(
        'tools',
        PROMPT_SECTIONS.tools.replace('{{toolList}}', () => toolList)
      );

      // 4a. Automation context (only if automation tools are registered)
      const hasAutomationTools = context.tools.some((t) => {
        const baseName = getBaseName(t.name);
        return (
          t.category === 'Automation' ||
          baseName.startsWith('create_trigger') ||
          baseName.startsWith('create_workflow')
        );
      });
      if (hasAutomationTools) {
        push('automation_hint', PROMPT_SECTIONS.automation);
      }
    }

    // 4b. Workspace context (for file operations)
    if (context.workspaceContext) {
      const ws = context.workspaceContext;
      const allowedDirs: string[] = [];
      allowedDirs.push(`- Workspace: \`${ws.workspaceDir}\``);
      if (ws.homeDir) allowedDirs.push(`- Home: \`${ws.homeDir}\``);
      if (ws.tempDir) allowedDirs.push(`- Temp: \`${ws.tempDir}\``);

      push(
        'workspace',
        PROMPT_SECTIONS.workspace
          .replace('{{allowedDirs}}', () => allowedDirs.join('\n'))
          .replace(/\{\{workspaceDir\}\}/g, () => ws.workspaceDir)
          .replace(/\{\{tempDir\}\}/g, () => ws.tempDir ?? '/tmp')
      );
    }

    // 5. Capabilities
    if (this.options.includeCapabilities && context.capabilities) {
      const capsList = formatCapabilities(context.capabilities);
      if (capsList) {
        push(
          'capabilities',
          PROMPT_SECTIONS.capabilities.replace('{{capabilitiesList}}', () => capsList)
        );
      }
    }

    // 6. Time context — rounded to the hour so Anthropic prompt cache hits within same hour
    if (this.options.includeTimeContext && context.timeContext) {
      const tc = context.timeContext;
      const rounded = new Date(tc.currentTime);
      rounded.setMinutes(0, 0, 0);
      const timeStr = rounded.toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      push(
        'time_context',
        PROMPT_SECTIONS.timeContext
          .replace('{{time}}', () => timeStr)
          .replace('{{dayOfWeek}}', () => tc.dayOfWeek)
          .replace('{{timezone}}', () => tc.timezone ?? 'Unknown')
      );
    }

    // 7. Conversation context
    if (context.conversationContext) {
      const cc = context.conversationContext;
      const contextLines: string[] = [];

      if (cc.messageCount > 0) {
        contextLines.push(`- Messages in this conversation: ${cc.messageCount}`);
      }
      if (cc.topics && cc.topics.length > 0) {
        contextLines.push(`- Topics discussed: ${cc.topics.join(', ')}`);
      }
      if (cc.currentTask) {
        contextLines.push(`- Current task: ${cc.currentTask}`);
      }
      if (cc.previousSummary) {
        contextLines.push(`- Previous conversation summary: ${cc.previousSummary}`);
      }

      if (contextLines.length > 0) {
        push(
          'conversation_context',
          PROMPT_SECTIONS.conversationContext.replace('{{contextInfo}}', () =>
            contextLines.join('\n')
          )
        );
      }
    }

    // Combine all sections, truncating if too long. Truncation works on the
    // section array, never on a re-split of the joined string: section content
    // (a markdown HR in an agent's base prompt, a user instruction) may itself
    // contain the divider.
    const prompt = this.truncatePrompt(
      namedSections.map(([, text]) => text),
      this.options.maxPromptLength
    );

    // Debug: record each section in debugLog so /api/v1/debug shows the full breakdown
    const sections = namedSections.map(([name, text]) => ({
      name,
      chars: text.length,
      content: text,
    }));
    debugLog.add({
      type: 'system_prompt',
      data: {
        stage: 'compose',
        totalChars: prompt.length,
        sections,
      },
    });
    log.info(
      `System prompt composed: ${prompt.length} chars — ` +
        sections.map((s) => `${s.name}:${s.chars}`).join(', ')
    );

    return prompt;
  }

  /**
   * Truncate prompt while preserving structure
   */
  private truncatePrompt(sections: readonly string[], maxLength: number): string {
    const prompt = sections.join('\n\n---\n\n');
    if (prompt.length <= maxLength) return prompt;

    // Always keep first section (base prompt)
    const firstSection = sections[0] ?? '';
    const result = [firstSection];
    let currentLength = firstSection.length;

    // Add sections until we exceed limit
    for (let i = 1; i < sections.length; i++) {
      const section = sections[i];
      if (!section) continue;
      const sectionLength = section.length + 7; // +7 for divider
      if (currentLength + sectionLength <= maxLength) {
        result.push(section);
        currentLength += sectionLength;
      }
    }

    return result.join('\n\n---\n\n');
  }
}

// =============================================================================
// Factory Function
// =============================================================================

/**
 * Create a prompt composer with default options
 */
export function createPromptComposer(options?: PromptComposerOptions): PromptComposer {
  return new PromptComposer(options);
}

/**
 * Compose a system prompt with default settings
 */
export function composeSystemPrompt(context: PromptContext): string {
  const composer = createPromptComposer();
  return composer.compose(context);
}
