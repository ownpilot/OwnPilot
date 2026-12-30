import type { TokenUsage } from '../types.js';
/**
 * Gemini API response types
 */
export interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        thought?: boolean; // For thinking models
        functionCall?: {
          name: string;
          args: Record<string, unknown>;
        };
        // Thought signature is required for Gemini 3+ thinking models when using function calls
        // Must be echoed back in functionResponse
        // API uses camelCase: thoughtSignature
        thoughtSignature?: string;
      }>;
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number; // For thinking models
  };
}

export function geminiUsage(metadata: GeminiResponse['usageMetadata']): TokenUsage | undefined {
  return metadata
    ? {
        promptTokens: metadata.promptTokenCount ?? 0,
        completionTokens: (metadata.candidatesTokenCount ?? 0) + (metadata.thoughtsTokenCount ?? 0),
        totalTokens: metadata.totalTokenCount ?? 0,
        ...(metadata.cachedContentTokenCount != null && {
          cachedTokens: metadata.cachedContentTokenCount,
        }),
      }
    : undefined;
}

export function geminiFinishReason(
  reason: string
): 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'error' {
  switch (reason) {
    case 'STOP':
      return 'stop';
    case 'MAX_TOKENS':
      return 'length';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
      return 'content_filter';
    case 'FUNCTION_CALL':
      return 'tool_calls';
    default:
      return 'stop';
  }
}
