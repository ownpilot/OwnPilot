/**
 * The address the server listens on.
 */

/** The host to use for a setting; an empty one would open every interface. */
export function normalizeHost(host: string | undefined): string | undefined {
  return host?.trim().toLowerCase() || undefined;
}

/** Whether only this computer can connect to a server bound to `host`. */
export function isLoopbackHost(host: string | undefined): boolean {
  const name = normalizeHost(host) ?? '127.0.0.1';
  return (
    name === 'localhost' || name === '::1' || name === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(name)
  );
}
