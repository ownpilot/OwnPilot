/**
 * Tools every assistant agent can call directly.
 *
 * All registered tools together cost tens of thousands of tokens per request and
 * exceed some providers' tool limit, so the rest is reached through
 * `search_tools` / `use_tool`. The everyday ones are worth their schema: a direct
 * call saves two model round trips and works for models that handle the
 * meta-tool indirection badly.
 */

import type { ToolDefinition, ToolRegistry } from '@ownpilot/core/tools';
import { getBaseName } from '@ownpilot/core/tools';
import { AI_META_TOOL_NAMES } from '../../config/defaults.js';

const EVERYDAY_TOOLS = [
  'add_task',
  'list_tasks',
  'update_task',
  'complete_task',
  'add_calendar_event',
  'list_calendar_events',
  'add_note',
  'list_notes',
  'create_memory',
  'recall_memory',
  'search_memories',
  'create_trigger',
  'list_triggers',
  'log_habit',
  'get_today_habits',
  'add_expense',
  'query_expenses',
  'list_contacts',
  'search_web',
  'fetch_web_page',
  'get_weather',
] as const;

/**
 * Names of the tools to declare to the model, in a fixed order (a changed tool
 * list invalidates the provider's cache). `allowed` is the agent's tool list
 * after tool-group filtering; a tool the user turned off is not declared.
 */
export function selectNativeTools(
  registry: Pick<ToolRegistry, 'get'>,
  allowed: readonly ToolDefinition[]
): string[] {
  const allowedNames = new Set(allowed.map((t) => getBaseName(t.name)));
  const everyday = EVERYDAY_TOOLS.filter((name) => allowedNames.has(name))
    .map((name) => registry.get(name)?.definition.name)
    .filter((name): name is string => !!name);
  return [...AI_META_TOOL_NAMES, ...everyday];
}
