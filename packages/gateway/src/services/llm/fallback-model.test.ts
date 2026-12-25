import { describe, expect, it } from 'vitest';
import { getDefaultModelForProvider } from '@ownpilot/core/agent';
import { fallbackModel } from './fallback-model.js';

describe('fallbackModel', () => {
  it("uses the provider's catalog default, and OpenAI's for an unknown provider", () => {
    expect(fallbackModel('anthropic')).toBe(getDefaultModelForProvider('anthropic')!.id);
    expect(fallbackModel('my-local-server')).toBe(getDefaultModelForProvider('openai')!.id);
    expect(fallbackModel()).toBe(getDefaultModelForProvider('openai')!.id);
  });
});
