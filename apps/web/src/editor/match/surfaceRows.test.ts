import { describe, expect, it } from 'vitest';
import { buildSurfaceRows, chipProductFor, openSurfaceRows, whereOf } from './surfaceRows';
import { surfaceCand, surfaceId, surfaceItem } from './matchTestKit';

const none = { trayKeys: new Set<string>(), isPlaced: () => false };
const at = (state: 'accepted' | 'swapped' | 'kept' | 'reverted', productId?: string) => ({ state, at: '', ...(productId ? { productId } : {}) });

describe('M9-4 P3 surface rows', () => {
  it('one row per class in proposal order, items grouped, the first item with candidates shows up to 3 of them', () => {
    const items = [
      surfaceItem(1, { candidates: [] , reasonCode: 'NO_PRODUCT' }),
      surfaceItem(2, { cls: 'table_lamp', captureKey: 'lighting.table_lamp', carrier: null, candidates: [surfaceCand('l1')] }),
      surfaceItem(3, { candidates: [surfaceCand('c1'), surfaceCand('c2'), surfaceCand('c3')] }),
    ];
    const rows = buildSurfaceRows(items, none);
    expect(rows.map((r) => r.cls)).toEqual(['cushion', 'table_lamp']);
    expect(rows[0]!.items.map((l) => l.item.key)).toEqual([surfaceId(1), surfaceId(3)]);
    expect(rows[0]!.showcase.map((c) => c.productId)).toEqual(['c1', 'c2', 'c3']);
    expect(rows[0]).toMatchObject({ state: 'open', addable: true, reasonCode: 'SIZE_ONLY', captureKey: 'textiles.cushion' });
  });

  it('a class with no candidate anywhere is NO_PRODUCT, cannot be added and is not open work', () => {
    const rows = buildSurfaceRows([surfaceItem(1, { candidates: [], reasonCode: 'NO_PRODUCT' })], none);
    expect(rows[0]).toMatchObject({ state: 'open', addable: false, reasonCode: 'NO_PRODUCT', showcase: [] });
    expect(openSurfaceRows(rows)).toEqual([]);
  });

  it('the line of an item comes from its carrier category: known kinds, another category, no carrier', () => {
    const where = (carrier: ReturnType<typeof surfaceItem>['carrier']) => whereOf(surfaceItem(1, { carrier }));
    expect(['sofa', 'bed', 'chair', 'table', 'storage'].map((c) => where({ carrierId: 'x', carrierCategory: c, local: [0, 0] }))).toEqual(['sofa', 'bed', 'chair', 'table', 'storage']);
    expect(where({ carrierId: 'x', carrierCategory: 'fireplace', local: [0, 0] })).toBe('other');
    expect(where(null)).toBe('unknown');
  });

  it('decided, chipped and placed items are not open; reverted is open again', () => {
    const items = [1, 2, 3, 4, 5, 6].map((n) => surfaceItem(n));
    const rows = buildSurfaceRows(items, {
      decisions: { entries: { [surfaceId(1)]: at('kept'), [surfaceId(2)]: at('accepted'), [surfaceId(3)]: at('swapped', 'c1'), [surfaceId(6)]: at('reverted') } },
      trayKeys: new Set([surfaceId(4)]),
      isPlaced: (k) => k === surfaceId(5),
    });
    const row = rows[0]!;
    expect(row.items.map((l) => l.state)).toEqual(['kept', 'placed', 'placed', 'chipped', 'placed', 'open']);
    expect(row.openItems.map((i) => i.key)).toEqual([surfaceId(6)]);
    expect(row.keptItems.map((i) => i.key)).toEqual([surfaceId(1)]);
    expect(row.state).toBe('open');
  });

  it('row states: open, added (nothing open, not all kept), kept (all kept, collapsed)', () => {
    const items = [surfaceItem(1), surfaceItem(2)];
    expect(buildSurfaceRows(items, none)[0]!.state).toBe('open');
    expect(buildSurfaceRows(items, { ...none, trayKeys: new Set([surfaceId(1), surfaceId(2)]) })[0]!.state).toBe('added');
    expect(buildSurfaceRows(items, { ...none, decisions: { entries: { [surfaceId(1)]: at('kept'), [surfaceId(2)]: at('kept') } } })[0]!.state).toBe('kept');
    expect(buildSurfaceRows(items, { ...none, decisions: { entries: { [surfaceId(1)]: at('kept') } }, trayKeys: new Set([surfaceId(2)]) })[0]!.state).toBe('added');
    expect(openSurfaceRows(buildSurfaceRows(items, none))).toHaveLength(1);
  });

  it('the chip product is the pick when it is a candidate of that very item, else the item\'s best; none without candidates', () => {
    const item = surfaceItem(1, { candidates: [surfaceCand('c1'), surfaceCand('c2')] });
    expect(chipProductFor(item, 'c2')).toBe('c2');
    expect(chipProductFor(item, 'other')).toBe('c1');
    expect(chipProductFor(item, undefined)).toBe('c1');
    expect(chipProductFor(surfaceItem(2, { candidates: [] }), 'c2')).toBeNull();
  });
});
