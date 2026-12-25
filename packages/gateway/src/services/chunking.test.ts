/**
 * Chunking Tests
 *
 * Tests for markdown-aware text chunking.
 */

import { describe, it, expect } from 'vitest';
import { chunkMarkdown, shouldChunk } from './chunking.js';

describe('shouldChunk', () => {
  it('returns false for short text', () => {
    expect(shouldChunk('Hello world')).toBe(false);
  });

  it('returns true for text exceeding threshold', () => {
    const longText = 'x'.repeat(2001);
    expect(shouldChunk(longText)).toBe(true);
  });

  it('returns false for text equal to threshold', () => {
    const text = 'x'.repeat(2000);
    expect(shouldChunk(text)).toBe(false);
  });

  it('trims whitespace before checking', () => {
    const text = '  ' + 'x'.repeat(1998) + '  ';
    expect(shouldChunk(text)).toBe(false);
  });

  it('accepts custom max chars', () => {
    expect(shouldChunk('Hello world', 5)).toBe(true);
    expect(shouldChunk('Hello world', 50)).toBe(false);
  });
});

describe('chunkMarkdown', () => {
  it('returns single chunk for short text', () => {
    const chunks = chunkMarkdown('Hello world', 2000);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.text).toBe('Hello world');
    expect(chunks[0]!.index).toBe(0);
    expect(chunks[0]!.headingContext).toBe('');
  });

  it('returns empty array for empty text', () => {
    const chunks = chunkMarkdown('', 2000);
    expect(chunks).toHaveLength(0);
  });

  it('returns empty array for whitespace-only text', () => {
    const chunks = chunkMarkdown('   \n  \n  ', 2000);
    expect(chunks).toHaveLength(0);
  });

  it('splits at heading boundaries', () => {
    const text = [
      '# Section 1',
      'Content for section one. '.repeat(20),
      '# Section 2',
      'Content for section two. '.repeat(20),
    ].join('\n');

    const chunks = chunkMarkdown(text, 300);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    // First chunk should reference Section 1
    const sec1Chunk = chunks.find((c) => c.text.includes('Section 1'));
    expect(sec1Chunk).toBeDefined();
  });

  it('preserves heading context in chunks', () => {
    const text = [
      '# Main Title',
      '',
      '## Sub Section',
      'Paragraph content that should include heading context. '.repeat(30),
    ].join('\n');

    const chunks = chunkMarkdown(text, 300);
    // Chunks after the heading should have heading context
    const hasContext = chunks.some((c) => c.headingContext.includes('Main Title'));
    expect(hasContext).toBe(true);
  });

  it('splits at paragraph boundaries when heading split not possible', () => {
    const text = [
      'First paragraph with some text.',
      '',
      'Second paragraph with more text.',
      '',
      'Third paragraph with even more text.',
      '',
      'Fourth paragraph continues.',
    ]
      .join('\n')
      .repeat(10);

    const chunks = chunkMarkdown(text, 200);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('splits at sentence boundaries as fallback', () => {
    // Single long paragraph with no double newlines
    const text = 'This is a sentence. '.repeat(200);

    const chunks = chunkMarkdown(text, 300);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('handles nested headings', () => {
    const text = [
      '# H1',
      '## H2',
      '### H3',
      'Content under H3. '.repeat(30),
      '## Another H2',
      'Content under another H2. '.repeat(30),
    ].join('\n');

    const chunks = chunkMarkdown(text, 300);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
  });

  it('merges tiny chunks into previous', () => {
    const text = ['# Section 1', 'Long content here. '.repeat(20), '# Section 2', 'Tiny'].join(
      '\n'
    );

    const chunks = chunkMarkdown(text, 300);
    // The tiny "Section 2 / Tiny" chunk should be merged into previous
    const lastChunk = chunks[chunks.length - 1]!;
    expect(lastChunk.text).toContain('Long content');
  });

  it('indexes chunks sequentially', () => {
    const text = 'Word. '.repeat(500);
    const chunks = chunkMarkdown(text, 200);

    for (let i = 0; i < chunks.length; i++) {
      expect(chunks[i]!.index).toBe(i);
    }
  });

  it('hard-splits at maxChunkChars when no paragraph or sentence boundary found (line 119)', () => {
    // No \n\n or ". " — forces the hard split path (each line is ~10 chars, no periods or double newlines)
    const line = 'abcdefghij';
    const text = (line + '\n').repeat(100); // 100 lines × 11 chars = 1100 chars total

    const chunks = chunkMarkdown(text, 300);
    // Hard split just flushes accumulated content — expect multiple chunks produced
    expect(chunks.length).toBeGreaterThan(1);
  });

  // F741: chunks must stay within maxChunkChars (plus the tiny-tail merge
  // allowance) even when the text has no paragraph/sentence/line boundaries.
  describe('chunk size bound', () => {
    const MERGE_ALLOWANCE = 102; // EMBEDDING_MIN_CHUNK_CHARS + '\n\n'
    const longest = (chunks: { text: string }[]) => Math.max(...chunks.map((c) => c.text.length));

    it('hard-splits a newline-free line instead of emitting it whole', () => {
      const text = 'x'.repeat(5000);
      const chunks = chunkMarkdown(text, 2000);
      expect(chunks.length).toBe(3);
      expect(longest(chunks)).toBeLessThanOrEqual(2000);
      expect(chunks.map((c) => c.text).join('')).toBe(text);
    });

    it('keeps splitting a long single paragraph at sentence boundaries', () => {
      const text = 'This is a sentence. '.repeat(200);
      const chunks = chunkMarkdown(text, 300);
      expect(chunks.length).toBeGreaterThan(10);
      expect(longest(chunks)).toBeLessThanOrEqual(300 + MERGE_ALLOWANCE);
    });

    it('splits on line boundaries before resorting to a mid-line cut', () => {
      const chunks = chunkMarkdown('abcdefghij\n'.repeat(100), 300);
      for (const chunk of chunks) {
        for (const line of chunk.text.split('\n')) expect(line).toBe('abcdefghij');
      }
    });

    it('never splits a surrogate pair at a hard cut', () => {
      const text = 'a' + '\u{1F600}'.repeat(2000);
      const chunks = chunkMarkdown(text, 301);
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(chunk.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
        expect(chunk.text).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      }
      expect(chunks.map((c) => c.text).join('')).toBe(text);
    });

    it('terminates for degenerate limits', () => {
      expect(chunkMarkdown('hello world this is text', 0).length).toBeGreaterThan(0);
      expect(chunkMarkdown('z'.repeat(50), 1).length).toBeGreaterThan(0);
    });
  });
});
