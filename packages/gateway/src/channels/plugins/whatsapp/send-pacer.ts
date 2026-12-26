/**
 * Sends one message after the other, at the pace of a person: WhatsApp bans
 * accounts that send like a bot.
 */

import { randomInt } from 'node:crypto';
import { silentCatch } from '@ownpilot/core/utils';
import { boundedMapSet } from '../../../utils/bounded.js';

const WINDOW_MS = 60_000;
const MAX_IN_WINDOW = 20;
const CHAT_GAP_MS = 3_000;

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** A random factor between `from` and `to`. */
export function jitter(from: number, to: number): number {
  return from + (randomInt(1_000_000) / 1_000_000) * (to - from);
}

export class SendPacer {
  private queue: Promise<unknown> = Promise.resolve();
  private sentAt: number[] = [];
  private lastByChat = new Map<string, number>();

  /** Run `send` after all that were asked for before, so that messages do not mix. */
  inOrder<T>(send: () => Promise<T>): Promise<T> {
    const result = this.queue.then(send);
    this.queue = result.catch(silentCatch('whatsapp.send')); // the caller gets it
    return result;
  }

  /** Wait until another message may go to this chat. */
  async waitForTurn(jid: string): Promise<void> {
    const last = this.lastByChat.get(jid);
    if (last !== undefined) await sleep(Math.max(0, last + CHAT_GAP_MS - Date.now()));

    this.sentAt = this.sentAt.filter((at) => at > Date.now() - WINDOW_MS);
    if (this.sentAt.length >= MAX_IN_WINDOW) {
      await sleep(Math.max(0, this.sentAt.at(-MAX_IN_WINDOW)! + WINDOW_MS - Date.now()));
    }
  }

  /** Call it when the message has gone: typing before it takes time too. */
  sent(jid: string): void {
    const now = Date.now();
    this.sentAt.push(now);
    this.lastByChat.delete(jid);
    boundedMapSet(this.lastByChat, jid, now, 100);
  }
}
