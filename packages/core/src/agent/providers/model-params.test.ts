import { describe, it, expect } from 'vitest';
import { isAdaptiveOnlyClaude, isOpenAIReasoningModel } from './model-params.js';

describe('isAdaptiveOnlyClaude', () => {
  it.each([
    'claude-opus-5',
    'claude-opus-5-6',
    'claude-sonnet-5',
    'claude-haiku-5-5',
    'claude-fable-5',
    'claude-opus-4-7',
    'claude-opus-4-8',
    'anthropic/claude-opus-4.8',
  ])('is true for %s', (model) => expect(isAdaptiveOnlyClaude(model)).toBe(true));

  it.each([
    'claude-opus-4-6',
    'claude-sonnet-4-6',
    'claude-opus-4-20250514',
    'claude-opus-4-5-20251101',
    'claude-haiku-4-5',
    'claude-3-5-sonnet-20241022',
    'claude-3-opus-20240229',
    'glm-5',
  ])('is false for %s', (model) => expect(isAdaptiveOnlyClaude(model)).toBe(false));
});

describe('isOpenAIReasoningModel', () => {
  it.each(['o1', 'o3-mini', 'o4-mini', 'gpt-5', 'gpt-5.6-sol', 'gpt-5-mini'])(
    'is true for %s',
    (model) => expect(isOpenAIReasoningModel(model)).toBe(true)
  );

  it.each(['gpt-4o', 'gpt-4.1', 'gpt-3.5-turbo', 'gpt-5-chat-latest', 'gpt-oss-120b', 'glm-5'])(
    'is false for %s',
    (model) => expect(isOpenAIReasoningModel(model)).toBe(false)
  );
});
