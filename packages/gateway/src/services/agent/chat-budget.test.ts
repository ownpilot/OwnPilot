import { expect, it, vi } from 'vitest';
import { chatBudget } from './chat-budget.js';

vi.mock('@ownpilot/core/services', () => ({
  getLLMRouter: () => ({
    getContextWindow: (provider: string) => (provider === 'local' ? 1200 : 16000),
    getMaxOutput: (provider: string) => (provider === 'cli' ? 500 : 4096),
    computeMemoryMaxTokens: () => 1024,
  }),
}));

it('bounds history and output together on small local windows despite the memory floor', () => {
  expect(chatBudget('local', 'model', 'x'.repeat(800), 8000)).toEqual({
    maxOutput: 500,
    memoryMaxTokens: 500,
  });
  expect(() => chatBudget('local', 'model', 'x'.repeat(4800))).toThrow(/Context window/);
});

it('respects both CLI provider limits and smaller requested limits', () => {
  expect(chatBudget('cli', 'model', 'prompt', 2000).maxOutput).toBe(500);
  expect(chatBudget('cli', 'model', 'prompt', 128).maxOutput).toBe(128);
});
