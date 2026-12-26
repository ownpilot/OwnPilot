import { describe, expect, it } from 'vitest';
import type { ChannelMessage } from '../db/repositories/channels/messages.js';
import type { Message } from '../db/repositories/chat/index.js';
import { channelTimeline, webTimeline } from './conversation-timeline.js';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000);
const received = (seconds: number, content: string) =>
  ({
    id: `c:${content}`,
    direction: 'inbound',
    content,
    senderName: 'Me',
    createdAt: at(seconds),
  }) as ChannelMessage;
const sent = (seconds: number, content: string) =>
  ({
    ...received(seconds, content),
    direction: 'outbound',
    senderName: 'Assistant',
  }) as ChannelMessage;
const stored = (seconds: number, role: string, content: string, extra = {}) =>
  ({ id: `m:${content}`, role, content, createdAt: at(seconds), ...extra }) as Message;
const contents = (timeline: { content: string }[]) => timeline.map(({ content }) => content);

describe('channelTimeline', () => {
  it('shows a turn once, however long the answer took', () => {
    const timeline = channelTimeline(
      [received(0, 'question'), sent(48, 'answer')],
      [
        stored(45, 'user', 'question'),
        stored(45.1, 'assistant', 'answer', { model: 'm', toolCalls: [{ name: 't' }] }),
      ]
    );
    expect(timeline).toHaveLength(2);
    expect(timeline[0]).toMatchObject({ id: 'c:question', role: 'user', source: 'channel' });
    expect(timeline[1]).toMatchObject({
      id: 'c:answer',
      role: 'assistant',
      senderName: 'Assistant',
      model: 'm',
      toolCalls: [{ name: 't' }],
    });
  });

  it('shows two questions at once and one without an answer', () => {
    const timeline = channelTimeline(
      [received(0, 'failed'), received(10, 'a'), received(12, 'b'), sent(31, 'A'), sent(41, 'B')],
      [
        stored(30, 'user', 'a'),
        stored(30, 'assistant', 'A'),
        stored(40, 'user', 'b'),
        stored(40, 'assistant', 'B'),
      ]
    );
    expect(contents(timeline)).toEqual(['failed', 'a', 'b', 'A', 'B']);
  });

  it('keeps the tools with their answer when it is delivered after the next one is ready', () => {
    const timeline = channelTimeline(
      [received(0, 'a'), received(1, 'b'), sent(20, 'A'), sent(21, 'B')],
      [
        stored(10, 'user', 'a'),
        stored(10, 'assistant', 'A', { toolCalls: ['for A'] }),
        stored(15, 'user', 'b'),
        stored(15, 'assistant', 'B', { toolCalls: ['for B'] }),
      ]
    );
    expect(timeline.map(({ content, toolCalls }) => [content, toolCalls?.[0]])).toEqual([
      ['a', undefined],
      ['b', undefined],
      ['A', 'for A'],
      ['B', 'for B'],
    ]);
  });

  it('keeps what never reached the channel', () => {
    const timeline = channelTimeline(
      [received(0, 'one'), received(60, 'two'), sent(71, 'TWO')],
      [
        stored(10, 'user', 'one'),
        stored(10, 'assistant', 'not delivered'),
        stored(11, 'tool', 'result'),
        stored(70, 'user', 'two'),
        stored(70, 'assistant', 'TWO'),
      ]
    );
    expect(contents(timeline)).toEqual(['one', 'not delivered', 'result', 'two', 'TWO']);
    expect(timeline.map(({ source }) => source)).toEqual([
      'channel',
      'ai',
      'ai',
      'channel',
      'channel',
    ]);
  });

  it('shows a reply from the web UI once', () => {
    const timeline = channelTimeline([sent(5, 'by hand')], [stored(5.01, 'assistant', 'by hand')]);
    expect(contents(timeline)).toEqual(['by hand']);
  });
});

it('hides what an answer has for the application, but nothing of a question', () => {
  const text = 'a<memories>[]</memories>';
  const messages = [stored(0, 'user', text), stored(1, 'assistant', text)];
  expect(contents(webTimeline(messages))).toEqual([text, 'a']);
  expect(contents(channelTimeline([], messages))).toEqual([text, 'a']);
  expect(webTimeline(messages)[1]).toMatchObject({ source: 'web', direction: 'outbound' });
});
