import { afterEach, describe, expect, it, vi } from 'vitest';
import { ownAddress } from './own-address.js';

describe('ownAddress', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['', '', '', 'http://127.0.0.1:8080'],
    ['', '127.0.0.1', '8200', 'http://127.0.0.1:8200'],
    ['', '0.0.0.0', '8200', 'http://127.0.0.1:8200'],
    ['', '192.168.1.5', '80', 'http://192.168.1.5:80'],
    ['', '::1', '80', 'http://[::1]:80'],
    ['https://box.example/', '0.0.0.0', '8200', 'https://box.example'],
  ])('OWNPILOT_URL=%s HOST=%s PORT=%s', (url, host, port, expected) => {
    vi.stubEnv('OWNPILOT_URL', url);
    vi.stubEnv('HOST', host);
    vi.stubEnv('PORT', port);
    expect(ownAddress()).toBe(expected);
  });
});
