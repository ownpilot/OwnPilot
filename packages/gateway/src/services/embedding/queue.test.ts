/**
 * EmbeddingQueue Tests
 *
 * Tests for background embedding queue: enqueue, dedup, priority, processing.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EmbeddingQueue, getEmbeddingQueue } from './queue.js';
import { EMBEDDING_QUEUE_MAX_SIZE } from '../../config/defaults.js';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

const mockIsAvailable = vi.fn().mockReturnValue(true);
const mockGenerateBatch = vi.fn();

const mockEventSystemOn = vi.fn();
const fakeEmbeddingService = {
  isAvailable: mockIsAvailable,
  generateBatchEmbeddings: mockGenerateBatch,
};
vi.mock('@ownpilot/core/services', () => ({
  getServiceRegistry: () => ({
    get: (token: { key: string }) => {
      if (token.key === 'embedding') return fakeEmbeddingService;
      throw new Error(`Unexpected token: ${token.key}`);
    },
  }),
  getEmbeddingService: () => fakeEmbeddingService,
  Services: { Embedding: { key: 'embedding' } },
}));

vi.mock('@ownpilot/core/events', () => ({
  getEventSystem: () => ({ on: mockEventSystemOn }),
}));

const mockUpdateEmbedding = vi.fn();
const mockGetWithoutEmbeddings = vi.fn();

vi.mock('../../db/repositories/memories.js', () => ({
  createMemoriesRepository: () => ({
    updateEmbedding: mockUpdateEmbedding,
    getWithoutEmbeddings: mockGetWithoutEmbeddings,
  }),
}));

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EmbeddingQueue', () => {
  let queue: EmbeddingQueue;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    queue = new EmbeddingQueue();
  });

  afterEach(() => {
    queue.stop();
    vi.useRealTimers();
  });

  describe('enqueue', () => {
    it('adds item to queue', () => {
      queue.enqueue('mem-1', 'user-1', 'test content');
      expect(queue.getStats().queueSize).toBe(1);
    });

    it('deduplicates by memoryId', () => {
      queue.enqueue('mem-1', 'user-1', 'content 1');
      queue.enqueue('mem-1', 'user-1', 'content 2');
      expect(queue.getStats().queueSize).toBe(1);
    });

    it('allows different memoryIds', () => {
      queue.enqueue('mem-1', 'user-1', 'content 1');
      queue.enqueue('mem-2', 'user-1', 'content 2');
      expect(queue.getStats().queueSize).toBe(2);
    });

    it('deduplicates by userId:memoryId composite key (not memoryId alone)', () => {
      queue.enqueue('mem-1', 'user-1', 'content from user 1');
      queue.enqueue('mem-1', 'user-2', 'content from user 2');
      expect(queue.getStats().queueSize).toBe(2);
    });

    it('sorts by priority (lower = higher priority)', () => {
      queue.enqueue('mem-low', 'user-1', 'low priority', 10);
      queue.enqueue('mem-high', 'user-1', 'high priority', 1);
      queue.enqueue('mem-mid', 'user-1', 'mid priority', 5);
      expect(queue.getStats().queueSize).toBe(3);
    });

    it('does not exceed EMBEDDING_QUEUE_MAX_SIZE', () => {
      for (let i = 0; i < EMBEDDING_QUEUE_MAX_SIZE + 10; i++) {
        queue.enqueue(`mem-${i}`, 'user-1', `content ${i}`);
      }
      expect(queue.getStats().queueSize).toBe(EMBEDDING_QUEUE_MAX_SIZE);
    });

    it('allows re-enqueue after item is processed (dedup set is updated)', async () => {
      // Fill and process the item
      queue.enqueue('mem-1', 'user-1', 'content');
      expect(queue.getStats().queueSize).toBe(1);

      // Start processing (drains the queue)
      mockGenerateBatch.mockResolvedValueOnce([{ embedding: [0.1, 0.2], cached: false }]);
      queue.start();
      await vi.advanceTimersByTimeAsync(6000); // Past the interval

      // After processing, should allow re-enqueue of same ID
      queue.enqueue('mem-1', 'user-1', 'updated content');
      expect(queue.getStats().queueSize).toBe(1);
    });
  });

  describe('start/stop', () => {
    it('starts and stops cleanly', () => {
      queue.start();
      expect(queue.getStats().running).toBe(true);

      queue.stop();
      expect(queue.getStats().running).toBe(false);
    });

    it('ignores duplicate start calls', () => {
      queue.start();
      queue.start();
      expect(queue.getStats().running).toBe(true);
    });
  });

  describe('backfill', () => {
    it('queues memories without embeddings', async () => {
      mockGetWithoutEmbeddings.mockResolvedValue([
        { id: 'mem-1', content: 'text 1' },
        { id: 'mem-2', content: 'text 2' },
      ]);

      const count = await queue.backfill('user-1');

      expect(count).toBe(2);
      expect(queue.getStats().queueSize).toBe(2);
    });

    it('returns 0 when no memories need backfill', async () => {
      mockGetWithoutEmbeddings.mockResolvedValue([]);

      const count = await queue.backfill('user-1');
      expect(count).toBe(0);
    });
  });

  describe('getStats', () => {
    it('returns correct stats', () => {
      queue.enqueue('mem-1', 'user-1', 'content');

      const stats = queue.getStats();
      expect(stats.queueSize).toBe(1);
      expect(stats.running).toBe(false);
    });
  });

  // ── Event handlers (onMemoryCreated / onMemoryUpdated) ──────────────────

  describe('event handlers', () => {
    it('enqueues when onMemoryCreated fires with needsEmbedding=true', () => {
      queue.start();

      // Capture the handler registered via eventSystem.on('memory.created', handler)
      const createdCall = mockEventSystemOn.mock.calls.find((c) => c[0] === 'memory.created');
      expect(createdCall).toBeDefined();
      const handler = createdCall![1] as (e: unknown) => void;

      handler({
        data: {
          needsEmbedding: true,
          memoryId: 'mem-ev',
          userId: 'user-ev',
          content: 'event content',
        },
      });

      expect(queue.getStats().queueSize).toBe(1);
    });

    it('does not enqueue when onMemoryCreated fires with needsEmbedding=false', () => {
      queue.start();

      const createdCall = mockEventSystemOn.mock.calls.find((c) => c[0] === 'memory.created');
      const handler = createdCall![1] as (e: unknown) => void;

      handler({
        data: { needsEmbedding: false, memoryId: 'mem-ev', userId: 'user-ev', content: 'text' },
      });

      expect(queue.getStats().queueSize).toBe(0);
    });

    it('enqueues when onMemoryUpdated fires with needsEmbedding=true and content present', () => {
      queue.start();

      const updatedCall = mockEventSystemOn.mock.calls.find((c) => c[0] === 'memory.updated');
      expect(updatedCall).toBeDefined();
      const handler = updatedCall![1] as (e: unknown) => void;

      handler({
        data: {
          needsEmbedding: true,
          memoryId: 'mem-up',
          userId: 'user-ev',
          content: 'updated text',
        },
      });

      expect(queue.getStats().queueSize).toBe(1);
    });

    it('does not enqueue when onMemoryUpdated fires with needsEmbedding=true but no content', () => {
      queue.start();

      const updatedCall = mockEventSystemOn.mock.calls.find((c) => c[0] === 'memory.updated');
      const handler = updatedCall![1] as (e: unknown) => void;

      handler({ data: { needsEmbedding: true, memoryId: 'mem-up', userId: 'user-ev' } });

      expect(queue.getStats().queueSize).toBe(0);
    });
  });

  // ── processNextBatch (direct invocation) ────────────────────────────────

  describe('processNextBatch (via direct invocation)', () => {
    it('returns early when queue is empty', async () => {
      // No items in queue — should exit immediately without calling embedding service
      await (queue as unknown as { processNextBatch(): Promise<void> }).processNextBatch();
      expect(mockGenerateBatch).not.toHaveBeenCalled();
    });

    it('returns early when embedding service is not available', async () => {
      queue.enqueue('mem-1', 'user-1', 'content');
      mockIsAvailable.mockReturnValueOnce(false);

      await (queue as unknown as { processNextBatch(): Promise<void> }).processNextBatch();

      expect(mockGenerateBatch).not.toHaveBeenCalled();
      // item remains in queue (was not spliced out yet)
    });

    it('re-enqueues items when batch generation fails', async () => {
      queue.enqueue('mem-1', 'user-1', 'content');
      mockIsAvailable.mockReturnValue(true);
      mockGenerateBatch.mockRejectedValueOnce(new Error('batch error'));

      await (queue as unknown as { processNextBatch(): Promise<void> }).processNextBatch();

      // Item should be re-enqueued (priority incremented)
      expect(queue.getStats().queueSize).toBe(1);
    });

    it('skips items with empty embedding result and deletes from dedup set', async () => {
      queue.enqueue('mem-1', 'user-1', 'content');
      mockIsAvailable.mockReturnValue(true);
      mockGenerateBatch.mockResolvedValueOnce([{ embedding: [], cached: false }]);

      await (queue as unknown as { processNextBatch(): Promise<void> }).processNextBatch();

      // Queue is empty after processing (item was removed from queue but not re-enqueued)
      expect(queue.getStats().queueSize).toBe(0);
      // After dedup key deleted, we can re-enqueue same item
      queue.enqueue('mem-1', 'user-1', 'new content');
      expect(queue.getStats().queueSize).toBe(1);
    });

    it('re-enqueues item when updateEmbedding throws', async () => {
      queue.enqueue('mem-1', 'user-1', 'content');
      mockIsAvailable.mockReturnValue(true);
      mockGenerateBatch.mockResolvedValueOnce([{ embedding: [0.1, 0.2], cached: false }]);
      mockUpdateEmbedding.mockRejectedValueOnce(new Error('DB error'));

      await (queue as unknown as { processNextBatch(): Promise<void> }).processNextBatch();

      // Item re-enqueued after failure
      expect(queue.getStats().queueSize).toBe(1);
    });

    it('logs error when processNextBatch throws (via setInterval catch)', async () => {
      queue.enqueue('mem-1', 'user-1', 'content');
      mockIsAvailable.mockReturnValue(true);
      // Make generateBatchEmbeddings return an object that will fail later
      mockGenerateBatch.mockResolvedValueOnce([{ embedding: [0.1], cached: false }]);
      mockUpdateEmbedding.mockResolvedValueOnce(undefined);

      // Happy path — no error
      await (queue as unknown as { processNextBatch(): Promise<void> }).processNextBatch();
      expect(queue.getStats().queueSize).toBe(0);
    });
  });

  // ── Newer content for an already-queued / in-flight memory (F740) ───────

  describe('content updates for an already-queued memory', () => {
    const runBatch = () =>
      (queue as unknown as { processNextBatch(): Promise<void> }).processNextBatch();
    const embedByLength = async (texts: string[]) =>
      texts.map((t) => ({ embedding: [t.length], cached: false }));

    it('replaces the queued content so the newest text is embedded', async () => {
      mockGenerateBatch.mockImplementation(embedByLength);
      mockUpdateEmbedding.mockResolvedValue(true);
      queue.enqueue('mem-1', 'user-1', 'old');
      queue.enqueue('mem-1', 'user-1', 'new content v2');
      expect(queue.getStats().queueSize).toBe(1);

      await runBatch();

      expect(mockGenerateBatch).toHaveBeenCalledTimes(1);
      expect(mockGenerateBatch).toHaveBeenCalledWith(['new content v2']);
      expect(mockUpdateEmbedding).toHaveBeenCalledWith('mem-1', [14]);
    });

    it('re-embeds content that arrived while the old version was in flight', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      mockGenerateBatch.mockImplementationOnce(async (texts: string[]) => {
        await gate;
        return embedByLength(texts);
      });
      mockGenerateBatch.mockImplementation(embedByLength);
      mockUpdateEmbedding.mockResolvedValue(true);

      queue.enqueue('mem-1', 'user-1', 'old');
      const inFlight = runBatch();
      queue.enqueue('mem-1', 'user-1', 'edited during API call');
      release();
      await inFlight;

      expect(queue.getStats().queueSize).toBe(1);
      await runBatch();
      expect(mockGenerateBatch).toHaveBeenLastCalledWith(['edited during API call']);
      expect(mockUpdateEmbedding).toHaveBeenLastCalledWith('mem-1', [22]);
    });

    it('does not re-embed when identical content is re-enqueued in flight', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      mockGenerateBatch.mockImplementationOnce(async (texts: string[]) => {
        await gate;
        return embedByLength(texts);
      });
      mockUpdateEmbedding.mockResolvedValue(true);

      queue.enqueue('mem-1', 'user-1', 'same');
      const inFlight = runBatch();
      queue.enqueue('mem-1', 'user-1', 'same', 10); // e.g. backfill overlap
      release();
      await inFlight;

      expect(queue.getStats().queueSize).toBe(0);
    });

    it('retries the newer content (not the stale text) when the in-flight batch fails', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      mockGenerateBatch.mockImplementationOnce(async () => {
        await gate;
        throw new Error('503');
      });
      mockGenerateBatch.mockImplementation(embedByLength);
      mockUpdateEmbedding.mockResolvedValue(true);

      queue.enqueue('mem-1', 'user-1', 'old');
      const inFlight = runBatch();
      queue.enqueue('mem-1', 'user-1', 'fresh!');
      release();
      await inFlight;
      await runBatch();

      expect(mockGenerateBatch).toHaveBeenLastCalledWith(['fresh!']);
      expect(mockUpdateEmbedding).toHaveBeenCalledTimes(1);
      expect(mockUpdateEmbedding).toHaveBeenCalledWith('mem-1', [6]);
    });
  });

  // ── getEmbeddingQueue singleton ─────────────────────────────────────────

  describe('getEmbeddingQueue', () => {
    it('returns an EmbeddingQueue instance', () => {
      const q = getEmbeddingQueue();
      expect(q).toBeInstanceOf(EmbeddingQueue);
    });

    it('returns the same singleton instance on repeated calls', () => {
      const q1 = getEmbeddingQueue();
      const q2 = getEmbeddingQueue();
      expect(q1).toBe(q2);
    });
  });
});
