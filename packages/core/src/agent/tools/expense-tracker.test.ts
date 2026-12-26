import { describe, expect, it } from 'vitest';
import { EXPENSE_TRACKER_TOOLS } from './expense-tracker.js';

describe('EXPENSE_TRACKER_TOOLS', () => {
  it('requires only parameters that it describes', () => {
    for (const { definition } of EXPENSE_TRACKER_TOOLS) {
      const { properties, required = [] } = definition.parameters;
      expect(Object.keys(properties)).toEqual(expect.arrayContaining([...required]));
    }
  });

  it('does not pretend to save anything without the gateway', async () => {
    for (const { executor } of EXPENSE_TRACKER_TOOLS) {
      expect(await executor({}, {} as never)).toMatchObject({ isError: true });
    }
  });
});
