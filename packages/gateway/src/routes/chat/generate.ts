/** Isolated, tool-free text generation for configuration helpers. */
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { getLLMRouter } from '@ownpilot/core/services';
import type { StreamChunk } from '@ownpilot/core/agent';
import { createConfiguredAgent } from '../../services/agent/runner-utils.js';
import { isCliChatProvider } from '../../services/cli/chat-provider.js';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { apiResponse, apiError, ERROR_CODES, getErrorMessage } from '../helpers.js';

const generationSchema = z
  .object({
    message: z.string().trim().min(1).max(100_000),
    systemPrompt: z.string().trim().max(20_000).optional(),
    provider: z.string().trim().min(1).max(100).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    stream: z.boolean().default(false),
  })
  .strict();

export const chatGenerationRoutes = new Hono();

chatGenerationRoutes.post('/', async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Invalid JSON body' }, 400);
  }
  const parsed = generationSchema.safeParse(rawBody);
  if (!parsed.success)
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: parsed.error.issues.map((issue) => issue.message).join('; '),
      },
      400
    );
  const body = parsed.data;
  const signal = c.req.raw.signal;
  if (signal.aborted)
    return apiError(c, { code: ERROR_CODES.INVALID_REQUEST, message: 'Generation cancelled' }, 408);

  try {
    const resolved = await getLLMRouter().pick({
      process: 'chat',
      explicitProvider: body.provider,
      explicitModel: body.model,
      errorContext: 'AI helper',
    });
    if (isCliChatProvider(resolved.provider)) {
      return apiError(
        c,
        {
          code: ERROR_CODES.INVALID_REQUEST,
          message:
            'Isolated generation requires an API-backed chat model. Select one in Settings. CLI subscriptions remain available in chat, Code, and wizard suggestions.',
        },
        400
      );
    }
    const agent = await createConfiguredAgent({
      name: 'AI helper',
      ...resolved,
      systemPrompt: body.systemPrompt || 'Respond to the request accurately and concisely.',
      userId: LOCAL_OWNER_ID,
      conversationId: randomUUID(),
      toolFilter: [],
      maxTurns: 1,
      maxTokens: 4096,
    });
    let cancelled: boolean = signal.aborted;
    const cancel = () => {
      cancelled = true;
      agent.cancel();
    };
    const run = async (onChunk?: (chunk: StreamChunk) => void) => {
      if (cancelled) throw new Error('Generation cancelled');
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const result = await agent.chat(body.message, { stream: body.stream, onChunk });
        if (cancelled) throw new Error('Generation cancelled');
        if (!result.ok) throw result.error;
        return result.value;
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    };

    if (body.stream)
      return streamSSE(c, async (stream) => {
        stream.onAbort(cancel);
        let pending = Promise.resolve();
        try {
          const result = await run((chunk) => {
            if (!chunk.content || cancelled) return;
            pending = pending.then(async () => {
              if (!cancelled)
                await stream.writeSSE({ data: JSON.stringify({ delta: chunk.content }) });
            });
            void pending.catch(cancel);
          });
          await pending;
          if (!cancelled)
            await stream.writeSSE({
              data: JSON.stringify({
                done: true,
                content: result.content,
                usage: result.usage,
                provider: resolved.provider,
                model: resolved.model,
              }),
            });
        } catch (error) {
          await pending.catch(cancel);
          if (!cancelled)
            await stream.writeSSE({ data: JSON.stringify({ error: getErrorMessage(error) }) });
        }
      });

    const result = await run();
    return apiResponse(c, {
      message: result.content,
      usage: result.usage,
      provider: resolved.provider,
      model: resolved.model,
    });
  } catch (error) {
    // Something that the owner has to set up first
    if (error instanceof HTTPException)
      return apiError(c, { code: ERROR_CODES.INVALID_REQUEST, message: error.message }, 400);
    return apiError(
      c,
      { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(error) },
      signal.aborted ? 408 : 500
    );
  }
});
