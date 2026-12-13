import type { AiBudgetStore, AiBudgetStoreReserve, AiBudgetStoreResult } from './ai-budget-reservations';

/**
 * In-memory stand-in for `RedisBudgetStore` with the same script semantics (stale-epoch check, pruning of expired entries, sum of
 * the OTHER live reserves per scope, all-or-none write, epoch bump on release and shrink). For tests and offline harnesses only:
 * it covers one process, which is exactly what the Redis store exists to go beyond. Every method body runs synchronously, which
 * is what makes each one atomic here, as a Lua script is in Redis.
 */
export class MemoryBudgetStore implements AiBudgetStore {
  private readonly scopes = new Map<string, Map<string, { amount: bigint; expiresAtMs: number }>>();
  private readonly epochs = new Map<string, number>();

  async epoch(epochKey: string): Promise<string> {
    return String(this.epochs.get(epochKey) ?? 0);
  }

  async reserve(request: AiBudgetStoreReserve): Promise<AiBudgetStoreResult> {
    if (String(this.epochs.get(request.epochKey) ?? 0) !== request.epoch) return 'stale';
    let previous = 0n;
    for (const { key, allowance } of request.scopes) {
      const entries = this.scopes.get(key) ?? new Map();
      let others = 0n;
      for (const [id, entry] of entries) {
        if (entry.expiresAtMs <= request.nowMs) entries.delete(id);
        else if (id === request.id) previous = previous > entry.amount ? previous : entry.amount;
        else others += entry.amount;
      }
      if (entries.size === 0) this.scopes.delete(key);
      if (others > allowance) return 'refused';
    }
    for (const { key } of request.scopes) {
      const entries = this.scopes.get(key) ?? new Map();
      entries.set(request.id, { amount: request.amount, expiresAtMs: request.expiresAtMs });
      this.scopes.set(key, entries);
    }
    if (previous > request.amount) this.bump(request.epochKey);
    return 'reserved';
  }

  async release(epochKey: string, keys: readonly string[], id: string): Promise<void> {
    for (const key of keys) {
      const entries = this.scopes.get(key);
      entries?.delete(id);
      if (entries?.size === 0) this.scopes.delete(key);
    }
    this.bump(epochKey);
  }

  async held(keys: readonly string[], nowMs: number): Promise<bigint[]> {
    return keys.map((key) => {
      let sum = 0n;
      for (const entry of this.scopes.get(key)?.values() ?? []) if (entry.expiresAtMs > nowMs) sum += entry.amount;
      return sum;
    });
  }

  async close(): Promise<void> {
    this.scopes.clear();
  }

  /** Test helper: the live reserves, micro-USD, summed over every month's key of the scope named `scope` (e.g. `app`). */
  reserved(scope: string, nowMs: number = Date.now()): bigint {
    let total = 0n;
    for (const [key, entries] of this.scopes) {
      if (!key.endsWith(`:${scope}`)) continue;
      for (const entry of entries.values()) if (entry.expiresAtMs > nowMs) total += entry.amount;
    }
    return total;
  }

  /** Test helper: how many distinct `capture:vendor:*` scopes hold a reserve. */
  get vendorScopes(): number {
    return [...this.scopes.keys()].filter((key) => key.includes(':capture:vendor:')).length;
  }

  private bump(epochKey: string): void {
    this.epochs.set(epochKey, (this.epochs.get(epochKey) ?? 0) + 1);
  }
}
