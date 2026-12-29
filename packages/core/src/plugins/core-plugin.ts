/**
 * CorePlugin
 *
 * Packages all built-in tools (modular ALL_TOOLS + legacy CORE_TOOLS)
 * into a single plugin entity visible in the PluginRegistry.
 *
 * This plugin has `category: 'core'` — the tool executor bridge uses this
 * to register its tools with `source: 'core'` and `trustLevel: 'trusted'`
 * instead of the default 'semi-trusted' used for third-party plugins.
 */

import { createPlugin } from './registry.js';
import { ALL_TOOLS } from '../agent/tools/index.js';
import { CORE_TOOLS, CORE_EXECUTORS } from '../agent/tools.js';
import type { PluginManifest, Plugin } from './types.js';

/**
 * Build the CorePlugin manifest + implementation.
 *
 * Returns the shape expected by `PluginRegistry.register()`.
 */
export function buildCorePlugin(): { manifest: PluginManifest; implementation: Partial<Plugin> } {
  const builder = createPlugin()
    .id('core')
    .name('OwnPilot Core')
    .version('1.0.0')
    .description(
      'Built-in core tools: file system, code execution, web fetch, data processing, utilities, and more.'
    )
    .meta({
      category: 'core',
      capabilities: ['tools'],
      permissions: [],
    });

  // A later tool replaces one of the same name here. The tool registry keeps the
  // first, so its order is the other way round.
  for (const def of CORE_TOOLS) {
    const executor = CORE_EXECUTORS[def.name];
    if (executor) {
      builder.tool(def, executor);
    }
  }
  builder.tools(ALL_TOOLS);

  return builder.build();
}
