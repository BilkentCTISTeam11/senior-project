import { describe, expect, it } from 'vitest';
import { CONTENTS_ETAG_VERSION } from '../homes/homes.contents';
import type { CostSummary } from '@keyif/scene-engine';
import { HOME_DESIGN_CONTENTS_ETAG_VERSION, HOME_DESIGN_LIMITS, homeDesignContentsEtag, mergeCosts, newestPerRoom, type SetContentsSpaceRow } from './home-designs.rules';

const row = (over: Partial<SetContentsSpaceRow> = {}): SetContentsSpaceRow => ({
  spaceId: 's1', roomId: 'r1', roomUpdatedAt: '2026-11-16 10:00:00.123456', memberId: 'd1', memberVersion: 2, memberUpdatedAt: '2026-11-16 10:05:00.000001', ...over,
});

describe('home design set rules', () => {
  it('allows 5 live sets per home', () => expect(HOME_DESIGN_LIMITS.setsPerHome).toBe(5));

  it('the contents ETag has its own recipe version, distinct from GET /homes/:id/contents', () => {
    expect(HOME_DESIGN_CONTENTS_ETAG_VERSION).not.toBe(CONTENTS_ETAG_VERSION);
    expect(CONTENTS_ETAG_VERSION).toBe('v1'); // the home route is unchanged by P3-7
  });

  it('the ETag is a quoted 32-hex tag, stable for equal input and independent of the row order', () => {
    const a = row();
    const b = row({ spaceId: 's2', roomId: 'r2' });
    const tag = homeDesignContentsEtag('set', 'lvl', [a, b]);
    expect(tag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(homeDesignContentsEtag('set', 'lvl', [b, a])).toBe(tag);
  });

  it.each([
    ['the set id', () => homeDesignContentsEtag('other', 'lvl', [row()])],
    ['the level id', () => homeDesignContentsEtag('set', 'other', [row()])],
    ['the member version', () => homeDesignContentsEtag('set', 'lvl', [row({ memberVersion: 3 })])],
    ['the member updated_at', () => homeDesignContentsEtag('set', 'lvl', [row({ memberUpdatedAt: '2026-11-16 10:05:00.000002' })])],
    ['the member id', () => homeDesignContentsEtag('set', 'lvl', [row({ memberId: 'd2' })])],
    ['the room updated_at', () => homeDesignContentsEtag('set', 'lvl', [row({ roomUpdatedAt: '2026-11-16 10:00:00.123457' })])],
    ['the newest product update (a vendor size change)', () => homeDesignContentsEtag('set', 'lvl', [row()], '2026-11-16 11:00:00.000001')],
    ['a member appearing', () => homeDesignContentsEtag('set', 'lvl', [row({ memberId: null, memberVersion: null, memberUpdatedAt: null })])],
  ])('the ETag moves with %s', (_label, other) => {
    expect(other()).not.toBe(homeDesignContentsEtag('set', 'lvl', [row()]));
  });

  it('newestPerRoom keeps the first (newest) row of each room, in order', () => {
    const rows = [{ id: 'a', roomId: 'r1' }, { id: 'b', roomId: 'r2' }, { id: 'c', roomId: 'r1' }, { id: 'd', roomId: 'r3' }];
    expect(newestPerRoom(rows).map((r) => r.id)).toEqual(['a', 'b', 'd']);
    expect(newestPerRoom([])).toEqual([]);
  });
});

describe('mergeCosts', () => {
  const cost = (over: Partial<CostSummary> = {}): CostSummary => ({ currency: 'TRY', surfaceLines: [], lines: [], configuredLines: [], runLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [], ...over });
  const line = (itemId: string, productId: string, unitPrice: number) => ({ itemId, productId, name: productId, variantName: null, unitPrice, vendorId: 'v1' });
  const vendor = (itemCount: number, subtotal: number) => ({ vendorId: 'v1', vendorSlug: 'v', companyName: 'V', itemCount, subtotal });
  const surface = (total: number, area: number) => ({ target: 'FLOOR' as const, wallIndexes: [], productId: 'f', name: 'f', variantName: null, area, quantity: area, unit: 'M2' as const, unitPrice: 10, total, vendorId: 'v1' });
  const input = (roomId: string, c: CostSummary) => ({ roomId, spaceId: `s-${roomId}`, designId: `d-${roomId}`, cost: c });

  it('is the sum of the rooms’ own totals, with vendors, product lines and finish lines merged and a room list kept', () => {
    const a = cost({ total: 250.1, itemCount: 2, lines: [line('i1', 'p', 100), line('i2', 'p', 100.05)], vendors: [vendor(2, 200.05)], surfaceLines: [surface(50.05, 5)] });
    const b = cost({ total: 110.05, itemCount: 1, lines: [line('i3', 'p', 100)], vendors: [vendor(1, 100)], surfaceLines: [surface(10.05, 1)], unpriced: ['x'] });
    const m = mergeCosts([input('r1', a), input('r2', b)]);
    expect(m.total).toBe(360.15);
    expect(m.itemCount).toBe(3);
    expect(m.vendors).toEqual([vendor(3, 300.05)]);
    expect(m.lines).toEqual([{ productId: 'p', name: 'p', variantName: null, vendorId: 'v1', unitPrice: 100, quantity: 3, subtotal: 300.05, roomIds: ['r1', 'r2'] }]);
    expect(m.surfaceLines).toEqual([{ target: 'FLOOR', productId: 'f', name: 'f', variantName: null, vendorId: 'v1', unit: 'M2', unitPrice: 10, area: 6, quantity: 6, total: 60.1, roomIds: ['r1', 'r2'] }]);
    expect(m.unpriced).toEqual(['x']);
  });

  it('lists configured and run lines with their room and an empty input costs zero', () => {
    const configured = { itemId: 'c', productId: 'p', name: 'n', lineId: 'l', moduleType: 'BASE', width: 0.6, height: 0.7, depth: 0.5, templateRev: 1 };
    const run = { runId: 'run', kind: 'KITCHEN' } as never;
    const m = mergeCosts([input('r1', cost({ configuredLines: [configured], runLines: [run] }))]);
    expect(m.configuredLines).toEqual([{ ...configured, roomId: 'r1' }]);
    expect(m.runLines).toEqual([{ runId: 'run', kind: 'KITCHEN', roomId: 'r1' }]);
    expect(mergeCosts([])).toMatchObject({ currency: 'TRY', total: 0, itemCount: 0, vendors: [], lines: [], surfaceLines: [] });
  });
});

describe('mergeCosts: off-platform products (PRO-V1-8)', () => {
  const cost = (external?: CostSummary['external']): CostSummary =>
    ({ currency: 'TRY', surfaceLines: [], lines: [], configuredLines: [], runLines: [], vendors: [], total: 100, itemCount: 1, unpriced: [], ...(external ? { external } : {}) });
  const line = (productId: string, quantity: number, unitPrice: number | null) => ({ productId, name: productId, quantity, unitPrice, total: unitPrice === null ? null : unitPrice * quantity });
  const input = (roomId: string, c: CostSummary) => ({ roomId, spaceId: `s-${roomId}`, designId: `d-${roomId}`, cost: c });

  it('merges the group by product with its rooms, and leaves the Renoda figures alone', () => {
    const m = mergeCosts([
      input('r1', cost({ lines: [line('a', 2, 10.1), line('b', 1, null)], subtotal: 20.2, unpricedCount: 1 })),
      input('r2', cost({ lines: [line('a', 1, 10.1), line('b', 2, null)], subtotal: 10.1, unpricedCount: 2 })),
      input('r3', cost()),
    ]);
    expect(m.external).toEqual({
      lines: [{ ...line('a', 3, 10.1), total: 30.3, roomIds: ['r1', 'r2'] }, { ...line('b', 3, null), roomIds: ['r1', 'r2'] }],
      subtotal: 30.3, unpricedCount: 3,
    });
    expect(m).toMatchObject({ total: 300, itemCount: 3, vendors: [], lines: [], unpriced: [] });
  });

  it('has no group when no room has one', () => {
    expect(mergeCosts([input('r1', cost())])).not.toHaveProperty('external');
  });
});
