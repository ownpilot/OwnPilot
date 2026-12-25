/**
 * Shared CORS origin sanitization helper (CORS-001).
 *
 * Lives in utils/ rather than app.ts so the WS server can import it
 * without re-introducing the app.ts ↔ ws/server.ts cycle that
 * `wsGateway` already creates from the other direction.
 */

/**
 * Parse the CORS_ORIGINS env value and return only entries that look like
 * a valid http(s) origin. Strips:
 *   - wildcard ('*') — combined with `credentials: true` on the cors()
 *     middleware, allowing '*' is a confusing trap. Browsers refuse the
 *     response, but the operator may believe every origin is whitelisted.
 *   - non-http(s) schemes (file:, chrome:, etc.)
 *   - unparseable junk (e.g. "https//bad.com" typo)
 *   - empty/whitespace-only entries
 *
 * Surviving entries are normalised to `URL.origin` (path/trailing slash dropped, lower-cased)
 * and de-duplicated.
 *
 * Used by both DEFAULT_CONFIG and server.ts loadConfig() so a
 * CORS_ORIGINS containing '*' cannot survive into the running app.
 */
export function sanitizeCorsOriginsFromEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  const origins = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((origin) => {
      if (origin === '*') return [];
      try {
        const url = new URL(origin);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
        // A browser's Origin header is scheme://host[:port] in lower case: normalise so an entry
        // written as 'https://App.example.com/' (trailing slash, path, mixed case) can still match.
        return [url.origin];
      } catch {
        return [];
      }
    });
  return [...new Set(origins)];
}

/**
 * The UI that a developer runs on this computer next to the gateway. In
 * production the gateway serves the UI itself, so nothing is added there.
 */
function localUiOrigins(): string[] {
  if (process.env.NODE_ENV === 'production') return [];
  const port = process.env.UI_PORT || '8199';
  return [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
}

/** The origins that may call the HTTP API: CORS_ORIGINS and the local UI. */
export function httpOriginsFromEnv(): string[] {
  return [
    ...new Set([...localUiOrigins(), ...sanitizeCorsOriginsFromEnv(process.env.CORS_ORIGINS)]),
  ];
}

/**
 * The origins that may open a WebSocket: exactly WS_ALLOWED_ORIGINS when it is
 * set, else the same as for the HTTP API. Empty when neither variable names one.
 */
export function wsOriginsFromEnv(): string[] {
  const { WS_ALLOWED_ORIGINS, CORS_ORIGINS } = process.env;
  if (WS_ALLOWED_ORIGINS !== undefined) return sanitizeCorsOriginsFromEnv(WS_ALLOWED_ORIGINS);
  return sanitizeCorsOriginsFromEnv(CORS_ORIGINS).length > 0 ? httpOriginsFromEnv() : [];
}
