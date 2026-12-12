import { describe, expect, it } from 'vitest';
import { allocateClaimRefund } from './claim-settlement-preparation';

const line = (id: string, grossMinor: bigint) => ({ orderLineId: id, transactionId: `tx-${id}`, grossMinor });
const byId = (lines: ReturnType<typeof allocateClaimRefund>) => Object.fromEntries(lines!.map(({ orderLineId, amountMinor }) => [orderLineId, amountMinor]));

describe('allocateClaimRefund', () => {
  it('gives the last kuruş to the largest remainder and breaks ties by line ID', () => {
    const lines = [line('b', 100n), line('a', 100n), line('c', 10n)];
    expect(byId(allocateClaimRefund(lines, 1n))).toEqual({ a: 1n });
    expect(byId(allocateClaimRefund(lines, 50n))).toEqual({ a: 24n, b: 24n, c: 2n });
    expect(byId(allocateClaimRefund([...lines].reverse(), 1n))).toEqual({ a: 1n });
  });

  it('keeps full and large partial amounts exact without a floating-point conversion', () => {
    const lines = [line('a', 3_000_000_000_000_000_001n), line('b', 2n)];
    expect(byId(allocateClaimRefund(lines, 3_000_000_000_000_000_003n))).toEqual({ a: 3_000_000_000_000_000_001n, b: 2n });
    expect(byId(allocateClaimRefund(lines, 3_000_000_000_000_000_002n))).toEqual({ a: 3_000_000_000_000_000_000n, b: 2n });
  });

  it('rejects impossible allocations and duplicated line or transaction identity', () => {
    const sample = line('a', 1n);
    expect(allocateClaimRefund([], 1n)).toBeNull();
    expect(allocateClaimRefund([sample], 0n)).toBeNull();
    expect(allocateClaimRefund([sample], 2n)).toBeNull();
    expect(allocateClaimRefund([sample, line('b', -1n)], 1n)).toBeNull();
    expect(allocateClaimRefund([sample, sample], 1n)).toBeNull();
    expect(allocateClaimRefund([sample, { ...sample, orderLineId: 'b' }], 1n)).toBeNull();
  });
});
