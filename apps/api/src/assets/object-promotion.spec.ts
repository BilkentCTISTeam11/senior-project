import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client';
import { assertDrapePreserved, assertNotDrapeProduct, lockObjectProduct, PromotionTargetError, setCurrent } from './object-promotion';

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

describe('CV2-24 4c drape metadata is never lost by a promotion', () => {
  const tx = (row: { current_has_drape: boolean; target_has_drape: boolean } | undefined) =>
    ({ $queryRaw: vi.fn().mockResolvedValue(row ? [row] : []) }) as unknown as Prisma.TransactionClient;
  it('refuses replacing a drape asset by one without drape metadata (409 ASSET_DRAPE_METADATA)', async () => {
    await expect(assertDrapePreserved(tx({ current_has_drape: true, target_has_drape: false }), 'p', 'a')).rejects.toMatchObject({
      status: 409,
      response: { code: 'ASSET_DRAPE_METADATA' },
    });
  });
  it.each([
    [{ current_has_drape: true, target_has_drape: true }],
    [{ current_has_drape: false, target_has_drape: false }],
    [{ current_has_drape: false, target_has_drape: true }],
    [undefined],
  ])('allows %j', async (row) => {
    await expect(assertDrapePreserved(tx(row), 'p', 'a')).resolves.toBeUndefined();
  });
  it('reads the product-scoped state in one statement', async () => {
    const t = tx({ current_has_drape: false, target_has_drape: false });
    await assertDrapePreserved(t, 'prod', 'asset');
    const call = (t.$queryRaw as unknown as { mock: { calls: [TemplateStringsArray, ...unknown[]][] } }).mock.calls[0]!;
    const sql = call[0].join('?').replace(/\s+/g, ' ');
    expect(sql).toContain('drape_version IS NOT NULL');
    expect(sql).toContain('is_current');
    expect(call.slice(1)).toEqual(['prod', 'asset', 'prod', 'asset']);
  });
  it('refuses a new vendor/parametric/delivery version on a product whose current asset has drape', async () => {
    const count = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await expect(assertNotDrapeProduct({ asset3D: { count } }, 'p')).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_DRAPE_METADATA' } });
    await expect(assertNotDrapeProduct({ asset3D: { count } }, 'p')).resolves.toBeUndefined();
    expect(count).toHaveBeenCalledWith({ where: { productId: 'p', isCurrent: true, drapeVersion: { not: null } } });
  });
});
