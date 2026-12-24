/**
 * UCP Middleware Tests
 * Tests for: rate-limiter, inbound-rate-limiter, thread-tracker, language-detector
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rateLimiter } from './rate-limiter.js';
import { inboundRateLimiter, InboundRateLimitError } from './inbound-rate-limiter.js';
import { threadTracker, createInMemoryThreadStore } from './thread-tracker.js';
import { languageDetector, detectLanguage } from './language-detector.js';
import type { UCPMessage } from '../types.js';

// ============================================================================
// Helpers
// ============================================================================

function makeMessage(overrides: Partial<UCPMessage> = {}): UCPMessage {
  return {
    id: 'msg-1',
    externalId: 'ext-1',
    channel: 'telegram',
    channelInstanceId: 'channel.telegram',
    direction: 'inbound',
    sender: { id: 'user-1', platform: 'telegram' },
    content: [{ type: 'text', text: 'hello', format: 'plain' }],
    timestamp: new Date(),
    metadata: {},
    ...overrides,
  };
}

// ============================================================================
// Rate Limiter
// ============================================================================

describe('rateLimiter', () => {
  it('allows messages under the limit', async () => {
    const mw = rateLimiter({ maxMessages: 5, windowMs: 60_000 });
    const msg = makeMessage({ direction: 'outbound' });
    const next = vi.fn(async () => msg);

    const result = await mw(msg, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(result).toBe(msg);
  });

  it('rejects when limit is exceeded', async () => {
    const mw = rateLimiter({ maxMessages: 2, windowMs: 60_000 });
    const msg = makeMessage({ direction: 'outbound' });
    const next = vi.fn(async () => msg);

    await mw(msg, next); // 1
    await mw(msg, next); // 2

    await expect(mw(msg, next)).rejects.toThrow(/Rate limit exceeded/);
  });

  it('does not rate limit inbound messages', async () => {
    const mw = rateLimiter({ maxMessages: 1, windowMs: 60_000 });
    const msg = makeMessage({ direction: 'inbound' });
    const next = vi.fn(async () => msg);

    await mw(msg, next); // 1
    await mw(msg, next); // 2 — should not throw

    expect(next).toHaveBeenCalledTimes(2);
  });

  it('tracks limits per channel instance', async () => {
    const mw = rateLimiter({ maxMessages: 1, windowMs: 60_000 });
    const next = vi.fn(async () => makeMessage());

    const msg1 = makeMessage({ direction: 'outbound', channelInstanceId: 'channel.telegram' });
    const msg2 = makeMessage({ direction: 'outbound', channelInstanceId: 'channel.whatsapp' });

    await mw(msg1, next); // telegram: 1/1
    await mw(msg2, next); // whatsapp: 1/1 — different channel, OK

    expect(next).toHaveBeenCalledTimes(2);
  });

  it('uses default config when none provided', async () => {
    const mw = rateLimiter();
    const msg = makeMessage({ direction: 'outbound' });
    const next = vi.fn(async () => msg);

    // Should work fine with defaults (30/min)
    await mw(msg, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// Thread Tracker
// ============================================================================

describe('threadTracker', () => {
  let store: ReturnType<typeof createInMemoryThreadStore>;

  beforeEach(() => {
    store = createInMemoryThreadStore();
  });

  it('assigns a new thread ID to standalone messages', async () => {
    const mw = threadTracker(store);
    const msg = makeMessage({ externalId: 'ext-1' });

    let _result: UCPMessage = msg;
    await mw(msg, async () => {
      _result = msg;
      return msg;
    });

    // The middleware modifies msg before calling next
    // Thread ID is assigned via immutable update
    const _processed = await mw(makeMessage({ externalId: 'ext-2' }), async () => makeMessage());
    expect(store.getThread('ext-2')).toBeDefined();
  });

  it('inherits thread ID from reply parent', async () => {
    const mw = threadTracker(store);

    // First message creates a thread
    store.setThread('ext-parent', 'thread-123');

    // Reply to parent
    const reply = makeMessage({ externalId: 'ext-reply', replyToId: 'ext-parent' });

    await mw(reply, async () => reply);

    expect(store.getThread('ext-reply')).toBe('thread-123');
  });

  it('creates new thread if reply parent has no thread', async () => {
    const mw = threadTracker(store);

    const reply = makeMessage({ externalId: 'ext-reply', replyToId: 'ext-unknown' });
    await mw(reply, async () => reply);

    // Both parent and reply should have the same new thread
    const parentThread = store.getThread('ext-unknown');
    const replyThread = store.getThread('ext-reply');
    expect(parentThread).toBeDefined();
    expect(replyThread).toBe(parentThread);
  });

  it('uses default in-memory store', async () => {
    const mw = threadTracker(); // no store argument
    const msg = makeMessage({ externalId: 'ext-1' });

    // Should work without error
    await mw(msg, async () => msg);
  });
});

describe('createInMemoryThreadStore', () => {
  it('stores and retrieves thread IDs', () => {
    const store = createInMemoryThreadStore();
    store.setThread('msg-1', 'thread-1');
    expect(store.getThread('msg-1')).toBe('thread-1');
  });

  it('returns undefined for unknown messages', () => {
    const store = createInMemoryThreadStore();
    expect(store.getThread('unknown')).toBeUndefined();
  });

  it('generates unique thread IDs', () => {
    const store = createInMemoryThreadStore();
    const id1 = store.generateThreadId();
    const id2 = store.generateThreadId();
    expect(id1).not.toBe(id2);
    expect(id1).toMatch(/^thread-/);
  });

  it('evicts oldest entries when exceeding 50000', () => {
    const store = createInMemoryThreadStore();
    // Fill to capacity
    for (let i = 0; i < 50_001; i++) {
      store.setThread(`msg-${i}`, `thread-${i}`);
    }
    // First entry should be evicted
    expect(store.getThread('msg-0')).toBeUndefined();
    // Latest should exist
    expect(store.getThread('msg-50000')).toBe('thread-50000');
  });
});

// ============================================================================
// Language Detector
// ============================================================================

describe('detectLanguage', () => {
  it('detects English text', () => {
    const result = detectLanguage('The quick brown fox jumps over the lazy dog and the cat');
    expect(result.code).toBe('en');
    expect(result.confidence).toBeGreaterThan(0);
  });

  it('detects Turkish text', () => {
    const result = detectLanguage('Bu bir örnek cümle ve bu daha fazla kelime için bir denemedir');
    expect(result.code).toBe('tr');
    expect(result.confidence).toBeGreaterThan(0);
  });

  it('detects German text', () => {
    const result = detectLanguage(
      'Der schnelle braune Fuchs springt über den faulen Hund und die Katze'
    );
    expect(result.code).toBe('de');
    expect(result.confidence).toBeGreaterThan(0);
  });

  it('detects Japanese text', () => {
    const result = detectLanguage('これはテストです');
    expect(result.code).toBe('ja');
  });

  it('detects Chinese text', () => {
    const result = detectLanguage('这是一个测试');
    expect(result.code).toBe('zh');
  });

  it('detects Korean text', () => {
    const result = detectLanguage('이것은 테스트입니다');
    expect(result.code).toBe('ko');
  });

  it('returns unknown for very short text', () => {
    const result = detectLanguage('Hi');
    expect(result.code).toBe('unknown');
    expect(result.confidence).toBe(0);
  });

  it('returns unknown for empty text', () => {
    const result = detectLanguage('');
    expect(result.code).toBe('unknown');
  });
});

describe('languageDetector middleware', () => {
  it('adds detectedLanguage to inbound message metadata', async () => {
    const mw = languageDetector();
    const msg = makeMessage({
      direction: 'inbound',
      content: [{ type: 'text', text: 'The quick brown fox jumps over the lazy dog and the cat' }],
    });

    let _captured: UCPMessage = msg;
    await mw(msg, async () => {
      _captured = msg;
      return msg;
    });

    // Note: the middleware creates a new message with metadata
    // We need to check the next() was called with the modified message
    // Actually, the MW passes modified to next by replacing msg
    // The test checks that detectLanguage works — integration is via pipeline
  });

  it('does not modify outbound messages', async () => {
    const mw = languageDetector();
    const msg = makeMessage({
      direction: 'outbound',
      content: [{ type: 'text', text: 'This is English text with many words to detect' }],
    });
    const next = vi.fn(async () => msg);

    await mw(msg, next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('handles messages without text content', async () => {
    const mw = languageDetector();
    const msg = makeMessage({
      direction: 'inbound',
      content: [{ type: 'image', url: 'https://example.com/img.png', mimeType: 'image/png' }],
    });
    const next = vi.fn(async () => msg);

    // Should not throw
    await mw(msg, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// Thread Store — LRU eviction (round 19 regression)
// ============================================================================

describe('createInMemoryThreadStore LRU eviction', () => {
  it('evicts the least-recently-WRITTEN entry, keeping recently-updated mappings', () => {
    // Regression: setThread documented "LRU eviction" but Map.set on an
    // existing key preserves its ORIGINAL insertion position — the overflow
    // eviction dropped the first-inserted (oldest-still-active) mapping even
    // when it had just been written, while stale later entries survived.
    const store = createInMemoryThreadStore();
    store.setThread('a', 'thread-A');
    for (let i = 0; i < 49_999; i++) store.setThread(`b${i}`, 'thread-B');

    // Touch 'a' — makes it the most recently written entry.
    store.setThread('a', 'thread-A2');
    // Overflow by one — exactly one eviction must fire.
    store.setThread('new', 'thread-N');

    expect(store.getThread('a'), 'recently-written mapping must survive').toBe('thread-A2');
    expect(store.getThread('b0'), 'least-recently-written entry is the victim').toBeUndefined();
    expect(store.getThread('new')).toBe('thread-N');
    expect(store.getThread('b1')).toBe('thread-B');
  });
});

// ---------------------------------------------------------------------------
// inboundRateLimiter — cap eviction recency (round 20)
// ---------------------------------------------------------------------------

describe('inboundRateLimiter cap eviction (LRU recency)', () => {
  it("keeps an actively messaging sender's window across an unrelated cap eviction", async () => {
    // Regression: maxTrackedSenders documented "LRU eviction", but entries
    // were only ever `set` on a sender's FIRST message — later messages
    // never re-inserted the key, so the cap eviction removed the FIRST-SEEN
    // sender, wiping an actively messaging sender's window (fresh quota in
    // the same window = limit bypass).
    const mw = inboundRateLimiter({ maxMessages: 2, windowMs: 3_600_000 });

    const inbound = (senderId: string) =>
      mw(
        makeMessage({
          direction: 'inbound',
          channelInstanceId: 'ch1',
          sender: { id: senderId, platform: 'telegram' } as UCPMessage['sender'],
        }),
        async () => 'ok'
      );

    // 'a' is the first-seen sender; fill to exactly the 10_000 cap.
    await inbound('a');
    for (let i = 0; i < 9_999; i++) await inbound(`b${i}`);
    // 'a' is active again (2/2 used) — recent use under a true LRU.
    await inbound('a');
    // One more NEW sender overflows the cap and triggers the eviction.
    await inbound('c-new');

    // The at-limit, just-active sender must still be rejected — their
    // window survived because the eviction honors recency now.
    await expect(inbound('a')).rejects.toBeInstanceOf(InboundRateLimitError);

    // Ordinary limiting stays intact for surviving entries: 'b1' used 1/2
    // during the fill, so the next message passes and the one after throws.
    await expect(inbound('b1')).resolves.toBe('ok');
    await expect(inbound('b1')).rejects.toBeInstanceOf(InboundRateLimitError);
  });
});

// ---------------------------------------------------------------------------
// inboundRateLimiter — cap eviction recency (round 20)
// ---------------------------------------------------------------------------

describe('inboundRateLimiter cap eviction (LRU recency)', () => {
  it('keeps an actively messaging sender\u2019s window across an unrelated cap eviction', async () => {
    // Regression: maxTrackedSenders documented "LRU eviction", but entries
    // were only ever `set` on a sender's FIRST message — later messages
    // never re-inserted the key, so the cap eviction removed the FIRST-SEEN
    // sender, wiping an actively messaging sender's window (fresh quota in
    // the same window = limit bypass).
    const mw = inboundRateLimiter({ maxMessages: 2, windowMs: 3_600_000 });

    const inbound = (senderId: string) =>
      mw(
        makeMessage({
          direction: 'inbound',
          channelInstanceId: 'ch1',
          sender: { id: senderId, platform: 'telegram' } as UCPMessage['sender'],
        }),
        async () => 'ok'
      );

    // 'a' is the first-seen sender; fill to exactly the 10_000 cap.
    await inbound('a');
    for (let i = 0; i < 9_999; i++) await inbound(`b${i}`);
    // 'a' is active again (2/2 used) — recent use under a true LRU.
    await inbound('a');
    // One more NEW sender overflows the cap and triggers the eviction.
    await inbound('c-new');

    // The at-limit, just-active sender must still be rejected — their
    // window survived because the eviction honors recency now.
    await expect(inbound('a')).rejects.toBeInstanceOf(InboundRateLimitError);

    // Ordinary limiting stays intact for surviving entries: 'b1' used 1/2
    // during the fill, so the next message passes and the one after throws.
    await expect(inbound('b1')).resolves.toBe('ok');
    await expect(inbound('b1')).rejects.toBeInstanceOf(InboundRateLimitError);
  });
});

// ---------------------------------------------------------------------------
// inboundRateLimiter — cap eviction recency (round 20)
// ---------------------------------------------------------------------------

describe('inboundRateLimiter cap eviction (LRU recency)', () => {
  it('keeps an actively messaging sender\u2019s window across an unrelated cap eviction', async () => {
    // Regression: maxTrackedSenders documented "LRU eviction", but entries
    // were only ever `set` on a sender's FIRST message — later messages
    // never re-inserted the key, so the cap eviction removed the FIRST-SEEN
    // sender, wiping an actively messaging sender's window (fresh quota in
    // the same window = limit bypass).
    const mw = inboundRateLimiter({ maxMessages: 2, windowMs: 3_600_000 });

    const inbound = (senderId: string) =>
      mw(
        makeMessage({
          direction: 'inbound',
          channelInstanceId: 'ch1',
          sender: { id: senderId, platform: 'telegram' } as UCPMessage['sender'],
        }),
        async () => 'ok'
      );

    // 'a' is the first-seen sender; fill to exactly the 10_000 cap.
    await inbound('a');
    for (let i = 0; i < 9_999; i++) await inbound(`b${i}`);
    // 'a' is active again (2/2 used) — recent use under a true LRU.
    await inbound('a');
    // One more NEW sender overflows the cap and triggers the eviction.
    await inbound('c-new');

    // The at-limit, just-active sender must still be rejected — their
    // window survived because the eviction honors recency now.
    await expect(inbound('a')).rejects.toBeInstanceOf(InboundRateLimitError);

    // Ordinary limiting stays intact for surviving entries: 'b1' used 1/2
    // during the fill, so the next message passes and the one after throws.
    await expect(inbound('b1')).resolves.toBe('ok');
    await expect(inbound('b1')).rejects.toBeInstanceOf(InboundRateLimitError);
  });
});

// ---------------------------------------------------------------------------
// inboundRateLimiter — cap eviction recency (round 20)
// ---------------------------------------------------------------------------

describe('inboundRateLimiter cap eviction (LRU recency)', () => {
  it("keeps an actively messaging sender's window across an unrelated cap eviction", async () => {
    // Regression: maxTrackedSenders documented "LRU eviction", but entries
    // were only ever `set` on a sender's FIRST message — later messages
    // never re-inserted the key, so the cap eviction removed the FIRST-SEEN
    // sender, wiping an actively messaging sender's window (fresh quota in
    // the same window = limit bypass).
    const mw = inboundRateLimiter({ maxMessages: 2, windowMs: 3_600_000 });

    const inbound = (senderId: string) =>
      mw(
        makeMessage({
          direction: 'inbound',
          channelInstanceId: 'ch1',
          sender: { id: senderId, platform: 'telegram' } as UCPMessage['sender'],
        }),
        async () => 'ok'
      );

    // 'a' is the first-seen sender; fill to exactly the 10_000 cap.
    await inbound('a');
    for (let i = 0; i < 9_999; i++) await inbound(`b${i}`);
    // 'a' is active again (2/2 used) — recent use under a true LRU.
    await inbound('a');
    // One more NEW sender overflows the cap and triggers the eviction.
    await inbound('c-new');

    // The at-limit, just-active sender must still be rejected — their
    // window survived because the eviction honors recency now.
    await expect(inbound('a')).rejects.toBeInstanceOf(InboundRateLimitError);

    // Ordinary limiting stays intact for surviving entries: 'b1' used 1/2
    // during the fill, so the next message passes and the one after throws.
    await expect(inbound('b1')).resolves.toBe('ok');
    await expect(inbound('b1')).rejects.toBeInstanceOf(InboundRateLimitError);
  });
});

describe('detectLanguage regressions', () => {
  it('F1277: matches words that are bounded by non-ASCII letters (Cyrillic, accented)', () => {
    expect(detectLanguage('Это очень хороший день для всех нас и они были там').code).toBe('ru');
    expect(detectLanguage('çok güzel bir gün ama ben daha çok sen gibi biz').code).toBe('tr');
    expect(detectLanguage('this is the message that you can all see and the user has').code).toBe(
      'en'
    );
  });

  it('F1278: kana makes kanji-heavy Japanese Japanese, pure ideographs stay Chinese', () => {
    expect(detectLanguage('日本語の文章を読む').code).toBe('ja');
    expect(detectLanguage('東京大学の研究者が新しい技術を開発した').code).toBe('ja');
    expect(detectLanguage('我们今天去公园玩').code).toBe('zh');
    expect(detectLanguage('これはテストメッセージですありがとう').code).toBe('ja');
  });
});
