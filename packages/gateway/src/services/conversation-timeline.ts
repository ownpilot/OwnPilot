/**
 * A conversation on a channel is stored twice: `channel_messages` has what was
 * sent and received, `messages` has what the model saw, with its tool calls.
 * This makes one list of both.
 */

import type { ChannelMessage } from '../db/repositories/channels/messages.js';
import type { Message } from '../db/repositories/chat/index.js';
import { stripInternalTags } from '../channels/normalizers/base.js';

/** The clocks of the process and the database, and the time between two writes. */
const SLACK_MS = 2_000;

export function toMessageJson(message: Message) {
  const { id, role, content, provider, model, toolCalls, trace, isError, attachments } = message;
  return {
    id,
    role,
    content: role === 'assistant' ? stripInternalTags(content) : content,
    provider,
    model,
    toolCalls,
    trace,
    isError,
    attachments,
    createdAt: message.createdAt.toISOString(),
  };
}

const directionOf = (message: Message) =>
  message.role === 'user' ? ('inbound' as const) : ('outbound' as const);

export function webTimeline(messages: Message[]) {
  return messages.map((message) => ({
    ...toMessageJson(message),
    source: 'web' as const,
    direction: directionOf(message),
  }));
}

/** Both lists are oldest first. */
export function channelTimeline(channelMessages: ChannelMessage[], messages: Message[]) {
  const pairs = pair(channelMessages, messages);
  const paired = new Set(pairs.values());

  const fromChannel = channelMessages.map((sent) => {
    const seen = pairs.get(sent);
    return {
      // What only the model's side knows: tool calls, model, trace
      ...(seen && toMessageJson(seen)),
      id: sent.id,
      role: sent.direction === 'inbound' ? 'user' : 'assistant',
      content: sent.content,
      createdAt: sent.createdAt.toISOString(),
      source: 'channel' as const,
      direction: sent.direction,
      senderName: sent.senderName,
      senderId: sent.senderId,
    };
  });
  const onlyInModel = messages
    .filter((message) => !paired.has(message))
    .map((message) => ({
      ...toMessageJson(message),
      source: 'ai' as const,
      direction: directionOf(message),
    }));

  return [...fromChannel, ...onlyInModel].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Finds the row of `messages` for each channel message. Both sides of a turn are
 * stored in `messages` when the answer is ready: long after the question came in,
 * and just before the answer goes out.
 *
 * The same text goes first, as a slow delivery can end after the next turn. Only
 * the rest goes by time: a channel gets widgets as text, for example.
 */
function pair(channelMessages: ChannelMessage[], messages: Message[]) {
  const pairs = new Map<ChannelMessage, Message>();
  const questions = channelMessages.filter((sent) => sent.direction === 'inbound');
  const replies = channelMessages.filter((sent) => sent.direction === 'outbound');
  const answers = messages.filter((message) => message.role === 'assistant');

  const match = (message: Message, sameText: boolean) => {
    const time = message.createdAt.getTime();
    const isFree = (sent: ChannelMessage) =>
      !pairs.has(sent) &&
      (!sameText || sent.content.trim() === toMessageJson(message).content.trim());

    if (message.role === 'user') {
      // The last question before it
      return questions.findLast(
        (sent) => isFree(sent) && sent.createdAt.getTime() <= time + SLACK_MS
      );
    }
    // The first reply after it, but not one that came after the next answer
    const next = answers[answers.indexOf(message) + 1]?.createdAt.getTime() ?? Infinity;
    const end = sameText ? Infinity : next;
    return replies.find((sent) => {
      const sentAt = sent.createdAt.getTime();
      return isFree(sent) && sentAt >= time - SLACK_MS && sentAt < end;
    });
  };

  let open = messages.filter(({ role }) => role === 'user' || role === 'assistant');
  for (const sameText of [true, false]) {
    open = open.filter((message) => {
      const sent = match(message, sameText);
      if (sent) pairs.set(sent, message);
      return !sent;
    });
  }
  return pairs;
}
