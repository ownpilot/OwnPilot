/**
 * Tools Index
 * Export all tool modules and provide unified registration
 */

// =============================================================================
// RE-EXPORTS - Base tool types, classes, and namespace utilities
// These let consumers import everything tool-related from '@ownpilot/core/tools'
// without reaching into '@ownpilot/core/agent' for foundational types.
// =============================================================================

// Core tool types (from ../types.js)
export type {
  ToolDefinition,
  ToolExecutor,
  RegisteredTool,
  ToolContext,
  ToolExecutionResult,
  ToolCall,
  ToolResult,
  ToolProvider,
  ToolMiddleware,
  ToolSource,
  ToolConfigRequirement,
  ExecutionPermissions,
  ExecutionCategory,
  PermissionMode,
} from '../types.js';

// Tool registry class + factory functions (from ../tools.js)
export { ToolRegistry, createToolRegistry, registerCoreTools } from '../tools.js';

// Tool namespace utilities (from ../tool-namespace.js)
export {
  qualifyToolName,
  getBaseName,
  getNamespace,
  isQualifiedName,
  sanitizeToolName,
  desanitizeToolName,
  UNPREFIXED_META_TOOLS,
  type ToolNamespacePrefix,
} from '../tool-namespace.js';

// Tool configuration (from ../tool-config.js)
export {
  TOOL_GROUPS,
  DEFAULT_ENABLED_GROUPS,
  getGroupsForTool,
  type ToolGroupConfig,
} from '../tool-config.js';

// Tool validation (from ../tool-validation.js)
export {
  validateToolCall,
  validateAgainstSchema,
  findSimilarToolNames,
  formatParamSchema,
  buildExampleValue,
  buildToolHelpText,
  formatFullToolHelp,
  validateRequiredParams,
  type ToolCallValidation,
  type ToolValidationError,
} from '../tool-validation.js';

// Default execution permissions (from ../types.js)
export { DEFAULT_EXECUTION_PERMISSIONS } from '../types.js';

// Plugin security middleware (from ../middleware/plugin-security.js)
export { createPluginSecurityMiddleware } from '../middleware/plugin-security.js';

// =============================================================================
// EXPORTS - Module resolver (used by gateway for pnpm strict mode)
// =============================================================================

export { setModuleResolver, tryImport } from './module-resolver.js';
export {
  isCallToolHardBlocked,
  isAgentControlTool,
  isToolCallAllowed,
  readsFromWeb,
} from './dynamic-tool-permissions.js';

// =============================================================================
// IMPORTS - Tool sets
// =============================================================================

import { FILE_SYSTEM_TOOLS } from './file-system.js';
import { CODE_EXECUTION_TOOLS } from './code-execution.js';
import { WEB_FETCH_TOOLS } from './web-fetch.js';
import { EXPENSE_CATEGORIES, EXPENSE_TRACKER_TOOLS } from './expense-tracker.js';
import { CUSTOM_DATA_TOOLS, CUSTOM_DATA_TOOL_NAMES } from './custom-data.js';
import { MEMORY_TOOLS, MEMORY_TOOL_NAMES } from './memory-tools.js';
import { GOAL_TOOLS, GOAL_TOOL_NAMES } from './goal-tools.js';
import { PERSONAL_DATA_TOOLS, PERSONAL_DATA_TOOL_NAMES } from './personal-data.js';

// New tool imports
import { PDF_TOOLS, PDF_TOOL_NAMES } from './pdf-tools.js';
import { IMAGE_TOOLS, IMAGE_TOOL_NAMES } from './image-tools.js';
import { EMAIL_TOOLS, EMAIL_TOOL_NAMES } from './email-tools.js';
import { GIT_TOOLS, GIT_TOOL_NAMES } from './git-tools.js';
import { AUDIO_TOOLS, AUDIO_TOOL_NAMES } from './audio-tools.js';
import { DATA_EXTRACTION_TOOLS, DATA_EXTRACTION_TOOL_NAMES } from './data-extraction-tools.js';
import { WEATHER_TOOLS, WEATHER_TOOL_NAMES } from './weather-tools.js';

// Dynamic tools (LLM-created tools management)
import {
  DYNAMIC_TOOL_DEFINITIONS,
  DYNAMIC_TOOL_NAMES,
  createDynamicToolRegistry,
  searchToolsDefinition,
  getToolHelpDefinition,
  useToolDefinition,
  batchUseToolDefinition,
  type DynamicToolRegistry,
  type DynamicToolDefinition,
  type DynamicToolPermission,
} from './dynamic-tools.js';

// Utility tools (date/time, calculations, conversions, text utilities)
import { UTILITY_TOOLS, UTILITY_TOOL_NAMES } from './utility-tools.js';

// Tool search tags for discovery
import { TOOL_SEARCH_TAGS } from './tool-tags.js';

// Tool max limits for list-returning tools
import { TOOL_MAX_LIMITS, applyToolLimits } from './tool-limits.js';
import type { ToolLimit } from './tool-limits.js';

import type { ToolDefinition, ToolExecutor, ToolRegistry as IToolRegistry } from '../tools.js';
import { qualifyToolName } from '../tool-namespace.js';

// =============================================================================
// TOOL NAME EXPORTS
// =============================================================================

/**
 * Core tool sets (with built-in executors)
 */
export { FILE_SYSTEM_TOOLS };
export { isPathAllowedAsync } from './file-system.js';
export { resolveAllowedPath } from './file-security.js';
export { htmlToText } from './web-fetch.js';
export { CODE_EXECUTION_TOOLS };
export { WEB_FETCH_TOOLS };
export { EXPENSE_CATEGORIES, EXPENSE_TRACKER_TOOLS };
export type { ExpenseCategory } from './expense-tracker.js';

/**
 * Custom data tools (definitions only - executors are in gateway)
 * These are safe, structured data operations without code execution
 */
export { CUSTOM_DATA_TOOLS, CUSTOM_DATA_TOOL_NAMES };

/**
 * Memory tools (definitions only - executors are in gateway)
 * Persistent memory for the autonomous AI assistant
 */
export { MEMORY_TOOLS, MEMORY_TOOL_NAMES };

/**
 * Goal tools (definitions only - executors are in gateway)
 * Long-term objective tracking for the autonomous AI assistant
 */
export { GOAL_TOOLS, GOAL_TOOL_NAMES };

/**
 * Personal data tools (definitions only - executors are in gateway)
 * Tasks, bookmarks, notes, calendar, contacts
 */
export { PERSONAL_DATA_TOOLS, PERSONAL_DATA_TOOL_NAMES };

/**
 * PDF tools
 * Read, create, and extract info from PDF documents
 */
export { PDF_TOOLS, PDF_TOOL_NAMES };

/**
 * Image tools
 * Image analysis (Vision API) and generation (DALL-E)
 */
export { IMAGE_TOOLS, IMAGE_TOOL_NAMES };

/**
 * Email tools
 * Send and receive emails via SMTP/IMAP
 */
export { EMAIL_TOOLS, EMAIL_TOOL_NAMES };

/**
 * Git tools
 * Version control operations
 */
export { GIT_TOOLS, GIT_TOOL_NAMES };

/**
 * Audio tools
 * Text-to-speech and speech-to-text (Whisper)
 */
export { AUDIO_TOOLS, AUDIO_TOOL_NAMES };

/**
 * Data extraction tools
 * Extract structured data from unstructured content
 */
export { DATA_EXTRACTION_TOOLS, DATA_EXTRACTION_TOOL_NAMES };

/**
 * Weather tools
 * Get current weather and forecasts
 */
export { WEATHER_TOOLS, WEATHER_TOOL_NAMES };

/**
 * Dynamic tools (Meta tools for LLM-created tools)
 * Create, list, delete, and toggle custom tools at runtime
 */
export {
  DYNAMIC_TOOL_DEFINITIONS,
  DYNAMIC_TOOL_NAMES,
  createDynamicToolRegistry,
  searchToolsDefinition,
  getToolHelpDefinition,
  useToolDefinition,
  batchUseToolDefinition,
  type DynamicToolRegistry,
  type DynamicToolDefinition,
  type DynamicToolPermission,
};

/**
 * Utility tools
 * Date/time, calculations, unit conversions, text utilities, validation
 */
export { UTILITY_TOOLS, UTILITY_TOOL_NAMES };

/**
 * Tool search tags for discovery via search_tools
 */
export { TOOL_SEARCH_TAGS };

/**
 * Tool max limits for list-returning tools
 * Enforced in use_tool proxy to prevent unbounded queries
 */
export { TOOL_MAX_LIMITS, applyToolLimits, type ToolLimit };

// =============================================================================
// ALL TOOLS COMBINED
// =============================================================================

/**
 * All tools combined (tools with built-in executors)
 */
export const ALL_TOOLS: Array<{ definition: ToolDefinition; executor: ToolExecutor }> = [
  // Core tools
  ...FILE_SYSTEM_TOOLS,
  ...CODE_EXECUTION_TOOLS,
  ...WEB_FETCH_TOOLS,
  ...EXPENSE_TRACKER_TOOLS,

  // New tools
  ...PDF_TOOLS,
  ...IMAGE_TOOLS,
  ...EMAIL_TOOLS,
  ...GIT_TOOLS,
  ...AUDIO_TOOLS,
  ...DATA_EXTRACTION_TOOLS,
  ...WEATHER_TOOLS,

  // Utility tools
  ...UTILITY_TOOLS,
];

// =============================================================================
// HELPER FUNCTIONS
// =============================================================================

/**
 * Get tool definitions only
 */
export function getToolDefinitions(): ToolDefinition[] {
  return ALL_TOOLS.map((t) => t.definition);
}

/**
 * Register all tools with a ToolRegistry
 */
export function registerAllTools(registry: IToolRegistry): void {
  for (const tool of ALL_TOOLS) {
    const qName = qualifyToolName(tool.definition.name, 'core');
    registry.register({ ...tool.definition, name: qName }, tool.executor);
  }
}
