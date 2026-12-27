import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockAdapter } from '../test-helpers.js';

const adapter = createMockAdapter();
vi.mock('./adapters/index.js', () => ({
  getAdapter: async () => adapter,
  getAdapterSync: () => adapter,
}));

const { openRecord, openText, protectSecretColumns, sealRecord, sealText } =
  await import('./secret-columns.js');
const { resetDataEncryptionKeyCache } = await import('./data-encryption.js');

/** Runs the start with these rows, and gives what it writes. */
async function start(apiKey: string, env: unknown, hook: string) {
  adapter.query
    .mockResolvedValueOnce([{ id: 'p', secret: apiKey }])
    .mockResolvedValueOnce([
      { id: 'm', secret: env },
      { id: 'empty', secret: {} },
    ])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 't', config: hook }]);
  adapter.execute.mockResolvedValue({ changes: 1 });
  await protectSecretColumns();
  return adapter.execute.mock.calls.map(([sql, params]) => ({
    column: /SET (\w+)/.exec(sql as string)![1],
    value: (params as string[])[0]!,
  }));
}

describe('secret columns', () => {
  const key = process.env.OWNPILOT_ENCRYPTION_KEY;
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    delete process.env.OWNPILOT_DISABLE_DATA_ENCRYPTION;
    process.env.OWNPILOT_ENCRYPTION_KEY = key;
    resetDataEncryptionKeyCache();
  });

  it('reads what it wrote, and what was written before there was encryption', () => {
    expect(sealText('sk-1')).not.toContain('sk-1');
    expect(openText(sealText('sk-1'), 'key')).toBe('sk-1');
    expect(openText('sk-old', 'key')).toBe('sk-old');
    expect(openText(null, 'key')).toBeUndefined();

    expect(sealRecord({ T: 'sk-1' })).not.toContain('sk-1');
    expect(openRecord(JSON.parse(sealRecord({ T: 'sk-1' })), 'env')).toEqual({ T: 'sk-1' });
    expect(openRecord({ T: 'old' }, 'env')).toEqual({ T: 'old' });
    expect(sealRecord({})).toBe('{}');
  });

  it('gives nothing for a value of another key', () => {
    const [text, record] = [sealText('sk-1'), sealRecord({ T: 'sk-1' })];
    process.env.OWNPILOT_ENCRYPTION_KEY = 'another';
    resetDataEncryptionKeyCache();
    expect(openText(text, 'key')).toBeUndefined();
    expect(openRecord(record, 'env')).toEqual({});
  });

  it('encrypts what is stored at the start, once, and can take it back', async () => {
    const first = await start('sk-1', { T: 'sk-2' }, '{"secret":"sk-1","x":1}');
    expect(first.map((w) => w.column)).toEqual(['api_key', 'env', 'config']);
    expect(JSON.parse(first[2]!.value).x).toBe(1);
    expect(JSON.stringify(first)).not.toMatch(/sk-[12]/);

    adapter.execute.mockClear();
    const [apiKey, env] = [first[0]!.value, JSON.parse(first[1]!.value)];
    const hook = first[2]!.value;
    expect(await start(apiKey, env, hook)).toEqual([]);

    process.env.OWNPILOT_DISABLE_DATA_ENCRYPTION = '1';
    expect((await start(apiKey, env, hook)).map((w) => w.value)).toEqual([
      'sk-1',
      '{"T":"sk-2"}',
      '{"secret":"sk-1","x":1}',
    ]);
  });
});
