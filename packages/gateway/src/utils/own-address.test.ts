import { afterEach, describe, expect, it, vi } from 'vitest';
import { ownAddress, setOwnAddress } from './own-address.js';

describe('ownAddress', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['127.0.0.1', 8200, 'http://127.0.0.1:8200'],
    ['0.0.0.0', 8200, 'http://127.0.0.1:8200'],
    ['::', 8200, 'http://127.0.0.1:8200'],
    ['192.168.1.5', 80, 'http://192.168.1.5:80'],
    ['::1', 80, 'http://[::1]:80'],
  ])('is on this machine: %s %i', (host, port, expected) => {
    vi.stubEnv('OWNPILOT_URL', '');
    setOwnAddress(host, port);
    expect(ownAddress()).toBe(expected);
  });

  it('can be set by the owner', () => {
    vi.stubEnv('OWNPILOT_URL', 'https://box.example/');
    expect(ownAddress()).toBe('https://box.example');
  });
});
