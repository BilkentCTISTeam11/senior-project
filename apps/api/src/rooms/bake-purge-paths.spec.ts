import { describe, expect, it, vi } from 'vitest';
import { HomeDesignsService } from '../home-designs/home-designs.service';
import { RoomsService } from './rooms.service';

/** S9 audit: every path that soft-deletes designs also removes their S7-03 bake objects. */
describe('S9: bake purge on room removal (delete and P3-4d merge share afterRoomRemoved)', () => {
  it('purges the bakes of the room soft-deleted designs only (a design moved to A stays live and keeps its bakes)', async () => {
    const findMany = vi.fn(async () => [{ id: 'd1' }, { id: 'd2' }]);
    const purgeForDesignIds = vi.fn(async () => undefined);
    const service = Object.create(RoomsService.prototype) as RoomsService;
    Object.assign(service, {
      prisma: { design: { findMany } },
      objectCrops: { purgeRoomBestEffort: vi.fn(async () => undefined) },
      bakes: { purgeForDesignIds },
    });
    await service.afterRoomRemoved('u1', 'r1', { purgeObjectData: false }); // the merge passes false
    expect(findMany).toHaveBeenCalledWith({ where: { roomId: 'r1', userId: 'u1', deletedAt: { not: null } }, select: { id: true } });
    expect(purgeForDesignIds).toHaveBeenCalledWith(['d1', 'd2']);
  });
});

describe('S9: bake purge on home design set removal', () => {
  it('purges the members it soft-deleted, after the transaction', async () => {
    const order: string[] = [];
    const tx = {
      design: {
        findMany: vi.fn(async () => [{ id: 'm1' }, { id: 'm2' }]),
        updateMany: vi.fn(async () => { order.push('soft-delete'); return { count: 2 }; }),
      },
      homeDesign: { update: vi.fn(async () => ({})) },
    };
    const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => { const r = await fn(tx); order.push('commit'); return r; }) };
    const purgeForDesignIds = vi.fn(async () => { order.push('purge'); });
    const service = new HomeDesignsService(prisma as never, {} as never, {} as never, {} as never, {} as never, { purgeForDesignIds } as never);
    vi.spyOn(service as unknown as { lockSet: () => Promise<void> }, 'lockSet').mockResolvedValue(undefined);

    await service.remove('u1', 'set1');
    expect(tx.design.findMany).toHaveBeenCalledWith({ where: { homeDesignId: 'set1', deletedAt: null }, select: { id: true } });
    expect(purgeForDesignIds).toHaveBeenCalledWith(['m1', 'm2']);
    expect(order).toEqual(['soft-delete', 'commit', 'purge']);
  });
});
