import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  beddingFitMode,
  beddingLayerY,
  beddingSpot,
  beddingSpotLocal,
  isLowerBeddingLayer,
  pickFittingMember,
} from './bedding';
import { BED_HEAD_ZONE_OFFSET, BEDDING_LAYERS, beddingLayerOf, hostAcceptsGuest, hostCarriesGuest, isBeddingGuest } from './softHost';
import { validateScene, type ProductDims } from './validation';
import type { Footprint } from './geometry';

const polygon = rectangularRoomPolygon(6, 5);
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C',
  floorPolygon: polygon, ceilingHeight: 2.7,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};

const BEDDING = ['yatak-ortusu', 'yorgan-nevresim', 'battaniye', 'yastik'];
const WIDTHS = [90, 100, 120, 140, 160, 180];

const dims = (id: string, d: Partial<ProductDims>): ProductDims =>
  ({ productId: id, width: 1, depth: 1, height: 0.1, anchorType: 'SURFACE', ...d });
const bedOf = (widthCm: number, extra = 0, d: Partial<ProductDims> = {}) => dims(`bed-${widthCm}`, {
  width: widthCm / 100 + extra, depth: 2.05, height: 1.1, anchorType: 'FLOOR', categorySlug: 'yatak',
  softHostGuests: [...BEDDING, 'kirlent'], softHostSeatFraction: 0.45, ...d,
});
const duvets = WIDTHS.map((w) => dims(`duvet-${w}`, { width: w / 100 + 0.025, depth: 1.32, height: 0.05, categorySlug: 'yorgan-nevresim' }));
const duvetsEdge = (delta: number) =>
  WIDTHS.map((w) => dims(`duvet-${w}`, { width: w / 100 + delta, depth: 1.32, height: 0.05, categorySlug: 'yorgan-nevresim' }));
const spreads = (delta: number) =>
  WIDTHS.map((w) => dims(`spread-${w}`, { width: w / 100 + delta, depth: 1.9, height: 0.012, categorySlug: 'yatak-ortusu' }));
const pillow1 = dims('pillow-1', { width: 0.7, depth: 0.5, height: 0.13, categorySlug: 'yastik' });
const pillow2 = dims('pillow-2', { width: 1.42, depth: 0.5, height: 0.13, categorySlug: 'yastik' });
const throwBig = dims('throw-big', { width: 1.3, depth: 0.57, height: 0.04, categorySlug: 'battaniye' });
const throwSmall = dims('throw-small', { width: 0.65, depth: 0.45, height: 0.05, categorySlug: 'battaniye' });

describe('66-D bedding tables', () => {
  it('layers: bedspread and duvet 0, throw 1, pillow 2; other categories none', () => {
    expect(BEDDING_LAYERS).toEqual({ carsaf: 0, 'yatak-ortusu': 0, 'yorgan-nevresim': 0, battaniye: 1, yastik: 2 }); // carsaf: 66-E E6b
    expect(beddingLayerOf('kirlent')).toBeNull();
    expect(beddingLayerOf(undefined)).toBeNull();
    expect(beddingLayerOf('toString')).toBeNull();
    expect(isBeddingGuest({ categorySlug: 'yastik' })).toBe(true);
    expect(isBeddingGuest({ categorySlug: 'kirlent' })).toBe(false);
    expect(isLowerBeddingLayer('yastik', 'yorgan-nevresim')).toBe(true);
    expect(isLowerBeddingLayer('yorgan-nevresim', 'yastik')).toBe(false);
    expect(isLowerBeddingLayer('yorgan-nevresim', 'yatak-ortusu')).toBe(false);
    expect(isLowerBeddingLayer('yastik', 'kirlent')).toBe(false);
  });
  it('modes: match for duvet and bedspread, fitDown for pillow and throw', () => {
    expect(beddingFitMode('yorgan-nevresim')).toBe('match');
    expect(beddingFitMode('yatak-ortusu')).toBe('match');
    expect(beddingFitMode('yastik')).toBe('fitDown');
    expect(beddingFitMode('battaniye')).toBe('fitDown');
    expect(beddingFitMode('kirlent')).toBeNull();
  });
});

describe('66-D pickFittingMember: duvet and bedspread match the bed width', () => {
  for (const [label, extra] of [['bed bbox W', 0], ['bed bbox W + 3 cm', 0.03], ['bed bbox W + 6 cm', 0.06]] as const)
    for (const [family, members] of [
      ['duvet (outer W + 2 cm)', duvetsEdge(0.02)],
      ['duvet (outer W + 3 cm)', duvetsEdge(0.03)],
      ['bedspread (outer W + 2 cm)', spreads(0.02)],
      ['bedspread (outer W + 3 cm)', spreads(0.03)],
    ] as const)
      it(`${family} on every width, ${label}: exactly the matching member`, () => {
        for (const w of WIDTHS) {
          const picked = pickFittingMember(members, bedOf(w, extra), null, 'match');
          expect(picked?.width, `bed ${w}`).toBeCloseTo(members.find((m) => m.productId.endsWith(`-${w}`))!.width, 9);
          expect(picked?.productId).toMatch(new RegExp(`-${w}$`));
        }
      });
  it('ignores the member order (the matching member wins whatever the current one is)', () => {
    const shuffled = [...duvets].reverse();
    expect(pickFittingMember(shuffled, bedOf(140), duvets[0]!, 'match')?.productId).toBe('duvet-140');
  });
  it('a tied footprint prefers the current member, then the wider one, then the lower id', () => {
    const tied = [dims('duvet-b', { width: 1.425, depth: 1.32, height: 0.05, categorySlug: 'yorgan-nevresim' }), dims('duvet-a', { width: 1.425, depth: 1.32, height: 0.05, categorySlug: 'yorgan-nevresim' })];
    expect(pickFittingMember(tied, bedOf(140), tied[0]!, 'match')?.productId).toBe('duvet-b');
    expect(pickFittingMember(tied, bedOf(140), tied[1]!, 'match')?.productId).toBe('duvet-a');
    expect(pickFittingMember(tied, bedOf(140), null, 'match')?.productId).toBe('duvet-a');
    // a bigger member that fits still wins over the tied current one
    const withLarger = [...tied, dims('duvet-c', { width: 1.5, depth: 1.32, height: 0.05, categorySlug: 'yorgan-nevresim' })];
    expect(pickFittingMember(withLarger, bedOf(150), tied[0]!, 'match')?.productId).toBe('duvet-c');
  });
  it('both axes: a bed shorter than the bedspread refuses it, the duvet still fits', () => {
    const shortBed = bedOf(160, 0, { depth: 1.8 });
    expect(pickFittingMember(spreads(0.025), shortBed, null, 'match')).toBeNull();
    expect(pickFittingMember(duvets, shortBed, null, 'match')?.productId).toBe('duvet-160');
    // Foot-aligned: all of the length difference overhangs at the head. 1.90 on a 1.88 bed is exactly 2 cm: fits; 1.87 does not.
    expect(pickFittingMember(spreads(0.025), bedOf(160, 0, { depth: 1.88 }), null, 'match')?.productId).toBe('spread-160');
    expect(pickFittingMember(spreads(0.025), bedOf(160, 0, { depth: 1.87 }), null, 'match')).toBeNull();
  });
  it('returns null when nothing fits (a 70 cm cot, a 90 cm bed with only wider members)', () => {
    expect(pickFittingMember(duvets, dims('cot', { width: 0.7, depth: 1.4, height: 0.8, anchorType: 'FLOOR', categorySlug: 'cocuk-karyolasi', softHostGuests: BEDDING, softHostSeatFraction: 0.45 }), null, 'match')).toBeNull();
    expect(pickFittingMember(duvets.slice(2), bedOf(90), null, 'match')).toBeNull();
    expect(pickFittingMember([], bedOf(160), null, 'match')).toBeNull();
  });
});

describe('66-D pickFittingMember: pillows and throws fit down only', () => {
  const pillows = [pillow2, pillow1];
  it('a 1 adet pillow is kept on a 160 bed (never upsized to the 2li)', () => {
    expect(pickFittingMember(pillows, bedOf(160), pillow1, 'fitDown')?.productId).toBe('pillow-1');
  });
  it('a 2li pillow is kept where it fits and swapped to 1 adet on a 120 bed', () => {
    expect(pickFittingMember(pillows, bedOf(160), pillow2, 'fitDown')?.productId).toBe('pillow-2');
    expect(pickFittingMember(pillows, bedOf(140), pillow2, 'fitDown')?.productId).toBe('pillow-2');
    expect(pickFittingMember(pillows, bedOf(120), pillow2, 'fitDown')?.productId).toBe('pillow-1');
    expect(pickFittingMember(pillows, bedOf(90), pillow2, 'fitDown')?.productId).toBe('pillow-1');
  });
  it('without a current member the largest fitting one is chosen', () => {
    expect(pickFittingMember(pillows, bedOf(160), null, 'fitDown')?.productId).toBe('pillow-2');
    expect(pickFittingMember(pillows, bedOf(120), null, 'fitDown')?.productId).toBe('pillow-1');
  });
  it('a pillow too wide for a narrow cot is refused (null)', () => {
    expect(pickFittingMember(pillows, bedOf(50, 0), pillow2, 'fitDown')).toBeNull();
  });
  const berjer = dims('berjer', { width: 0.85, depth: 0.9, height: 0.95, anchorType: 'FLOOR', categorySlug: 'berjer', softHostGuests: ['battaniye'], softHostSeatFraction: 0.45 });
  const kanepe = dims('kanepe', { width: 2.0, depth: 0.9, height: 0.85, anchorType: 'FLOOR', categorySlug: 'kanepe', softHostGuests: ['battaniye'], softHostSeatFraction: 0.45 });
  it('a large throw becomes the small one on a berjer, stays on a kanepe and a bed; the small one is never upsized', () => {
    const throws = [throwBig, throwSmall];
    expect(pickFittingMember(throws, berjer, throwBig, 'fitDown')?.productId).toBe('throw-small');
    expect(pickFittingMember(throws, kanepe, throwBig, 'fitDown')?.productId).toBe('throw-big');
    expect(pickFittingMember(throws, bedOf(160), throwBig, 'fitDown')?.productId).toBe('throw-big');
    expect(pickFittingMember(throws, kanepe, throwSmall, 'fitDown')?.productId).toBe('throw-small');
  });
});

describe('66-D category spots (host-local)', () => {
  const bed = bedOf(160, 0.04);
  it('BED_HEAD_ZONE_OFFSET is 10 cm', () => expect(BED_HEAD_ZONE_OFFSET).toBe(0.1));
  it('duvet, bedspread and throw are foot-aligned and centred across; the pillow head edge is 10 cm from the head end', () => {
    const duvet = beddingSpotLocal(bed, duvets[4]!)!;
    expect(duvet.x).toBe(0);
    expect(duvet.z + 1.32 / 2).toBeCloseTo(bed.depth / 2, 9); // foot edge at the +Z end
    const spread = beddingSpotLocal(bed, spreads(0.025)[4]!)!;
    expect(spread.z + 1.9 / 2).toBeCloseTo(bed.depth / 2, 9);
    expect(beddingSpotLocal(bed, throwBig)!.z + 0.57 / 2).toBeCloseTo(bed.depth / 2, 9);
    const pillow = beddingSpotLocal(bed, pillow1)!;
    expect(pillow.x).toBe(0);
    expect(pillow.z - 0.5 / 2).toBeCloseTo(-bed.depth / 2 + BED_HEAD_ZONE_OFFSET, 9);
  });
  it('a host spot needs the category in the host list (a cot or sofa too); otherwise none, and no spot for non-bedding guests', () => {
    const cot = { ...bed, categorySlug: 'cocuk-karyolasi', width: 0.74, depth: 1.45 };
    expect(beddingSpotLocal(cot, pillow1)!.z).toBeCloseTo(-1.45 / 2 + 0.1 + 0.25, 9);
    expect(beddingSpotLocal({ ...bed, softHostGuests: ['kirlent'] }, pillow1)).toBeNull();
    expect(beddingSpotLocal({ ...bed, softHostGuests: undefined }, duvets[4]!)).toBeNull();
    expect(beddingSpotLocal(bed, dims('k', { categorySlug: 'kirlent' }))).toBeNull();
  });
  const place = (id: string, productId: string, x: number, z: number, rotationY = 0, y = 0, extra: Partial<PlacedItem> = {}): PlacedItem =>
    ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x, y, z }, rotationY, origin: 'MANUAL', ...extra });
  it('on a rotated bed the spot follows the bed (+Z foot = (sin, cos) in the world) at the seat plane', () => {
    for (const theta of [0, Math.PI / 2, Math.PI / 3, -2.2]) {
      const host = place('bed', 'bed', 3, 2.5, theta);
      const duvet = place('d', 'duvet-160', 0, 0, theta, 0, { anchor: 'SURFACE', parentItemId: 'bed' });
      const spot = beddingSpot(host, bed, duvet, duvets[4]!, polygon)!;
      expect(spot).not.toBeNull();
      const s = Math.sin(theta), c = Math.cos(theta);
      const zLocal = bed.depth / 2 - 1.32 / 2;
      expect(spot.position.x).toBeCloseTo(3 + zLocal * s, 9);
      expect(spot.position.z).toBeCloseTo(2.5 + zLocal * c, 9);
      expect(spot.position.y).toBeCloseTo(0.45 * bed.height, 9);
      expect(spot.rotationY).toBeCloseTo(theta, 9);
      const pillow = place('p', 'pillow-1', 0, 0, theta, 0, { anchor: 'SURFACE', parentItemId: 'bed' });
      const ps = beddingSpot(host, bed, pillow, pillow1, polygon)!;
      const pz = -bed.depth / 2 + BED_HEAD_ZONE_OFFSET + 0.25;
      expect(ps.position.x).toBeCloseTo(3 + pz * s, 9);
      expect(ps.position.z).toBeCloseTo(2.5 + pz * c, 9);
      // Exact edges in the world: the pillow's head edge is 10 cm along the bed from the host's head end, the duvet's foot edge is the host's foot end.
      const along = (p: { x: number; z: number }, from: { x: number; z: number }) => [(p.x - from.x) * s + (p.z - from.z) * c, (p.x - from.x) * c - (p.z - from.z) * s];
      const hostHead = { x: 3 - (bed.depth / 2) * s, z: 2.5 - (bed.depth / 2) * c };
      const hostFoot = { x: 3 + (bed.depth / 2) * s, z: 2.5 + (bed.depth / 2) * c };
      const pillowHead = { x: ps.position.x - 0.25 * s, z: ps.position.z - 0.25 * c };
      const duvetFoot = { x: spot.position.x + 0.66 * s, z: spot.position.z + 0.66 * c };
      const [pa, pb] = along(pillowHead, hostHead);
      expect(pa).toBeCloseTo(BED_HEAD_ZONE_OFFSET, 9);
      expect(pb).toBeCloseTo(0, 9);
      const [da, db] = along(duvetFoot, hostFoot);
      expect(da).toBeCloseTo(0, 9);
      expect(db).toBeCloseTo(0, 9);
    }
  });
  it('is null for a host that does not list the category, an unsupported guest, or a non-bedding guest', () => {
    const sofa = { ...bed, categorySlug: 'kanepe', softHostGuests: ['kirlent'] };
    const host = place('bed', 'bed', 3, 2.5);
    const g = place('p', 'pillow-1', 0, 0, 0, 0, { anchor: 'SURFACE', parentItemId: 'bed' });
    expect(beddingSpot(host, sofa, g, pillow1, polygon)).toBeNull();
    expect(beddingSpot(host, bed, g, dims('k', { categorySlug: 'kirlent', width: 0.4, depth: 0.2 }), polygon)).toBeNull();
    expect(beddingSpot(host, bedOf(90), g, duvets[5]!, polygon)).toBeNull(); // 180 duvet on a 90 bed
  });
});

describe('66-D layer lift', () => {
  const fp = (cx: number, cz: number, width: number, depth: number): Footprint => ({ cx, cz, width, depth, rotationY: 0 });
  const duvetItem = { footprint: fp(0, 0.3, 1.6, 1.3), categorySlug: 'yorgan-nevresim', height: 0.05 };
  const pillowGuest = { footprint: fp(0, -0.2, 0.7, 0.5), categorySlug: 'yastik' };
  it('an upper layer rests at the seat plus the lower sibling height when it overlaps it', () => {
    expect(beddingLayerY(0.5, pillowGuest, [duvetItem])).toBeCloseTo(0.55, 9);
  });
  it('no overlap, the same layer, or a non-bedding sibling: the seat plane', () => {
    expect(beddingLayerY(0.5, pillowGuest, [{ ...duvetItem, footprint: fp(0, 0.9, 1.6, 0.4) }])).toBe(0.5);
    expect(beddingLayerY(0.5, pillowGuest, [{ ...duvetItem, categorySlug: 'yastik', height: 0.13 }])).toBe(0.5);
    expect(beddingLayerY(0.5, pillowGuest, [{ ...duvetItem, categorySlug: 'kirlent' }])).toBe(0.5);
    expect(beddingLayerY(0.5, { footprint: duvetItem.footprint, categorySlug: 'yorgan-nevresim' }, [pillowGuest as never])).toBe(0.5);
  });
  it('the largest lower sibling counts; lifted siblings stack (pillow over throw over duvet)', () => {
    const throwItem = { footprint: fp(0, 0.3, 1.3, 0.57), categorySlug: 'battaniye', height: 0.04, y: 0.55 };
    expect(beddingLayerY(0.5, pillowGuest, [duvetItem, { ...throwItem, y: undefined, height: 0.08 }])).toBeCloseTo(0.58, 9);
    const overThrow = { footprint: fp(0, 0.3, 0.7, 0.5), categorySlug: 'yastik' };
    expect(beddingLayerY(0.5, overThrow, [duvetItem, throwItem])).toBeCloseTo(0.59, 9);
  });
  it('a lowest-layer guest is never lifted; the lift is capped at the seat range', () => {
    expect(beddingLayerY(0.5, { footprint: duvetItem.footprint, categorySlug: 'yatak-ortusu' }, [duvetItem])).toBe(0.5);
    expect(beddingLayerY(0.5, pillowGuest, [{ ...duvetItem, height: 2 }], 1.0)).toBe(1.0);
  });
});

describe('66-D hosts and validation', () => {
  const products = new Map<string, ProductDims>([
    ['bed', bedOf(160)],
    ['cot', dims('cot', { width: 1.4, depth: 1.5, height: 0.9, anchorType: 'FLOOR', categorySlug: 'cocuk-karyolasi', softHostGuests: [...BEDDING, 'kirlent'], softHostSeatFraction: 0.45 })],
    ['desk', dims('desk', { width: 2, depth: 1.5, height: 0.75, anchorType: 'FLOOR', categorySlug: 'calisma-masasi', carriesItems: true })],
    ['deskSoft', dims('deskSoft', { width: 2, depth: 1.5, height: 0.75, anchorType: 'FLOOR', categorySlug: 'calisma-masasi', carriesItems: true, softHostGuests: ['yastik'], softHostSeatFraction: 0.5 })],
    ['sofa', dims('sofa', { width: 2, depth: 0.9, height: 0.84, anchorType: 'FLOOR', categorySlug: 'kanepe', softHostGuests: ['kirlent'], softHostSeatFraction: 0.5 })],
    ['duvet', duvets[4]!],
    ['duvet2', { ...duvets[4]!, productId: 'duvet2' }],
    ['spread', spreads(0.025)[4]!],
    ['pillow', pillow1],
    ['pillow2', { ...pillow1, productId: 'pillow2' }],
    ['throw', throwBig],
    ['cushion', dims('cushion', { width: 0.45, depth: 0.15, height: 0.45, categorySlug: 'kirlent' })],
    ['cushion2', dims('cushion2', { width: 0.45, depth: 0.15, height: 0.45, categorySlug: 'kirlent' })],
  ]);
  const item = (id: string, productId: string, x: number, y: number, z: number, anchor: PlacedItem['anchor'], extra: Partial<PlacedItem> = {}): PlacedItem =>
    ({ id, productId, variantId: null, assetVersion: 1, anchor, position: { x, y, z }, rotationY: 0, origin: 'MANUAL', ...extra });
  const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), items });
  const run = (items: PlacedItem[]) => validateScene(room, scene(items), products, {});
  const surfaceIssues = (items: PlacedItem[]) => run(items).issues.filter((i) => i.code === 'ANCHOR_SURFACE');
  const overlaps = (items: PlacedItem[]) =>
    run(items).issues.filter((i) => i.code === 'ITEM_OVERLAP').map((i) => `${i.severity}:${String(i.details?.kind ?? '')}`);
  const bed = item('h', 'bed', 3, 0, 2.5, 'FLOOR');
  const seat = 0.45 * 1.1;
  const on = (id: string, productId: string, y: number, z: number, host = 'h', x = 3) =>
    item(id, productId, x, y, z, 'SURFACE', { parentItemId: host });

  it('a pillow over a duvet and over a bedspread: no overlap warning, no BLOCK', () => {
    const duvet = on('d', 'duvet', seat, 2.5 + 1.025 - 0.66);
    const pillow = on('p', 'pillow', seat + 0.05, 2.5 - 1.025 + 0.02 + 0.25);
    // Move the pillow into the duvet so the footprints really overlap.
    const overlapping = on('p', 'pillow', seat + 0.05, 2.5 + 0.2);
    expect(overlaps([bed, duvet, overlapping])).toEqual([]);
    expect(surfaceIssues([bed, duvet, overlapping])).toEqual([]);
    expect(run([bed, duvet, pillow]).issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    const spread = on('s', 'spread', seat, 2.5 + 1.025 - 0.95);
    expect(overlaps([bed, spread, overlapping])).toEqual([]);
    const thr = on('t', 'throw', seat + 0.012, 2.5 + 1.025 - 0.285);
    expect(overlaps([bed, spread, thr, on('p2', 'pillow', seat + 0.052, 2.5 - 0.5)])).toEqual([]);
  });
  it('two duvets (and two pillows) of the same layer on one bed still warn', () => {
    const z = 2.5 + 1.025 - 0.66;
    expect(overlaps([bed, on('d', 'duvet', seat, z), on('d2', 'duvet2', seat, z)])).toEqual(['WARNING:surface-guests']);
    expect(overlaps([bed, on('p', 'pillow', seat, 2.5), on('p2', 'pillow2', seat, 2.5)])).toEqual(['WARNING:surface-guests']);
    expect(overlaps([bed, on('s', 'spread', seat, 2.5 + 0.075), on('d', 'duvet', seat, z)])).toEqual(['WARNING:surface-guests']);
  });
  it('a desk (carriesItems) refuses a duvet and a throw, but still takes a cushion; the list admits a pillow on a carriesItems host', () => {
    const desk = item('h', 'desk', 3, 0, 2.5, 'FLOOR');
    expect(surfaceIssues([desk, on('d', 'duvet', 0.75, 2.5)])).toEqual([expect.objectContaining({ severity: 'BLOCK', details: { reason: 'host-disabled' } })]);
    expect(surfaceIssues([desk, on('t', 'throw', 0.75, 2.5)])).toEqual([expect.objectContaining({ details: { reason: 'host-disabled' } })]);
    expect(surfaceIssues([desk, on('k', 'cushion', 0.75, 2.5)])).toEqual([]);
    const deskSoft = item('h', 'deskSoft', 3, 0, 2.5, 'FLOOR');
    expect(surfaceIssues([deskSoft, on('p', 'pillow', 0.375, 2.5)])).toEqual([]);
    expect(surfaceIssues([deskSoft, on('d', 'duvet', 0.375, 2.5)]).map((i) => i.details?.reason)).toContain('host-disabled');
  });
  it('a cocuk-karyolasi-like soft host with bedding in its list accepts a duvet, a pillow and a cushion', () => {
    const cot = item('h', 'cot', 3, 0, 2.5, 'FLOOR');
    const y = 0.45 * 0.9;
    expect(surfaceIssues([cot, on('p', 'pillow', y, 2.5 - 0.5)])).toEqual([]);
    expect(surfaceIssues([cot, on('k', 'cushion', y, 2.5)])).toEqual([]);
    // A 1.6 duvet is wider than the 1.4 cot by more than the 2 cm overhang: the footprint rule refuses it, not the host rule.
    expect(surfaceIssues([cot, on('d', 'duvet', y, 2.5)])).toEqual([expect.objectContaining({ details: { reason: 'footprint' } })]);
    const sofa = item('h', 'sofa', 3, 0, 2.5, 'FLOOR');
    expect(surfaceIssues([sofa, on('p', 'pillow', 0.42, 2.5)]).map((i) => i.details?.reason)).toContain('host-disabled');
  });
  it('kirlent regression: cushions on a bed or a sofa, the same-category overlap warning, a desk accepting a cushion', () => {
    const sofa = item('h', 'sofa', 3, 0, 2.5, 'FLOOR');
    expect(surfaceIssues([sofa, on('k', 'cushion', 0.42, 2.5)])).toEqual([]);
    expect(surfaceIssues([bed, on('k', 'cushion', seat, 2.5)])).toEqual([]);
    expect(overlaps([sofa, on('k', 'cushion', 0.42, 2.5), on('k2', 'cushion2', 0.42, 2.5)])).toEqual(['WARNING:surface-guests']);
    // A cushion over a pillow is not a bedding pair: it keeps the warning.
    expect(overlaps([bed, on('k', 'cushion', seat, 2.5), on('p', 'pillow', seat, 2.5)])).toEqual(['WARNING:surface-guests']);
  });
  it('hostAcceptsGuest and hostCarriesGuest: bedding only through the soft list', () => {
    const p = (id: string) => products.get(id)!;
    expect(hostAcceptsGuest(p('desk'), 'FLOOR', p('duvet'))).toBe(false);
    expect(hostAcceptsGuest(p('desk'), 'FLOOR', p('cushion'))).toBe(true);
    expect(hostAcceptsGuest(p('bed'), 'FLOOR', p('duvet'))).toBe(true);
    expect(hostAcceptsGuest(p('cot'), 'FLOOR', p('pillow'))).toBe(true);
    expect(hostAcceptsGuest(p('sofa'), 'FLOOR', p('duvet'))).toBe(false);
    expect(hostAcceptsGuest(p('deskSoft'), 'FLOOR', p('pillow'))).toBe(true);
    expect(hostCarriesGuest(p('desk'), p('duvet'))).toBe(false);
    expect(hostCarriesGuest(p('desk'), p('cushion'))).toBe(true);
  });
});
