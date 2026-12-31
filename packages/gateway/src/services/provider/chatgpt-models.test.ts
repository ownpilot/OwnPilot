import { describe, it, expect } from 'vitest';
import { getDefaultModelForProvider } from '@ownpilot/core/agent';
import { accountModels } from './chatgpt-models.js';

describe('ChatGPT account model metadata', () => {
  it('uses the account list for visibility and joins only the matching Codex limits', () => {
    const fallback = getDefaultModelForProvider('chatgpt')!;
    const models = accountModels(
      [
        {
          id: 'visible',
          displayName: 'Visible',
          isDefault: true,
          inputModalities: ['text', 'image'],
          supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
        },
        { id: 'visible' },
        { id: 'hidden', hidden: true },
        { id: 'other', inputModalities: ['text'] },
      ],
      [
        {
          slug: 'visible',
          context_window: 272000,
          max_context_window: 872000,
          effective_context_window_percent: 95,
        },
        { slug: 'stale', context_window: 100 },
      ],
      fallback
    );
    expect(models.map((m) => m.id)).toEqual(['visible', 'other']);
    expect(models[0]).toMatchObject({
      contextWindow: 272000,
      default: true,
      chatGpt: {
        effectiveContextWindow: 258400,
        maxContextWindow: 872000,
        reasoningEfforts: ['high'],
      },
    });
    expect(models[0]?.capabilities).toContain('vision');
    expect(models[0]?.maxOutput).toBeUndefined();
    expect(models[1]?.capabilities).not.toContain('vision');
    expect(models[1]?.contextWindow).toBeUndefined();
  });
});
