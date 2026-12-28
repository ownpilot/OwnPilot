/**
 * Safe Fetch — SSRF-aware fetch with manual redirect following.
 *
 * - Uses redirect: 'manual' so Node.js never auto-follows redirects
 * - On each redirect hop, re-checks isPrivateUrlAsync before following
 * - Caps total redirects to prevent infinite redirect loops
 */

import { Agent, fetch as undiciFetch } from 'undici';
import { isBlockedUrl, isPrivateUrlAsync, resolvePublicAddressesFresh } from './ssrf.js';
import { getLog } from '../services/log.js';

const log = getLog('safeFetch');

const DEFAULT_MAX_REDIRECTS = 5;

/** All that another origin gets after a redirect: a key can be in a header of any name. */
const CROSS_ORIGIN_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'content-encoding',
  'content-language',
  'content-type',
  'range',
  'user-agent',
]);
/** Entity headers that describe a request body; dropped when a redirect turns the request into a GET. */
const BODY_HEADERS = [
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
];
const DEFAULT_TIMEOUT_MS = 30_000;
// Default 10MB max request body — declared before safeFetch so the
// destructuring default `maxRequestBodySize = DEFAULT_MAX_REQUEST_BODY_SIZE`
// (line ~48) is never evaluated in the Temporal Dead Zone.
export const DEFAULT_MAX_REQUEST_BODY_SIZE = 10 * 1024 * 1024;

/**
 * Options for safeFetch.
 *
 * `redirect` is forced to `'manual'` internally and cannot be overridden.
 * A `signal` and `timeoutMs` both apply. With a `signal` alone there is no
 * default timeout: the caller sets how long it may take.
 */
interface SafeFetchOptions extends Omit<RequestInit, 'redirect'> {
  /** Maximum redirects to follow (default 5). 0 = no redirects. */
  maxRedirects?: number;
  /** Request timeout in ms (default 30000, or none with a `signal`). */
  timeoutMs?: number;
  /** Outbound request body size cap in bytes (default 10MB). */
  maxRequestBodySize?: number;
}

/** What a log or an error may say: the rest of an address can be a secret, as with calendars and webhooks. */
const hostOf = (url: string) => URL.parse(url)?.host || 'an address that is not valid';

interface RedirectChain {
  urls: string[];
}

/**
 * Perform an SSRF-safe fetch with manual redirect following.
 *
 * @param url  The URL to fetch
 * @param options  Fetch options (redirect is forced to 'manual')
 * @returns  The fetch Response, or throws on SSRF block / redirect loop / timeout
 */
export async function safeFetch(url: string, options: SafeFetchOptions = {}): Promise<Response> {
  const {
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    timeoutMs = options.signal ? undefined : DEFAULT_TIMEOUT_MS,
    maxRequestBodySize = DEFAULT_MAX_REQUEST_BODY_SIZE,
    ...initialFetchOptions
  } = options;
  // Rewritten between hops when a redirect changes the method or crosses origins.
  let fetchOptions = initialFetchOptions;

  // Validate request body size before any network activity
  if (fetchOptions.body && typeof fetchOptions.body === 'string') {
    const bodyBytes = Buffer.byteLength(fetchOptions.body, 'utf8');
    if (maxRequestBodySize && bodyBytes > maxRequestBodySize) {
      throw new SafeFetchError(
        `Request body too large: ${bodyBytes} bytes (max: ${maxRequestBodySize})`,
        'BODY_TOO_LARGE'
      );
    }
  }

  const controller = new AbortController();
  const timeout =
    timeoutMs === undefined ? undefined : setTimeout(() => controller.abort(), timeoutMs).unref();

  let currentUrl = url;
  const chain: RedirectChain = { urls: [url] };

  const signal = fetchOptions.signal
    ? AbortSignal.any([fetchOptions.signal, controller.signal])
    : controller.signal;

  try {
    for (let attempt = 0; attempt <= maxRedirects; attempt++) {
      // H-S17 fix: synchronous policy gate on EVERY hop. Catches blocked
      // protocols, embedded credentials in the URL, and numeric-IP
      // obfuscation in redirects — the original code only checked these on
      // the entry URL and re-checked `isPrivateUrl` (DNS) on redirects.
      if (isBlockedUrl(currentUrl)) {
        log.warn('safeFetch: blocked URL by sync policy', { host: hostOf(currentUrl) });
        throw new SafeFetchError(`Request to blocked URL: ${hostOf(currentUrl)}`, 'SSRF_BLOCKED');
      }

      // H-S4 fix: SSRF check on every hop, with a FRESH uncached DNS lookup
      // immediately before fetch. The cached `isPrivateUrlAsync` still
      // applies first (cheap shortcut), but the fresh check is what matters
      // here — it minimises the window in which an attacker DNS can return a
      // public IP to our check and a private IP to the fetch's own lookup.
      if (await isPrivateUrlAsync(currentUrl)) {
        log.warn('safeFetch: blocked private URL (cached)', { host: hostOf(currentUrl) });
        throw new SafeFetchError(
          `Request to private/internal address not allowed: ${hostOf(currentUrl)}`,
          'SSRF_BLOCKED'
        );
      }
      const publicAddresses = await resolvePublicAddressesFresh(currentUrl);
      if (!publicAddresses) {
        log.warn('safeFetch: blocked private URL (fresh lookup — possible DNS rebinding)', {
          host: hostOf(currentUrl),
        });
        throw new SafeFetchError(
          `Request to private/internal address not allowed (post-rebind check): ${hostOf(currentUrl)}`,
          'SSRF_BLOCKED'
        );
      }

      const pinnedAddress = publicAddresses[0]!;
      const dispatcher = new Agent({
        connect: {
          lookup: (_hostname, lookupOptions, callback) => {
            if (lookupOptions.all) {
              const allCallback = callback as unknown as (
                error: NodeJS.ErrnoException | null,
                addresses: typeof publicAddresses
              ) => void;
              allCallback(null, publicAddresses);
              return;
            }
            callback(null, pinnedAddress.address, pinnedAddress.family);
          },
        },
      });
      let response: Response;
      try {
        const undiciOptions = {
          ...fetchOptions,
          redirect: 'manual' as const,
          signal,
          dispatcher,
        } as unknown as NonNullable<Parameters<typeof undiciFetch>[1]>;
        response = (await undiciFetch(currentUrl, undiciOptions)) as unknown as Response;
      } finally {
        // close() stops this one-hop dispatcher accepting new work while
        // allowing the returned response body to finish streaming.
        void dispatcher.close().catch(() => undefined);
      }

      // Not a redirect — return directly
      if (response.status < 300 || response.status > 399) {
        return response;
      }

      // Too many redirects
      if (attempt >= maxRedirects) {
        throw new SafeFetchError(
          `Too many redirects (${attempt}) following URL chain: ${chain.urls.map(hostOf).join(' → ')}`,
          'TOO_MANY_REDIRECTS'
        );
      }

      const location = response.headers.get('location');
      if (!location) {
        // 3xx with no Location header — treat as terminal
        return response;
      }

      // The next hop gets its own pinned dispatcher. Release the current
      // redirect body so close() can dispose its connection promptly.
      await response.body?.cancel().catch(() => undefined);

      // Resolve relative redirects (e.g. Location: /path)
      const base = new URL(currentUrl);
      const next = new URL(location, base);

      // Follow the fetch-spec redirect rules instead of replaying the original request verbatim.
      const currentMethod = (fetchOptions.method ?? 'GET').toUpperCase();
      const dropBody =
        (response.status === 303 && currentMethod !== 'GET' && currentMethod !== 'HEAD') ||
        ((response.status === 301 || response.status === 302) && currentMethod === 'POST');
      const crossOrigin = next.origin !== base.origin;
      if (dropBody || crossOrigin) {
        const headers = new Headers(fetchOptions.headers);
        if (crossOrigin) {
          for (const name of [...headers.keys()]) {
            if (!CROSS_ORIGIN_HEADERS.has(name)) headers.delete(name);
          }
        }
        if (dropBody) for (const name of BODY_HEADERS) headers.delete(name);
        fetchOptions = { ...fetchOptions, headers };
        if (dropBody) {
          fetchOptions = { ...fetchOptions, method: 'GET', body: undefined };
        }
      }

      currentUrl = next.toString();
      chain.urls.push(currentUrl);
    }

    // Should not reach here, but guard just in case
    throw new SafeFetchError('Redirect loop detected', 'TOO_MANY_REDIRECTS');
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/**
 * SafeFetch error codes — use these rather than string matching on message.
 */
export class SafeFetchError extends Error {
  constructor(
    message: string,
    public readonly code:
      'SSRF_BLOCKED' | 'TOO_MANY_REDIRECTS' | 'BODY_TOO_LARGE' | 'TIMEOUT' | 'UNKNOWN'
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}
