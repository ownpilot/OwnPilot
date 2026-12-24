import { describe, expect, it } from 'vitest';
import { sanitizeCorsOriginsFromEnv } from './cors-origin.js';

describe('sanitizeCorsOriginsFromEnv', () => {
  it('returns [] for empty input', () => {
    expect(sanitizeCorsOriginsFromEnv(undefined)).toEqual([]);
    expect(sanitizeCorsOriginsFromEnv('')).toEqual([]);
  });

  it('drops wildcards, non-http(s) schemes and unparseable junk', () => {
    expect(
      sanitizeCorsOriginsFromEnv('*, ftp://x.com, https//bad.com, , http://localhost:3000')
    ).toEqual(['http://localhost:3000']);
  });

  it('F1270: normalises entries to the Origin form a browser sends and de-duplicates', () => {
    expect(
      sanitizeCorsOriginsFromEnv(
        'https://app.example.com/, HTTPS://Admin.Example.com , https://ui.example.com/dashboard, http://localhost:3000, http://localhost:3000, https://app.example.com:443'
      )
    ).toEqual([
      'https://app.example.com',
      'https://admin.example.com',
      'https://ui.example.com',
      'http://localhost:3000',
    ]);
  });
});
