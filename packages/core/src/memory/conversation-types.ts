/**
 * Conversation Memory Types & Constants
 *
 * Type definitions and default values for the conversation memory system.
 */

// =============================================================================
// Types
// =============================================================================
// Contextual information
// Imported from external source

/**
 * User profile (aggregated from memories)
 */
export interface UserProfile {
  /** User ID */
  userId: string;
  /** Display name (if known) */
  name?: string;
  /** Key facts about the user */
  facts: Array<{ key: string; value: string; confidence: number }>;
  /** User preferences */
  preferences: string[];
  /** Detailed preferences with metadata */
  preferencesDetailed?: Array<{ category: string; preference: string; strength: number }>;
  /** Communication style */
  communicationStyle?: {
    formality: 'formal' | 'casual' | 'mixed';
    verbosity: 'concise' | 'detailed' | 'mixed';
    language?: string;
    timezone?: string;
  };
  /** Interests and topics */
  interests: string[];
  /** Topics of interest (alias for interests) */
  topicsOfInterest: string[];
  /** Goals */
  goals: string[];
  /** Known relationships (people, organizations) */
  relationships: string[];
  /** Custom instructions */
  customInstructions: string[];
  /** Last interaction */
  lastInteraction: string;
  /** Total conversations */
  totalConversations: number;
  /** Profile completeness (0-100) */
  completeness: number;
}
