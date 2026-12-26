/**
 * The commands of the bot. Register them before the handler for messages: grammY
 * runs handlers in order, and that one does not call the next.
 */

import type { Bot, Context } from 'grammy';
import {
  channelSessionsRepo,
  type ChannelSessionEntity,
} from '../../../db/repositories/channels/sessions.js';
import {
  channelUsersRepo,
  type ChannelUserEntity,
} from '../../../db/repositories/channels/users.js';
import { getLog } from '../../../services/log.js';
import { escapeHtml } from '../../utils/markdown-telegram.js';

const log = getLog('Telegram');

interface Sender {
  user: ChannelUserEntity;
  session: ChannelSessionEntity | null;
}

const PAIR_FIRST = 'Pair this chat first: /connect YOUR-KEY';

export function registerCommands(bot: Bot, pluginId: string): void {
  /** The answer is HTML. */
  const command = (
    name: string | string[],
    answer: (sender: Sender, argument: string) => Promise<string> | string
  ) => {
    bot.command(name, async (ctx) => {
      let text: string;
      try {
        const sender = await findSender(ctx, pluginId);
        text = sender ? await answer(sender, ctx.match.trim()) : PAIR_FIRST;
      } catch (error) {
        log.error(`[Telegram] ${ctx.message?.text?.split(' ')[0]} failed:`, error);
        text = 'This command failed. The log of OwnPilot says why.';
      }
      await ctx.reply(text, { parse_mode: 'HTML' });
    });
  };

  bot.command('start', (ctx) =>
    ctx.reply(
      'Welcome to OwnPilot! To pair this chat, open Channels in the OwnPilot web interface, copy your pairing key and send:\n/connect YOUR-KEY'
    )
  );

  command('model', async ({ session }, model) => {
    if (!session) return 'No active session. Send a message first to start one.';
    if (!model) {
      return (
        `Current model: ${modelOf(session)}\n\nUsage: /model &lt;name&gt;\n` +
        'Examples:\n/model gpt-6.2-sol\n/model claude-sonnet-5-6\n/model default'
      );
    }
    const preferredModel = model === 'default' ? null : model;
    await channelSessionsRepo.updateContext(session.id, { preferredModel });
    return preferredModel
      ? `✅ Model set to <code>${escapeHtml(preferredModel)}</code>`
      : '✅ Model reset to default';
  });

  command(['new', 'clear'], async ({ session }) => {
    if (session) await channelSessionsRepo.deactivate(session.id);
    return '✨ New conversation started. Your next message begins a fresh session.';
  });

  command(['status', 'history'], ({ user, session }) =>
    [
      '<b>OwnPilot Status</b>\n',
      `Bot: @${bot.botInfo.username}`,
      `Verification: ${user.isVerified ? '✅ Verified' : '❌ Not verified'}`,
      `Model: ${modelOf(session)}`,
      `Session: ${session ? `started ${timeSince(session.createdAt)}` : 'None'}`,
      ...(session?.lastMessageAt ? [`Last message: ${timeSince(session.lastMessageAt)}`] : []),
    ].join('\n')
  );
}

async function findSender(ctx: Context, pluginId: string): Promise<Sender | null> {
  const user = await channelUsersRepo.findByPlatform('telegram', String(ctx.from?.id ?? ''));
  if (!user) return null;
  const session = await channelSessionsRepo.findActive(user.id, pluginId, String(ctx.chat?.id));
  return { user, session };
}

function modelOf(session: ChannelSessionEntity | null): string {
  return `<code>${escapeHtml(String(session?.context.preferredModel ?? 'default'))}</code>`;
}

function timeSince(date: Date): string {
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  return minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`;
}
