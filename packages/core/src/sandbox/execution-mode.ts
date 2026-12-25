/**
 * Execution Mode Configuration
 *
 * Controls how code execution tools run:
 * - 'docker': Docker sandbox only (most secure)
 * - 'local': Direct local execution (requires approval)
 * - 'auto': Try Docker first, fall back to local with approval
 */

// =============================================================================
// Types
// =============================================================================

export type ExecutionMode = 'docker' | 'local' | 'auto';

// =============================================================================
// Configuration
// =============================================================================

/**
 * Get the execution mode from environment or default.
 */
export function getExecutionMode(): ExecutionMode {
  const envMode = process.env.EXECUTION_MODE?.toLowerCase();
  if (envMode === 'docker' || envMode === 'local' || envMode === 'auto') {
    return envMode;
  }
  return 'auto';
}
