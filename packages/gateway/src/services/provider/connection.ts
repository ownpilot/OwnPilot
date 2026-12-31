/**
 * How to reach an AI provider: the one place that combines the catalog, the
 * owner's settings (Settings → Providers) and the stored credentials.
 *
 * Everything that calls a model goes through here. A copy of this logic that
 * reads only the catalog sends the key and the conversation to the provider
 * itself although the owner routes them through a proxy.
 */

import {
  createProvider,
  getAggregatorProvider,
  type IProvider,
  type ProviderConfig,
} from '@ownpilot/core/agent';
import { modelConfigsRepo, settingsRepo } from '../../db/repositories/index.js';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { isBlockedUrl, isPrivateUrlAsync } from '../../utils/ssrf.js';
import { getProviderApiKey, loadProviderConfig, NATIVE_PROVIDERS } from '../agent/cache.js';
import { resolveAuthForRequest } from '../auth/oauth-flow.js';

/** The client types Settings → Providers offers. */
const CLIENT_TYPES = new Set(['openai-compatible', 'openai', 'anthropic', 'google']);

type ProviderEndpoint = Pick<
  ProviderConfig,
  'id' | 'provider' | 'baseUrl' | 'headers' | 'endpoint' | 'features'
> & {
  /** False for a provider that is in no list: catalog, local, added by the owner, aggregator. */
  known: boolean;
};

interface EndpointOptions {
  /**
   * Take the client type the catalog names, as the chat does. By default a
   * provider without a client of its own gets the plain OpenAI client.
   */
  catalogClient?: boolean;
}

/**
 * Where requests to a provider go, without credentials. Rejects when the
 * owner's settings cannot be read or may not be used: falling back to the
 * catalog would send the request to an address the owner replaced.
 */
export async function getProviderEndpoint(
  providerId: string,
  options: EndpointOptions = {}
): Promise<ProviderEndpoint> {
  const catalog = loadProviderConfig(providerId);
  const settings = await modelConfigsRepo.getUserProviderConfig(LOCAL_OWNER_ID, providerId);
  // The settings form used to store the catalog values with every save, so a
  // value that equals the catalog is not a choice.
  let ownUrl = differs(trimUrl(settings?.baseUrl), catalog?.baseUrl);
  const aggregator = getAggregatorProvider(providerId);
  if (!ownUrl) {
    // Providers the owner added, and aggregators, keep their address here.
    const added = await modelConfigsRepo.getProvider(LOCAL_OWNER_ID, providerId);
    ownUrl = differs(
      differs(trimUrl(added?.apiBaseUrl), trimUrl(catalog?.baseUrl)),
      aggregator?.apiBase
    );
  }
  const aggregatorUrl = aggregator?.type === 'openai_compatible' ? aggregator.apiBase : undefined;
  const type = differs(settings?.providerType, catalog?.type);
  const ownType = type && CLIENT_TYPES.has(type) ? type : undefined;

  if (ownUrl) {
    let parsed: URL;
    try {
      parsed = new URL(ownUrl);
    } catch {
      throw new Error(`The base URL of provider "${providerId}" (${ownUrl}) is invalid.`);
    }
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error(
        `The base URL of provider "${providerId}" must use http:// or https:// without embedded credentials.`
      );
    }
    if (
      process.env.OWNPILOT_ALLOW_LOCAL_LLM_URL !== 'true' &&
      (isBlockedUrl(ownUrl) || (await isPrivateUrlAsync(ownUrl)))
    ) {
      throw new Error(
        `The base URL of provider "${providerId}" (${ownUrl}) is a private address. ` +
          'Set OWNPILOT_ALLOW_LOCAL_LLM_URL=true to allow it, or change it in Settings → Providers.'
      );
    }
  }

  const client =
    ownType ??
    (NATIVE_PROVIDERS.has(providerId)
      ? providerId
      : (options.catalogClient && catalog?.type) || 'openai');

  return {
    id: providerId,
    provider: client as ProviderConfig['provider'],
    baseUrl: ownUrl ?? catalog?.baseUrl ?? aggregatorUrl,
    headers: catalog?.headers,
    endpoint: catalog?.endpoint,
    features: catalog?.features,
    known: Boolean(catalog ?? ownUrl ?? aggregatorUrl),
  };
}

function trimUrl(url: string | undefined): string | undefined {
  return url?.trim().replace(/\/+$/, '') || undefined;
}

function differs(value: string | undefined, catalogValue: string | undefined): string | undefined {
  return value && value !== catalogValue ? value : undefined;
}

/** The complete config for `createProvider()`; null when no credentials are stored. */
export async function getProviderConnection(
  providerId: string,
  options?: EndpointOptions
): Promise<(ProviderConfig & { apiKey: string; known: boolean }) | null> {
  if (providerId === 'chatgpt') {
    if ((await settingsRepo.get<boolean>('chatgpt_connected')) !== true) return null;
    await (await import('./chatgpt-models.js')).chatGptModels();
    const { ChatGptProvider } = await import('./chatgpt.js');
    return {
      id: providerId,
      provider: 'openai',
      known: true,
      apiKey: '',
      createClient: () => new ChatGptProvider(),
    };
  }
  // A session token or OAuth login wins over the API key. `apiKey` holds the
  // same bearer value, for clients that do not read `resolvedAuth`.
  const resolvedAuth = await resolveAuthForRequest(providerId);
  const apiKey = resolvedAuth?.value ?? (await getProviderApiKey(providerId));
  if (!apiKey) return null;
  const endpoint = await getProviderEndpoint(providerId, options);
  // Without an address the client would use its own default, and the key of an
  // unknown provider would go to OpenAI.
  if (!endpoint.baseUrl && !NATIVE_PROVIDERS.has(providerId)) {
    throw new Error(
      `Provider "${providerId}" is not configured: it has no base URL. ` +
        'Set one in Settings → Providers, or choose another provider.'
    );
  }
  return { ...endpoint, apiKey, resolvedAuth };
}

/** A client for a single request outside an agent; null when no credentials are stored. */
export async function connectProvider(providerId: string): Promise<IProvider | null> {
  const connection = await getProviderConnection(providerId);
  return connection && createProvider(connection);
}
