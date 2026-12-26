import type { Bot } from 'grammy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TelegramProgressManager } from './progress-manager.js';

const api = { sendMessage: vi.fn(), editMessageText: vi.fn() };
let progress: TelegramProgressManager;
/** The texts that the message had, one after the other. */
const edits = () => api.editMessageText.mock.calls.map(([, , text]) => text);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  api.sendMessage.mockResolvedValue({ message_id: 1 });
  api.editMessageText.mockResolvedValue(true);
  progress = new TelegramProgressManager({ api } as unknown as Bot, 'chat');
});
afterEach(() => vi.useRealTimers());

describe('TelegramProgressManager', () => {
  it('turns "Thinking..." into the answer', async () => {
    expect(await progress.start()).toBe('1');
    expect(await progress.finish('**done**')).toBe('1');
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith('chat', '🤔 Thinking...');
    expect(edits()).toEqual(['<b>done</b>']);
  });

  it('shows the latest step, at most every 3 seconds', async () => {
    await progress.start();
    progress.update('one');
    progress.update('two');
    await vi.advanceTimersByTimeAsync(2_999);
    expect(edits()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(edits()).toEqual(['two']);

    progress.update('two');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(edits()).toEqual(['two']);
    progress.update('three');
    expect(edits()).toEqual(['two', 'three']);
  });

  it('shows no step after the answer', async () => {
    await progress.start();
    progress.update('waiting');
    await progress.finish('answer');
    progress.update('late');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(edits()).toEqual(['answer']);
  });

  it('waits for a step on its way, which could replace the answer', async () => {
    await progress.start();
    await vi.advanceTimersByTimeAsync(3_000);
    let arrive = () => {};
    api.editMessageText.mockReturnValueOnce(new Promise<void>((resolve) => (arrive = resolve)));
    progress.update('slow step');
    const finished = progress.finish('answer');
    await vi.advanceTimersByTimeAsync(100);
    expect(edits()).toEqual(['slow step']);
    arrive();
    await finished;
    expect(edits()).toEqual(['slow step', 'answer']);
  });

  it('sends the answer as a new message when the first one is gone or never came', async () => {
    await progress.start();
    api.editMessageText.mockRejectedValue(new Error('message to edit not found'));
    api.sendMessage.mockResolvedValue({ message_id: 2 });
    expect(await progress.finish('answer')).toBe('2');

    api.sendMessage.mockRejectedValueOnce(new Error('offline'));
    const other = new TelegramProgressManager({ api } as unknown as Bot, 'chat');
    expect(await other.start()).toBe('');
    other.update('ignored');
    expect(await other.finish('answer')).toBe('2');
  });

  it('does not send the answer twice when the message shows it already', async () => {
    await progress.start();
    api.editMessageText.mockRejectedValue(new Error('Bad Request: message is not modified'));
    expect(await progress.finish('🤔 Thinking...')).toBe('1');
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('says so when nothing could be sent', async () => {
    api.sendMessage.mockRejectedValue(new Error('offline'));
    await progress.start();
    await expect(progress.finish('answer')).rejects.toThrow('offline');
  });

  it('never sends an empty message', async () => {
    await progress.start();
    await progress.finish('  ');
    expect(edits()).toEqual(['(empty response)']);
  });

  it('can be cancelled', async () => {
    await progress.start();
    progress.update('waiting');
    await progress.cancel();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(edits()).toEqual(['⚠️ Processing cancelled.']);
  });
});
