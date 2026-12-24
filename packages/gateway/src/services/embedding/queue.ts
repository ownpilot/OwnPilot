/**
 * Background Embedding Queue
 *
 * Simple in-process queue for asynchronous embedding generation.
 * Processes memories that need embeddings in the background
 * without blocking memory creation.
 */

import { getEmbeddingService } from '@ownpilot/core/services';
import { getEventSystem } from '@ownpilot/core/events';
import { getLog } from '../log.js';
import { createMemoriesRepository } from '../../db/repositories/memories.js';
import {
  EMBEDDING_BACKFILL_LIMIT,
  EMBEDDING_QUEUE_BATCH_SIZE,
  EMBEDDING_QUEUE_INTERVAL_MS,
  EMBEDDING_QUEUE_MAX_SIZE,
} from '../../config/defaults.js';

const log = getLog('EmbeddingQueue');

// ============================================================================
// Types
// ============================================================================

interface QueueItem {
  memoryId: string;
  userId: string;
  content: string;
  priority: number; // Lower = higher priority
}

// Max priority level before dropping (prevents infinite re-queue)
const MAX_PRIORITY = 20;

// ============================================================================
// Queue
// ============================================================================

export class EmbeddingQueue {
  private queue: QueueItem[] = [];
  private queuedIds = new Set<string>(); // O(1) dedup lookup (composite key: userId:memoryId)
  // Items taken off the queue whose embedding call has not settled yet (keyed like queuedIds)
  private inFlight = new Map<string, QueueItem>();
  // Newer content that arrived for an in-flight memory; re-enqueued once it settles
  private pendingContent = new Map<string, { content: string; priority: number }>();
  private processing = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  // Stored as class fields so they can be unsubscribed in stop()
  private readonly onMemoryCreated = (event: {
    data: { needsEmbedding?: boolean; memoryId: string; userId: string; content: string };
  }) => {
    if (event.data.needsEmbedding) {
      this.enqueue(event.data.memoryId, event.data.userId, event.data.content);
    }
  };

  private readonly onMemoryUpdated = (event: {
    data: { needsEmbedding?: boolean; memoryId: string; userId: string; content?: string };
  }) => {
    if (event.data.needsEmbedding && event.data.content) {
      this.enqueue(event.data.memoryId, event.data.userId, event.data.content);
    }
  };

  private queueKey(memoryId: string, userId: string): string {
    return `${userId}:${memoryId}`;
  }

  /**
   * Start the background worker and subscribe to memory events.
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      this.processNextBatch().catch((err) => {
        log.error('Queue processing error', String(err));
      });
    }, EMBEDDING_QUEUE_INTERVAL_MS);
    // unref so the embedding worker never blocks process exit on its own.
    this.timer.unref?.();

    // Subscribe to memory events for automatic embedding generation
    const eventSystem = getEventSystem();
    eventSystem.on('memory.created', this.onMemoryCreated as never);
    eventSystem.on('memory.updated', this.onMemoryUpdated as never);

    log.info('Embedding queue started');
  }

  /**
   * Stop the background worker and unsubscribe event listeners.
   */
  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    // Unsubscribe to prevent listener leaks on restart
    try {
      const eventSystem = getEventSystem();
      eventSystem.off('memory.created', this.onMemoryCreated as never);
      eventSystem.off('memory.updated', this.onMemoryUpdated as never);
    } catch {
      // Event system may already be torn down during shutdown
    }
    log.info('Embedding queue stopped');
  }

  /**
   * Add a memory to the embedding queue.
   */
  enqueue(memoryId: string, userId: string, content: string, priority = 5): void {
    // Deduplicate: O(1) check via Set (composite key to avoid cross-user collisions)
    const key = this.queueKey(memoryId, userId);
    if (this.queuedIds.has(key)) {
      // Already queued or in flight. The newest content must win, otherwise the
      // embedding stored for this memory describes text it no longer holds (and
      // backfill never revisits it because the embedding column is non-null).
      const queued = this.queue.find((q) => q.memoryId === memoryId && q.userId === userId);
      if (queued) {
        queued.content = content;
        return;
      }
      const inFlight = this.inFlight.get(key);
      if (inFlight && inFlight.content !== content) {
        this.pendingContent.set(key, { content, priority });
      } else {
        this.pendingContent.delete(key);
      }
      return;
    }

    // Cap queue size to prevent unbounded growth
    if (this.queue.length >= EMBEDDING_QUEUE_MAX_SIZE) return;

    this.queuedIds.add(key);

    // Binary insertion to maintain sorted order (lower priority number = higher priority)
    const item: QueueItem = { memoryId, userId, content, priority };
    let lo = 0;
    let hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.queue[mid]!.priority < priority) lo = mid + 1;
      else hi = mid;
    }
    this.queue.splice(lo, 0, item);

    log.debug('Enqueued memory for embedding', { memoryId, queueSize: this.queue.length });
  }

  /**
   * Backfill: queue all memories that don't have embeddings yet.
   */
  async backfill(userId: string): Promise<number> {
    const repo = createMemoriesRepository(userId);
    const memories = await repo.getWithoutEmbeddings(EMBEDDING_BACKFILL_LIMIT);

    let count = 0;
    for (const memory of memories) {
      this.enqueue(memory.id, userId, memory.content, 10); // Low priority
      count++;
    }

    if (count > 0) {
      log.info(`Backfill queued ${count} memories for embedding`, { userId });
    }
    return count;
  }

  /**
   * Process the next batch of items from the queue.
   */
  private async processNextBatch(): Promise<void> {
    if (this.processing || this.queue.length === 0) return;

    this.processing = true;
    try {
      const embeddingService = getEmbeddingService();

      // Check if embedding service is available
      if (!embeddingService.isAvailable()) {
        return;
      }

      // Take a batch from the queue (keep in dedup Set until processed)
      const batch = this.queue.splice(0, EMBEDDING_QUEUE_BATCH_SIZE);
      for (const item of batch) this.inFlight.set(this.queueKey(item.memoryId, item.userId), item);
      const texts = batch.map((item) => item.content);

      // Generate embeddings in batch
      let results: Awaited<ReturnType<typeof embeddingService.generateBatchEmbeddings>>;
      try {
        results = await embeddingService.generateBatchEmbeddings(texts);
      } catch (err) {
        // Batch generation failed — re-enqueue all items with lower priority
        log.warn('Batch embedding generation failed, re-enqueueing', {
          batchSize: batch.length,
          error: String(err),
        });
        for (const item of batch) this.settle(item, true);
        return;
      }

      // Update each memory with its embedding (reuse repos per userId)
      const repoCache = new Map<string, ReturnType<typeof createMemoriesRepository>>();
      for (let i = 0; i < batch.length; i++) {
        const item = batch[i]!;
        const result = results[i]!;

        if (result.embedding.length === 0) {
          this.settle(item, false);
          continue;
        }

        try {
          let repo = repoCache.get(item.userId);
          if (!repo) {
            repo = createMemoriesRepository(item.userId);
            repoCache.set(item.userId, repo);
          }
          await repo.updateEmbedding(item.memoryId, result.embedding);
          this.settle(item, false);

          log.debug('Embedding generated', {
            memoryId: item.memoryId,
            cached: result.cached,
          });
        } catch (err) {
          log.warn('Failed to update memory embedding', {
            memoryId: item.memoryId,
            error: String(err),
          });
          // Re-queue with lower priority on failure
          this.settle(item, true);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  /**
   * Release an item's dedup key once its batch settled. Newer content that
   * arrived while it was in flight takes precedence over a retry of the old text.
   */
  private settle(item: QueueItem, retry: boolean): void {
    const key = this.queueKey(item.memoryId, item.userId);
    this.queuedIds.delete(key);
    this.inFlight.delete(key);
    const newer = this.pendingContent.get(key);
    if (newer) {
      this.pendingContent.delete(key);
      this.enqueue(item.memoryId, item.userId, newer.content, newer.priority);
    } else if (retry && item.priority < MAX_PRIORITY) {
      this.enqueue(item.memoryId, item.userId, item.content, item.priority + 5);
    }
  }

  /**
   * Get queue statistics.
   */
  getStats(): { queueSize: number; running: boolean } {
    return {
      queueSize: this.queue.length,
      running: this.running,
    };
  }
}

// ============================================================================
// Singleton
// ============================================================================

let instance: EmbeddingQueue | null = null;

export function getEmbeddingQueue(): EmbeddingQueue {
  if (!instance) {
    instance = new EmbeddingQueue();
  }
  return instance;
}

/**
 * Stop and null the singleton. Call during shutdown or reset.
 */
export function resetEmbeddingQueue(): void {
  if (instance) {
    instance.stop();
    instance = null;
  }
}
