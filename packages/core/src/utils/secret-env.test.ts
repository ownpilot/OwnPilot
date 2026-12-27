import { describe, expect, it } from 'vitest';
import { isSecretEnv } from './secret-env.js';

describe('isSecretEnv', () => {
  it.each([
    ['OPENAI_API_KEY', 'x'],
    ['CLARIFAI_PAT', 'x'],
    ['ABLIT_KEY', 'x'],
    ['aicore_service_key', 'x'],
    ['POSTGRES_PASSWORD', 'x'],
    ['API_KEYS', 'x'],
    ['JWT_SECRET', 'x'],
    ['SENTRY_DSN', 'x'],
    ['BROKER', 'amqp://user:pass@host/'],
  ])('%s is a secret', (name, value) => expect(isSecretEnv(name, value)).toBe(true));

  it.each([
    ['PATH', '/usr/bin'],
    ['PATHEXT', '.EXE;.CMD'],
    ['PWD', '/home/me'],
    ['OLDPWD', '/home'],
    ['APPDATA', 'C:\\Users\\me'],
    ['SSH_AUTH_SOCK', '/tmp/ssh'],
    ['HTTPS_PROXY', 'http://user:pass@proxy:8080'],
    ['HOMEPAGE', 'https://example.com/a:b@c'],
  ])('%s is not', (name, value) => expect(isSecretEnv(name, value)).toBe(false));
});
