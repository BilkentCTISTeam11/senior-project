import { describe, expect, it, vi } from 'vitest';
import { RECENT_READ_TIMEOUT_MS, RECENT_DAYS, RECENT_RECEIPTS, recentFullRoomProductIds, type ReceiptReader } from './recent-picks';

describe('RD-3 recent picks', () => {
  const NOW = Date.UTC(2026, 11, 11);
  const reader = (rows: { proposalJson: unknown }[]) => {
    const findMany = vi.fn(async (_args: Parameters<ReceiptReader['aiProposalReceipt']['findMany']>[0]) => rows);
    return { db: { aiProposalReceipt: { findMany } } as ReceiptReader, findMany };
  };

  it('reads a bounded window filtered on the design and FULL_ROOM, newest first (no new index)', async () => {
    const { db, findMany } = reader([]);
    await recentFullRoomProductIds(db, 'u1', 'd1', () => NOW);
    const args = findMany.mock.calls[0]![0] as unknown as { where: { userId: string; createdAt: { gte: Date }; AND: unknown }; orderBy: unknown; take: number; select: unknown };
    expect(args.take).toBe(RECENT_RECEIPTS);
    expect(args.orderBy).toEqual({ createdAt: 'desc' });
    expect(args.where.userId).toBe('u1');
    expect(args.where.createdAt.gte.getTime()).toBe(NOW - RECENT_DAYS * 24 * 3600 * 1000);
    expect(args.where.AND).toEqual([{ proposalJson: { path: ['designId'], equals: 'd1' } }, { proposalJson: { path: ['mode'], equals: 'FULL_ROOM' } }]);
    expect(args.select).toEqual({ proposalJson: true });
  });

  it('collects distinct slot product ids and skips unreadable rows', async () => {
    const { db } = reader([
      { proposalJson: { slots: [{ productId: 'p1' }, { productId: null }, { productId: 'p2' }, 5, null] } },
      { proposalJson: { slots: [{ productId: 'p1' }, { productId: 'p3' }] } },
      { proposalJson: null }, { proposalJson: { slots: 'x' } }, { proposalJson: {} },
    ]);
    expect(await recentFullRoomProductIds(db, 'u', 'd', () => NOW)).toEqual(['p1', 'p2', 'p3']);
  });

  it('a slow read falls back to none after the timeout', async () => {
    vi.useFakeTimers();
    try {
      const db = { aiProposalReceipt: { findMany: () => new Promise<{ proposalJson: unknown }[]>(() => undefined) } } as ReceiptReader;
      const pending = recentFullRoomProductIds(db, 'u', 'd', () => NOW);
      await vi.advanceTimersByTimeAsync(RECENT_READ_TIMEOUT_MS);
      expect(await pending).toEqual([]);
      expect(RECENT_READ_TIMEOUT_MS).toBe(300);
    } finally { vi.useRealTimers(); }
  });
});
