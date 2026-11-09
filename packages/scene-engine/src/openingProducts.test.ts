import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { summarizeCost, type PricedProduct } from './cost';
import {
  openingProductIds,
  openingProductRefs,
  effectiveFit,
  type OpeningFitSpec,
  OPENING_PRODUCT_TOLERANCE,
  productFitsOpening,
} from './openingProducts';

const door = '00000000-0000-4000-8000-0000000000d1';
const windowId = '00000000-0000-4000-8000-0000000000e1';
const variant = '00000000-0000-4000-8000-0000000000a1';
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  units: 'm',
  source: 'CONFIGURATOR_RECT',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ],
  ceilingHeight: 2.6,
  openings: [
    { id: 'd', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.05, sillHeight: 0, offset: 1 },
    { id: 'w', wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 0.5 },
  ],
});
const priced = (productId: string, openingType: 'DOOR' | 'WINDOW', price: number): PricedProduct => ({
  productId,
  name: openingType === 'DOOR' ? 'Panel Kapı' : 'PVC Pencere',
  price,
  currency: 'TRY',
  vendor: { id: 'v', slug: 'v', companyName: 'Vendor' },
  variants: [{ id: variant, name: 'Ceviz', priceDelta: 250 }],
  opening: { openingType },
});
const scene = (openings: ReturnType<typeof emptyScene>['openings']) => ({
  ...emptyScene('room'),
  openings,
});

describe('productFitsOpening', () => {
  it('accepts a product within the tolerance on both sides', () => {
    expect(productFitsOpening({ width: 0.9, height: 2.05 }, { width: 0.9, height: 2.05 })).toBe(true);
    expect(
      productFitsOpening(
        { width: 0.9 + OPENING_PRODUCT_TOLERANCE, height: 2.0 },
        { width: 0.9, height: 2.05 },
      ),
    ).toBe(true);
  });

  it('rejects a product too wide or too tall', () => {
    expect(productFitsOpening({ width: 0.8, height: 2.05 }, { width: 0.9, height: 2.05 })).toBe(false);
    expect(productFitsOpening({ width: 0.9, height: 2.2 }, { width: 0.9, height: 2.05 })).toBe(false);
  });
});

describe('opening product refs', () => {
  it('lists only finishes with a product, and drops openings the room no longer has', () => {
    const s = scene([
      { openingId: 'd', productId: door, variantId: variant },
      { openingId: 'w', style: 'GRID' },
      { openingId: 'gone', productId: windowId },
    ]);
    expect(openingProductRefs(s, room)).toEqual([{ openingId: 'd', productId: door, variantId: variant }]);
    expect(openingProductIds(s)).toEqual([door, windowId]);
  });
});

describe('summarizeCost with opening products (task 50-A)', () => {
  const products = new Map([
    [door, priced(door, 'DOOR', 4600)],
    [windowId, priced(windowId, 'WINDOW', 3200)],
  ]);

  it('prices a fitted door like a placed item, variant delta included', () => {
    const cost = summarizeCost(scene([{ openingId: 'd', productId: door, variantId: variant }]), products, room);
    expect(cost.lines).toEqual([
      expect.objectContaining({ itemId: 'opening:d', productId: door, variantName: 'Ceviz', unitPrice: 4850 }),
    ]);
    expect(cost.total).toBe(4850);
    expect(cost.vendors[0]).toMatchObject({ itemCount: 1, subtotal: 4850 });
  });

  it('leaves a product of the wrong type, or an unknown one, unpriced', () => {
    const cost = summarizeCost(
      scene([
        { openingId: 'd', productId: windowId },
        { openingId: 'w', productId: '00000000-0000-4000-8000-000000000099' },
      ]),
      products,
      room,
    );
    expect(cost.lines).toEqual([]);
    expect(cost.unpriced).toEqual(['opening:d', 'opening:w']);
  });

  it('prices nothing for openings without a room', () => {
    expect(summarizeCost(scene([{ openingId: 'd', productId: door }]), products).lines).toEqual([]);
  });
});

describe('effectiveFit (CV2-16d0b)', () => {
  const doorSpec: OpeningFitSpec = { openingType: 'DOOR', operation: 'SINGLE_LEAF' };
  const windowSpec: OpeningFitSpec = { openingType: 'WINDOW', operation: 'FIXED' };
  const opening = (over: Partial<Parameters<typeof effectiveFit>[2]> = {}) => ({
    type: 'DOOR' as const,
    width: 0.9,
    height: 2.05,
    sillHeight: 0,
    swing: 'INWARD_LEFT' as const,
    offset: 1,
    ...over,
  });
  const ctx = { wallLength: 4, ceilingHeight: 2.6, siblings: [] };

  it('classifies EXACT / FIT / RESIZE at 0, 1 mm, 5 cm and 5 cm + 1 mm per axis', () => {
    const state = (w: number, h: number) => effectiveFit(doorSpec, { width: w, height: h }, opening()).state;
    expect(state(0.9, 2.05)).toBe('EXACT');
    expect(state(0.9 + 0.001, 2.05 - 0.001)).toBe('EXACT');
    expect(state(0.9 + 0.0011, 2.05)).toBe('FIT');
    expect(state(0.9 + 0.05, 2.05 - 0.05)).toBe('FIT');
    expect(state(0.9 + 0.051, 2.05)).toBe('RESIZE');
    expect(state(0.9, 2.05 + 0.051)).toBe('RESIZE');
  });

  it('TYPE_MISMATCH has no patch', () => {
    const fit = effectiveFit(windowSpec, { width: 0.9, height: 2.05 }, opening());
    expect(fit).toMatchObject({ state: 'TYPE_MISMATCH', patch: null, blocked: null });
  });

  it('EXACT with nothing to change has no patch; with a sill or swing to set it does', () => {
    expect(effectiveFit(doorSpec, { width: 0.9, height: 2.05 }, opening()).patch).toBeNull();
    const balcony = effectiveFit({ ...doorSpec, sillHeight: 0 }, { width: 0.9, height: 2.05 }, opening({ sillHeight: 0.2 }));
    expect(balcony.state).toBe('EXACT');
    expect(balcony.patch).toMatchObject({ sillHeight: 0, width: 0.9, offset: 1 });
    const swing = effectiveFit(doorSpec, { width: 0.9, height: 2.05 }, opening({ swing: 'NONE' }));
    expect(swing.patch).toMatchObject({ swing: 'INWARD_LEFT' });
  });

  it('recentres the resize: offset - dWidth / 2, clamped at both wall ends', () => {
    const wider = effectiveFit(doorSpec, { width: 1.1, height: 2.05 }, opening(), ctx);
    expect(wider.dWidth).toBeCloseTo(0.2);
    expect(wider.patch).toMatchObject({ width: 1.1 });
    expect(wider.patch!.offset).toBeCloseTo(0.9);
    const narrower = effectiveFit(doorSpec, { width: 0.7, height: 2.05 }, opening(), ctx);
    expect(narrower.patch!.offset).toBeCloseTo(1.1);
    // left end
    expect(effectiveFit(doorSpec, { width: 1.3, height: 2.05 }, opening({ offset: 0.1 }), ctx).patch!.offset).toBe(0);
    // right end: 4 - 1.3 = 2.7
    expect(effectiveFit(doorSpec, { width: 1.3, height: 2.05 }, opening({ offset: 3.0 }), ctx).patch!.offset).toBeCloseTo(2.7);
    // without a context only the left end is clamped
    expect(effectiveFit(doorSpec, { width: 1.3, height: 2.05 }, opening({ offset: 0.1 })).patch!.offset).toBe(0);
  });

  it('applies the product sill: a balcony door on a 0.9 sill; too tall for the ceiling is TOO_TALL', () => {
    const balcony = { ...doorSpec, sillHeight: 0 };
    const ok = effectiveFit(balcony, { width: 0.9, height: 2.2 }, opening({ sillHeight: 0.9, height: 1.2 }), ctx);
    expect(ok.patch).toMatchObject({ sillHeight: 0, height: 2.2 });
    expect(ok.blocked).toBeNull();
    const tall = effectiveFit({ ...windowSpec, sillHeight: 0.9 }, { width: 1.2, height: 1.8 }, opening({ type: 'WINDOW', sillHeight: 0.9, height: 1.2, width: 1.2 }), ctx);
    expect(tall.blocked).toBe('TOO_TALL'); // 0.9 + 1.8 > 2.6
  });

  it('CV2-16g2a section 9: a picked WINDOW keeps the opening sill and ignores the spec sill; doors keep the spec rule', () => {
    const pvc: OpeningFitSpec = { openingType: 'WINDOW', operation: 'TILT_TURN', sillHeight: 0.9 };
    const win = (over: Partial<Parameters<typeof effectiveFit>[2]> = {}) =>
      opening({ type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE', ...over });
    const tall = { ...ctx, ceilingHeight: 3.2 };
    // an opening at sill 1.5 keeps 1.5 (the spec says 0.9)
    const high = effectiveFit(pvc, { width: 1.2, height: 1.22 }, win({ sillHeight: 1.5 }), tall);
    expect(high.blocked).toBeNull();
    expect(high.patch).toMatchObject({ sillHeight: 1.5, width: 1.2, height: 1.22 });
    // an opening at a low sill keeps it too
    expect(effectiveFit(pvc, { width: 1.2, height: 1.22 }, win({ sillHeight: 0.6 }), ctx).patch).toMatchObject({ sillHeight: 0.6 });
    // the default 1.2 x 1.2 opening at sill 0.9 picking a 1.5 x 1.42 window keeps 0.9
    const wide = effectiveFit(pvc, { width: 1.5, height: 1.42 }, win(), ctx);
    expect(wide.state).toBe('RESIZE');
    expect(wide.blocked).toBeNull();
    expect(wide.patch).toMatchObject({ sillHeight: 0.9, width: 1.5, height: 1.42 });
    // an exact pick on an opening that already has the product's size has nothing to change, whatever the spec sill says
    expect(effectiveFit(pvc, { width: 1.2, height: 1.2 }, win({ sillHeight: 0.6 }), ctx).patch).toBeNull();
    // too tall with the kept sill: refused, the sill is never lowered silently
    const refused = effectiveFit(pvc, { width: 1.5, height: 1.42 }, win({ sillHeight: 1.5 }), ctx);
    expect(refused.blocked).toBe('TOO_TALL'); // 1.5 + 1.42 > 2.6
    expect(refused.patch!.sillHeight).toBe(1.5);
    // the door rule is unchanged: the spec sill (a balcony door 0), the opening's when the spec has none
    const balcony: OpeningFitSpec = { ...doorSpec, sillHeight: 0 };
    expect(effectiveFit(balcony, { width: 0.9, height: 2.05 }, opening({ sillHeight: 0.4 }), ctx).patch).toMatchObject({ sillHeight: 0 });
    expect(effectiveFit(doorSpec, { width: 1.1, height: 2.05 }, opening({ sillHeight: 0.4 }), ctx).patch).toMatchObject({ sillHeight: 0.4 });
  });

  it('reports OVERLAPS with a neighbour and TOO_WIDE past the wall', () => {
    const near = effectiveFit(doorSpec, { width: 1.5, height: 2.05 }, opening(), { ...ctx, siblings: [{ offset: 2.1, width: 0.5 }] });
    expect(near.patch!.offset).toBeCloseTo(0.7);
    expect(near.blocked).toBe('OVERLAPS'); // 0.7 .. 2.2 runs into 2.1 .. 2.6
    expect(effectiveFit(doorSpec, { width: 4.5, height: 2.05 }, opening(), ctx).blocked).toBe('TOO_WIDE');
  });

  it('needsSwing for each operation', () => {
    const swingOf = (spec: OpeningFitSpec, o: Partial<Parameters<typeof effectiveFit>[2]>) =>
      effectiveFit(spec, { width: 0.9, height: 2.05 }, opening(o));
    expect(swingOf(doorSpec, { swing: 'NONE' })).toMatchObject({ needsSwing: true, patch: { swing: 'INWARD_LEFT' } });
    expect(swingOf({ ...doorSpec, operation: 'DOUBLE_LEAF' }, { swing: 'NONE' }).needsSwing).toBe(true);
    expect(swingOf(doorSpec, { swing: 'OUTWARD_RIGHT' }).needsSwing).toBe(false);
    expect(swingOf(windowSpec, { type: 'WINDOW', swing: 'NONE' }).needsSwing).toBe(false);
    const sliding = (stackHint?: 'LEFT' | 'RIGHT') => ({ ...doorSpec, operation: 'SLIDING' as const, stackHint });
    expect(swingOf(sliding(), { swing: 'NONE' })).toMatchObject({ needsSwing: true, patch: { swing: 'INWARD_LEFT' } });
    expect(swingOf(sliding('RIGHT'), { swing: 'NONE' }).patch).toMatchObject({ swing: 'INWARD_RIGHT' });
    // a stack side already set (inward or outward) is kept
    expect(swingOf(sliding('RIGHT'), { swing: 'OUTWARD_LEFT' }).needsSwing).toBe(false);
  });

  it('productFitsOpening is unchanged for the same inputs', () => {
    for (const [w, h] of [[0.9, 2.05], [0.95, 2.0], [1.0, 2.05], [0.9, 2.2]] as const)
      expect(productFitsOpening({ width: w, height: h }, opening())).toBe(
        ['EXACT', 'FIT'].includes(effectiveFit(doorSpec, { width: w, height: h }, opening()).state),
      );
  });
});
