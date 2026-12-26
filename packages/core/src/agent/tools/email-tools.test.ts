import { describe, expect, it } from 'vitest';
import { EMAIL_TOOLS } from './email-tools.js';

describe('EMAIL_TOOLS', () => {
  it('requires only parameters that it describes', () => {
    for (const { definition } of EMAIL_TOOLS) {
      const { properties, required = [] } = definition.parameters;
      expect(Object.keys(properties)).toEqual(expect.arrayContaining([...required]));
    }
  });

  it('does not pretend to do anything without the gateway', async () => {
    for (const { executor } of EMAIL_TOOLS) {
      expect(await executor({}, {} as never)).toMatchObject({ isError: true });
    }
  });
});
