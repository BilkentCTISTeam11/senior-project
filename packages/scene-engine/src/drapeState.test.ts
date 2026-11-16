import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem } from '@keyif/scene-schema';
import type { DrapeMeta } from './drape';
import { itemDims } from './itemDims';
import { beddingSpot, beddingSpotLocal, pickBedding, pickFittingMember } from './bedding';
import { beddingStateOf, drapedFits, foldedFits } from './beddingState';
import { itemSurfaceSupport } from './surfacePlacement';
import { softSeatSupport } from './softHost';
import { DRAPE_SURFACE_REASONS } from './surfaceSupport';
import { supportFootprintOf, type ProductDims } from './validation';

// 66-E E3: state resolution, pick, spots and reasons. Fixtures from the rev 15 receipts: 160 duvet outer 2.029 x 1.6275 x 0.226, down 0.0966,
// side 0.202, foot 0.167; B1 beds H 0.46 (seat 0.414) and H 0.31 (seat 0.279) by the 0.9 x H low-model rule.
const polygon = rectangularRoomPolygon(8, 8);
const LEAF = 'yorgan-nevresim'; // rule version 4: head offset 0.55, margins 0.025 / 0.008
const WIDTHS = [0.9, 1.0, 1.2, 1.4, 1.6, 1.8] as const;
const FOLD: Record<number, { width: number; depth: number; height: number }> = {
  0.9: { width: 0.775, depth: 0.5375, height: 0.24 }, 1.0: { width: 0.8, depth: 0.55, height: 0.24 }, 1.2: { width: 0.9, depth: 0.55, height: 0.24 },
  1.4: { width: 0.975, depth: 0.5375, height: 0.24 }, 1.6: { width: 1.0, depth: 0.55, height: 0.24 }, 1.8: { width: 1.1, depth: 0.6, height: 0.24 },
};
const memberOf = (refW: number, id: string, drape: Partial<DrapeMeta> = {}): ProductDims => {
  const d: DrapeMeta = { version: 4, side: 0.075, foot: 0.075, down: 0.3, refW, refL: 2.0, ...drape };
  return {
    productId: id, categorySlug: LEAF, anchorType: 'SURFACE', drape: d, fold: FOLD[refW]!, height: d.down + 0.13,
    width: refW + 0.025 + 2 * d.side, depth: 2.0 + 0.008 - 0.55 + d.foot,
  };
};
const bedOf = (refW: number, height: number, patch: Partial<ProductDims> = {}): ProductDims => ({
  productId: `bed-${refW}`, width: refW + 0.05, depth: 2.04, height, anchorType: 'FLOOR', categorySlug: 'yatak', carriesItems: false,
  softHostGuests: [LEAF, 'yatak-ortusu', 'yastik', 'battaniye'], softHostSeatFraction: 0.45, ...patch,
});
const duvets = WIDTHS.map((w) => memberOf(w, `duvet-${w}`));
const spreads = WIDTHS.map((w) => memberOf(w, `spread-${w}`, { side: 0.055, foot: 0.055, down: 0.38 }));
// The receipt 160 duvet: down 0.0966 (a shallow drop).
const receipt160: ProductDims = { ...memberOf(1.6, 'receipt-160', { side: 0.202, foot: 0.167, down: 0.0966 }), width: 2.029, depth: 1.6275, height: 0.226 };
const HIGH = 0.46, LOW = 0.31;

describe('E3: beddingStateOf (acceptance test 6)', () => {
  it('on seat 0.414 every draped member is admitted on its own bed', () => {
    for (const [i, w] of WIDTHS.entries()) {
      expect(beddingStateOf(bedOf(w, HIGH), duvets[i]!), `duvet ${w}`).toBe('draped');
      expect(beddingStateOf(bedOf(w, HIGH), spreads[i]!), `spread ${w}`).toBe('draped');
    }
    expect(beddingStateOf(bedOf(1.6, HIGH), receipt160)).toBe('draped');
  });
  it('on seat 0.279 the 160 receipt duvet is draped, the 160 bedspread-like and the 90 members are folded', () => {
    const low160 = bedOf(1.6, LOW);
    expect(beddingStateOf(low160, receipt160)).toBe('draped'); // 0.279 - 0.0966 = 0.18
    expect(beddingStateOf(low160, spreads[4]!)).toBe('folded'); // 0.279 - 0.38 < 0.02
    const low90 = bedOf(0.9, LOW);
    expect(beddingStateOf(low90, duvets[0]!)).toBe('folded'); // 0.279 - 0.30 < 0.02
    expect(beddingStateOf(low90, spreads[0]!)).toBe('folded');
  });
  it('the floor clearance is the 0.02 boundary: seat - down = 0.02 is draped, 0.019 is folded', () => {
    const host = bedOf(1.6, LOW); // seat 0.279
    expect(beddingStateOf(host, memberOf(1.6, 'edge', { down: 0.259 }))).toBe('draped');
    expect(beddingStateOf(host, memberOf(1.6, 'edge2', { down: 0.26 }))).toBe('folded');
  });
  it('a host too small for the folded footprint has no state; a flat member has none either', () => {
    expect(beddingStateOf(bedOf(0.9, HIGH), duvets[5]!)).toBeNull(); // 180 duvet: fold 1.10 > 0.95 + 0.04
    expect(beddingStateOf(bedOf(1.6, HIGH), { ...duvets[4]!, drape: undefined })).toBeNull();
    expect(beddingStateOf(bedOf(1.6, HIGH), { ...duvets[4]!, fold: undefined }, 'folded')).toBeNull();
  });
  it('the forced fold shows a draped-eligible member folded; and a host that is not a bed or cot has no state', () => {
    const host = bedOf(1.6, HIGH);
    expect(beddingStateOf(host, duvets[4]!)).toBe('draped');
    expect(beddingStateOf(host, duvets[4]!, 'folded')).toBe('folded');
    expect(beddingStateOf(bedOf(1.6, HIGH, { categorySlug: 'kanepe' }), duvets[4]!)).toBeNull();
    expect(beddingStateOf(bedOf(1.6, HIGH, { categorySlug: 'cocuk-karyolasi' }), duvets[4]!)).toBe('draped');
    expect(drapedFits(host, duvets[4]!)).toBe(true);
    expect(foldedFits(host, duvets[4]!)).toBe(true);
  });
});

describe('E3: explicit-size logic and the pick (acceptance tests 6 and 7)', () => {
  // Hosts 90, 100, 140, 180 (seat 0.414), every reference member against each: equal draped, too large folded where the fold fits
  // (fold width <= host width + 0.04) else null, too small (more than 0.12 narrower) folded, never draped.
  const expected: Record<number, (string | null)[]> = {
    0.9: ['draped', 'folded', 'folded', 'folded', null, null],
    1.0: ['folded', 'draped', 'folded', 'folded', 'folded', null],
    1.4: ['folded', 'folded', 'folded', 'draped', 'folded', 'folded'],
    1.8: ['folded', 'folded', 'folded', 'folded', 'folded', 'draped'],
  };
  for (const [hostW, states] of Object.entries(expected))
    it(`on the ${Number(hostW) * 100} bed: ${states.join(', ')}`, () => {
      const host = bedOf(Number(hostW), HIGH);
      expect(duvets.map((m) => beddingStateOf(host, m))).toEqual(states);
      // The pick takes the member built for the bed, draped, from the whole family and whatever the shopper chose.
      for (const current of [duvets[0]!, duvets[5]!])
        expect(pickBedding(duvets, host, current, 'match')).toEqual({ member: duvets[WIDTHS.indexOf(Number(hostW) as never)], state: 'draped' });
    });

  it('with the matching member removed the pick never falls to a smaller draped member', () => {
    const host = bedOf(1.6, HIGH);
    const rest = duvets.filter((m) => m.productId !== 'duvet-1.6');
    expect(rest.every((m) => beddingStateOf(host, m) !== 'draped')).toBe(true);
    // The shopper's chosen member folded when it fits, whatever its size.
    expect(pickBedding(rest, host, duvets[0]!, 'match')).toEqual({ member: duvets[0], state: 'folded' });
    expect(pickBedding(rest, host, duvets[5]!, 'match')).toEqual({ member: duvets[5], state: 'folded' });
    // Not chosen (or not in the family): the largest folded footprint that fits.
    expect(pickBedding(rest, host, null, 'match')).toEqual({ member: duvets[5], state: 'folded' });
    expect(pickBedding(rest.slice(0, 4), host, null, 'match')).toEqual({ member: duvets[3], state: 'folded' });
    expect(pickFittingMember(rest, host, null, 'match')).toBe(duvets[5]);
  });
  it('a family that fits nothing, even folded, is null; the forced fold skips the draped step', () => {
    expect(pickBedding(duvets.slice(4), bedOf(0.9, HIGH), null, 'match')).toBeNull();
    expect(pickBedding(duvets, bedOf(1.6, HIGH), duvets[4]!, 'match', 'folded')).toEqual({ member: duvets[4], state: 'folded' });
  });
  it('the pick by reference mattress prefers the widest draped-eligible support, a flat family is picked as in 66-D', () => {
    expect(pickBedding([...duvets, ...spreads], bedOf(1.6, HIGH), null, 'match')!.state).toBe('draped');
    expect(pickBedding([...duvets, ...spreads], bedOf(1.6, HIGH), null, 'match')!.member.productId).toBe('duvet-1.6'); // tie by support and outer width: lower id... duvet < spread
    const flat = WIDTHS.map((w) => ({ productId: `f${w}`, categorySlug: LEAF, anchorType: 'SURFACE' as const, width: w + 0.025, depth: 1.32, height: 0.05 }));
    expect(pickBedding(flat, bedOf(1.6, 1.1), null, 'match')).toEqual({ member: flat[4], state: null });
    expect(pickFittingMember(flat, bedOf(1.6, 1.1), null, 'match')).toBe(flat[4]);
  });
});

describe('E3: spots at the state in use', () => {
  const hostItem = (rotationY: number): PlacedItem => ({
    id: 'bed', productId: 'bed', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 4, y: 0, z: 4 }, rotationY, origin: 'MANUAL',
  });
  const guestOf = (productId: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
    id: 'g', productId, variantId: null, assetVersion: 1, anchor: 'SURFACE', parentItemId: 'bed', position: { x: 4, y: 0.4, z: 4 }, rotationY: 0, origin: 'MANUAL', ...extra,
  });
  it('the support foot edge is at the host zmax for every member on its bed, four rotations, draped and folded', () => {
    for (const [i, w] of WIDTHS.entries())
      for (const quarter of [0, 1, 2, 3])
        for (const fold of [false, true]) {
          const bed = bedOf(w, HIGH), host = hostItem((quarter * Math.PI) / 2);
          const guest = guestOf('m', fold ? { fold: true } : {});
          const catalogue = new Map([['bed', bed], ['m', duvets[i]!]]);
          const dims = itemDims(guest, catalogue)!;
          const spot = beddingSpot(host, bed, guest, dims, polygon)!;
          expect(spot, `${w} q${quarter} fold ${fold}`).not.toBeNull();
          const placed = { ...guest, position: spot.position, rotationY: spot.rotationY };
          const sfp = supportFootprintOf(placed, dims, polygon);
          const theta = spot.rotationY;
          const localZ = (sfp.cx - host.position.x) * Math.sin(theta) + (sfp.cz - host.position.z) * Math.cos(theta);
          expect(localZ + sfp.depth / 2).toBeCloseTo(bed.depth / 2, 9);
          expect(spot.rotationY).toBeCloseTo(host.rotationY, 12);
          expect(spot.position.y).toBeCloseTo(fold ? 0.414 : 0.414 - 0.3, 9); // seat 0.414 (0.9 x 0.46 low-model rule); draped: seat - down
        }
  });
});

describe('E3: reasons', () => {
  const host = (): PlacedItem => ({
    id: 'bed', productId: 'bed', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 4, y: 0, z: 4 }, rotationY: 0, origin: 'MANUAL',
  });
  const atSpot = (bed: ProductDims, member: ProductDims, extra: Partial<PlacedItem> = {}) => {
    const guest: PlacedItem = {
      id: 'g', productId: member.productId, variantId: null, assetVersion: 1, anchor: 'SURFACE', parentItemId: 'bed', position: { x: 4, y: 0, z: 4 }, rotationY: 0, origin: 'MANUAL', ...extra,
    };
    const dims = itemDims(guest, new Map([['bed', bed], [member.productId, member]]))!;
    const local = beddingSpotLocal(bed, dims)!; // the category spot of the state in use, also where nothing fits
    const probe = { ...guest, position: { x: 4 + local.x, y: 0, z: 4 + local.z } };
    return { guest: probe, dims };
  };
  it('fold-required: the draped model does not fit (low host) but the folded one does', () => {
    const bed = bedOf(1.6, LOW);
    const { guest, dims } = atSpot(bed, spreads[4]!);
    expect(itemSurfaceSupport(host(), bed, guest, dims, polygon)).toEqual({ supported: false, reason: 'fold-required' });
  });
  it('fold-fit: not even the folded model fits; drape-undersize when only the undersize bound fails and the fold is too big anyway', () => {
    const bed = bedOf(0.9, HIGH);
    const { guest, dims } = atSpot(bed, duvets[5]!);
    expect(itemSurfaceSupport(host(), bed, guest, dims, polygon)).toEqual({ supported: false, reason: 'fold-fit' });
    // A 90 cover (support 0.925) on a 180 bed whose folded model is declared too big for the host: undersize, no fold.
    const big = { ...duvets[0]!, fold: { width: 3, depth: 0.5, height: 0.2 } };
    const wide = bedOf(1.8, HIGH);
    const at = atSpot(wide, big);
    expect(itemSurfaceSupport(host(), wide, at.guest, at.dims, polygon)).toEqual({ supported: false, reason: 'drape-undersize' });
  });
  it('drape-host: a drape guest on a sofa, on a host without the leaf in its list, or on a host without a seat fraction', () => {
    for (const patch of [{ categorySlug: 'kanepe' }, { softHostGuests: ['kirlent'] }, { softHostSeatFraction: undefined }] as Partial<ProductDims>[]) {
      const bed = bedOf(1.6, HIGH, patch);
      const { guest, dims } = atSpot(bedOf(1.6, HIGH), duvets[4]!);
      expect(itemSurfaceSupport(host(), bed, guest, dims, polygon), JSON.stringify(patch)).toEqual({ supported: false, reason: 'drape-host' });
    }
  });
  it('a folded guest: fold-fit when the folded model does not fit, drape-host on a sofa; a flat guest never gets a drape reason', () => {
    const small = bedOf(0.9, HIGH);
    const folded = atSpot(small, duvets[5]!, { fold: true });
    expect(itemSurfaceSupport(host(), small, folded.guest, folded.dims, polygon)).toEqual({ supported: false, reason: 'fold-fit' });
    const sofa = bedOf(1.6, HIGH, { categorySlug: 'kanepe' });
    const onSofa = atSpot(bedOf(1.6, HIGH), duvets[4]!, { fold: true });
    expect(itemSurfaceSupport(host(), sofa, onSofa.guest, onSofa.dims, polygon)).toEqual({ supported: false, reason: 'drape-host' });
    const flat: ProductDims = { productId: 'flat', categorySlug: LEAF, anchorType: 'SURFACE', width: 3, depth: 3, height: 0.1 };
    const result = itemSurfaceSupport(host(), bedOf(1.6, HIGH), atSpot(bedOf(1.6, HIGH), flat).guest, flat, polygon);
    expect(result.supported === false && DRAPE_SURFACE_REASONS.has(result.reason)).toBe(false);
  });
  it('softSeatSupport with drape: the vertical and undersize tests; without it nothing changes', () => {
    const hostFp = { cx: 0, cz: 0, width: 1.65, depth: 2.04, rotationY: 0 };
    const guest = { cx: 0, cz: 2.04 / 2 - 1.458 / 2, width: 1.625, depth: 1.458, rotationY: 0 };
    expect(softSeatSupport(hostFp, 0, 0.46, 0.9, guest, { down: 0.3, headOffset: 0.55 })).toMatchObject({ supported: true });
    expect(softSeatSupport(hostFp, 0, 0.31, 0.9, guest, { down: 0.3, headOffset: 0.55 })).toEqual({ supported: false, reason: 'fold-required' });
    expect(softSeatSupport(hostFp, 0, 0.31, 0.9, guest)).toMatchObject({ supported: true });
    expect(softSeatSupport(hostFp, 0, 0.46, 0.9, { ...guest, width: 1.4 }, { down: 0.3, headOffset: 0.55 })).toEqual({ supported: false, reason: 'drape-undersize' });
    expect(softSeatSupport(hostFp, 0, 0.46, 0.9, { ...guest, depth: 1.3 }, { down: 0.3, headOffset: 0.55 })).toEqual({ supported: false, reason: 'drape-undersize' });
    expect(softSeatSupport(hostFp, 0, 0.46, 0.9, { ...guest, width: 1.4 })).toMatchObject({ supported: true });
  });
});
