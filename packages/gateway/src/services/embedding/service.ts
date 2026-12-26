/**
 * Embedding Service
 *
 * Generates text embeddings via the OpenAI embeddings API.
 * Uses EmbeddingCacheRepository for LRU caching to avoid redundant API calls.
 */

import { checkModelCall, recordModelCall } from '@ownpilot/core/costs';
import type { IEmbeddingService } from '@ownpilot/core/services';
import { getConfigCenter } from '@ownpilot/core/services';
import { getLog } from '../log.js';
import { getProviderEndpoint } from '../provider/connection.js';
import { safeFetch } from '../../utils/safe-fetch.js';
import {
  EmbeddingCacheRepository,
  embeddingCacheRepo,
} from '../../db/repositories/embedding-cache.js';

/**
 * Per-input character cap before the embeddings call. text-embedding-3-* tops
 * out around 8191 tokens; ~32k chars is a safe ceiling that stops a single huge
 * (attacker-influenceable) memory from driving an oversized token-billed request.
 */
const MAX_EMBEDDING_INPUT_CHARS = 32_000;
const MAX_RETRY_AFTER_S = 60;
import {
  EMBEDDING_MODEL,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MAX_BATCH_SIZE,
  EMBEDDING_RATE_LIMIT_DELAY_MS,
  EMBEDDING_RETRY_AFTER_DEFAULT_S,
  EMBEDDING_SERVER_ERROR_RETRY_MS,
} from '../../config/defaults.js';

const log = getLog('EmbeddingService');

// ============================================================================
// Types
// ============================================================================

interface EmbeddingResult {
  embedding: number[];
  cached: boolean;
}

// ============================================================================
// Service
// ============================================================================

export class EmbeddingService implements IEmbeddingService {
  private modelName: string;
  private dimensions: number;
  private cache: EmbeddingCacheRepository;

  constructor(modelName = EMBEDDING_MODEL, dimensions = EMBEDDING_DIMENSIONS) {
    this.modelName = modelName;
    this.dimensions = dimensions;
    this.cache = embeddingCacheRepo;
  }

  /**
   * Get the OpenAI API key.
   * Resolution: Config Center → settings DB → environment variable.
   */
  private getApiKey(): string {
    // Config Center (synchronous, cached)
    const ccKey = getConfigCenter().getApiKey('openai');
    if (ccKey) return ccKey;

    // Environment variable fallback
    if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;

    throw new Error(
      'OpenAI API key not configured. Set it via Config Center or OPENAI_API_KEY env var.'
    );
  }

  /**
   * The base URL that belongs to the key. Without a key of its own in the
   * Config Center this service uses the one of the OpenAI provider, and then
   * the text must go where the owner sends that provider.
   */
  private async getBaseUrl(): Promise<string> {
    const config = getConfigCenter();
    const customUrl = config.getFieldValue('openai', 'base_url');
    if (typeof customUrl === 'string' && customUrl.length > 0) return customUrl;
    const providerUrl = config.getApiKey('openai')
      ? undefined
      : (await getProviderEndpoint('openai')).baseUrl;
    return providerUrl ?? 'https://api.openai.com/v1';
  }

  /**
   * Generate embedding for a single text. Uses cache first.
   */
  async generateEmbedding(text: string): Promise<EmbeddingResult> {
    const normalizedText = text.trim();
    if (!normalizedText) {
      throw new Error('Cannot generate embedding for empty text');
    }

    // Check cache
    const hash = EmbeddingCacheRepository.contentHash(normalizedText);
    const cached = await this.cache.lookup(hash, this.modelName);
    if (cached) {
      return { embedding: cached, cached: true };
    }

    // Call API
    const embeddings = await this.callEmbeddingAPI([normalizedText]);
    const embedding = embeddings[0]!;

    // Store in cache (fire-and-forget)
    this.cache.store(hash, this.modelName, embedding).catch((err) => {
      log.warn('Failed to cache embedding', String(err));
    });

    return { embedding, cached: false };
  }

  /**
   * Generate embeddings for a batch of texts.
   * Uses cache for each text individually, only sends uncached to API.
   */
  async generateBatchEmbeddings(texts: string[]): Promise<EmbeddingResult[]> {
    const results: EmbeddingResult[] = new Array(texts.length);
    const uncachedIndices: number[] = [];
    const uncachedTexts: string[] = [];

    // Check cache for each text
    for (let i = 0; i < texts.length; i++) {
      const text = texts[i]!.trim();
      if (!text) {
        // Skip empty texts — return zero-length embedding (consistent with single method throwing)
        log.debug('Skipping empty text at batch index', { index: i });
        results[i] = { embedding: [], cached: true };
        continue;
      }
      const hash = EmbeddingCacheRepository.contentHash(text);
      const cached = await this.cache.lookup(hash, this.modelName);
      if (cached) {
        results[i] = { embedding: cached, cached: true };
      } else {
        uncachedIndices.push(i);
        uncachedTexts.push(text);
      }
    }

    if (uncachedTexts.length === 0) return results;

    // Batch API call (chunk into MAX_BATCH_SIZE)
    for (let offset = 0; offset < uncachedTexts.length; offset += EMBEDDING_MAX_BATCH_SIZE) {
      const batch = uncachedTexts.slice(offset, offset + EMBEDDING_MAX_BATCH_SIZE);
      const batchIndices = uncachedIndices.slice(offset, offset + EMBEDDING_MAX_BATCH_SIZE);

      const embeddings = await this.callEmbeddingAPI(batch);

      for (let j = 0; j < embeddings.length; j++) {
        const idx = batchIndices[j]!;
        const embedding = embeddings[j]!;
        results[idx] = { embedding, cached: false };

        // Cache (fire-and-forget)
        const hash = EmbeddingCacheRepository.contentHash(batch[j]!);
        this.cache.store(hash, this.modelName, embedding).catch((err) => {
          log.warn('Failed to cache batch embedding', String(err));
        });
      }

      // Rate limit between batches
      if (offset + EMBEDDING_MAX_BATCH_SIZE < uncachedTexts.length) {
        await sleep(EMBEDDING_RATE_LIMIT_DELAY_MS);
      }
    }

    return results;
  }

  /**
   * Low-level call to OpenAI embeddings API.
   */
  private async callEmbeddingAPI(inputs: string[], retried = false): Promise<number[][]> {
    const apiKey = this.getApiKey();
    const baseUrl = await this.getBaseUrl();

    // SSRF: base_url is operator/AI-settable (e.g. via the config_set_entry tool),
    // and this request carries the provider key in the Authorization header. Route
    // through safeFetch (blocks private/internal IPs, cloud metadata, and revalidates
    // every redirect hop) so a repointed base_url cannot reach internal hosts or
    // exfiltrate the key. Self-hosted users running a LOCAL embedding model (Ollama
    // at 127.0.0.1, etc.) opt back in with OWNPILOT_ALLOW_LOCAL_EMBEDDING_URL=true.
    const allowLocal = process.env.OWNPILOT_ALLOW_LOCAL_EMBEDDING_URL === 'true';

    // Cap each input so one oversized (attacker-influenceable) memory can't drive a
    // huge token-billed request.
    const cappedInputs = inputs.map((s) =>
      s.length > MAX_EMBEDDING_INPUT_CHARS ? s.slice(0, MAX_EMBEDDING_INPUT_CHARS) : s
    );

    // A local embedding model costs nothing.
    if (!allowLocal) {
      const inputTokens = Math.ceil(cappedInputs.reduce((sum, s) => sum + s.length, 0) / 4);
      const blocked = await checkModelCall({
        provider: 'openai',
        model: this.modelName,
        inputTokens,
      });
      if (blocked) throw blocked;
    }
    const startedAt = performance.now();

    const url = `${baseUrl.replace(/\/+$/, '')}/embeddings`;
    const init: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: this.modelName,
        input: cappedInputs,
        dimensions: this.dimensions,
      }),
    };
    const response = allowLocal ? await fetch(url, init) : await safeFetch(url, init);

    if (!response.ok) {
      const errorBody = await response.text().catch(() => 'Unknown error');

      // Handle rate limiting with retry-after (one retry)
      if (response.status === 429 && !retried) {
        const parsed = parseInt(
          response.headers.get('retry-after') ?? String(EMBEDDING_RETRY_AFTER_DEFAULT_S),
          10
        );
        const retryAfter = Number.isNaN(parsed)
          ? EMBEDDING_RETRY_AFTER_DEFAULT_S
          : Math.min(Math.max(0, parsed), MAX_RETRY_AFTER_S);
        log.warn(`Rate limited, retrying after ${retryAfter}s`);
        await sleep(retryAfter * 1000);
        return this.callEmbeddingAPI(inputs, true);
      }

      // Retry on transient server errors (5xx) once
      if (response.status >= 500 && !retried) {
        log.warn(
          `Server error ${response.status}, retrying after ${EMBEDDING_SERVER_ERROR_RETRY_MS}ms`
        );
        await sleep(EMBEDDING_SERVER_ERROR_RETRY_MS);
        return this.callEmbeddingAPI(inputs, true);
      }

      log.error('Embedding API call failed', {
        status: response.status,
        body: errorBody.substring(0, 500),
      });

      throw new Error(`Embedding API error: ${response.status} - ${errorBody.substring(0, 200)}`);
    }

    const data = (await response.json()) as {
      data: Array<{ embedding: number[]; index: number }>;
      usage?: { prompt_tokens?: number };
    };
    const usedTokens = data?.usage?.prompt_tokens;
    if (!allowLocal && usedTokens) {
      await recordModelCall({
        provider: 'openai',
        model: this.modelName,
        usage: { inputTokens: usedTokens, outputTokens: 0, totalTokens: usedTokens },
        latencyMs: Math.round(performance.now() - startedAt),
        requestType: 'embedding',
      });
    }

    if (!Array.isArray(data?.data)) {
      throw new Error(
        `Invalid embedding API response: expected data array, got ${typeof data?.data}`
      );
    }

    // Sort by index to maintain order
    const embeddings = data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);

    // Enforce the 1:1 input/output contract. A partial or truncated response
    // (or an OpenAI-compatible provider that silently drops items) would
    // otherwise return fewer embeddings than inputs, leaving `undefined` holes
    // in the pre-sized `results` array of generateBatchEmbeddings. The embedding
    // queue dereferences those holes outside its per-item guard, throwing an
    // uncaught error that permanently leaks the affected memories' dedup keys
    // (they can never be re-queued). Failing here instead turns a silent
    // partial-poison into a clean full-batch retry via the caller's catch.
    if (embeddings.length !== inputs.length) {
      throw new Error(
        `Embedding API returned ${embeddings.length} embeddings for ${inputs.length} inputs`
      );
    }

    return embeddings;
  }

  /**
   * Check if embedding generation is available (API key configured).
   */
  isAvailable(): boolean {
    try {
      this.getApiKey();
      return true;
    } catch {
      return false;
    }
  }
}

// ============================================================================
// Helpers
// ============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================================
// Singleton
// ============================================================================

let instance: EmbeddingService | null = null;

export function getEmbeddingService(): EmbeddingService {
  if (!instance) {
    instance = new EmbeddingService();
  }
  return instance;
}

/**
 * Reset the singleton (for testing or shutdown).
 */
export function resetEmbeddingService(): void {
  instance = null;
}
