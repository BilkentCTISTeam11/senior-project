import type { MemoryBudgetStore } from '../ai-budget-memory-store';

/**
 * P0 merge: the capture specs used to read and seed the in-process `CaptureReserves` tally. The reserves now live in main's
 * shared ledger (`AiBudgetReservations`); this is the same view over its in-memory stand-in: the live reserves of the capture
 * scopes, and `hold`, which puts another call's reserve in flight as a second API process would.
 */
export function ledgerReserves(store: MemoryBudgetStore) {
  let held = 0;
  const month = () => { const now = new Date(); return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`; };
  return {
    /** The capture scope's live reserves (every capture call in flight). */
    get totalMicroUsd(): bigint { return store.reserved('capture'); },
    /** The build scope's live reserves (`capture-build`, `capture-review`). */
    get buildMicroUsd(): bigint { return store.reserved('capture:build'); },
    get vendorCount(): number { return store.vendorScopes; },
    vendorMicroUsd: (vendorId: string): bigint => store.reserved(`capture:vendor:${vendorId}`),
    /** A reserve of `amount` in flight for `vendorId` in every scope a capture call touches (`build`: also the build scope). */
    async hold(vendorId: string, amount: bigint, build = false): Promise<void> {
      const epochKey = `keyif:ai:budget-epoch:${month()}`;
      const nowMs = Date.now();
      const scopes = ['app', 'capture', `capture:vendor:${vendorId}`, ...(build ? ['capture:build'] : [])];
      held += 1;
      const result = await store.reserve({
        id: `held-${held}`, amount, nowMs, expiresAtMs: nowMs + 600_000, epochKey, epoch: await store.epoch(epochKey),
        scopes: scopes.map((scope) => ({ key: `keyif:ai:budget:${month()}:${scope}`, allowance: BigInt(Number.MAX_SAFE_INTEGER) })),
      });
      if (result !== 'reserved') throw new Error(`ledgerReserves.hold: ${result}`);
    },
  };
}
