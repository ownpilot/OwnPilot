/**
 * Plugin System
 *
 * Extensible plugin architecture for the AI Gateway.
 * This barrel re-exports all plugin types, classes, and functions.
 */

// Types
export type {
  PluginCapability,
  PluginPermission,
  PluginStatus,
  PluginCategoryType,
  PluginRequiredService,
  PluginDatabaseColumn,
  PluginDatabaseTable,
  PluginManifest,
  PluginConfig,
  PluginContext,
  PluginStorage,
  PluginLogger,
  PluginEvents,
  PluginPublicAPI,
  Plugin,
  MessageHandler,
  HandlerContext,
  HandlerResult,
} from './types.js';

// Registry, Builder, Factory functions
export {
  PluginRegistry,
  PluginBuilder,
  createPlugin,
  getDefaultPluginRegistry,
} from './registry.js';

// CorePlugin - built-in tools packaged as a plugin
export { buildCorePlugin } from './core-plugin.js';
