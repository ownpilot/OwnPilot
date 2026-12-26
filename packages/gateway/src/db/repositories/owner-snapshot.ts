/**
 * An in-memory copy of the local owner's rows, for callers that must read them
 * synchronously and have no user context (LLM router, cost calculation).
 *
 * The repository reports each write, so the copy is current; a periodic reload
 * in the background picks up writes that bypass the repository (DB restore).
 */

import { getAdapterSync } from '../adapters/index.js';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { getLog } from '../../services/log.js';

const log = getLog('OwnerSnapshot');

const RETRY_MS = 30_000;
const RELOAD_MS = 5 * 60_000;

/** Never connect to the database because of a read on a hot path. */
function isAdapterReady(): boolean {
  try {
    return getAdapterSync().isConnected();
  } catch {
    return false;
  }
}

export class OwnerSnapshot<T> {
  private loadedAt = 0; // 0 = never loaded
  private lastAttempt = 0;
  private loading: Promise<void> | null = null;
  private generation = 0;

  constructor(
    private readonly name: string,
    private value: T
  ) {}

  /** The current copy. Starts a load in the background when it is missing or old. */
  get(read: () => Promise<T>): T {
    if (Date.now() - this.loadedAt >= RELOAD_MS && this.mayRetry()) void this.load(read);
    return this.value;
  }

  /** Resolves once the copy has loaded, or right away after a recent failed attempt. */
  ensureLoaded(read: () => Promise<T>): Promise<void> {
    if (this.loading) return this.loading;
    if (this.loadedAt !== 0 || !this.mayRetry()) return Promise.resolve();
    return this.load(read);
  }

  /** (Re)load now. Never rejects; does nothing until the database is connected. */
  load(read: () => Promise<T>): Promise<void> {
    if (this.loading) return this.loading;
    if (!isAdapterReady()) return Promise.resolve();
    this.lastAttempt = Date.now();
    this.loading = this.readCurrent(read)
      .catch((err) => log.warn(`Failed to load ${this.name}`, { error: String(err) }))
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  /** Apply a committed write to the copy. A load in flight may predate it and reads again. */
  noteWrite(userId: string, apply: (value: T) => void): void {
    if (userId !== LOCAL_OWNER_ID) return;
    this.generation++;
    apply(this.value);
  }

  private mayRetry(): boolean {
    return Date.now() - this.lastAttempt >= RETRY_MS;
  }

  private async readCurrent(read: () => Promise<T>): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const generation = this.generation;
      const value = await read();
      if (generation !== this.generation) continue;
      this.value = value;
      this.loadedAt = Date.now();
      return;
    }
  }
}
