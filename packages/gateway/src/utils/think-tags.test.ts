import { describe, expect, it } from 'vitest';
import { stripThinkOrRecover, ThinkTagSplitter } from './think-tags.js';

function stream(chunks: string[], recover = true) {
  const splitter = new ThinkTagSplitter();
  const parts = [...chunks.map((chunk) => splitter.push(chunk)), splitter.finish({ recover })];
  return {
    answer: parts.map((part) => part.answer).join(''),
    thinking: parts.map((part) => part.thinking).join(''),
  };
}

describe('ThinkTagSplitter', () => {
  const text = '<think>plan</think>\n\nHello <b>x</b> 1 < 2 <thinking>more</thinking> end <thi';
  const parts = { answer: 'Hello <b>x</b> 1 < 2 end <thi', thinking: 'plan\n\nmore' };

  it('gives the same result wherever the text is cut', () => {
    expect(stream([text])).toEqual(parts);
    expect(stream([...text])).toEqual(parts);
    for (let cut = 1; cut < text.length; cut++) {
      expect(stream([text.slice(0, cut), text.slice(cut)])).toEqual(parts);
    }
  });

  it('answers with the reasoning only when asked to', () => {
    expect(stream(['<think>42</think>'])).toEqual({ answer: '42', thinking: '42' });
    expect(stream(['<think>42</think>'], false)).toEqual({ answer: '', thinking: '42' });
  });

  it('keeps an answer that mentions the tag', () => {
    expect(stream(['Write `<think>` first.']).answer).toBe('Write `<think>` first.');
  });
});

describe('stripThinkOrRecover', () => {
  it('returns the post-tag content when both reasoning and final answer are present', () => {
    expect(stripThinkOrRecover('<think>reasoning here</think>final answer')).toBe('final answer');
  });

  it('handles <thinking> tags too', () => {
    expect(stripThinkOrRecover('<thinking>step 1</thinking>\n\nthe answer is 42')).toBe(
      'the answer is 42'
    );
  });

  it('returns recovered inner text when the model put the entire answer inside <think>', () => {
    expect(stripThinkOrRecover('<think>the answer is 42</think>')).toBe('the answer is 42');
  });

  it('joins multiple think blocks with a blank line when no outer text exists', () => {
    expect(stripThinkOrRecover('<think>first</think><think>second</think>')).toBe(
      'first\n\nsecond'
    );
  });

  it('prefers outer text when present, even if think blocks have content', () => {
    expect(stripThinkOrRecover('<think>noise</think>signal')).toBe('signal');
  });

  it('returns empty string when raw input is empty', () => {
    expect(stripThinkOrRecover('')).toBe('');
  });

  it('returns input as-is when there are no think tags', () => {
    expect(stripThinkOrRecover('just plain text')).toBe('just plain text');
  });

  it('leaves out the tag of reasoning that was cut off', () => {
    expect(stripThinkOrRecover('<think>cut off')).toBe('cut off');
  });
});
