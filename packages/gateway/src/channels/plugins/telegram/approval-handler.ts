/**
 * Telegram Inline Keyboard Approval Handler
 *
 * Enables tool approval via Telegram inline keyboard buttons.
 * Sends "Approve / Deny" buttons, resolves a Promise on user click or timeout.
 */

import { randomUUID } from 'node:crypto';
import { InlineKeyboard } from 'grammy';
import type { Bot } from 'grammy';
import { getLog } from '../../../services/log.js';
import { escapeHtml } from '../../utils/markdown-telegram.js';

const log = getLog('TelegramApproval');

/** Default timeout for pending approvals (2 minutes). */
const APPROVAL_TIMEOUT_MS = 120_000;
/** Max concurrent pending approvals. */
const MAX_PENDING = 50;

interface PendingApproval {
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
  chatId: string;
  messageId: number;
  resolved: boolean;
}

// ---------------------------------------------------------------------------
// Class — instance-scoped state (one per TelegramChannelAPI instance)
// ---------------------------------------------------------------------------

export class TelegramApprovalHandler {
  private readonly pending = new Map<string, PendingApproval>();

  /**
   * Register the callback_query handler on the bot.
   * Must be called once before any approvals are created.
   */
  register(bot: Bot): void {
    bot.on('callback_query:data', async (ctx, next) => {
      const data = ctx.callbackQuery.data;
      if (!data.startsWith('approve:') && !data.startsWith('deny:')) {
        return next();
      }

      const colonIdx = data.indexOf(':');
      const action = data.slice(0, colonIdx);
      const id = data.slice(colonIdx + 1);
      const entry = this.pending.get(id);

      // Defense-in-depth: only honor a click that comes from the same chat the
      // prompt was sent to. Approvals only ever appear in the owner's DM (group
      // messages skip AI/tools), so this rejects any callback that did not
      // originate from that exact chat.
      const fromChatId = ctx.chat?.id !== undefined ? String(ctx.chat.id) : undefined;

      if (!entry || entry.resolved || (fromChatId !== undefined && fromChatId !== entry.chatId)) {
        await ctx
          .answerCallbackQuery({ text: 'This approval has expired.' })
          .catch((e) => log.debug('Telegram callback error', { error: String(e) }));
        return;
      }

      const approved = action === 'approve';
      entry.resolved = true;
      clearTimeout(entry.timer);
      this.pending.delete(id);

      // Resolve first — ensure approval decision is delivered even if Telegram API fails
      entry.resolve(approved);

      // Edit the message to show the decision (best effort)
      try {
        await ctx.editMessageText(approved ? '\u2705 Approved' : '\u274c Denied');
      } catch (err) {
        log.debug('Failed to edit approval message', { error: err });
      }

      try {
        await ctx.answerCallbackQuery({
          text: approved ? 'Approved' : 'Denied',
        });
      } catch (err) {
        log.debug('Failed to answer callback query', { error: err });
      }
    });
  }

  /**
   * Send an inline keyboard approval prompt and wait for user response.
   * Returns true (approved) or false (denied/timeout).
   */
  async request(
    bot: Bot,
    chatId: string,
    params: {
      toolName: string;
      description: string;
      riskLevel?: string;
    }
  ): Promise<boolean> {
    // Evict oldest if at capacity
    if (this.pending.size >= MAX_PENDING) {
      const oldest = this.pending.keys().next().value;
      if (oldest) {
        const entry = this.pending.get(oldest)!;
        entry.resolved = true;
        clearTimeout(entry.timer);
        this.pending.delete(oldest);
        entry.resolve(false);
      }
    }

    const id = randomUUID().slice(0, 8);
    const riskBadge = params.riskLevel === 'high' ? '\u26a0\ufe0f HIGH RISK' : '';

    // Whoever approves must see all of it: a long one goes ahead in messages of its own.
    const parts = split(params.description);
    if (parts.length > MAX_PARTS) {
      await bot.api
        .sendMessage(
          chatId,
          'An action needs your approval, but it is too long to show it here. Please do it in the web chat.'
        )
        .catch((e) => log.debug('Telegram callback error', { error: String(e) }));
      return false;
    }
    const action = parts.pop() ?? '';

    const text = [
      `\ud83d\udd10 <b>Tool Approval Required</b>`,
      ``,
      `<b>Tool:</b> <code>${escapeHtml(params.toolName)}</code>`,
      action ? `<b>Action:</b> ${escapeHtml(action)}` : '',
      riskBadge ? `\n${riskBadge}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const keyboard = new InlineKeyboard()
      .text('\u2705 Approve', `approve:${id}`)
      .text('\u274c Deny', `deny:${id}`);

    let sent;
    try {
      for (const part of parts) await bot.api.sendMessage(chatId, part);
      sent = await bot.api.sendMessage(chatId, text, {
        parse_mode: 'HTML',
        reply_markup: keyboard,
      });
    } catch {
      return false; // Gracefully deny if we cannot reach Telegram
    }

    return new Promise<boolean>((resolve) => {
      const entry: PendingApproval = {
        resolve,
        timer: undefined!,
        chatId,
        messageId: sent.message_id,
        resolved: false,
      };

      entry.timer = setTimeout(() => {
        if (entry.resolved) return;
        entry.resolved = true;
        this.pending.delete(id);
        resolve(false);

        // Edit message to show timeout
        bot.api
          .editMessageText(
            chatId,
            sent.message_id,
            '\u23f0 Approval timed out — denied automatically.'
          )
          .catch((e) => log.debug('Telegram callback error', { error: String(e) }));
      }, APPROVAL_TIMEOUT_MS);
      // unref so an unanswered approval timer doesn't block process exit —
      // clearAll() / on-resolve clearTimeout still runs.
      entry.timer.unref?.();

      this.pending.set(id, entry);
    });
  }

  /**
   * Clear all pending approvals (deny them). Called on disconnect.
   */
  clearAll(): void {
    for (const [id, entry] of this.pending) {
      if (!entry.resolved) {
        entry.resolved = true;
        clearTimeout(entry.timer);
        entry.resolve(false);
      }
      this.pending.delete(id);
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Telegram takes 4096 characters. */
const PART_LENGTH = 3000;
const MAX_PARTS = 5;

function split(text: string): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += PART_LENGTH) parts.push(text.slice(i, i + PART_LENGTH));
  return parts;
}
