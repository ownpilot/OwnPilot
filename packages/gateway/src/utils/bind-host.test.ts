import { describe, expect, it } from 'vitest';
import { isLoopbackHost, normalizeHost } from './bind-host.js';

describe('bind host', () => {
  it.each(['127.0.0.1', '127.1.2.3', 'localhost', ' LOCALHOST ', '::1', '[::1]', undefined])(
    '%s stays on this computer',
    (host) => expect(isLoopbackHost(host)).toBe(true)
  );

  it.each(['0.0.0.0', '::', '192.168.1.5', '127.0.0.1.evil.com', 'my-host'])(
    '%s is reachable from the network',
    (host) => expect(isLoopbackHost(host)).toBe(false)
  );

  it('treats an empty host as not set', () => {
    expect(normalizeHost('  ')).toBeUndefined();
    expect(normalizeHost(' 0.0.0.0 ')).toBe('0.0.0.0');
  });
});
