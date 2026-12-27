import { describe, expect, it } from 'vitest';
import { isSafeRegexPattern } from './safe-regex.js';

describe('isSafeRegexPattern', () => {
  it('accepts ordinary keyword / anchored / single-quantifier filters', () => {
    for (const p of [
      'hello',
      '^foo',
      'bar|baz',
      '\\d+',
      '(abc)+',
      '(a|b)+',
      'a{1,5}',
      '(x{1,3})+',
    ]) {
      expect(isSafeRegexPattern(p)).toBe(true);
    }
  });

  it('rejects nested unbounded quantifiers (ReDoS) and un-compilable patterns', () => {
    for (const p of ['(a+)+$', '(a*)*', '(.*)*', '(\\d+)+', '((ab)+)+', '(a{1,})+', '(']) {
      expect(isSafeRegexPattern(p)).toBe(false);
    }
  });

  it('rejects quantified overlapping-alternation ReDoS (the other evil-regex signature)', () => {
    // They backtrack exponentially without a nested quantifier.
    for (const p of ['(a|aa)+', '(a|aa)+$', '(ab|a)+', '(a|.)+', '(.|a)+', '(\\w|aa)+']) {
      expect(isSafeRegexPattern(p), p).toBe(false);
    }
  });

  it('still accepts distinct-literal alternation filters (boundary)', () => {
    for (const p of ['(foo|bar)+', '^(urgent|asap)', '(a|b)+', '(a+)x']) {
      expect(isSafeRegexPattern(p), p).toBe(true);
    }
  });
});
