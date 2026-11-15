import { describe, expect, it, vi } from 'vitest';
import { boundsAgree, makeCatalogueReader } from './catalogue.js';

describe('boundsAgree (the reference gate: product size vs the validated GLB bounds within 5 %)', () => {
  it('accepts within 5 %, rejects beyond, and keeps a product whose asset has no measured bounds', () => {
    expect(boundsAgree([1, 1, 1], [1, 1, 1])).toBe(true);
    expect(boundsAgree([1.04, 1, 0.96], [1, 1, 1])).toBe(true);
    expect(boundsAgree([1.06, 1, 1], [1, 1, 1])).toBe(false);
    expect(boundsAgree([1, 1, 1], [null, 1, 1])).toBe(true);
    expect(boundsAgree([1, 1, 1], [0, 1, 1])).toBe(true);
    expect(boundsAgree([NaN, 1, 1], [1, 1, 1])).toBe(false);
  });
});

describe('S6: a product whose declared size disagrees with its GLB bounds', () => {
  const load = async (product: Record<string, unknown>) => {
    const db = { query: vi.fn(async (sql: string) => ({ rows: sql.includes('FROM products p') ? [{ id: 'p', anchor: 'FLOOR', slug: 'kanepe', updated_at: new Date(1), family_id: null, ...product }] : [], rowCount: 0 })) };
    return makeCatalogueReader(db as never, { model: 'm', revision: 'r' }).load(() => new Set(['kanepe']));
  };
  it('is scored with the GLB bounds, counted, and never silently dropped (a 1.9 m GLB sofa declared 2.28 m)', async () => {
    const data = await load({ width: 2.28, height: 0.85, depth: 0.95, bounds_width: 1.9, bounds_height: 0.85, bounds_depth: 0.95 });
    expect(data.products).toEqual([{ productId: 'p', slug: 'kanepe', familyId: null, dims: [1.9, 0.85, 0.95], anchor: 'FLOOR', boundsOk: true, dimsFromGlb: true }]);
    expect(data.boundsMismatch).toBe(1);
  });
  it('keeps the declared size when it agrees within 5 % or when the asset has no measured bounds; a broken declared size is replaced by the GLB bounds', async () => {
    const agree = await load({ width: 1.95, height: 0.85, depth: 0.95, bounds_width: 1.9, bounds_height: 0.85, bounds_depth: 0.95 });
    expect(agree.products[0]).toMatchObject({ dims: [1.95, 0.85, 0.95], boundsOk: true });
    expect(agree.products[0]!.dimsFromGlb).toBeUndefined();
    const unmeasured = await load({ width: 2.28, height: 0.85, depth: 0.95, bounds_width: null, bounds_height: null, bounds_depth: null });
    expect(unmeasured.products[0]).toMatchObject({ dims: [2.28, 0.85, 0.95], boundsOk: true });
    expect(unmeasured.boundsMismatch).toBe(0);
    const broken = await load({ width: 0, height: 0.85, depth: 0.95, bounds_width: 1.9, bounds_height: 0.85, bounds_depth: 0.95 });
    expect(broken.products[0]).toMatchObject({ dims: [1.9, 0.85, 0.95], dimsFromGlb: true });
  });
});

describe('catalogue reader', () => {
  it('asks for the slugs the room needs, parameterised, and maps rows to products with the bounds gate', async () => {
    const rows: Record<string, unknown[]> = {
      'FROM categories child': [{ parent: 'koltuk', child: 'berjer' }],
      'FROM products p': [
        { id: 'p1', width: 0.5, height: 0.9, depth: 0.5, anchor: 'FLOOR', slug: 'sandalye', updated_at: new Date(1000), bounds_width: 0.5, bounds_height: 0.9, bounds_depth: 0.5, family_id: 'f' },
        { id: 'p2', width: 1, height: 1, depth: 1, anchor: 'FLOOR', slug: 'sandalye', updated_at: new Date(2000), bounds_width: 2, bounds_height: 1, bounds_depth: 1, family_id: null },
      ],
      'FROM product_images pi': [{ product_id: 'p1', lab: [50, 1, 2] }, { product_id: 'p2', lab: null }],
      'FROM proxy_mesh_templates': [],
      'count(*)': [{ n: '7' }],
    };
    const db = { query: vi.fn(async (sql: string) => ({ rows: Object.entries(rows).find(([k]) => sql.includes(k))?.[1] ?? [], rowCount: 0 })) };
    const reader = makeCatalogueReader(db as never, { model: 'siglip2-base', revision: 'rev' });
    const data = await reader.load((children) => new Set(['sandalye', ...(children.get('koltuk') ?? [])]));
    expect(data.products).toEqual([
      { productId: 'p1', slug: 'sandalye', familyId: 'f', dims: [0.5, 0.9, 0.5], anchor: 'FLOOR', boundsOk: true },
      // S6 (audit 2026-11-15): the declared 1 m disagrees with the validated GLB's 2 m width: not dropped, scored with the GLB bounds
      { productId: 'p2', slug: 'sandalye', familyId: null, dims: [2, 1, 1], anchor: 'FLOOR', boundsOk: true, dimsFromGlb: true },
    ]);
    expect(data.boundsMismatch).toBe(1);
    expect(data.colours).toEqual(new Map([['p1', [50, 1, 2]]]));
    expect(data.version).toBe('2000.2.7');
    const productCall = db.query.mock.calls.find(([sql]) => String(sql).includes('FROM products p'))!;
    expect(productCall[1]).toEqual([['sandalye', 'berjer']]);
    expect(String(productCall[0])).toMatch(/taken_down_at IS NULL/);
    expect(String(productCall[0])).toMatch(/vp\.status = 'APPROVED'/);
  });
  it('reads no products at all for a room with no category to match, and an empty gallery for no ids', async () => {
    const db = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) };
    const reader = makeCatalogueReader(db as never, { model: 'm', revision: 'r' });
    expect((await reader.load(() => new Set())).products).toEqual([]);
    expect(db.query.mock.calls.some(([sql]) => String(sql).includes('FROM products p'))).toBe(false);
    expect((await reader.gallery([], 'm', 'r')).size).toBe(0);
  });
  it('opening products: kapi and pencere with their children, joined to the 1:1 spec, mapped to the engine spec; a bad type or size is dropped', async () => {
    const rows: Record<string, unknown[]> = {
      'FROM categories child': [{ parent: 'kapi', child: 'ic-kapi' }, { parent: 'koltuk', child: 'berjer' }],
      'FROM products p': [
        { id: 'd1', width: 0.9, height: 2.1, opening_type: 'DOOR', operation: 'SLIDING', clear_width: 0.8, clear_height: 2, sill_height: null, stack_hint: 'RIGHT', slide_mode: 'SURFACE' },
        { id: 'w1', width: 1.2, height: 1.2, opening_type: 'WINDOW', operation: 'FIXED', clear_width: null, clear_height: null, sill_height: 0.9, stack_hint: 'UP', slide_mode: 'odd' },
        { id: 'x', width: 0, height: 1, opening_type: 'DOOR', operation: 'SINGLE_LEAF', clear_width: null, clear_height: null, sill_height: null, stack_hint: null, slide_mode: null },
      ],
    };
    const db = { query: vi.fn(async (sql: string) => ({ rows: Object.entries(rows).find(([k]) => sql.includes(k))?.[1] ?? [], rowCount: 0 })) };
    const products = await makeCatalogueReader(db as never, { model: 'm', revision: 'r' }).openingProducts!();
    expect(products).toEqual([
      { productId: 'd1', width: 0.9, height: 2.1, spec: { openingType: 'DOOR', operation: 'SLIDING', clearWidth: 0.8, clearHeight: 2, sillHeight: null, stackHint: 'RIGHT', slideMode: 'SURFACE' } },
      { productId: 'w1', width: 1.2, height: 1.2, spec: { openingType: 'WINDOW', operation: 'FIXED', clearWidth: null, clearHeight: null, sillHeight: 0.9, stackHint: null, slideMode: null } },
    ]);
    const call = db.query.mock.calls.find(([sql]) => String(sql).includes('product_opening_specs'))!;
    expect(call[1]).toEqual([['kapi', 'pencere', 'ic-kapi']]);
    expect(String(call[0])).toMatch(/vp\.status = 'APPROVED'/);
  });
});
