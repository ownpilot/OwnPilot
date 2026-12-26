/**
 * One message in a chat that first shows what the assistant does ("Thinking...",
 * the tools it runs) and then becomes the answer.
 */

import type { Bot } from 'grammy';
import { getLog } from '../../../services/log.js';
import { getErrorMessage } from '../../../utils/common.js';
import { sendText } from './outgoing.js';

const log = getLog('TelegramProgress');

/** Telegram limits how often a message may change. */
const MIN_EDIT_INTERVAL_MS = 3_000;

export class TelegramProgressManager {
  private messageId: number | null = null;
  private lastEditTime = 0;
  private shownText = '';
  private pendingText: string | null = null;
  private pendingTimer: NodeJS.Timeout | null = null;
  private runningEdit: Promise<void> = Promise.resolve();
  private finished = false;

  constructor(
    private readonly bot: Bot,
    private readonly chatId: string
  ) {}

  /** Returns the id of the message, or '' when it could not be sent. */
  async start(text = '🤔 Thinking...'): Promise<string> {
    try {
      const sent = await this.bot.api.sendMessage(this.chatId, text);
      this.messageId = sent.message_id;
      this.lastEditTime = Date.now();
      this.shownText = text;
      return String(sent.message_id);
    } catch (error) {
      log.warn('Failed to send initial progress message', { error });
      return '';
    }
  }

  /** Show another text, as soon as the interval allows it; the latest one wins. */
  update(text: string): void {
    if (this.finished || !this.messageId || text === this.pendingText) return;
    this.pendingText = text;
    if (this.pendingTimer) return;

    const wait = this.lastEditTime + MIN_EDIT_INTERVAL_MS - Date.now();
    if (wait <= 0) return this.showPending();
    this.pendingTimer = setTimeout(() => this.showPending(), wait);
    this.pendingTimer.unref?.();
  }

  /**
   * Turn the message into the answer; what is too long for it follows in more messages.
   * Returns the id of the last one. Throws when nothing could be sent.
   */
  async finish(answer: string): Promise<string> {
    await this.stop();
    const text = answer.trim() || '(empty response)';
    if (this.messageId) {
      try {
        return await sendText(this.bot, this.chatId, text, { edit: this.messageId });
      } catch (error) {
        const reason = getErrorMessage(error);
        if (reason.includes('message is not modified')) return String(this.messageId);
        log.debug('Failed to turn the progress message into the answer', { error: reason });
      }
    }
    return sendText(this.bot, this.chatId, text);
  }

  async cancel(): Promise<void> {
    await this.stop();
    if (this.messageId) await this.edit('⚠️ Processing cancelled.');
  }

  /** Also waits for an edit on its way, which could arrive after the answer and replace it. */
  private async stop(): Promise<void> {
    this.finished = true;
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    await this.runningEdit;
  }

  private showPending(): void {
    this.pendingTimer = null;
    const text = this.pendingText;
    this.pendingText = null;
    if (!text || text === this.shownText) return;
    this.lastEditTime = Date.now();
    this.runningEdit = this.edit(text);
  }

  private async edit(text: string): Promise<void> {
    try {
      await this.bot.api.editMessageText(this.chatId, this.messageId!, text);
      this.shownText = text;
    } catch (error) {
      log.debug('Progress edit failed', { error });
    }
  }
}
