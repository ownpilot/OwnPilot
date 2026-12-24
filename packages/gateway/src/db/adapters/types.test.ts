import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POSTGRES_PASSWORD, getDatabaseConfig } from './types.js';

beforeEach(() => {
  for (const name of [
    'DATABASE_URL',
    'POSTGRES_USER',
    'POSTGRES_PASSWORD',
    'POSTGRES_HOST',
    'POSTGRES_PORT',
    'POSTGRES_DB',
    'POSTGRES_POOL_SIZE',
  ]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv('NODE_ENV', 'development');
});
afterEach(() => vi.unstubAllEnvs());

describe('PostgreSQL environment configuration', () => {
  it('keeps local development defaults as an unaffected control', () => {
    expect(getDatabaseConfig()).toMatchObject({
      postgresUser: 'ownpilot',
      postgresPassword: DEFAULT_POSTGRES_PASSWORD,
      postgresHost: '127.0.0.1',
      postgresPort: 25432,
      postgresDatabase: 'ownpilot',
    });
  });

  it('accepts a production DATABASE_URL without requiring duplicate password variables', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv(
      'DATABASE_URL',
      'postgresql://operator:private-secret@db.example:6432/assistant?sslmode=require'
    );
    expect(getDatabaseConfig()).toMatchObject({
      postgresHost: 'db.example',
      postgresPort: 6432,
      postgresUser: 'operator',
      postgresPassword: 'private-secret',
      postgresDatabase: 'assistant',
      postgresUrl: 'postgresql://operator:private-secret@db.example:6432/assistant?sslmode=require',
    });
  });

  it('checks the effective URL password rather than a shadowed environment password', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_URL', `postgresql://ownpilot:${DEFAULT_POSTGRES_PASSWORD}@db.example/app`);
    vi.stubEnv('POSTGRES_PASSWORD', 'unrelated-strong-value');
    expect(() => getDatabaseConfig()).toThrow('documented default');
  });

  it('encodes reserved characters in separately configured credentials and database names', () => {
    vi.stubEnv('POSTGRES_USER', 'user@team');
    vi.stubEnv('POSTGRES_PASSWORD', 'secret/@?#:%');
    vi.stubEnv('POSTGRES_DB', 'my/database');
    const url = new URL(getDatabaseConfig().postgresUrl!);
    expect(decodeURIComponent(url.username)).toBe('user@team');
    expect(decodeURIComponent(url.password)).toBe('secret/@?#:%');
    expect(decodeURIComponent(url.pathname.slice(1))).toBe('my/database');
    expect(url.hostname).toBe('127.0.0.1');
  });

  it('continues rejecting implicit defaults in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => getDatabaseConfig()).toThrow('explicit database credentials');
    vi.stubEnv('POSTGRES_HOST', 'db.example');
    expect(() => getDatabaseConfig()).toThrow('documented default');
  });

  it('uses the PostgreSQL standard port for an explicit URL without a port', () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://user:secret@db.example/app');
    expect(getDatabaseConfig().postgresPort).toBe(5432);
  });

  it('rejects malformed or non-PostgreSQL URLs without echoing secrets', () => {
    for (const url of ['not-a-url:private-secret', 'https://user:private-secret@db.example/app']) {
      vi.stubEnv('DATABASE_URL', url);
      expect(() => getDatabaseConfig()).toThrow('DATABASE_URL must be a valid PostgreSQL URL');
      try {
        getDatabaseConfig();
      } catch (error) {
        expect(String(error)).not.toContain('private-secret');
      }
    }
  });
});
