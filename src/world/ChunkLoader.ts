export interface ChunkLoadRequest<T> {
  key: string;
  priority: number; // smaller = higher priority
  loader: (signal: AbortSignal) => Promise<T>;
}

interface InternalTask<T> {
  key: string;
  priority: number;
  loader: (signal: AbortSignal) => Promise<T>;
  controller: AbortController;
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  started: boolean;
  cancelled: boolean;
}

/**
 * Bounded concurrent async chunk loader with request deduplication,
 * movement-direction priority ordering, cancellation, and LRU caching.
 */
export class ChunkLoader<T> {
  private readonly maxConcurrency: number;
  private readonly maxCacheEntries: number;
  private readonly cache = new Map<string, T>();
  private readonly inFlight = new Map<string, InternalTask<T>>();
  private readonly queue: InternalTask<T>[] = [];
  private activeCount = 0;

  constructor(maxConcurrency = 3, maxCacheEntries = 64) {
    this.maxConcurrency = Math.max(1, maxConcurrency);
    this.maxCacheEntries = Math.max(1, maxCacheEntries);
  }

  get cachedCount(): number {
    return this.cache.size;
  }

  get pendingCount(): number {
    return this.inFlight.size;
  }

  hasCached(key: string): boolean {
    return this.cache.has(key);
  }

  getCached(key: string): T | undefined {
    const val = this.cache.get(key);
    if (val !== undefined) {
      // refresh LRU position
      this.cache.delete(key);
      this.cache.set(key, val);
    }
    return val;
  }

  load(req: ChunkLoadRequest<T>): Promise<T> {
    const cached = this.getCached(req.key);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }
    const existing = this.inFlight.get(req.key);
    if (existing) {
      if (!existing.started) {
        existing.priority = Math.min(existing.priority, req.priority);
        this.sortQueue();
      }
      return existing.promise;
    }

    let resolve!: (value: T) => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    const task: InternalTask<T> = {
      key: req.key,
      priority: req.priority,
      loader: req.loader,
      controller: new AbortController(),
      promise,
      resolve,
      reject,
      started: false,
      cancelled: false,
    };
    this.inFlight.set(req.key, task);
    this.queue.push(task);
    this.sortQueue();
    this.pump();
    return promise;
  }

  cancel(key: string): void {
    const task = this.inFlight.get(key);
    if (!task) return;
    task.cancelled = true;
    task.controller.abort();
    this.inFlight.delete(key);
    const qIdx = this.queue.indexOf(task);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
    }
    task.reject(new DOMException(`Chunk request cancelled: ${key}`, 'AbortError'));
  }

  cancelAll(): void {
    for (const key of Array.from(this.inFlight.keys())) {
      this.cancel(key);
    }
  }

  clearCache(): void {
    this.cache.clear();
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => a.priority - b.priority);
  }

  private putCache(key: string, value: T): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, value);
    while (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const task = this.queue.shift()!;
      if (task.cancelled) continue;
      task.started = true;
      this.activeCount++;
      task
        .loader(task.controller.signal)
        .then((result) => {
          if (!task.cancelled) {
            this.putCache(task.key, result);
            this.inFlight.delete(task.key);
            task.resolve(result);
          }
        })
        .catch((err) => {
          if (!task.cancelled) {
            this.inFlight.delete(task.key);
            task.reject(err);
          }
        })
        .finally(() => {
          this.activeCount--;
          this.pump();
        });
    }
  }
}
