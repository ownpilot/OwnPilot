/**
 * The model to name when neither the request, the routing nor the settings give
 * one: the provider's default in the synced catalog. A hard-coded name goes stale.
 */

import { getDefaultModelForProvider } from '@ownpilot/core/agent';

export function fallbackModel(provider = 'openai'): string {
  return (
    getDefaultModelForProvider(provider)?.id ??
    getDefaultModelForProvider('openai')?.id ??
    'default'
  );
}
