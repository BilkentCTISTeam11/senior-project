import { describe, expect, it, vi } from 'vitest';
import { resolveVisibleProduct, type SlugResolverDb } from './slug-redirect';

describe('CV2-17 resolveVisibleProduct (security review L2)', () => {
  it('resolves live slug, else redirect, under the visibility rule in exactly one statement (a miss costs one query)', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([]);
    expect(
      await resolveVisibleProduct({ $queryRaw } as unknown as SlugResolverDb, 'k-se'),
    ).toBeNull();
    expect($queryRaw).toHaveBeenCalledOnce();
    const sql = $queryRaw.mock.calls[0]![0] as { text: string; values: unknown[] };
    expect(sql.text).toMatch(
      /p\.status = 'ACTIVE' AND p\.deleted_at IS NULL AND p\.taken_down_at IS NULL AND v\.status = 'APPROVED'/,
    );
    // S5: test listings and test vendors are not public either.
    expect(sql.text).toMatch(/AND p\.is_test_listing = false AND v\.is_test = false/);
    expect(sql.text).toMatch(
      /p\.slug = \$1\s+OR \(NOT EXISTS \(SELECT 1 FROM products l WHERE l\.slug = \$2\)/,
    );
    expect(sql.text).toMatch(/product_slug_redirects r WHERE r\.old_slug = \$3/);
    expect(sql.values).toEqual(['k-se', 'k-se', 'k-se']);
  });
  it('returns the canonical id, slug and name of a hit', async () => {
    const row = { id: 'p1', slug: 'kase', name: 'Kâse' };
    const $queryRaw = vi.fn().mockResolvedValue([row]);
    expect(await resolveVisibleProduct({ $queryRaw } as unknown as SlugResolverDb, 'k-se')).toEqual(
      row,
    );
  });
});
