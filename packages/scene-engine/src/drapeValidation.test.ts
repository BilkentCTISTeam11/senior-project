import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { DrapeMeta } from './drape';
import { BEDDING_STACK_ALLOWANCE } from './softHost';
import { beddingSpot } from './bedding';
import { restPlaneY, clampSurfaceGuest } from './surfacePlacement';
import { supportFootprintOf, validateScene, type Issue, type ProductDims } from './validation';

// 66-E E4: validation of draped and folded bedding (rev 15 §5a.4-5a.6, acceptance tests 4, 5, 11, 12) and the D1 stack allowance.
const LEAF = 'yorgan-nevresim';
const WIDTHS = [0.9, 1.0, 1.2, 1.4, 1.6, 1.8] as const;
const HEIGHTS = [0.46, 0.31] as const; // B1 beds: seat 0.414 and 0.279
const DOWN = 0.0966;
const FOLD = { width: 0.9, depth: 0.55, height: 0.24 };
const memberOf = (refW: number, id: string, patch: Partial<ProductDims> = {}, drape: Partial<DrapeMeta> = {}): ProductDims => {
  const d: DrapeMeta = { version: 4, side: 0.202, foot: 0.167, down: DOWN, refW, refL: 2.0, ...drape };
  return {
    productId: id, categorySlug: LEAF, anchorType: 'SURFACE', drape: d, fold: FOLD, height: 0.226,
    width: refW + 0.025 + 2 * d.side, depth: 2.0 + 0.008 - 0.55 + d.foot, ...patch,
  };
};
/** A flat product (no drape, no fold) sized to fit the 1.6 bed. */
const flatOf = (id = 'flat'): ProductDims => ({ productId: id, categorySlug: LEAF, anchorType: 'SURFACE', width: 1.6, depth: 1.6, height: 0.13 });
const bedOf = (refW: number, height: number, patch: Partial<ProductDims> = {}): ProductDims => ({
  productId: 'bed', width: refW + 0.05, depth: 2.04, height, anchorType: 'FLOOR', categorySlug: 'yatak', carriesItems: false,
  softHostGuests: [LEAF, 'yatak-ortusu', 'yastik', 'battaniye'], softHostSeatFraction: 0.45, ...patch,
});
const seatOf = (height: number) => 0.9 * height; // the low-model rule: both B1 heights are below 0.6
const floorOf = (w: number, d: number, patch: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(w, d),
  ceilingHeight: 2.6, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...patch,
}) as RoomDocument;
const sceneOf = (items: PlacedItem[]): SceneDocument => ({
  schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [],
  openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
}) as unknown as SceneDocument;
const hostAt = (x: number, z: number, rotationY = 0): PlacedItem => ({
  id: 'bed-1', productId: 'bed', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x, y: 0, z }, rotationY, origin: 'MANUAL',
});
const guestOf = (productId: string, position: PlacedItem['position'], extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id: `${productId}-1`, productId, variantId: null, assetVersion: 1, anchor: 'SURFACE', parentItemId: 'bed-1', position, rotationY: 0, origin: 'MANUAL', ...extra,
});
/** The guest at its derived spot (x, z and the base y of the state in use). */
function spotted(host: PlacedItem, hostDims: ProductDims, productId: string, dims: ProductDims, room: RoomDocument, extra: Partial<PlacedItem> = {}): PlacedItem {
  const probe = guestOf(productId, { x: 0, y: 0, z: 0 }, extra);
  const folded = extra.fold === true && dims.fold ? { ...dims, width: dims.fold.width, depth: dims.fold.depth, height: dims.fold.height, drape: undefined } : dims;
  const spot = beddingSpot(host, hostDims, probe, folded, room.floorPolygon)!;
  return { ...probe, position: spot.position, rotationY: spot.rotationY };
}
const BLOCKS = (issues: readonly Issue[]) => issues.filter((i) => i.severity === 'BLOCK');
const reasons = (issues: readonly Issue[], severity: 'BLOCK' | 'WARNING' = 'BLOCK') =>
  issues.filter((i) => i.code === 'ANCHOR_SURFACE' && i.severity === severity).map((i) => String(i.details?.reason));
const POSITION_CODES = ['ANCHOR_SURFACE', 'ROOM_BOUNDARY', 'OPENING_FRAME_COLLISION', 'STRUCTURE_COLLISION', 'VERTICAL_BOUNDARY'];

describe('E4: rest plane and spot (acceptance test 4)', () => {
  it('every width on both B1 heights: the member at its derived spot has none of the five position codes; y = seat is base-height', () => {
    const room = floorOf(6, 6);
    for (const h of HEIGHTS) for (const w of WIDTHS) {
      const bed = bedOf(w, h), duvet = memberOf(w, 'duvet');
      const products = new Map([['bed', bed], ['duvet', duvet]]);
      const host = hostAt(3, 3), good = spotted(host, bed, 'duvet', duvet, room);
      expect(good.position.y).toBeCloseTo(seatOf(h) - DOWN, 12);
      const ok = validateScene(room, sceneOf([host, good]), products, {});
      expect(ok.issues.filter((i) => POSITION_CODES.includes(i.code) && i.severity === 'BLOCK'), `${w} H${h}`).toEqual([]);
      expect(BLOCKS(ok.issues), `${w} H${h}`).toEqual([]);
      const floating = { ...good, position: { ...good.position, y: seatOf(h) } };
      const bad = validateScene(room, sceneOf([host, floating]), products, {});
      expect(reasons(bad.issues), `${w} H${h}`).toEqual(['base-height']);
      expect(restPlaneY(floating, duvet)).toBeCloseTo(seatOf(h) + DOWN, 12);
      // Saved before with the same product and host: y = seat puts the rest plane at seat + down, outside the wide softSeatRange
      // (0.95 h) on these low beds, so even a saved item is a BLOCK (the fallback is the seat range, not "anything goes").
      const saved = new Map([[floating.id, { productId: 'duvet', parentItemId: 'bed-1', hostProductId: 'bed' }]]);
      const soft = validateScene(room, sceneOf([host, floating]), products, { previousSurfaceBindings: saved });
      expect(reasons(soft.issues), `${w} H${h}`).toEqual(['base-height']);
      // A rest plane inside the range but off the seat plane (an older seat fraction) stays a WARNING.
      const inside = { ...good, position: { ...good.position, y: good.position.y - 0.03 } };
      const kept = validateScene(room, sceneOf([host, inside]), products, { previousSurfaceBindings: new Map([[inside.id, { productId: 'duvet', parentItemId: 'bed-1', hostProductId: 'bed' }]]) });
      expect(reasons(kept.issues), `${w} H${h}`).toEqual([]);
      expect(reasons(kept.issues, 'WARNING'), `${w} H${h}`).toEqual(['base-height']);
      // A wildly wrong y (5 m) is a BLOCK even under the saved binding.
      const wild = { ...good, position: { ...good.position, y: 5 } };
      const wildSaved = validateScene(room, sceneOf([host, wild]), products, { previousSurfaceBindings: new Map([[wild.id, { productId: 'duvet', parentItemId: 'bed-1', hostProductId: 'bed' }]]) });
      expect(reasons(wildSaved.issues), `${w} H${h}`).toEqual(['base-height']);
    }
  });
  it('a saved SURFACE fold:true item whose dims lost the fold metadata (flag off) is a WARNING under the saved binding, a BLOCK as new', () => {
    const room = floorOf(6, 6), bed = bedOf(1.6, 0.46), flat = { ...memberOf(1.6, 'duvet'), drape: undefined, fold: undefined };
    const products = new Map([['bed', bed], ['duvet', flat]]);
    const host = hostAt(3, 3);
    const item = guestOf('duvet', { x: 3, y: seatOf(0.46), z: 3 }, { fold: true });
    const saved = new Map([[item.id, { productId: 'duvet', parentItemId: 'bed-1', hostProductId: 'bed' }]]);
    const kept = validateScene(room, sceneOf([host, item]), products, { previousSurfaceBindings: saved });
    expect(reasons(kept.issues)).not.toContain('fold-invalid');
    expect(reasons(kept.issues, 'WARNING')).toContain('fold-invalid');
    const fresh = validateScene(room, sceneOf([host, item]), products, {});
    expect(reasons(fresh.issues)).toContain('fold-invalid');
  });
  it('a flat product without metadata keeps the old seat range (y = seat or anywhere in the band is fine)', () => {
    const room = floorOf(6, 6), bed = bedOf(1.6, 0.46);
    const flat = flatOf();
    const products = new Map([['bed', bed], ['flat', flat]]);
    for (const y of [seatOf(0.46), 0.1, 0.43]) {
      const r = validateScene(room, sceneOf([hostAt(3, 3), guestOf('flat', { x: 3, y, z: 3 + 1.02 - flat.depth / 2 })]), products, {});
      expect(reasons(r.issues), `y ${y}`).toEqual([]);
    }
    const out = validateScene(room, sceneOf([hostAt(3, 3), guestOf('flat', { x: 3, y: 0.01, z: 3.2 })]), products, {});
    expect(reasons(out.issues)).toEqual(['base-height']);
  });
  it('a folded guest rests at the seat (no down); at seat - down it is a base-height BLOCK', () => {
    const room = floorOf(6, 6), bed = bedOf(1.6, 0.46), duvet = memberOf(1.6, 'duvet');
    const products = new Map([['bed', bed], ['duvet', duvet]]);
    const host = hostAt(3, 3), folded = spotted(host, bed, 'duvet', duvet, room, { fold: true });
    expect(folded.position.y).toBeCloseTo(seatOf(0.46), 12);
    expect(BLOCKS(validateScene(room, sceneOf([host, folded]), products, {}).issues)).toEqual([]);
    const sunk = { ...folded, position: { ...folded.position, y: seatOf(0.46) - DOWN } };
    expect(reasons(validateScene(room, sceneOf([host, sunk]), products, {}).issues)).toEqual(['base-height']);
  });
});

describe('E4: reasons', () => {
  const room = floorOf(6, 6), bed = bedOf(1.6, 0.46), duvet = memberOf(1.6, 'duvet');
  const products = new Map([['bed', bed], ['duvet', duvet]]);
  const host = hostAt(3, 3), good = spotted(host, bed, 'duvet', duvet, room);
  const run = (g: PlacedItem, p = products, h = host, saved = false) =>
    validateScene(room, sceneOf([h, g]), p, saved ? { previousSurfaceBindings: new Map([[g.id, { productId: g.productId, parentItemId: 'bed-1', hostProductId: h.productId }]]) } : {});

  it('drape-offset: 0.011 m from the spot is flagged, 0.009 m is not; a saved one only warns', () => {
    const at = (dx: number, dz = 0) => ({ ...good, position: { ...good.position, x: good.position.x + dx, z: good.position.z + dz } });
    expect(reasons(run(at(0.011)).issues)).toEqual(['drape-offset']);
    expect(reasons(run(at(0, -0.011)).issues)).toEqual(['drape-offset']);
    expect(reasons(run(at(0.009)).issues)).toEqual([]);
    const soft = run(at(0.011), products, host, true);
    expect(reasons(soft.issues)).toEqual([]);
    expect(reasons(soft.issues, 'WARNING')).toEqual(['drape-offset']);
  });
  it('drape-offset follows the host rotation', () => {
    const turned = hostAt(3, 3, Math.PI / 2), g = spotted(turned, bed, 'duvet', duvet, room);
    expect(g.rotationY).toBeCloseTo(Math.PI / 2, 12);
    expect(reasons(run(g, products, turned).issues)).toEqual([]);
    expect(reasons(run({ ...g, position: { ...g.position, x: g.position.x + 0.02 } }, products, turned).issues)).toEqual(['drape-offset']);
  });
  it('drape-rotation (acceptance test 11): 90 and 180 degrees are BLOCKs, a saved one warns; folded alike; pillow and throw are not affected', () => {
    for (const turn of [Math.PI / 2, Math.PI]) {
      const r = run({ ...good, rotationY: turn });
      expect(reasons(r.issues)).toContain('drape-rotation');
      const soft = run({ ...good, rotationY: turn }, products, host, true);
      expect(reasons(soft.issues)).not.toContain('drape-rotation');
      expect(reasons(soft.issues, 'WARNING')).toContain('drape-rotation');
    }
    expect(reasons(run({ ...good, rotationY: 0.5 * (Math.PI / 180) }).issues)).toEqual([]);
    const folded = spotted(host, bed, 'duvet', duvet, room, { fold: true });
    expect(reasons(run({ ...folded, rotationY: Math.PI / 2 }).issues)).toContain('drape-rotation');
    const pillow: ProductDims = { productId: 'pillow', categorySlug: 'yastik', anchorType: 'SURFACE', width: 0.6, depth: 0.4, height: 0.15 };
    const throwDims: ProductDims = { productId: 'throw', categorySlug: 'battaniye', anchorType: 'SURFACE', width: 1.4, depth: 1.6, height: 0.05 };
    const withBedding = new Map([...products, ['pillow', pillow], ['throw', throwDims]]);
    for (const [id, d, z] of [['pillow', pillow, 3 - 1.02 + 0.1 + 0.2], ['throw', throwDims, 3 + 1.02 - 0.8]] as const) {
      const g = guestOf(id, { x: 3, y: seatOf(0.46), z }, { rotationY: Math.PI / 2 });
      expect(reasons(run(g, withBedding).issues), d.productId).toEqual([]);
    }
  });
  it('fold-invalid: fold on a flat product, on a product without fold metadata and on a throw (layer 1)', () => {
    const flat = flatOf();
    const noFold = { ...duvet, productId: 'nofold', fold: undefined };
    const throwDims: ProductDims = { productId: 'throw', categorySlug: 'battaniye', anchorType: 'SURFACE', width: 1.4, depth: 1.6, height: 0.05, fold: FOLD };
    const all = new Map([...products, ['flat', flat], ['nofold', noFold], ['throw', throwDims]]);
    const z = 3 + 1.02 - 0.8;
    for (const [id, d] of [['flat', flat], ['nofold', noFold], ['throw', throwDims]] as const) {
      const g = guestOf(id, { x: 3, y: seatOf(0.46), z }, { fold: true });
      expect(reasons(run(g, all).issues), d.productId).toContain('fold-invalid');
    }
    // A saved one is still a BLOCK; fold = false is nothing.
    expect(reasons(run(guestOf('flat', { x: 3, y: seatOf(0.46), z }, { fold: false }), all).issues)).toEqual([]);
  });
  it('fold-required: a draped guest that does not fit where the folded model does is a BLOCK, a WARNING when saved', () => {
    const low = bedOf(1.6, 0.31), tall = memberOf(1.6, 'deep', {}, { down: 0.3 }); // 0.279 - 0.3 < 0.02
    const p = new Map([['bed', low], ['deep', tall]]);
    const g = guestOf('deep', { x: 3, y: 0.279 - 0.3, z: 3 + 1.02 - 1.4605 / 2 + 0.167 / 2 });
    expect(reasons(run(g, p, host).issues)).toEqual(['fold-required']);
    const soft = run(g, p, host, true);
    expect(reasons(soft.issues)).toEqual([]);
    expect(reasons(soft.issues, 'WARNING')).toEqual(['fold-required']);
  });
  it('fold-fit: even the folded model does not fit (180 duvet on a 90 bed); the folded guest of an oversize product', () => {
    const narrow = bedOf(0.9, 0.46), big = memberOf(1.8, 'big', { fold: { width: 1.1, depth: 0.6, height: 0.24 } });
    const p = new Map([['bed', narrow], ['big', big]]);
    const folded = guestOf('big', { x: 3, y: seatOf(0.46), z: 3 + 1.02 - 0.3 }, { fold: true });
    expect(reasons(run(folded, p).issues)).toEqual(['fold-fit']);
  });
  it('drape-host: a sofa that lists the leaf; a carriesItems desk for a drape leaf that is not a bedding category', () => {
    const sofa = bedOf(1.6, 0.84, { productId: 'bed', categorySlug: 'kanepe' });
    const g = guestOf('duvet', { x: 3, y: 0.4, z: 3.5 });
    expect(reasons(run(g, new Map([['bed', sofa], ['duvet', duvet]])).issues)).toEqual(['drape-host']);
    const desk = bedOf(1.6, 0.75, { productId: 'bed', categorySlug: 'calisma-masasi', carriesItems: true, softHostGuests: undefined, softHostSeatFraction: undefined });
    // E6b: the fitted sheet is a bedding category now, so a carriesItems desk never carries it (the same host-disabled as the duvet).
    const sheet = memberOf(1.6, 'sheet', { categorySlug: 'carsaf' });
    expect(reasons(run(guestOf('sheet', { x: 3, y: 0.75, z: 3.5 }), new Map([['bed', desk], ['sheet', sheet]])).issues)).toContain('host-disabled');
    // A bedding category is never carried: the old host-disabled stays.
    expect(reasons(run(g, new Map([['bed', desk], ['duvet', duvet]])).issues)).toContain('host-disabled');
  });
  it('a saved draped guest whose host stopped listing it keeps the old SURFACE_HOST_NO_LONGER_ALLOWED warning', () => {
    const closed = { ...bed, softHostGuests: [] };
    const r = run(good, new Map([['bed', closed], ['duvet', duvet]]), host, true);
    expect(r.issues.filter((i) => i.code === 'SURFACE_HOST_NO_LONGER_ALLOWED').map((i) => i.severity)).toEqual(['WARNING']);
    expect(reasons(r.issues)).toEqual([]);
  });
  it('byte-identical for a non-drape guest (flat dims, flag-off products): same issues as the same scene before E4', () => {
    const flat = flatOf();
    const g = guestOf('flat', { x: 3, y: seatOf(0.46), z: 3 + 1.02 - flat.depth / 2 });
    const r = run(g, new Map([['bed', bed], ['flat', flat]]));
    expect(reasons(r.issues)).toEqual([]);
  });
});

describe('E4: collisions use the support footprint (acceptance test 5, §5a.6)', () => {
  // A bed flush against the left wall (x = 0) and the head wall (z = 0); the duvet's skirt reaches 0.202 beyond the bed.
  const bed = bedOf(1.6, 0.46), duvet = memberOf(1.6, 'duvet'), flat = { ...duvet, productId: 'flat', drape: undefined, fold: undefined };
  const products = new Map([['bed', bed], ['duvet', duvet], ['flat', flat]]);
  const hostFlush = hostAt(0.825, 1.02);
  const codesOf = (room: RoomDocument, items: PlacedItem[], extra: ProductDims[] = []) =>
    validateScene(room, sceneOf(items), new Map([...products, ...extra.map((d) => [d.productId, d] as const)]), { skipWalkway: true }).issues;

  it('a bed flush to a wall with the skirt crossing it validates; the same outline as a flat product is a ROOM_BOUNDARY', () => {
    const room = floorOf(4, 4);
    const draped = spotted(hostFlush, bed, 'duvet', duvet, room);
    const issues = codesOf(room, [hostFlush, draped]);
    expect(issues.filter((i) => i.id === undefined && i.itemIds.includes(draped.id) && i.severity === 'BLOCK')).toEqual([]);
    expect(BLOCKS(issues)).toEqual([]);
    expect(issues.filter((i) => i.itemIds.includes(draped.id))).toEqual([]); // no wall clearance warning either
    const asFlat = { ...draped, productId: 'flat' };
    expect(codesOf(room, [hostFlush, { ...asFlat, id: 'flat-1' }]).map((i) => i.code)).toContain('ROOM_BOUNDARY');
  });
  it('a support footprint outside the polygon is still a BLOCK', () => {
    const room = floorOf(4, 4);
    const out = hostAt(0.7, 1.02); // the bed itself 0.125 m through the wall
    const draped = spotted(out, bed, 'duvet', duvet, room);
    expect(codesOf(room, [out, draped]).filter((i) => i.severity === 'BLOCK' && i.itemIds.includes(draped.id)).map((i) => i.code)).toContain('ROOM_BOUNDARY');
  });
  it('a column beside the bed: the skirt may clip it, the support may not', () => {
    // Bed right edge x = 3.025 + 0.825 -> centre 3, bed 2.175..3.825 (width 1.65); outer skirt reaches 4.027.
    const column = (x: number) => ({ id: 'column', kind: 'COLUMN' as const, shape: 'RECT' as const, x, z: 2, width: 0.2, depth: 0.2, rotationY: 0 });
    const hostMid = hostAt(3, 2), room = (x: number) => floorOf(8, 5, { structures: [column(x)] } as Partial<RoomDocument>);
    const draped = spotted(hostMid, bed, 'duvet', duvet, room(0));
    const flatGuest = { ...draped, id: 'flat-1', productId: 'flat' };
    const clip = codesOf(room(4.0), [hostMid, draped]); // column 3.9..4.1: inside the skirt, outside the bed (3.825)
    expect(clip.filter((i) => i.code === 'STRUCTURE_COLLISION')).toEqual([]);
    expect(codesOf(room(4.0), [hostMid, flatGuest]).filter((i) => i.code === 'STRUCTURE_COLLISION' && i.itemIds.includes('flat-1'))).not.toEqual([]);
  });
  it('a window frame beside the bed: the skirt may clip it, the support may not', () => {
    // Right wall (x = 8), a low window along z 0.5..3.5, frame 0.06 deep: x 7.94..8. The bed (centre 7.05, right edge 7.875) clears
    // it, the support (right edge 7.8625) too, the outer skirt (8.0645) does not.
    const room = floorOf(8, 5, { openings: [{ id: 'w', type: 'WINDOW', wallIndex: 1, offset: 0.5, width: 3, height: 1.5, sillHeight: 0.05, swing: 'NONE' }] } as Partial<RoomDocument>);
    const hostWin = hostAt(7.05, 2);
    const draped = spotted(hostWin, bed, 'duvet', duvet, room);
    const flatGuest = { ...draped, id: 'flat-1', productId: 'flat' };
    const frame = (items: PlacedItem[], id: string) => codesOf(room, items).filter((i) => i.code === 'OPENING_FRAME_COLLISION' && i.itemIds.includes(id));
    expect(frame([hostWin, draped], draped.id)).toEqual([]);
    expect(frame([hostWin, flatGuest], 'flat-1')).not.toEqual([]);
  });
  it('neighbours and nightstands ignore the cloth: a nightstand against the skirt raises nothing on the guest', () => {
    const room = floorOf(8, 5);
    const hostMid = hostAt(3, 2), draped = spotted(hostMid, bed, 'duvet', duvet, room);
    const stand: ProductDims = { productId: 'stand', width: 0.4, depth: 0.4, height: 0.5, anchorType: 'FLOOR', categorySlug: 'komodin' };
    // Bed right edge 3.825; the stand at 3.85..4.25 overlaps the skirt (to 4.027) but not the bed.
    const items = [hostMid, draped, { id: 'stand-1', productId: 'stand', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 4.05, y: 0, z: 2 }, rotationY: 0, origin: 'MANUAL' } as PlacedItem];
    const issues = validateScene(room, sceneOf(items), new Map([...products, ['stand', stand]]), {}).issues;
    expect(issues.filter((i) => i.itemIds.includes(draped.id))).toEqual([]);
  });
  it('VERTICAL_BOUNDARY counts the full bbox with y at the lowest hem', () => {
    const lowRoom = floorOf(8, 5, { ceilingHeight: 0.5 });
    const hostMid = hostAt(3, 2), draped = spotted(hostMid, bed, 'duvet', duvet, lowRoom);
    // top = hem + 0.226 = 0.414 - 0.0966 + 0.226 = 0.543 > 0.5
    expect(codesOf(lowRoom, [hostMid, draped]).filter((i) => i.code === 'VERTICAL_BOUNDARY' && i.itemIds.includes(draped.id))).not.toEqual([]);
    expect(codesOf(floorOf(8, 5, { ceilingHeight: 0.6 }), [hostMid, draped]).filter((i) => i.code === 'VERTICAL_BOUNDARY')).toEqual([]);
    const below = { ...draped, position: { ...draped.position, y: -0.01 } };
    expect(codesOf(floorOf(8, 5), [hostMid, below]).filter((i) => i.code === 'VERTICAL_BOUNDARY' && i.itemIds.includes(draped.id))).not.toEqual([]);
  });
  it('sibling guests overlap on their support footprints: two draped covers on one bed warn; a folded duvet over a bedspread-like cover warns (v1 limit)', () => {
    const room = floorOf(8, 5), hostMid = hostAt(3, 2);
    const second = { ...duvet, productId: 'duvet2' };
    const a = spotted(hostMid, bed, 'duvet', duvet, room), b = { ...spotted(hostMid, bed, 'duvet2', second, room), id: 'second-1' };
    const overlap = (items: PlacedItem[]) => validateScene(room, sceneOf(items), new Map([...products, ['duvet2', second]]), {}).issues
      .filter((i) => i.code === 'ITEM_OVERLAP').map((i) => `${i.severity}:${String(i.details?.kind)}`);
    expect(overlap([hostMid, a, b])).toEqual(['WARNING:surface-guests']);
    const folded = { ...spotted(hostMid, bed, 'duvet2', second, room, { fold: true }), id: 'second-1', fold: true };
    expect(overlap([hostMid, a, folded])).toEqual(['WARNING:surface-guests']);
  });
});

describe('E4: clampSurfaceGuest stays within host + 2 cm and round-trips (acceptance test 12)', () => {
  it('a drape guest dragged to the clamp limit is inside the 2 cm band and the clamp is idempotent', () => {
    const room = floorOf(8, 8), bed = bedOf(1.6, 0.46), duvet = memberOf(1.6, 'duvet');
    for (const turn of [0, 0.3, Math.PI / 2, Math.PI]) {
      const host = hostAt(4, 4, turn), far = guestOf('duvet', { x: 9, y: 0, z: 9 }, { rotationY: turn });
      const once = clampSurfaceGuest(host, bed, far, duvet, room.floorPolygon);
      const again = clampSurfaceGuest(host, bed, once, duvet, room.floorPolygon);
      expect(again.position.x).toBeCloseTo(once.position.x, 9);
      expect(again.position.z).toBeCloseTo(once.position.z, 9);
      const sfp = supportFootprintOf(once, duvet, room.floorPolygon);
      const c = Math.cos(sfp.rotationY), s = Math.sin(sfp.rotationY);
      const lx = (sfp.cx - host.position.x) * c - (sfp.cz - host.position.z) * s;
      const lz = (sfp.cx - host.position.x) * s + (sfp.cz - host.position.z) * c;
      expect(Math.abs(lx) + sfp.width / 2).toBeLessThanOrEqual(bed.width / 2 + 0.02 + 1e-9);
      expect(Math.abs(lz) + sfp.depth / 2).toBeLessThanOrEqual(bed.depth / 2 + 0.02 + 1e-9);
    }
  });
});

describe('E4: D1 stack allowance', () => {
  const room = floorOf(6, 6), H = 0.31, seat = seatOf(H); // seat 0.279; the seat range ends at 0.2945
  const bed = bedOf(1.6, H), duvet = memberOf(1.6, 'duvet', { height: 0.226 }); // 0.226 - 0.0966 = 0.1294 above the rest plane
  const flatDuvet = flatOf();
  const throwDims: ProductDims = { productId: 'throw', categorySlug: 'battaniye', anchorType: 'SURFACE', width: 1.2, depth: 1.0, height: 0.03 };
  const products = new Map([['bed', bed], ['duvet', duvet], ['flat', flatDuvet], ['throw', throwDims]]);
  const host = hostAt(3, 3);
  const cover = spotted(host, bed, 'duvet', duvet, room);
  const throwAt = (y: number) => guestOf('throw', { x: 3, y, z: 3 + 0.3 }, { id: 'throw-1' });
  const run = (items: PlacedItem[]) => validateScene(room, sceneOf(items), products, {}).issues;

  it('a throw over a draped duvet rests on its top (seat + 0.129) and validates with no BLOCK', () => {
    const top = cover.position.y + 0.226; // the duvet's top, 0.1294 above the seat
    expect(top - seat).toBeCloseTo(0.1294, 4);
    expect(BLOCKS(run([host, cover, throwAt(top)]))).toEqual([]);
    expect(BEDDING_STACK_ALLOWANCE).toBeGreaterThan(0.13 + 0.03);
    // Sunk into the duvet (the seat range) stays valid, as before.
    expect(BLOCKS(run([host, cover, throwAt(seat)]))).toEqual([]);
  });
  it('flag off (flat dims for the same product): the throw sunk into the duvet at the old range is still valid, as before', () => {
    const g = spotted(host, bed, 'flat', flatDuvet, room);
    expect(BLOCKS(run([host, g, { ...throwAt(seat), parentItemId: 'bed-1' }]))).toEqual([]);
    expect(reasons(run([host, g, { ...throwAt(seat + 0.1294), parentItemId: 'bed-1' }]))).toEqual(['base-height']);
  });
  it('the allowance is bounded: a throw 0.3 m above the seat is still a base-height BLOCK', () => {
    expect(reasons(run([host, cover, throwAt(seat + 0.3)]))).toEqual(['base-height']);
  });
  it('a FLAT duvet does not open the allowance: the throw above the old range is a BLOCK', () => {
    const g = spotted(host, bed, 'flat', flatDuvet, room);
    expect(reasons(run([host, g, { ...throwAt(seat + 0.129), parentItemId: 'bed-1' }]))).toEqual(['base-height']);
  });
  it('a folded duvet on the host opens the allowance too; without a cover the old range holds', () => {
    const folded = spotted(host, bed, 'duvet', duvet, room, { fold: true });
    expect(reasons(run([host, folded, throwAt(seat + 0.1)]))).toEqual([]);
    expect(reasons(run([host, throwAt(seat + 0.1)]))).toEqual(['base-height']);
  });
});
