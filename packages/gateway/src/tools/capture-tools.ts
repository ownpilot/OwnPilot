/**
 * Capture Tools
 *
 * The inbox of quick thoughts that the owner writes down to sort later.
 *
 * Tools: list_captures, process_capture
 */

import type { ToolDefinition } from '@ownpilot/core/tools';
import { getErrorMessage } from '@ownpilot/core/services';
import { CapturesRepository } from '../db/repositories/captures.js';
import { processCaptureSchema } from '../middleware/schemas/productivity.js';
import { captureOutcome, processCapture } from '../services/captures.js';
import type { ToolExecutionResult } from '../services/tool/executor.js';
import { toolListLimit } from './limit-args.js';

/** A capture may hold a whole article; the list only has to say what it is about. */
const MAX_LISTED_CHARACTERS = 500;

export const CAPTURE_TOOLS: ToolDefinition[] = [
  {
    name: 'list_captures',
    brief: 'List quick captures that wait in the inbox',
    description:
      'List the quick captures (ideas, thoughts, links) that the user wrote down and has not sorted yet, newest first.',
    category: 'productivity',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum number to return (default: 20)' },
      },
      required: [],
    },
  },
  {
    name: 'process_capture',
    brief: 'Turn a capture into a task, note or bookmark, or discard it',
    description:
      'Take a capture out of the inbox: makes a task, a note or a bookmark with its text, or discards it. Do not create the task, note or bookmark yourself as well.',
    category: 'productivity',
    parameters: {
      type: 'object',
      properties: {
        captureId: { type: 'string', description: 'ID of the capture, from list_captures' },
        as: {
          type: 'string',
          enum: ['task', 'note', 'bookmark', 'discarded'],
          description: 'What it becomes. A bookmark needs a link in the capture.',
        },
      },
      required: ['captureId', 'as'],
    },
  },
];

export async function executeCaptureTool(
  toolName: string,
  args: Record<string, unknown>,
  userId = 'default'
): Promise<ToolExecutionResult> {
  try {
    switch (toolName) {
      case 'list_captures': {
        const repo = new CapturesRepository(userId);
        const [captures, total] = await Promise.all([
          repo.getInbox(toolListLimit('list_captures', args.limit)),
          repo.getInboxCount(),
        ]);
        return {
          success: true,
          result: {
            message: `${total} capture(s) in the inbox.`,
            captures: captures.map(({ id, content, type, tags, url, createdAt }) => ({
              id,
              content: content.slice(0, MAX_LISTED_CHARACTERS),
              ...(content.length > MAX_LISTED_CHARACTERS && { truncated: true }),
              type,
              tags,
              url,
              createdAt,
            })),
            total,
          },
        };
      }

      case 'process_capture': {
        const as = processCaptureSchema.safeParse({ processedAsType: args.as });
        if (!as.success) {
          return { success: false, error: 'as must be task, note, bookmark or discarded' };
        }
        const capture = await processCapture(
          userId,
          String(args.captureId),
          as.data.processedAsType
        );
        if (!capture) return { success: false, error: `Capture not found: ${args.captureId}` };
        return {
          success: true,
          result: { message: captureOutcome(capture), itemId: capture.processedAsId },
        };
      }

      default:
        return { success: false, error: `Unknown capture tool: ${toolName}` };
    }
  } catch (error) {
    return { success: false, error: getErrorMessage(error) };
  }
}
