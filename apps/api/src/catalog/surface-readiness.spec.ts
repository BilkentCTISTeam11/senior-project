import { describe, expect, it, vi } from 'vitest';
import { assertKindUnchanged, surfaceSpecSchema } from './surface-spec';
import { assertSurfaceReady, surfaceCategoryEligible, surfaceCategoryEligibleSql, surfaceReadiness } from './surface-readiness';

const spec = { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1, colorMapUrl: 'https://example.test/c.jpg' };
const ready = { spec, price: 180, categoryEligible: true, active: true };

describe('CV2-03r surface readiness', () => {
  it('passes a complete published finish and reports nothing', () => {
    expect(surfaceReadiness(ready)).toEqual({ ok: true, failures: [] });
  });

  it.each([
    ['spec', { ...ready, spec: { ...spec, colorMapUrl: null } }, 'SURFACE_SPEC_INVALID', 'colorMapUrl'],
    ['spec range', { ...ready, spec: { ...spec, repeatWidth: 9 } }, 'SURFACE_SPEC_INVALID', 'repeatWidth'],
    ['price', { ...ready, price: 0 }, 'SURFACE_PRICE_INVALID', 'price'],
    ['category', { ...ready, categoryEligible: false }, 'SURFACE_CATEGORY_INVALID', 'categoryId'],
  ])('refuses a bad %s with its own code and field', (_label, input, code, field) => {
    expect(surfaceReadiness(input).failures[0]).toMatchObject({ code, field });
    expect(() => assertSurfaceReady(input)).toThrow(expect.objectContaining({ response: expect.objectContaining({ code, field }) }));
  });

  it('a draft may lack the colour map, and reports spec, price and category in the order a vendor fixes them', () => {
    expect(surfaceReadiness({ ...ready, spec: { ...spec, colorMapUrl: null }, active: false })).toEqual({ ok: true, failures: [] });
    const all = surfaceReadiness({ spec: undefined, price: 0, categoryEligible: false, active: true });
    expect(all.failures.map((f) => f.code)).toEqual(['SURFACE_SPEC_INVALID', 'SURFACE_PRICE_INVALID', 'SURFACE_CATEGORY_INVALID']);
  });

  it('judges the category in one statement: active leaf, active chain, the surface root strictly above', async () => {
    const sql = surfaceCategoryEligibleSql({ strings: ['$1'], values: [] } as never);
    expect(sql.text).toContain('WITH RECURSIVE');
    expect(sql.text).toContain("status = 'ACTIVE'");
    expect(sql.values).toContain('yuzey-malzemeleri');
    const db = { $queryRaw: vi.fn().mockResolvedValueOnce([{ ok: true }]).mockResolvedValueOnce([{ ok: false }]).mockResolvedValueOnce([]) };
    expect(await surfaceCategoryEligible(db as never, 'a')).toBe(true);
    expect(await surfaceCategoryEligible(db as never, 'b')).toBe(false);
    expect(await surfaceCategoryEligible(db as never, 'c')).toBe(false);
  });
});

describe('CV2-03r guard parity helpers', () => {
  it('refuses duplicate targets with the field before the database does (surface_spec_targets_valid)', () => {
    const result = surfaceSpecSchema.safeParse({ ...spec, targets: ['FLOOR', 'FLOOR'] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['targets']);
    expect(surfaceSpecSchema.safeParse({ ...spec, targets: ['FLOOR', 'WALL', 'CEILING'] }).success).toBe(true);
  });

  it('keeps the kind fixed: another kind is a 400, the same kind is a no-op (products_kind_immutable)', () => {
    expect(() => assertKindUnchanged({ kind: 'SURFACE' }, { kind: 'OBJECT' })).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ code: 'PRODUCT_KIND_IMMUTABLE' }) }),
    );
    expect(() => assertKindUnchanged({ kind: 'SURFACE' }, { kind: 'SURFACE' })).not.toThrow();
    expect(() => assertKindUnchanged({ kind: 'OBJECT' }, {})).not.toThrow();
  });
});
