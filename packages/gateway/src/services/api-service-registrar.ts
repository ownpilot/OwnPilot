/**
 * Config Service Registrar
 *
 * Auto-registers config services in the Config Center when tools or plugins
 * declare config dependencies. Manages the `required_by` field to track
 * which tools/plugins need each service.
 */

import { configServicesRepo } from '../db/repositories/config-services.js';
import type { ConfigServiceRequiredBy, ConfigFieldDefinition } from '@ownpilot/core/services';
import type { ToolSource, ToolConfigRequirement } from '@ownpilot/core/tools';

/**
 * Unified config service registration for ALL tool sources (core, custom, plugin).
 * Auto-registers each required service in the Config Center and tracks the dependency.
 *
 * This is the single entry point called by ToolRegistry's config registration handler.
 */
export async function registerToolConfigRequirements(
  toolName: string,
  toolId: string,
  source: ToolSource,
  requirements: readonly ToolConfigRequirement[]
): Promise<void> {
  const dependentType = source === 'plugin' ? 'plugin' : 'tool';
  const dependent: ConfigServiceRequiredBy = { type: dependentType, name: toolName, id: toolId };

  for (const req of requirements) {
    // upsert() overwrites display_name/category on conflict, so a dependent
    // that omits them must re-send the existing values — not the name/'general'
    // fallbacks, which would rename a curated service on every registration.
    const existing = configServicesRepo.getByName(req.name);
    await configServicesRepo.upsert({
      name: req.name,
      displayName: req.displayName ?? existing?.displayName ?? req.name,
      category: req.category ?? existing?.category ?? 'general',
      description: req.description,
      docsUrl: req.docsUrl,
      multiEntry: req.multiEntry,
      configSchema: req.configSchema as ConfigFieldDefinition[] | undefined,
    });

    await configServicesRepo.addRequiredBy(req.name, dependent);
  }
}

/**
 * Remove a dependent (tool or plugin) from all services' `required_by` lists.
 * Call this when a tool or plugin is deleted.
 */
export async function unregisterDependencies(dependentId: string): Promise<void> {
  await configServicesRepo.removeRequiredById(dependentId);
}
