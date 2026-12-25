import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { httpOriginsFromEnv, wsOriginsFromEnv } from './cors-origin.js';

const ui = ['http://localhost:8199', 'http://127.0.0.1:8199'];
const site = 'https://my-domain.com';

describe('origins from the environment', () => {
  beforeEach(() => {
    for (const name of ['NODE_ENV', 'UI_PORT', 'CORS_ORIGINS', 'WS_ALLOWED_ORIGINS']) {
      vi.stubEnv(name, undefined);
    }
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['nothing', {}, ui, []],
    ['CORS_ORIGINS', { CORS_ORIGINS: site }, [...ui, site], [...ui, site]],
    ['only a wildcard', { CORS_ORIGINS: '*' }, ui, []],
    [
      'WS_ALLOWED_ORIGINS too',
      { CORS_ORIGINS: site, WS_ALLOWED_ORIGINS: ui[0] },
      [...ui, site],
      [ui[0]],
    ],
    [
      'an empty WS_ALLOWED_ORIGINS',
      { CORS_ORIGINS: site, WS_ALLOWED_ORIGINS: '' },
      [...ui, site],
      [],
    ],
    ['CORS_ORIGINS in production', { CORS_ORIGINS: site, NODE_ENV: 'production' }, [site], [site]],
  ])('with %s', (_what, env, http, ws) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect(httpOriginsFromEnv()).toEqual(http);
    expect(wsOriginsFromEnv()).toEqual(ws);
  });

  it('follows UI_PORT', () => {
    vi.stubEnv('UI_PORT', '5000');
    expect(httpOriginsFromEnv()).toEqual(['http://localhost:5000', 'http://127.0.0.1:5000']);
  });
});
