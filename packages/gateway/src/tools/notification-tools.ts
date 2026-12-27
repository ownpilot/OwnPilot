/**
 * The tool by which an agent tells the user something without being asked.
 */

import { type ToolDefinition } from '@ownpilot/core/tools';
import type { NotificationPriority } from '@ownpilot/core/channels';
import { notifyOwner } from '../services/notification-router.js';

/** `high` gets through quiet hours. */
const PRIORITY: Record<string, NotificationPriority> = {
  low: 'low',
  medium: 'normal',
  high: 'high',
};

// =============================================================================
// Tool Definitions
// =============================================================================

const sendUserNotificationDef: ToolDefinition = {
  name: 'send_user_notification',
  workflowUsable: false,
  description:
    'Send a proactive notification to the user in the web interface and over a connected channel, such as Telegram. Use this to deliver helpful, timely messages — weather updates, habit reminders, deadline nudges, or friendly check-ins. Keep messages brief and conversational.',
  parameters: {
    type: 'object',
    properties: {
      message: {
        type: 'string',
        description: 'The notification message to send (keep it brief and natural)',
      },
      urgency: {
        type: 'string',
        enum: ['low', 'medium', 'high'],
        description:
          'Urgency level (default: low). High = important alert, medium = worth seeing soon, low = casual/informational',
      },
    },
    required: ['message'],
  },
  category: 'Automation',
};

export const NOTIFICATION_TOOLS: ToolDefinition[] = [sendUserNotificationDef];

// =============================================================================
// Executor
// =============================================================================

export async function executeNotificationTool(
  toolName: string,
  args: Record<string, unknown>
): Promise<{ success: boolean; result?: unknown; error?: string }> {
  switch (toolName) {
    case 'send_user_notification': {
      const message = args.message as string;
      const urgency = (args.urgency as string) ?? 'low';

      if (!message?.trim()) {
        return { success: false, error: 'Message is required' };
      }

      const emoji = urgency === 'high' ? '⚠️' : urgency === 'medium' ? 'ℹ️' : '💬';
      const delivered = await notifyOwner(`${emoji} ${message}`, {
        source: 'assistant',
        priority: PRIORITY[urgency] ?? 'low',
        type: urgency === 'high' ? 'warning' : 'info',
      });
      if (delivered.length === 0) {
        return {
          success: false,
          error:
            'Not delivered: no channel is connected to the user, it is quiet time, or the web interface is closed. Do not try again.',
        };
      }
      return {
        success: true,
        result: { delivered, message: `Notification sent via ${delivered.join(', ')}` },
      };
    }

    default:
      return { success: false, error: `Unknown notification tool: ${toolName}` };
  }
}
