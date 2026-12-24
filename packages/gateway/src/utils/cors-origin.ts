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
