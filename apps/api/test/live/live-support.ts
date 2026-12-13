import { MemoryBudgetStore } from '../../src/ai/ai-budget-memory-store';
import { AiBudgetReservations } from '../../src/ai/ai-budget-reservations';
import type { AiLease, AiLeaseStore } from '../../src/ai/ai-lease.service';
import { aiCostMicroUsd } from '../../src/ai/ai-pricing';
import type { AiCallRecord, AiFeature, AiOperationUsage, AiSpendScope } from '../../src/ai/ai.types';
import { recordLiveSpend } from './guard';

/** In-memory lease store: the live tests need neither Redis nor a database. */
export class MemoryLeaseStore implements AiLeaseStore {
  private readonly held = new Map<string, string>();
  async acquire(key: string, token: string): Promise<boolean> { if (this.held.has(key)) return false; this.held.set(key, token); return true; }
  async renew(key: string, token: string): Promise<boolean> { return this.held.get(key) === token; }
  async release(key: string, token: string): Promise<void> { if (this.held.get(key) === token) this.held.delete(key); }
  async close(): Promise<void> { this.held.clear(); }
}
export type { AiLease };
/** In-memory budget reservations: the live tests need no Redis either (one process, which is all a live run is). */
export const memoryBudgets = (): AiBudgetReservations => new AiBudgetReservations(new MemoryBudgetStore());

/**
 * Stand-in for `AiUsageService` in live runs: keeps the ledger rows in memory (so `operationUsage` and the pipeline's cost cap
 * work) and feeds every billed call into the shared per-run USD stop (`recordLiveSpend`). OC-04 04b: it has the scoped sums the
 * capture budget checks read (all rows, `{ features }`, one vendor's features), and a row without usage costs its
 * `estimatedCostMicroUsd` (the worst case the client books for a call that may have been billed), as `AiUsageService` does.
 */
export class RecordingUsage {
  readonly rows: (AiCallRecord & { id: string; costMicroUsd: bigint | null })[] = [];

  async monthlySpendMicroUsd(scope?: AiSpendScope): Promise<bigint> {
    return this.sum(this.rows.filter((r) => !scope || scope.features.includes(r.feature)));
  }

  async vendorMonthlySpendMicroUsd(vendorId: string, features: readonly AiFeature[]): Promise<bigint> {
    return this.sum(this.rows.filter((r) => r.vendorId === vendorId && features.includes(r.feature)));
  }

  private sum(rows: readonly { costMicroUsd: bigint | null }[]): bigint { return rows.reduce((n, r) => n + (r.costMicroUsd ?? 0n), 0n); }

  async record(call: AiCallRecord): Promise<string> {
    const costMicroUsd = call.usage ? aiCostMicroUsd(call.model, call.usage) : (call.estimatedCostMicroUsd ?? null);
    const id = `live-${this.rows.length + 1}`;
    this.rows.push({ ...call, id, costMicroUsd });
    recordLiveSpend(costMicroUsd);
    return id;
  }

  async operationUsage(operationId: string): Promise<AiOperationUsage> {
    const rows = this.rows.filter((r) => r.operationId === operationId).map((r) => ({
      feature: r.feature, outcome: r.outcome, inputTokens: r.usage?.inputTokens ?? null, outputTokens: r.usage?.outputTokens ?? null,
      cacheReadTokens: r.usage?.cacheReadTokens ?? null, cacheWriteTokens: r.usage?.cacheWriteTokens ?? null, costMicroUsd: r.costMicroUsd, durationMs: r.durationMs,
      ...(r.issues && r.issues.length > 0 ? { issues: r.issues } : {}),
    }));
    const sum = (pick: (r: (typeof rows)[number]) => number | null) => rows.reduce((n, r) => n + (pick(r) ?? 0), 0);
    return {
      rows, calls: rows.length, inputTokens: sum((r) => r.inputTokens), outputTokens: sum((r) => r.outputTokens),
      cacheReadTokens: sum((r) => r.cacheReadTokens), cacheWriteTokens: sum((r) => r.cacheWriteTokens),
      costMicroUsd: rows.reduce((n, r) => n + (r.costMicroUsd ?? 0n), 0n), durationMs: sum((r) => r.durationMs),
    };
  }
}
