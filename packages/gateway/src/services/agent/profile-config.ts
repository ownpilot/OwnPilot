/** Shared identity/model edits for chat and scheduled profile configuration. */
import type { AgentSoul } from '@ownpilot/core/agent';
import { agentsRepo, type AgentRecord } from '../../db/repositories/agents/index.js';
import { getSoulsRepository } from '../../db/repositories/souls.js';
import { evictAgentFromCache, getProviderApiKey } from './cache.js';

type AgentPatch = Parameters<typeof agentsRepo.update>[1];
export class ProfileConfigurationValidationError extends Error {
  constructor(
    message: string,
    readonly code: 'VALIDATION_ERROR' | 'INVALID_REQUEST' = 'VALIDATION_ERROR'
  ) {
    super(message);
  }
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw new ProfileConfigurationValidationError(
      `${label} must be a non-empty string of at most ${max} characters`
    );
  return value.trim();
}

async function validateProviderChange(
  next: string | undefined,
  current: string | undefined
): Promise<void> {
  if (next && next !== 'default' && next !== current && !(await getProviderApiKey(next))) {
    throw new ProfileConfigurationValidationError(
      `API key not configured for provider: ${next}`,
      'INVALID_REQUEST'
    );
  }
}

async function locked<T>(id: string, operation: () => Promise<T>): Promise<T> {
  return agentsRepo.transaction(async () => {
    // Both edit directions acquire the same rows in the same order.
    await agentsRepo.lockForUpdate(id);
    await getSoulsRepository().lockForUpdate(id);
    return operation();
  });
}

export async function updateChatProfile(
  id: string,
  prepare: (current: AgentRecord) => Promise<AgentPatch>
): Promise<AgentRecord | null> {
  const result = await locked(id, async () => {
    const current = await agentsRepo.getById(id);
    if (!current) return null;
    const patch = { ...(await prepare(current)) };
    if (patch.name !== undefined) patch.name = text(patch.name, 'Profile name', 100);
    if (patch.provider !== undefined) patch.provider = text(patch.provider, 'Provider', 100);
    if (patch.model !== undefined) patch.model = text(patch.model, 'Model', 200);
    if (
      patch.provider !== undefined &&
      patch.provider !== current.provider &&
      patch.model === undefined
    )
      patch.model = 'default';
    await validateProviderChange(patch.provider, current.provider);
    const updated = await agentsRepo.update(id, patch);
    if (!updated) throw new Error('Failed to update agent');
    const nameChanged = patch.name !== undefined && updated.name !== current.name;
    const primaryChanged =
      (patch.provider !== undefined || patch.model !== undefined) &&
      (updated.provider !== current.provider || updated.model !== current.model);
    if (nameChanged || primaryChanged) {
      const profiles = getSoulsRepository();
      const profile = await profiles.getByAgentId(id);
      if (profile) {
        const next = { ...profile, updatedAt: new Date() };
        if (nameChanged) next.identity = { ...profile.identity, name: updated.name };
        if (primaryChanged)
          next.provider = {
            ...profile.provider,
            providerId: updated.provider,
            modelId: updated.model,
          };
        await profiles.update(next);
      }
    }
    return updated;
  });
  if (result) evictAgentFromCache(id);
  return result;
}

function provider(value: unknown, previous: AgentSoul['provider']): AgentSoul['provider'] {
  if (value === null) return undefined;
  const source = typeof value === 'string' ? { providerId: value, modelId: 'default' } : value;
  if (!source || typeof source !== 'object' || Array.isArray(source))
    throw new ProfileConfigurationValidationError('Provider must be an object or provider ID');
  const fields = source as Record<string, unknown>;
  const providerId = text(fields.providerId, 'Provider', 100);
  const modelId =
    fields.modelId === undefined
      ? providerId === previous?.providerId
        ? (previous.modelId ?? 'default')
        : 'default'
      : text(fields.modelId, 'Model', 200);
  const result = { ...previous, providerId, modelId };
  for (const key of ['fallbackProviderId', 'fallbackModelId'] as const) {
    if (fields[key] === null) delete result[key];
    else if (fields[key] !== undefined)
      result[key] = text(fields[key], key, key === 'fallbackProviderId' ? 100 : 200);
  }
  return result;
}

function mergeProfile(current: AgentSoul, patch: Partial<AgentSoul>): AgentSoul {
  const updated = { ...current, updatedAt: new Date() };
  for (const field of [
    'identity',
    'purpose',
    'autonomy',
    'heartbeat',
    'relationships',
    'evolution',
    'bootSequence',
    'skillAccess',
  ] as const) {
    const value = patch[field];
    if (value === undefined) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new ProfileConfigurationValidationError(`${field} must be an object`);
    Object.assign(updated, { [field]: { ...current[field], ...value } });
  }
  if (patch.identity?.name !== undefined)
    updated.identity = {
      ...updated.identity,
      name: text(patch.identity.name, 'Profile name', 100),
    };
  if (patch.identity?.voice)
    updated.identity.voice = { ...current.identity.voice, ...patch.identity.voice };
  if (typeof patch.heartbeat?.interval === 'string')
    updated.heartbeat = { ...updated.heartbeat, interval: updated.heartbeat.interval.trim() };
  if (patch.provider !== undefined) updated.provider = provider(patch.provider, current.provider);
  if (patch.workspaceId !== undefined) updated.workspaceId = patch.workspaceId;
  return updated;
}

export async function updateScheduledProfile(
  id: string,
  patch: Partial<AgentSoul>,
  hooks: {
    validate?: (current: AgentSoul, updated: AgentSoul) => void;
    afterSave?: (updated: AgentSoul) => Promise<void>;
  } = {}
): Promise<AgentSoul | null> {
  const result = await locked(id, async () => {
    const profiles = getSoulsRepository();
    const current = await profiles.getByAgentId(id);
    if (!current) return null;
    const updated = mergeProfile(current, patch);
    hooks.validate?.(current, updated);
    const agent = await agentsRepo.getById(id);
    const primaryChanged =
      patch.provider !== undefined &&
      (updated.provider?.providerId !== current.provider?.providerId ||
        updated.provider?.modelId !== current.provider?.modelId);
    if (primaryChanged)
      await validateProviderChange(
        updated.provider?.providerId ?? 'default',
        agent?.provider ?? current.provider?.providerId
      );
    if (agent) {
      const shared: AgentPatch = {};
      if (patch.identity?.name !== undefined && updated.identity.name !== current.identity.name)
        shared.name = updated.identity.name;
      if (primaryChanged) {
        shared.provider = updated.provider?.providerId ?? 'default';
        shared.model = updated.provider?.modelId ?? 'default';
      }
      if (Object.keys(shared).length && !(await agentsRepo.update(id, shared)))
        throw new Error('Failed to update agent');
    }
    await profiles.update(updated);
    await hooks.afterSave?.(updated);
    return profiles.getByAgentId(id);
  });
  if (result) evictAgentFromCache(id);
  return result;
}
