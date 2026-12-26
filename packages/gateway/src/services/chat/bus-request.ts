import type { NormalizedMessage } from '@ownpilot/core/services';
import type { ChatAgent, ChatBody } from './prepare-turn.js';

export interface BusRequest {
  agent: ChatAgent;
  chatMessage: string;
  body: Omit<ChatBody, 'message'>;
  provider: string;
  model: string;
  userId: string;
  agentId: string;
  conversationId: string;
  stream?: boolean;
}

/** A chat message of the web app and its context, for the MessageBus. */
export function toBusRequest(request: BusRequest): {
  message: NormalizedMessage;
  context: Record<string, unknown>;
} {
  const { agent, chatMessage, body, provider, model, userId, agentId, conversationId } = request;
  return {
    message: {
      id: crypto.randomUUID(),
      sessionId: conversationId,
      role: 'user',
      content: chatMessage,
      ...(body.attachments?.length && {
        attachments: body.attachments.map(({ type, data, mimeType, filename }) => ({
          type: type as 'image' | 'file',
          data,
          mimeType,
          filename,
        })),
      }),
      metadata: {
        source: 'web',
        provider,
        model,
        conversationId,
        agentId,
        ...(request.stream && { stream: true }),
      },
      timestamp: new Date(),
    },
    context: {
      agent,
      userId,
      agentId,
      provider,
      model,
      conversationId,
      directTools: body.directTools,
      thinking: body.thinking,
      pageContext: body.pageContext,
    },
  };
}
