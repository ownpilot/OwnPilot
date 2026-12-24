/**
 * InboundFloodGuard unit tests — sliding window, per-sender isolation,
 * tracked-sender eviction, and warn-once behavior.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InboundFloodGuard } from './flood-guard.js';

describe('InboundFloodGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows messages under the limit', () => {
    const guard = new InboundFloodGuard({ maxPerWindow: 3, windowMs: 1000 });
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
  });

  it('drops messages once the limit is reached', () => {
    const guard = new InboundFloodGuard({ maxPerWindow: 2, windowMs: 1000 });
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(true);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(true);
  });

  it('tracks senders independently (per channel + user)', () => {
    const guard = new InboundFloodGuard({ maxPerWindow: 1, windowMs: 1000 });
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
    expect(guard.shouldDrop('telegram.main', 'u2')).toBe(false);
    expect(guard.shouldDrop('discord.main', 'u1')).toBe(false);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(true);
  });

  it('allows again after the window slides past old timestamps', () => {
    const guard = new InboundFloodGuard({ maxPerWindow: 2, windowMs: 1000 });
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(true);

    vi.advanceTimersByTime(1001);
    expect(guard.shouldDrop('telegram.main', 'u1')).toBe(false);
  });

  it('never drops messages with an empty platformUserId', () => {
    const guard = new InboundFloodGuard({ maxPerWindow: 1, windowMs: 1000 });
    expect(guard.shouldDrop('telegram.main', '')).toBe(false);
    expect(guard.shouldDrop('telegram.main', '')).toBe(false);
    expect(guard.shouldDrop('telegram.main', '')).toBe(false);
  });

  it('evicts the oldest tracked sender beyond maxTracked', () => {
    const guard = new InboundFloodGuard({ maxPerWindow: 1, windowMs: 60_000, maxTracked: 2 });
    expect(guard.shouldDrop('ch', 'u1')).toBe(false);
    expect(guard.shouldDrop('ch', 'u2')).toBe(false);
    // u3 pushes the map over maxTracked → u1 (oldest) evicted
    expect(guard.shouldDrop('ch', 'u3')).toBe(false);
    // u1 was evicted, so its window restarted — allowed again despite limit 1
    // (this insert in turn evicts u2, the new oldest)
    expect(guard.shouldDrop('ch', 'u1')).toBe(false);
    // u3 stayed tracked throughout — at its limit, dropped
    expect(guard.shouldDrop('ch', 'u3')).toBe(true);
  });

  // F192: a blank/non-numeric env override used to parse to NaN, which made
  // every window comparison false and silently disabled the guard.
  describe('env overrides', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    async function allowedOf100(max?: string, windowMs?: string): Promise<number> {
      if (max !== undefined) vi.stubEnv('CHANNEL_INBOUND_RATE_LIMIT_MAX', max);
      if (windowMs !== undefined) vi.stubEnv('CHANNEL_INBOUND_RATE_LIMIT_WINDOW_MS', windowMs);
      vi.resetModules();
      const { InboundFloodGuard: Fresh } = await import('./flood-guard.js');
      const guard = new Fresh();
      let allowed = 0;
      for (let i = 0; i < 100; i++) if (!guard.shouldDrop('ch', 'flooder')) allowed++;
      return allowed;
    }

    it.each([
      ['blank max', '', undefined],
      ['non-numeric max', 'off', undefined],
      ['negative max', '-5', undefined],
      ['blank window', undefined, ''],
      ['non-numeric window', undefined, 'abc'],
    ])('falls back to the default limit on %s', async (_label, max, windowMs) => {
      expect(await allowedOf100(max, windowMs)).toBe(20);
    });

    it('honours a valid override', async () => {
      expect(await allowedOf100('5')).toBe(5);
    });
  });
});
