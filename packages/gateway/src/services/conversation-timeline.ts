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
 */
function pair(channelMessages: ChannelMessage[], messages: Message[]) {
  const pairs = new Map<ChannelMessage, Message>();
  const answers = messages.filter((message) => message.role === 'assistant');

  for (const message of messages) {
    const time = message.createdAt.getTime();
    let match: ChannelMessage | undefined;
    if (message.role === 'user') {
      // The last question before it that has no row yet
      match = channelMessages.findLast(
        (sent) =>
          sent.direction === 'inbound' &&
          !pairs.has(sent) &&
          sent.createdAt.getTime() <= time + SLACK_MS
      );
    } else if (message.role === 'assistant') {
      // The first answer after it, but not one that came after the next answer
      const next = answers[answers.indexOf(message) + 1]?.createdAt.getTime() ?? Infinity;
      match = channelMessages.find((sent) => {
        const sentAt = sent.createdAt.getTime();
        return (
          sent.direction === 'outbound' &&
          !pairs.has(sent) &&
          sentAt >= time - SLACK_MS &&
          sentAt < next
        );
      });
    }
    if (match) pairs.set(match, message);
  }
  return pairs;
}
