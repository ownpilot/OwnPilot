/** Secrets in the entries of the Config Center, on their way to a client or a model and back. */

import type { ConfigFieldDefinition } from '@ownpilot/core/services';
import { maskSecret } from './common.js';

/** A field that is in no schema, for example of an earlier version, may be a password too. */
function isSecret(name: string, schema: readonly ConfigFieldDefinition[]): boolean {
  const field = schema.find((candidate) => candidate.name === name);
  return field === undefined || field.type === 'secret';
}

export function maskEntryData(
  data: Record<string, unknown>,
  schema: readonly ConfigFieldDefinition[]
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([name, value]) => [
      name,
      isSecret(name, schema) && value !== undefined && value !== null && value !== ''
        ? maskSecret(value)
        : value,
    ])
  );
}

/**
 * Puts the stored secrets in the place of masked ones that a client sent back.
 * What was never stored is left out.
 */
export function restoreMasked(
  data: Record<string, unknown>,
  stored: Record<string, unknown>,
  schema: readonly ConfigFieldDefinition[]
): Record<string, unknown> {
  const isMasked = (name: string, value: unknown) =>
    isSecret(name, schema) &&
    typeof value === 'string' &&
    (value === '****' || /^.{4}\.\.\..{4}$/.test(value));
  return Object.fromEntries(
    Object.entries(data)
      .map(([name, value]) => [name, isMasked(name, value) ? stored[name] : value] as const)
      .filter(([, value]) => value !== undefined)
  );
}
