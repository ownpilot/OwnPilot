import { describe, expect, it } from 'vitest';
import { dropMasked, maskEntryData } from './config-secrets.js';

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

  it('drops a masked secret that comes back', () => {
    const back = { host: 'abcd...wxyz', pass: 'abcd...ijkl', password: '****' };
    expect(dropMasked(back, schema)).toEqual({ host: 'abcd...wxyz' });
    expect(dropMasked({ pass: 'new' }, schema)).toEqual({ pass: 'new' });
  });
});
