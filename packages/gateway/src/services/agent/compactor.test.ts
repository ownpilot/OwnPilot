import { describe, expect, it } from 'vitest';
import type { Message } from '@ownpilot/core/agent';
import { renderTranscriptForSummary } from './compactor.js';

describe('renderTranscriptForSummary', () => {
  it('fits the limit without leaving a message out', () => {
    const messages = Array.from(
      { length: 50 },
      (_, i) => ({ role: 'user', content: `m${i} ${'x'.repeat(5000)}` }) as Message
    );
    const transcript = renderTranscriptForSummary(messages, 20_000);
    expect(transcript.length).toBeLessThanOrEqual(20_000);
    for (let i = 0; i < 50; i++) expect(transcript).toContain(`m${i} `);
  });
});
