import { describe, it, expect } from 'vitest';
import { isSenderAuthenticated } from './webhook.js';

describe('email webhook isSenderAuthenticated', () => {
  it('rejects single-label TLD From domains against arbitrary DKIM/SPF passes', () => {
    expect(isSenderAuthenticated('admin@com', { dkim: '{@attacker.com : pass}' })).toBe(false);
    expect(
      isSenderAuthenticated('admin@com', { spf: 'pass', envelopeFrom: 'bounce@attacker.com' })
    ).toBe(false);
    expect(isSenderAuthenticated('admin@com.', { dkim: '{@attacker.com : pass}' })).toBe(false);
  });

  it('accepts exact and subdomain-aligned DKIM/SPF passes', () => {
    expect(isSenderAuthenticated('user@mail.example.com', { dkim: '{@example.com : pass}' })).toBe(
      true
    );
    expect(
      isSenderAuthenticated('user@example.com', {
        spf: 'pass',
        envelopeFrom: 'bounce@mail.example.com',
      })
    ).toBe(true);
  });
});
