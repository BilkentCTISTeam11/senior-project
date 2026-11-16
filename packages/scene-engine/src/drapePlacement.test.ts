import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem } from '@keyif/scene-schema';
import type { DrapeMeta } from './drape';
import { itemDims } from './itemDims';
import { clampSurfaceGuest, guestBaseY, itemSurfaceSupport, restPlaneY, surfaceSpot } from './surfacePlacement';
import { beddingLayerItemOf, beddingSpot, beddingSpotLocal, pickFittingMember } from './bedding';
import { footprintOf, supportFootprintOf, validateScene, type ProductDims } from './validation';
import { placedItemRotationY, footprintCorners } from './geometry';

// 66-E E2a: hand-built from the rev 15 receipt table (§4.2b.1, 160 bed): outer 2.029 x 1.6275 x 0.226, down 0.0966, side 0.202, foot 0.167.
const polygon = rectangularRoomPolygon(8, 8);
const drape: DrapeMeta = { version: 4, side: 0.202, foot: 0.167, down: 0.0966, refW: 1.6, refL: 2.0 };
const fold = { width: 1.0, depth: 0.7, height: 0.15 };
const bed: ProductDims = {
  productId: 'bed', width: 1.65, depth: 2.04, height: 0.46, anchorType: 'FLOOR', categorySlug: 'yatak',
  carriesItems: false, softHostGuests: ['yorgan-nevresim', 'yatak-ortusu', 'yastik', 'battaniye'], softHostSeatFraction: 0.9,
};
const duvetDims: ProductDims = {
  productId: 'duvet', width: 2.029, depth: 1.6275, height: 0.226, anchorType: 'SURFACE', categorySlug: 'yorgan-nevresim', drape, fold,
};
const flatDims: ProductDims = { ...duvetDims, productId: 'flat', drape: undefined, fold: undefined };
const dims = new Map([['bed', bed], ['duvet', duvetDims], ['flat', flatDims]]);
const hostItem = (rotationY = 0): PlacedItem => ({
  id: 'bed-1', productId: 'bed', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 4, y: 0, z: 4 }, rotationY, origin: 'MANUAL',
});
const guestOf = (productId: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id: `${productId}-1`, productId, variantId: null, assetVersion: 1, anchor: 'SURFACE', parentItemId: 'bed-1',
  position: { x: 4, y: 0.4, z: 4 }, rotationY: 0, origin: 'MANUAL', ...extra,
});
const seat = 0.9 * 0.46;

describe('E2a: base height and rest plane', () => {
  it('a draped guest is placed at seat - down, a folded or flat one at seat', () => {
    expect(guestBaseY(seat, duvetDims, guestOf('duvet'))).toBeCloseTo(seat - 0.0966, 12);
    expect(guestBaseY(seat, duvetDims, guestOf('duvet', { fold: true }))).toBe(seat);
    expect(guestBaseY(seat, flatDims, guestOf('flat'))).toBe(seat);
    expect(guestBaseY(seat, undefined, { })).toBe(seat);
    const host = hostItem();
    const draped = surfaceSpot(host, bed, guestOf('duvet'), duvetDims, polygon)!;
    expect(draped.position.y).toBeCloseTo(seat - 0.0966, 12);
    const folded = guestOf('duvet', { fold: true });
    const foldedSpot = surfaceSpot(host, bed, folded, itemDims(folded, dims)!, polygon)!;
    expect(foldedSpot.position.y).toBeCloseTo(seat, 12);
  });
  it('restPlaneY adds down for a draped guest only', () => {
    const item = guestOf('duvet', { position: { x: 4, y: seat - 0.0966, z: 4 } });
    expect(restPlaneY(item, duvetDims)).toBeCloseTo(seat, 12);
    expect(restPlaneY({ ...item, fold: true }, duvetDims)).toBe(item.position.y);
    expect(restPlaneY(item, flatDims)).toBe(item.position.y);
  });
});

describe('E2a: itemDims with fold', () => {
  it('returns the folded bounds and no drape for fold === true, the product dims otherwise', () => {
    const folded = itemDims(guestOf('duvet', { fold: true }), dims)!;
    expect(folded).toMatchObject({ width: 1.0, depth: 0.7, height: 0.15 });
    expect(folded.drape).toBeUndefined();
    expect(itemDims(guestOf('duvet'), dims)).toBe(duvetDims);
    expect(itemDims(guestOf('duvet', { fold: false }), dims)).toBe(duvetDims);
    expect(itemDims(guestOf('flat', { fold: true }), dims)).toBe(flatDims); // no fold metadata: unchanged (fold-invalid is E3/E4)
  });
  it('an item pinned to an older asset version is flat: no drape, no fold, even with fold === true', () => {
    const versioned = new Map([['duvet', { ...duvetDims, recessAssetVersion: 3 }]]);
    const pinned = itemDims(guestOf('duvet', { assetVersion: 2, fold: true }), versioned)!;
    expect(pinned.drape).toBeUndefined();
    expect(pinned.fold).toBeUndefined();
    expect(pinned).toMatchObject({ width: duvetDims.width, depth: duvetDims.depth, height: duvetDims.height });
    expect(itemDims(guestOf('duvet', { assetVersion: 2 }), versioned)!.drape).toBeUndefined();
    // Bound to the current version it keeps both.
    expect(itemDims(guestOf('duvet', { assetVersion: 3 }), versioned)!.drape).toBeDefined();
    expect(itemDims(guestOf('duvet', { assetVersion: 3, fold: true }), versioned)).toMatchObject({ width: 1.0, depth: 0.7, height: 0.15 });
  });
});

describe('E2a: supportFootprintOf', () => {
  it('is offset -foot/2 along the item +Z at 0, 90, 180 and 270 degrees', () => {
    for (const quarter of [0, 1, 2, 3]) {
      const rotationY = (quarter * Math.PI) / 2;
      const item = guestOf('duvet', { rotationY, position: { x: 3, y: 0, z: 5 } });
      const fp = footprintOf(item, duvetDims, polygon);
      const sfp = supportFootprintOf(item, duvetDims, polygon);
      expect(sfp.width).toBeCloseTo(2.029 - 2 * 0.202, 12);
      expect(sfp.depth).toBeCloseTo(1.6275 - 0.167, 12);
      expect(sfp.rotationY).toBe(fp.rotationY);
      // The convention of `footprintCorners`: local +Z maps to world (sin, cos).
      const theta = placedItemRotationY(item, polygon);
      expect(sfp.cx - fp.cx).toBeCloseTo((-0.167 / 2) * Math.sin(theta), 12);
      expect(sfp.cz - fp.cz).toBeCloseTo((-0.167 / 2) * Math.cos(theta), 12);
      // The support foot edge lies 0.167 m inside the outer foot edge (centre of the local +Z edge).
      const outerFoot = footprintCorners(fp), supportFoot = footprintCorners(sfp);
      const mid = (c: ReturnType<typeof footprintCorners>) => [(c[2]![0] + c[3]![0]) / 2, (c[2]![1] + c[3]![1]) / 2];
      expect(Math.hypot(mid(outerFoot)[0]! - mid(supportFoot)[0]!, mid(outerFoot)[1]! - mid(supportFoot)[1]!)).toBeCloseTo(0.167, 12);
    }
  });
  it('equals footprintOf for a flat, a folded and a non-SURFACE item', () => {
    for (const item of [guestOf('flat'), guestOf('duvet', { fold: true }), guestOf('duvet', { anchor: 'FLOOR', parentItemId: undefined }), hostItem(0.3)]) {
      const d = item.productId === 'bed' ? bed : item.productId === 'flat' ? flatDims : duvetDims;
      expect(supportFootprintOf(item, d, polygon)).toEqual(footprintOf(item, d, polygon));
    }
  });
});

describe('E2a: spots, clamp and fit use the support footprint', () => {
  it('a draped duvet spot puts the support foot edge at the bed bbox end (all four rotations)', () => {
    for (const quarter of [0, 1, 2, 3]) {
      const host = hostItem((quarter * Math.PI) / 2);
      const guest = guestOf('duvet');
      const spot = beddingSpot(host, bed, guest, duvetDims, polygon)!;
      expect(spot).not.toBeNull();
      const placed = { ...guest, position: spot.position, rotationY: spot.rotationY };
      // The support depth edge in host-local z.
      const theta = spot.rotationY, sfp = supportFootprintOf(placed, duvetDims, polygon);
      const localZ = (sfp.cx - host.position.x) * Math.sin(theta) + (sfp.cz - host.position.z) * Math.cos(theta);
      expect(localZ + sfp.depth / 2).toBeCloseTo(bed.depth / 2, 9);
      expect(spot.position.y).toBeCloseTo(seat - 0.0966, 12);
    }
  });
  it('beddingSpotLocal: draped z = H/2 - D/2 + foot, folded (no drape) z = H/2 - fold.depth/2', () => {
    expect(beddingSpotLocal(bed, duvetDims)!.z).toBeCloseTo(bed.depth / 2 - 1.6275 / 2 + 0.167, 12);
    expect(beddingSpotLocal(bed, { ...duvetDims, depth: fold.depth, drape: undefined })!.z).toBeCloseTo(bed.depth / 2 - fold.depth / 2, 12);
  });
  it('fitsHost judges the support footprint: a draped member wider than the bed by its skirt still fits', () => {
    // Outer width 2.029 > bed 1.65 + 2 cm, support 1.625 <= 1.65 + 0.02; the flat product of the same outer size does not fit.
    expect(pickFittingMember([duvetDims], bed, null, 'match')).toBe(duvetDims);
    expect(pickFittingMember([flatDims], bed, null, 'match')).toBeNull();
  });
  it('clampSurfaceGuest round trip stays within host + 2 cm on the support footprint, and is idempotent', () => {
    for (const quarter of [0, 1, 2, 3]) {
      const host = hostItem((quarter * Math.PI) / 2 + 0.3);
      const far = guestOf('duvet', { position: { x: 9, y: 0, z: 9 }, rotationY: host.rotationY });
      const clamped = clampSurfaceGuest(host, bed, far, duvetDims, polygon);
      const probe = clamped;
      expect(itemSurfaceSupport(host, bed, probe, duvetDims, polygon).supported).toBe(true);
      const again = clampSurfaceGuest(host, bed, probe, duvetDims, polygon);
      expect(again.position.x).toBeCloseTo(clamped.position.x, 9);
      expect(again.position.z).toBeCloseTo(clamped.position.z, 9);
      // Support centre inside the host box by the 2 cm overhang rule.
      const sfp = supportFootprintOf(probe, duvetDims, polygon);
      const c = Math.cos(sfp.rotationY), s = Math.sin(sfp.rotationY);
      const lx = (sfp.cx - host.position.x) * c - (sfp.cz - host.position.z) * s;
      const lz = (sfp.cx - host.position.x) * s + (sfp.cz - host.position.z) * c;
      expect(Math.abs(lx) + sfp.width / 2).toBeLessThanOrEqual(bed.width / 2 + 0.02 + 1e-9);
      expect(Math.abs(lz) + sfp.depth / 2).toBeLessThanOrEqual(bed.depth / 2 + 0.02 + 1e-9);
    }
  });
  it('a non-drape guest clamps exactly as before (the footprint is the bbox)', () => {
    const host = hostItem(0.3);
    const far = guestOf('flat', { position: { x: 9, y: 0, z: 9 }, rotationY: host.rotationY });
    const out = clampSurfaceGuest(host, bed, far, flatDims, polygon);
    expect(out.position.y).toBe(far.position.y);
    const sfp = supportFootprintOf(out, flatDims, polygon);
    expect(sfp).toEqual(footprintOf(out, flatDims, polygon));
  });
  it('beddingLayerItemOf: y is the rest plane and y + height is the top, for draped and flat guests', () => {
    const draped = guestOf('duvet', { position: { x: 4, y: seat - 0.0966, z: 4 } });
    const a = beddingLayerItemOf(draped, duvetDims, polygon);
    expect(a.y).toBeCloseTo(seat, 12);
    expect(a.y! + a.height).toBeCloseTo(seat - 0.0966 + 0.226, 12);
    expect(a.footprint.depth).toBeCloseTo(1.6275 - 0.167, 12);
    const flat = guestOf('flat', { position: { x: 4, y: seat, z: 4 } });
    const b = beddingLayerItemOf(flat, flatDims, polygon);
    expect(b).toMatchObject({ y: seat, height: 0.226 });
    expect(b.footprint).toEqual(footprintOf(flat, flatDims, polygon));
  });
});

describe('E2a: validation judges the support footprint (acceptance tests 2 and 3)', () => {
  const room = {
    schemaVersion: 1 as const, source: 'CONFIGURATOR_RECT' as const, originClass: 'C' as const, floorPolygon: rectangularRoomPolygon(3, 4),
    ceilingHeight: 2.6, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  };
  const sceneOf = (items: PlacedItem[]) => ({
    schemaVersion: 1 as const, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [],
    openings: [], lighting: { preset: 'DAYLIGHT' as const, fixtureItemId: null },
  });
  const codes = (item: PlacedItem, d: ProductDims) => {
    // The bed at x = 0.85 touches the left wall; the duvet overhangs the wall by its side skirt (0.202) beyond the bed edge.
    const host: PlacedItem = { ...hostItem(), position: { x: 0.825 + 0.0001, y: 0, z: 2 } };
    const guest: PlacedItem = { ...item, position: { x: host.position.x, y: 0, z: host.position.z } };
    const result = validateScene(room, sceneOf([host, guest]), new Map([['bed', bed], [d.productId, d]]));
    return result.issues.filter((i) => i.severity === 'BLOCK' && i.code !== 'ANCHOR_SURFACE').map((i) => i.code);
  };
  it('a draped duvet whose skirt crosses the wall is not a ROOM_BOUNDARY; the same bbox as a flat product is', () => {
    expect(codes(guestOf('duvet'), duvetDims)).not.toContain('ROOM_BOUNDARY');
    expect(codes(guestOf('flat'), flatDims)).toContain('ROOM_BOUNDARY');
  });
});
