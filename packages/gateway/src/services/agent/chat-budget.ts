import { getLLMRouter } from '@ownpilot/core/services';
import { AGENT_DEFAULT_MAX_TOKENS } from '../../config/defaults.js';

/** Stored agents and ephemeral chats must reserve the same model-specific space. */
export function chatBudget(provider: string, model: string, prompt: string, requested?: unknown) {
  const router = getLLMRouter();
  const ctxWindow = router.getContextWindow(provider, model);
  const systemPromptTokens = Math.ceil(prompt.length / 4);
  const available = ctxWindow - systemPromptTokens;
  if (available < 2) throw new Error('Context window too small for the system prompt and a reply');
  const requestedOutput =
    typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0
      ? requested
      : AGENT_DEFAULT_MAX_TOKENS;
  // Leave room for history even when a local model advertises an output limit as large as its window.
  const outputBuffer = Math.min(requestedOutput, router.getMaxOutput(provider, model));
  const maxOutput = Math.min(outputBuffer, Math.floor(available / 2));
  const memoryMaxTokens = Math.min(
    available - maxOutput,
    router.computeMemoryMaxTokens({
      ctxWindow,
      systemPromptTokens,
      outputBuffer,
    })
  );
  return { maxOutput, memoryMaxTokens };
}
