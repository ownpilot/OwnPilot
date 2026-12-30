/**
 * Gateway HTTP client shared by every CLI subcommand that talks to the
 * local OwnPilot gateway.
 *
 * Centralizes:
 *   - base URL resolution (`OWNPILOT_GATEWAY_URL` or `http://localhost:8080`)
 *   - `Authorization: Bearer <key>` header attachment from
 *     `OWNPILOT_API_KEY` or `OWNPILOT_JWT` env vars
 *   - gateway error envelope unwrapping
 *
 * Without the Authorization header, every CLI subcommand silently 401s
 * against an `--auth`-protected gateway, leaving the user confused about
 * why `ownpilot channel list` etc. fail with "HTTP 401" while
 * `ownpilot server` itself runs fine.
 */

export function getBaseUrl(): string {
  // Treat an empty value as unset, and strip trailing slashes: callers append
  // `/api/v1/...`, and "http://host:8080/" would otherwise yield "//api/v1/..."
  // which the gateway router 404s.
  const raw = process.env.OWNPILOT_GATEWAY_URL?.trim() || 'http://localhost:8080';
  return raw.replace(/\/+$/, '');
}

/**
 * Build common headers for gateway calls. Attaches Authorization when an
 * API key or JWT is configured in the env. Caller-supplied `extra` headers
 * override built-ins (so a caller can set `Content-Type: application/octet-
 * stream` for binary uploads).
 */
let warnedInsecureCredentialTarget = false;

/**
 * Warn (once) when an API key / JWT would be sent in cleartext to a non-loopback
 * host — e.g. OWNPILOT_GATEWAY_URL set (or poisoned via a shared shell profile)
 * to a remote `http://` endpoint. The token still goes (the operator may have a
 * reason), but they're told it's leaving in the clear.
 */
function warnIfInsecureCredentialTarget(): void {
  if (warnedInsecureCredentialTarget) return;
  try {
    const u = new URL(getBaseUrl());
    const host = u.hostname.toLowerCase();
    const isLoopback =
      host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (u.protocol === 'http:' && !isLoopback) {
      warnedInsecureCredentialTarget = true;
      console.warn(
        `⚠ Sending your OwnPilot API key/JWT in cleartext to ${u.host} (http, non-loopback). ` +
          `Use https:// for a remote gateway, or unset OWNPILOT_GATEWAY_URL for local use.`
      );
    }
  } catch {
    // Ignore unparseable base URLs — the request itself will surface the error.
  }
}

export function gatewayHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = process.env.OWNPILOT_API_KEY;
  const jwt = process.env.OWNPILOT_JWT;
  if (apiKey || jwt) {
    headers['Authorization'] = `Bearer ${apiKey || jwt}`;
    warnIfInsecureCredentialTarget();
  }
  if (extra) Object.assign(headers, extra);
  return headers;
}

/**
 * Issue a JSON request against `/api/v1${path}` and return the unwrapped
 * `data` field (or the raw body if the response isn't enveloped). Throws
 * with the gateway's error message on non-2xx.
 */
export async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const url = `${getBaseUrl()}/api/v1${path}`;
  const res = await fetch(url, {
    ...options,
    headers: gatewayHeaders(options?.headers as Record<string, string> | undefined),
  });

  if (!res.ok) {
    const body = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    // Gateway returns { error: { code, message } } or { error: "string" }
    const errField = body.error;
    const msg =
      typeof errField === 'object' && errField !== null
        ? ((errField as Record<string, string>).message ?? JSON.stringify(errField))
        : ((errField as string) ?? (body.message as string) ?? `HTTP ${res.status}`);
    throw new Error(msg);
  }

  const json = (await res.json()) as Record<string, unknown>;
  return (json.data ?? json) as T;
}

/**
 * Returns the "is the gateway running?" hint string for a fetch error, or
 * `null` if the error is unrelated. Callers decide whether to `console.error`
 * + `process.exit(1)` or re-throw.
 */
function gatewayUnreachableMessage(error: unknown): string | null {
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.includes('ECONNREFUSED') || msg.includes('fetch failed')) {
    return (
      '\nCould not reach gateway at ' +
      getBaseUrl() +
      '.\n' +
      'Make sure the server is running: ownpilot start\n'
    );
  }
  return null;
}

/**
 * Print a user-facing error for a failed gateway call and exit(1). Shows the
 * "is the gateway running?" hint for connection errors, otherwise the raw
 * error message.
 */
export function ensureGatewayError(error: unknown): never {
  const hint = gatewayUnreachableMessage(error);
  if (hint) {
    console.error(hint);
  } else {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`\nError: ${msg}\n`);
  }
  process.exit(1);
}
