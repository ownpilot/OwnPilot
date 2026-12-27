/**
 * Extension Trigger Manager
 *
 * Manages trigger lifecycle for extensions:
 * - Activate triggers when extensions are enabled
 * - Deactivate triggers when extensions are disabled/uninstalled
 * - Clean up orphan triggers on startup
 *
 * Extracted from extension-service.ts to separate trigger orchestration
 * from extension lifecycle management.
 */

import { getTriggerService } from '@ownpilot/core/services';
import type { ExtensionManifest, SkillPermission } from './types.js';
import { isActionAllowed } from './permissions.js';
import { extensionsRepo } from '../../db/repositories/extensions.js';
import { getLog } from '../log.js';

const log = getLog('ExtTriggerManager');

type TriggerAction = NonNullable<ExtensionManifest['triggers']>[number]['action'];

/** More than type and payload, such as a tool that runs before, is for the user to judge. */
function isAllowed(action: TriggerAction, granted: SkillPermission[] | undefined): boolean {
  const { type, payload, ...more } = action;
  return Object.keys(more).length === 0 && isActionAllowed(type, payload, granted);
}

/**
 * Activate all triggers defined in an extension manifest.
 * De-duplicates by removing existing triggers with the same prefix first.
 * The de-dup runs even when the manifest declares no triggers: an update that
 * drops every trigger must still remove the previous version's triggers.
 */
export async function activateExtensionTriggers(
  manifest: ExtensionManifest,
  userId: string
): Promise<void> {
  let triggerService;
  try {
    triggerService = getTriggerService();
  } catch {
    log.debug(`Trigger service not yet available, skipping trigger activation for ${manifest.id}`);
    return;
  }
  const prefix = `[Ext:${manifest.id}]`;

  // De-duplicate: remove existing triggers for this extension before creating new ones
  try {
    const existing = await triggerService.listTriggers(userId);
    for (const trigger of existing) {
      if (trigger.name.startsWith(prefix)) {
        await triggerService.deleteTrigger(userId, trigger.id);
      }
    }
  } catch (e) {
    log.warn(`Failed to clean existing triggers for ${manifest.id}`, { error: String(e) });
  }

  const granted = extensionsRepo.getById(manifest.id)?.grantedPermissions as SkillPermission[];
  for (const trigger of manifest.triggers ?? []) {
    try {
      // Without the permission, or as a message to the assistant, it waits until the user
      // switches it on.
      const allowed = isAllowed(trigger.action, granted);
      if (!allowed) log.info(`"${trigger.name}" of ${manifest.id} waits to be switched on`);
      await triggerService.createTrigger(userId, {
        name: `${prefix} ${trigger.name}`,
        description: trigger.description ?? `Auto-managed by extension: ${manifest.name}`,
        type: trigger.type,
        config: trigger.config,
        action: trigger.action,
        enabled: allowed && trigger.enabled !== false,
      });
    } catch (e) {
      log.warn(`Failed to create trigger for extension ${manifest.id}`, {
        trigger: trigger.name,
        error: String(e),
      });
    }
  }
}

/**
 * Gives an extension exactly these permissions. A trigger that ran because of one that is gone
 * is switched off. None is switched on: the user may have switched it off.
 */
export async function setExtensionPermissions(id: string, permissions: string[]): Promise<void> {
  const extension = extensionsRepo.getById(id);
  if (!extension) return;
  const before = extension.grantedPermissions as SkillPermission[];
  const lost = (extension.manifest.triggers ?? [])
    .filter(
      ({ action }) =>
        isAllowed(action, before) && !isAllowed(action, permissions as SkillPermission[])
    )
    .map((trigger) => `[Ext:${id}] ${trigger.name}`);
  if (lost.length > 0) {
    const service = getTriggerService();
    for (const trigger of await service.listTriggers(extension.userId)) {
      if (trigger.enabled && lost.includes(trigger.name)) {
        await service.updateTrigger(extension.userId, trigger.id, { enabled: false });
      }
    }
  }
  // Last: when a step before fails, the same call can be made again.
  await extensionsRepo.updatePermissions(id, permissions);
}

/**
 * Activate triggers for enabled extensions that have none yet. Extensions
 * installed while the trigger service was unavailable (the boot scan runs
 * before it is installed) were skipped by activateExtensionTriggers. Existing
 * triggers are left alone so user toggles and run history survive restarts.
 */
export async function activateMissingTriggers(userId = 'default'): Promise<number> {
  let triggerService;
  try {
    triggerService = getTriggerService();
  } catch {
    return 0; // Trigger service not yet available
  }
  let activated = 0;
  try {
    const names = (await triggerService.listTriggers(userId)).map((t) => t.name);
    for (const ext of extensionsRepo.getEnabled()) {
      if (!ext.manifest.triggers?.length) continue;
      const prefix = `[Ext:${ext.id}]`;
      if (names.some((n) => n.startsWith(prefix))) continue;
      await activateExtensionTriggers(ext.manifest, userId);
      activated++;
    }
  } catch (e) {
    log.warn('Failed to activate missing extension triggers', { error: String(e) });
  }
  return activated;
}

/**
 * Deactivate all triggers owned by an extension.
 */
export async function deactivateExtensionTriggers(
  extensionId: string,
  userId: string
): Promise<void> {
  let triggerService;
  try {
    triggerService = getTriggerService();
  } catch {
    return; // Trigger service not yet available
  }
  const prefix = `[Ext:${extensionId}]`;

  try {
    const triggers = await triggerService.listTriggers(userId);
    for (const trigger of triggers) {
      if (trigger.name.startsWith(prefix)) {
        await triggerService.deleteTrigger(userId, trigger.id);
      }
    }
  } catch (e) {
    log.warn(`Failed to deactivate triggers for extension ${extensionId}`, { error: String(e) });
  }
}

/**
 * Remove triggers that reference extensions no longer in the database.
 * Call on startup to clean stale state.
 */
export async function cleanupOrphanTriggers(userId = 'default'): Promise<number> {
  let cleaned = 0;
  try {
    let triggerService;
    try {
      triggerService = getTriggerService();
    } catch {
      return 0; // Trigger service not yet available
    }
    const triggers = await triggerService.listTriggers(userId);
    const extensionIds = new Set(extensionsRepo.getAll().map((e) => e.id));

    for (const trigger of triggers) {
      const match = trigger.name.match(/^\[Ext:([^\]]+)\]/);
      if (match?.[1] && !extensionIds.has(match[1])) {
        await triggerService.deleteTrigger(userId, trigger.id);
        cleaned++;
      }
    }

    if (cleaned > 0) {
      log.info(`Cleaned up ${cleaned} orphan extension triggers`);
    }
  } catch (e) {
    log.warn('Failed to clean orphan triggers', { error: String(e) });
  }
  return cleaned;
}
