import { beforeEach, describe, expect, it, vi } from 'vitest';

const isPasswordConfigured = vi.hoisted(() => vi.fn());
vi.mock('../services/ui-session.js', () => ({ isPasswordConfigured }));

import { warnAboutExposure } from './exposure.js';

const key = { type: 'api-key' as const, apiKeys: ['k'] };
const none = { type: 'none' as const };

describe('warnAboutExposure', () => {
  const warn = vi.fn();
  beforeEach(() => {
    warn.mockClear();
    isPasswordConfigured.mockReturnValue(false);
  });

  it.each([
    ['0.0.0.0', none, 'SECURITY WARNING'],
    ['0.0.0.0', undefined, 'SECURITY WARNING'],
    ['127.0.0.1', none, 'Only localhost can access'],
    ['0.0.0.0', key, 'No UI password set on exposed HOST=0.0.0.0'],
    ['127.0.0.1', key, 'No UI password set (AUTH_TYPE=api-key)'],
  ])('on %s with %j says: %s', (host, auth, text) => {
    warnAboutExposure({ host, auth }, { warn });
    expect(warn.mock.calls.flat().join('\n')).toContain(text);
  });

  it('shows the setup code while there is no password', () => {
    warnAboutExposure({ host: '0.0.0.0', auth: key }, { warn });
    expect(warn.mock.calls.flat().join('\n')).toMatch(/setup code: [0-9a-f]{64}$/);
  });

  it('says nothing when a key and a password are set', () => {
    isPasswordConfigured.mockReturnValue(true);
    warnAboutExposure({ host: '0.0.0.0', auth: key }, { warn });
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns about a wildcard CORS origin', () => {
    isPasswordConfigured.mockReturnValue(true);
    warnAboutExposure({ host: '127.0.0.1', auth: key, corsOrigins: ['*'] }, { warn });
    expect(warn.mock.calls.flat().join('\n')).toContain('CORS is set to wildcard');
  });
});
