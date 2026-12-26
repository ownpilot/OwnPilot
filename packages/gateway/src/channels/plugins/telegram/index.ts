/**
 * Telegram Channel Plugin
 *
 * Registers Telegram as a channel plugin using grammy.
 * Provides bot token configuration via Config Center and
 * exposes ChannelPluginAPI for unified channel management.
 */

import { createChannelPlugin } from '@ownpilot/core/channels';
import type { PluginCapability, PluginPermission } from '@ownpilot/core/plugins';
import { getChannelService } from '@ownpilot/core/channels';
import { TelegramChannelAPI } from './telegram-api.js';
import { synthesizeSpeech } from './voice.js';

export function buildTelegramChannelPlugin() {
  return createChannelPlugin()
    .meta({
      id: 'channel.telegram',
      name: 'Telegram',
      version: '1.0.0',
      description: 'Connect to Telegram via Bot API for real-time messaging',
      author: { name: 'OwnPilot' },
      capabilities: ['tools', 'events'] as PluginCapability[],
      permissions: ['network'] as PluginPermission[],
      icon: '✈️',
      requiredServices: [
        {
          name: 'telegram_bot',
          displayName: 'Telegram Bot',
          category: 'channels',
          docsUrl: 'https://core.telegram.org/bots#botfather',
          configSchema: [
            {
              name: 'bot_token',
              label: 'Bot Token',
              type: 'secret',
              required: true,
              description: 'Token from @BotFather',
              placeholder: '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11',
              order: 0,
            },
            {
              name: 'allowed_users',
              label: 'Allowed User IDs',
              type: 'string',
              description:
                'Comma-separated Telegram user IDs. Only the owner gets an answer, also when this is empty',
              placeholder: '123456789,987654321',
              order: 1,
            },
            {
              name: 'allowed_chats',
              label: 'Allowed Chat IDs',
              type: 'string',
              description:
                'Comma-separated Telegram chat IDs in which the owner gets an answer (empty = all)',
              placeholder: '-1001234567890',
              order: 2,
            },
            {
              name: 'webhook_url',
              label: 'Webhook Base URL',
              type: 'string',
              description:
                'Public HTTPS base URL for webhook mode (e.g. https://abc123.ngrok.io). Leave empty for polling mode.',
              placeholder: 'https://your-domain.com',
              order: 4,
            },
            {
              name: 'webhook_secret',
              label: 'Webhook Secret',
              type: 'secret',
              description:
                'Secret token for webhook URL path. Auto-generated on first webhook connect if empty.',
              placeholder: 'auto-generated',
              order: 5,
            },
            {
              name: 'voice_reply_mode',
              label: 'Voice Reply Mode',
              type: 'select',
              defaultValue: 'never',
              description: 'When to reply with synthesized Telegram voice messages.',
              options: [
                { value: 'never', label: 'Never' },
                { value: 'voice_messages', label: 'Only when user sends voice' },
                { value: 'always', label: 'Always' },
              ],
              order: 6,
            },
            {
              name: 'voice_reply_voice',
              label: 'Voice Reply Voice',
              type: 'string',
              description: 'Optional TTS voice ID for Telegram voice replies.',
              placeholder: 'nova',
              order: 7,
            },
            {
              name: 'voice_reply_speed',
              label: 'Voice Reply Speed',
              type: 'number',
              description: 'Optional TTS speed from 0.25 to 4.0.',
              placeholder: '1',
              order: 8,
            },
          ],
        },
      ],
    })
    .platform('telegram')
    .channelApi((config) => new TelegramChannelAPI(config, 'channel.telegram'))
    .tool(
      {
        name: 'channel_telegram_send',
        description: 'Send a message to a Telegram chat via the connected bot',
        parameters: {
          type: 'object',
          properties: {
            chat_id: {
              type: 'string',
              description: 'Telegram chat ID to send the message to',
            },
            text: {
              type: 'string',
              description: 'Message text to send',
            },
          },
          required: ['chat_id', 'text'],
        },
      },
      async (params) => {
        const service = getChannelService();
        const api = service.getChannel('channel.telegram');
        if (!api || api.getStatus() !== 'connected') {
          return {
            content: 'Telegram bot is not connected. Please connect it first.',
          };
        }
        const msgId = await api.sendMessage({
          platformChatId: String(params.chat_id),
          text: String(params.text),
        });
        return {
          content: `Message sent to chat ${params.chat_id} (message ID: ${msgId})`,
        };
      }
    )
    .tool(
      {
        name: 'channel_telegram_send_voice',
        description: 'Convert text to speech and send it as a Telegram voice message',
        parameters: {
          type: 'object',
          properties: {
            chat_id: {
              type: 'string',
              description: 'Telegram chat ID to send the voice message to',
            },
            text: {
              type: 'string',
              description: 'Text to synthesize and send as voice',
            },
            voice: {
              type: 'string',
              description:
                'Optional TTS voice ID (for OpenAI: alloy, echo, fable, onyx, nova, shimmer)',
            },
            speed: {
              type: 'number',
              description: 'Optional speech speed from 0.25 to 4.0',
            },
          },
          required: ['chat_id', 'text'],
        },
      },
      async (params) => {
        const service = getChannelService();
        const api = service.getChannel('channel.telegram');
        if (!api || api.getStatus() !== 'connected') {
          return {
            content: 'Telegram bot is not connected. Please connect it first.',
          };
        }

        const text = String(params.text ?? '').trim();
        if (!text) {
          return { content: 'Text is required to synthesize a Telegram voice message.' };
        }

        const speech = await synthesizeSpeech(text, {
          voice: typeof params.voice === 'string' ? params.voice : undefined,
          speed: typeof params.speed === 'number' ? params.speed : undefined,
        });
        if (!speech) {
          return {
            content:
              'Voice service is not configured. Configure an AI provider or Audio Service first.',
          };
        }

        const msgId = await api.sendMessage({
          platformChatId: String(params.chat_id),
          text: '',
          options: { telegram: { asVoice: true } },
          attachments: [speech],
        });

        return {
          content: `Voice message sent to chat ${params.chat_id} (message ID: ${msgId})`,
        };
      }
    )
    .build();
}
