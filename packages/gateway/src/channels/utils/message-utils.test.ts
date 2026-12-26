import { describe, it, expect } from 'vitest';
import { splitMessage, PLATFORM_MESSAGE_LIMITS, toPlatformMessageId } from './message-utils.js';

describe('message-utils', () => {
  describe('PLATFORM_MESSAGE_LIMITS', () => {
    it('should have telegram limit of 4096', () => {
      expect(PLATFORM_MESSAGE_LIMITS.telegram).toBe(4096);
    });

    it('should have discord limit of 2000', () => {
      expect(PLATFORM_MESSAGE_LIMITS.discord).toBe(2000);
    });
  });

  describe('splitMessage', () => {
    it('should return single part for short messages', () => {
      expect(splitMessage('Hello', 100)).toEqual(['Hello']);
    });

    it('should return single part when exactly at limit', () => {
      const msg = 'a'.repeat(100);
      expect(splitMessage(msg, 100)).toEqual([msg]);
    });

    it('should split at newline when available', () => {
      const msg = 'Line one\nLine two\nLine three';
      const parts = splitMessage(msg, 18);
      expect(parts[0]).toBe('Line one\nLine two');
      expect(parts[1]).toBe('Line three');
    });

    it('should split at space when no newline in range', () => {
      const msg = 'word1 word2 word3 word4 word5';
      const parts = splitMessage(msg, 17);
      expect(parts[0]).toBe('word1 word2 word3');
      expect(parts[1]).toBe('word4 word5');
    });

    it('should hard-cut when no suitable break point', () => {
      const msg = 'a'.repeat(200);
      const parts = splitMessage(msg, 100);
      expect(parts).toHaveLength(2);
      expect(parts[0]).toBe('a'.repeat(100));
      expect(parts[1]).toBe('a'.repeat(100));
    });

    it('should handle multiple splits', () => {
      const msg = 'a'.repeat(300);
      const parts = splitMessage(msg, 100);
      expect(parts).toHaveLength(3);
      parts.forEach((p) => expect(p.length).toBeLessThanOrEqual(100));
    });

    it('should trim leading whitespace on continuation parts', () => {
      const msg = 'Hello world this is a test';
      const parts = splitMessage(msg, 12);
      for (let i = 1; i < parts.length; i++) {
        expect(parts[i]![0]).not.toBe(' ');
      }
    });

    it('should handle empty string', () => {
      expect(splitMessage('', 100)).toEqual(['']);
    });

    // F191: a hard cut must not separate a UTF-16 surrogate pair.
    it('should not hard-cut through a surrogate pair', () => {
      const msg = 'a'.repeat(4095) + '\u{1F600}' + 'b';
      expect(splitMessage(msg, 4096)).toEqual(['a'.repeat(4095), '\u{1F600}b']);

      const emoji = '\u{1F600}'.repeat(500);
      const parts = splitMessage(emoji, 101);
      expect(parts.join('')).toBe(emoji);
      for (const p of parts) {
        expect(p.length).toBeLessThanOrEqual(101);
        expect(p.length % 2).toBe(0); // whole pairs only
      }
    });

    it('should prefer newline over space for splitting', () => {
      const msg = 'aaaa bbbb\ncccc dddd';
      // maxLength = 14: newline is at index 9, space at 4
      const parts = splitMessage(msg, 14);
      expect(parts[0]).toBe('aaaa bbbb');
      expect(parts[1]).toBe('cccc dddd');
    });
  });
});

it.each([
  ['channel.discord:123', '123'],
  ['channel.matrix:$abc:server.org', '$abc:server.org'],
  ['channel.email:<a:b@c>', '<a:b@c>'],
  ['1700000000.000001', '1700000000.000001'],
  ['$abc:server.org', '$abc:server.org'],
])('toPlatformMessageId(%s)', (id, expected) => expect(toPlatformMessageId(id)).toBe(expected));
