import { describe, expect, it } from 'vitest';
import { maskEntryData, restoreMasked } from './config-secrets.js';

const schema = [
  { name: 'host', label: 'Host', type: 'string' as const },
  { name: 'pass', label: 'Password', type: 'secret' as const },
];

describe('secrets of the Config Center', () => {
  it('masks secrets, and fields that no schema knows', () => {
    const data = { host: 'mail.test', pass: 'abcdefghijkl', password: 'old-password', empty: '' };
    expect(maskEntryData(data, schema)).toEqual({
      host: 'mail.test',
      pass: 'abcd...ijkl',
      password: 'old-...word',
      empty: '',
    });
  });

  it('puts the stored secret in the place of a masked one', () => {
    const back = { host: 'abcd...wxyz', pass: 'abcd...ijkl', password: '****' };
    const stored = { host: 'old', pass: 'abcdefghijkl' };
    expect(restoreMasked(back, stored, schema)).toEqual({
      host: 'abcd...wxyz',
      pass: 'abcdefghijkl',
    });
    expect(restoreMasked({ pass: 'new' }, stored, schema)).toEqual({ pass: 'new' });
    // A service that a tool registered may have no schema; its entry is replaced as a whole.
    expect(restoreMasked({ key: 'abcd...ijkl' }, { key: 'abcdefghijkl' }, [])).toEqual({
      key: 'abcdefghijkl',
    });
  });
});
