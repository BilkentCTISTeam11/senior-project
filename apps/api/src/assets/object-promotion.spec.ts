import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client';
import { lockObjectProduct, PromotionTargetError, setCurrent } from './object-promotion';

describe('transaction-only object promotion helpers', () => {
  it.each([{ rows: [] }, { rows: [{ kind: 'SURFACE' }] }])('fails a missing/unsupported locked product $rows', async ({ rows }) => {
    const raw = vi.fn().mockResolvedValue(rows);
    expect(await lockObjectProduct({ $queryRaw: raw } as unknown as Prisma.TransactionClient, 'p')).toBe(false);
    expect(raw.mock.calls[0]![0].join('?').replace(/\s+/g, ' ').trim()).toBe('SELECT kind FROM products WHERE id = ? FOR UPDATE');
  });
  it('clears only siblings then sets only the supplied tuple and requires exactly one target', async () => {
    for (const count of [0, 2]) {
      const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count });
      await expect(setCurrent({ asset3D: { updateMany } } as unknown as Prisma.TransactionClient, 'p', 'a')).rejects.toBeInstanceOf(PromotionTargetError);
      expect(updateMany.mock.calls).toEqual([
        [{ where: { productId: 'p', id: { not: 'a' } }, data: { isCurrent: false } }],
        [{ where: { id: 'a', productId: 'p' }, data: { isCurrent: true } }],
      ]);
    }
  });
});
