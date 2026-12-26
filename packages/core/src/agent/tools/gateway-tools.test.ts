/** The tools that core only describes, because the gateway does the work. */

import { describe, expect, it } from 'vitest';
import { AUDIO_TOOLS } from './audio-tools.js';
import { EMAIL_TOOLS } from './email-tools.js';
import { EXPENSE_TRACKER_TOOLS } from './expense-tracker.js';
import { IMAGE_TOOLS } from './image-tools.js';
import { PDF_TOOLS } from './pdf-tools.js';

describe.each([
  ['audio', AUDIO_TOOLS],
  ['email', EMAIL_TOOLS],
  ['expenses', EXPENSE_TRACKER_TOOLS],
  ['image', IMAGE_TOOLS],
  ['PDF', PDF_TOOLS],
])('%s tools', (_name, tools) => {
  it('require only parameters that they describe', () => {
    for (const { definition } of tools) {
      const { properties, required = [] } = definition.parameters;
      expect(Object.keys(properties)).toEqual(expect.arrayContaining([...required]));
    }
  });

  it('do not pretend to do anything without the gateway', async () => {
    for (const { executor } of tools) {
      expect(await executor({}, {} as never)).toMatchObject({ isError: true });
    }
  });
});
