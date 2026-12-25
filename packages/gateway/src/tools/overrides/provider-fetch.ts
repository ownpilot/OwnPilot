/**
 * Outbound requests from the media tool overrides (image generation, audio)
 * to their CONFIGURED provider base URL.
 *
 * The base URL is operator/AI-settable (Config Center UI, REST, the
 * config_set_entry tool) and the request carries the stored service API key,
 * so a base URL that points at — or redirects / re-resolves to — a loopback,
 * RFC-1918 or cloud-metadata address would hand that key to an internal host.
 * Credentialed requests therefore go through safeFetch (DNS-pinned private
 * address block, re-validated on every redirect hop), matching the embedding
 * service and the openai-compatible LLM provider.
 *
 * Operators running a LOCAL OpenAI-compatible server (LocalAI, a self-hosted
 * Whisper/TTS/SD endpoint) opt back in with the existing local-model escape
 * hatch OWNPILOT_ALLOW_LOCAL_LLM_URL=true. Keyless requests (the `local` audio
 * provider, whisper.cpp at 127.0.0.1 by default) carry no credential and stay
 * on plain fetch.
 */

import { checkModelCall } from '@ownpilot/core/costs';
import { safeFetch, SafeFetchError } from '../../utils/safe-fetch.js';

/**
 * Provider calls (multi-image generation, Replicate `Prefer: wait`, 25MB
 * transcriptions) can legitimately run well past safeFetch's 30s default.
 */
const PROVIDER_REQUEST_TIMEOUT_MS = 300_000;

export async function fetchProviderEndpoint(
  url: string,
  init: RequestInit,
  opts: { credentialed: boolean }
): Promise<Response> {
  // A request without a key is to a local server and costs nothing.
  if (opts.credentialed) {
    const blocked = await checkModelCall({ provider: 'custom', model: 'media', inputTokens: 0 });
    if (blocked) throw blocked;
  }

  if (!opts.credentialed || process.env.OWNPILOT_ALLOW_LOCAL_LLM_URL === 'true') {
    return fetch(url, init);
  }

  let { body, headers } = init;
  if (body instanceof FormData) {
    // safeFetch uses the undici package's fetch, which does not recognise
    // Node's global FormData and would send the literal "[object FormData]".
    // Pre-encode the multipart body (also makes it replayable across hops).
    const encoded = new Response(body);
    body = await encoded.arrayBuffer();
    headers = {
      ...(headers as Record<string, string> | undefined),
      'Content-Type': encoded.headers.get('content-type') ?? 'multipart/form-data',
    };
  }

  try {
    return await safeFetch(url, {
      ...init,
      body,
      headers,
      timeoutMs: PROVIDER_REQUEST_TIMEOUT_MS,
      // safeFetch only arms its own timeout when no signal is given, so keep the
      // provider timeout alongside a caller's cancellation signal.
      ...(init.signal
        ? {
            signal: AbortSignal.any([
              init.signal,
              AbortSignal.timeout(PROVIDER_REQUEST_TIMEOUT_MS),
            ]),
          }
        : {}),
    });
  } catch (error) {
    if (error instanceof SafeFetchError && error.code === 'SSRF_BLOCKED') {
      throw new Error(
        `${error.message}. Provider base URLs may not target private/internal addresses; ` +
          'set OWNPILOT_ALLOW_LOCAL_LLM_URL=true to allow a local model endpoint.'
      );
    }
    throw error;
  }
}
