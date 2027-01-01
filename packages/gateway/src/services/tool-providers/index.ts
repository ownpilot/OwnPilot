/**
 * Tool Providers
 *
 * Each provider groups related tool definitions with their gateway executors.
 * Used by getSharedToolRegistry() via ToolRegistry.registerProvider().
 */

import type {
  ToolDefinition,
  ToolExecutionResult,
  ToolProvider,
  ToolContext,
} from '@ownpilot/core/tools';
import {
  MEMORY_TOOLS,
  GOAL_TOOLS,
  CUSTOM_DATA_TOOLS,
  PERSONAL_DATA_TOOLS,
} from '@ownpilot/core/tools';
// Route executor imports are lazy to break the circular dependency:
// tool-providers/index.ts → routes/*.ts → tool-executor.ts → provider-manifest.ts → tool-providers/index.ts
import {
  TRIGGER_TOOLS,
  executeTriggerTool,
  WORKFLOW_TOOLS,
  executeWorkflowTool,
  EXTENSION_TOOLS,
  executeExtensionTool,
  CODING_AGENT_TOOLS,
  executeCodingAgentTool,
  CLI_TOOL_TOOLS,
  executeCliToolTool,
  CLI_WRAPPER_TOOLS,
  executeCliWrapperTool,
  BROWSER_TOOLS,
  executeBrowserTool,
  SKILL_TOOLS,
  executeSkillTool,
  PULSE_TOOLS,
  executePulseTool,
  NOTIFICATION_TOOLS,
  executeNotificationTool,
  EVENT_TOOLS,
  executeEventTool,
  CAPTURE_TOOLS,
  executeCaptureTool,
  HABIT_TOOLS,
  executeHabitTool,
  CLAW_MANAGEMENT_TOOLS,
  executeClawManagementTool,
  CHANNEL_TOOLS,
  executeChannelTool,
  ARTIFACT_TOOLS,
  executeArtifactTool,
} from '../../tools/index.js';
import { CONFIG_TOOLS, executeConfigTool } from '../../tools/config-tools.js';
import { getErrorMessage } from '../../utils/common.js';

// ============================================================================
// Result type from gateway executors
// ============================================================================

interface GatewayToolResult {
  success: boolean;
  result?: unknown;
  error?: string;
}

// ============================================================================
// Helper: wrap gateway executor into a ToolExecutor
// ============================================================================

type GatewayExecutor = (
  toolName: string,
  args: Record<string, unknown>,
  userId?: string
) => Promise<GatewayToolResult>;

function wrapGatewayExecutor(
  toolDef: ToolDefinition,
  execute: GatewayExecutor,
  fallbackUserId?: string
): (args: Record<string, unknown>, context: ToolContext) => Promise<ToolExecutionResult> {
  return async (args, context): Promise<ToolExecutionResult> => {
    try {
      // Prefer userId from execution context (supports multi-user),
      // fall back to the userId captured at provider creation time.
      const effectiveUserId = context?.userId ?? fallbackUserId;
      const result = await execute(toolDef.name, args, effectiveUserId);
      if (result.success) {
        let content: string;
        try {
          content =
            typeof result.result === 'string'
              ? result.result
              : JSON.stringify(result.result, null, 2);
        } catch {
          content = String(result.result);
        }
        return { content };
      }
      return { content: result.error ?? 'Unknown error', isError: true };
    } catch (err) {
      return { content: getErrorMessage(err, 'Tool execution failed'), isError: true };
    }
  };
}

// ============================================================================
// Lazy executor helpers (break circular dependency with route files)
// ============================================================================

function lazyRouteExecutor(
  importFn: () => Promise<Record<string, unknown>>,
  exportName: string
): GatewayExecutor {
  let importPromise: Promise<GatewayExecutor> | undefined;
  return async (toolName, args, userId) => {
    if (!importPromise) {
      importPromise = importFn().then((mod) => mod[exportName] as GatewayExecutor);
    }
    const executor = await importPromise;
    return executor(toolName, args, userId);
  };
}

// ============================================================================
// Concrete Providers
// ============================================================================

/**
 * Create a provider for memory tools (requires userId)
 */
export function createMemoryToolProvider(userId: string): ToolProvider {
  const executor = lazyRouteExecutor(() => import('../../routes/memories.js'), 'executeMemoryTool');
  return {
    name: 'memory',
    getTools: () =>
      MEMORY_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executor, userId),
      })),
  };
}

/**
 * Create a provider for goal tools (requires userId)
 */
export function createGoalToolProvider(userId: string): ToolProvider {
  const executor = lazyRouteExecutor(() => import('../../routes/goals.js'), 'executeGoalTool');
  return {
    name: 'goal',
    getTools: () =>
      GOAL_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executor, userId),
      })),
  };
}

/**
 * Create a provider for custom data tools
 */
export function createCustomDataToolProvider(): ToolProvider {
  const executor = lazyRouteExecutor(
    () => import('../../routes/custom-data.js'),
    'executeCustomDataTool'
  );
  return {
    name: 'custom-data',
    getTools: () =>
      CUSTOM_DATA_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executor),
      })),
  };
}

/**
 * Create a provider for personal data tools
 */
export function createPersonalDataToolProvider(): ToolProvider {
  const executor = lazyRouteExecutor(
    () => import('../../tools/personal-data-tools.js'),
    'executePersonalDataTool'
  );
  return {
    name: 'personal-data',
    getTools: () =>
      PERSONAL_DATA_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executor),
      })),
  };
}

/**
 * Create a provider for trigger tools
 */
export function createTriggerToolProvider(): ToolProvider {
  return {
    name: 'trigger',
    getTools: () =>
      TRIGGER_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeTriggerTool),
      })),
  };
}

/**
 * Create a provider for workflow tools
 */
export function createWorkflowToolProvider(): ToolProvider {
  return {
    name: 'workflow',
    getTools: () =>
      WORKFLOW_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeWorkflowTool),
      })),
  };
}

/**
 * Create a provider for config center tools
 */
export function createConfigToolProvider(): ToolProvider {
  return {
    name: 'config',
    getTools: () =>
      CONFIG_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeConfigTool as GatewayExecutor),
      })),
  };
}

/**
 * Create a provider for extension management tools (requires userId)
 */
export function createExtensionToolProvider(userId: string): ToolProvider {
  return {
    name: 'extension',
    getTools: () =>
      EXTENSION_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeExtensionTool, userId),
      })),
  };
}

/**
 * Create a provider for coding agent tools (requires userId)
 */
export function createCodingAgentToolProvider(userId: string): ToolProvider {
  return {
    name: 'coding-agent',
    getTools: () =>
      CODING_AGENT_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeCodingAgentTool, userId),
      })),
  };
}

/**
 * Create a provider for CLI tool execution tools (requires userId)
 */
export function createCliToolProvider(userId: string): ToolProvider {
  return {
    name: 'cli-tools',
    getTools: () =>
      CLI_TOOL_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeCliToolTool, userId),
      })),
  };
}

/**
 * Create a provider for named CLI wrappers (gh, git, docker, npm).
 */
export function createCliWrapperProvider(userId: string): ToolProvider {
  return {
    name: 'cli-wrappers',
    getTools: () =>
      CLI_WRAPPER_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeCliWrapperTool, userId),
      })),
  };
}

/**
 * Create a provider for browser automation tools (requires userId).
 */
export function createBrowserToolProvider(userId: string): ToolProvider {
  return {
    name: 'browser',
    getTools: () =>
      BROWSER_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeBrowserTool, userId),
      })),
  };
}

/**
 * Create a provider for skill management tools (requires userId).
 */
export function createSkillToolProvider(userId: string): ToolProvider {
  return {
    name: 'skill',
    getTools: () =>
      SKILL_TOOLS.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, executeSkillTool, userId),
      })),
  };
}

/** Tools of the gateway for triggers and workflows, which need nothing but the user. */
export function createGatewayToolProviders(userId: string): ToolProvider[] {
  const groups: Array<[string, ToolDefinition[], GatewayExecutor]> = [
    ['pulse', PULSE_TOOLS, executePulseTool],
    ['notification', NOTIFICATION_TOOLS, executeNotificationTool],
    ['event', EVENT_TOOLS, executeEventTool],
    ['habit', HABIT_TOOLS, executeHabitTool],
    ['capture', CAPTURE_TOOLS, executeCaptureTool],
    ['claw-management', CLAW_MANAGEMENT_TOOLS, executeClawManagementTool],
    ['channel', CHANNEL_TOOLS, executeChannelTool],
    [
      'artifact',
      ARTIFACT_TOOLS,
      // Outside of a chat an artifact belongs to no conversation.
      (name, args, user) => executeArtifactTool(name, args, user ?? userId, ''),
    ],
  ];
  return groups.map(([name, definitions, execute]) => ({
    name,
    getTools: () =>
      definitions.map((def) => ({
        definition: def,
        executor: wrapGatewayExecutor(def, execute, userId),
      })),
  }));
}
