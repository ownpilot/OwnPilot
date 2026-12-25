/**
 * Agent Lifecycle Abstraction
 *
 * Unified interface for all agent types (regular, coding, background,
 * soul, claw). Provides a common state machine, lifecycle methods,
 * and resource tracking.
 */

// ============================================================================
// Types
// ============================================================================

/** All possible agent types in the system. */
export type AgentType = 'regular' | 'coding' | 'background' | 'soul' | 'claw';

/**
 * Unified agent state. Each agent type maps its internal states to these.
 * Mapping:
 *   Regular:    isProcessing → running, else idle
 *   Coding:     starting → starting, running/waiting → running, completed → completed, failed → failed, terminated → cancelled
 *   Background: starting → starting, running/waiting → running, paused → paused, completed → completed, failed → failed, stopped → cancelled
 *   Soul:       heartbeat executing → running, idle → idle
 *   Claw:       running → running, paused → paused, completed → completed, failed → failed, stopped → cancelled
 */
export type UnifiedAgentState =
  'idle' | 'starting' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

/** Resource usage metrics for cross-agent observability. */
export interface ResourceMetrics {
  /** Total input + output tokens consumed */
  tokensUsed: number;
  /** Number of tool calls made */
  toolCallsUsed: number;
  /** Estimated cost in USD */
  costUsd: number;
  /** Wall-clock duration in milliseconds */
  durationMs: number;
}
