/**
 * A per-process, size-capped (oldest first out) cache with in-flight de-duplication, shared by the footprint cache and the home
 * area cache (P3-8a §5.1, Rev 3 R3-4). The key always carries the version of what it caches (`home.updatedAt`), so a stale entry
 * is never served, only left to age out. Production runs one API container; with more, each keeps its own, which stays correct
 * because the key carries the version.
 */
export class SizeCappedCache<V> {
  private readonly map = new Map<string, V>();
  private readonly inflight = new Map<string, Promise<V>>();
  hits = 0;
  misses = 0;

  constructor(private readonly max: number) {}

  get size(): number {
    return this.map.size;
  }

  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (hit === undefined) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    this.map.delete(key); // refresh: the most recently used goes last
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }

  clear(): void {
    this.map.clear();
    this.inflight.clear();
  }

  /**
   * Cached value, or computed once with `compute` and stored. Callers asking for a key while it is being computed share that one
   * compute; a failed compute is not cached, and every waiter sees the error.
   */
  async getOrCompute(key: string, compute: () => Promise<V>): Promise<V> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const running = this.inflight.get(key);
    if (running) return running;
    const promise = compute().then(
      (value) => {
        this.set(key, value);
        this.inflight.delete(key);
        return value;
      },
      (error: unknown) => {
        this.inflight.delete(key);
        throw error;
      },
    );
    this.inflight.set(key, promise);
    return promise;
  }
}

/** Lets the event loop run other requests between two CPU-heavy computes (once per home, R3-4). */
export const yieldToLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
