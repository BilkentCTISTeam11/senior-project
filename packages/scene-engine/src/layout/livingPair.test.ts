import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { footprintCorners, placedItemRotationY, polygonDistance } from '../geometry';
import { footprintOf } from '../validation';
import { livingPairRetarget, viewingOf } from './livingPair';
import type { LayoutRelations } from './relations';
import { solveLayout } from './solve';
import type { LayoutInput, LayoutRequest } from './types';

/** AI-16 A: the seat-TV pair check before a solve. */
const roomOf = (width: number, depth: number, openings: RoomDocument['openings'] = []): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, openings,
    floorPolygon: [[0, 0], [width, 0], [width, depth], [0, depth]],
  });
const product = (productId: string, categorySlug: string, width: number, depth: number, height: number): ProductDims => ({
  productId, categorySlug, width, depth, height, anchorType: 'FLOOR',
});
const request = (itemId: string, productId = itemId): LayoutRequest => ({ itemId, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR' });
const SOFA = product('sofa', 'kanepe', 2.0, 0.9, 0.8);
const ARM = product('arm', 'koltuk', 0.8, 0.8, 0.9);
const TV = product('tv', 'tv-unitesi', 1.6, 0.45, 0.5);
const SHELF = product('shelf', 'kitaplik', 3.5, 0.35, 2.0);

const inputOf = (room: RoomDocument, items: LayoutRelations['items'], extra: { products?: ProductDims[]; requests?: LayoutRequest[]; scene?: PlacedItem[]; zones?: LayoutRelations['zones'] } = {}): LayoutInput & { relations: LayoutRelations } => ({
  room,
  scene: { ...emptyScene('ai16a'), items: extra.scene ?? [] },
  products: new Map([SOFA, TV, ARM, SHELF, ...(extra.products ?? [])].map((p) => [p.productId, p])),
  fixtures: new Map(),
  requests: extra.requests ?? [request('sofa'), request('tv')],
  relations: { items, zones: extra.zones ?? [] },
});

/** Edge gap and the angle off the seat's axis after a solve. */
function viewing(input: LayoutInput, seat: string, tv: string) {
  const result = solveLayout(input);
  const items = new Map(result.scene.items.map((i) => [i.id, i]));
  const s = items.get(seat)!, t = items.get(tv)!;
  const corners = (i: PlacedItem) => footprintCorners(footprintOf(i, input.products.get(i.productId)!, input.room.floorPolygon));
  const a = placedItemRotationY(s, input.room.floorPolygon);
  const f = [Math.sin(a), Math.cos(a)];
  const d = [t.position.x - s.position.x, t.position.z - s.position.z];
  const angle = (Math.abs(Math.atan2(d[0]! * f[1]! - d[1]! * f[0]!, d[0]! * f[0]! + d[1]! * f[1]!)) * 180) / Math.PI;
  return { result, gap: polygonDistance(corners(s), corners(t)), angle };
}

describe('AI-16 A: livingPairRetarget', () => {
  it('a valid pair (TV on the wall across, inside the band) is left alone and the input is returned as is', () => {
    const input = inputOf(roomOf(7, 4.5), [
      { item: 'sofa', against: { wallIndex: 0 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
    ]);
    const out = livingPairRetarget(input);
    expect(out.changes).toEqual([]);
    expect(out.relations).toBe(input.relations);
  });

  it('(a) a TV on a wall beside the seat moves to the opposite wall inside the band; the seat keeps its wall; the input is not mutated', () => {
    // 4.5 m wide: sofa on the left wall (3), the right wall (1) is 4.5 m away: edge gap 4.5 - 0.9 - 0.45 = 3.15 m.
    const input = inputOf(roomOf(4.5, 7), [
      { item: 'sofa', against: { wallIndex: 3 }, zone: 'z', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, zone: 'z2', facing: 'sofa' },
    ], { zones: [{ id: 'z', polygon: [[0, 0], [4.5, 0], [4.5, 3.5], [0, 3.5]] }, { id: 'z2', polygon: [[0, 3.5], [4.5, 3.5], [4.5, 7], [0, 7]] }] });
    const before = JSON.stringify(input.relations);
    const out = livingPairRetarget(input);
    expect(JSON.stringify(input.relations)).toBe(before);
    expect(out.changes).toEqual([{ tv: 'tv', seat: 'sofa', option: 'a', tvWall: { from: 2, to: 1 }, seatWall: 3 }]);
    expect(out.relations.items).toEqual([
      { item: 'sofa', against: { wallIndex: 3 }, zone: 'z', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 1 }, facing: 'sofa' },
    ]);
    const v = viewing({ ...input, relations: out.relations }, 'sofa', 'tv');
    expect(v.result.unplaced).toEqual([]);
    expect(v.gap).toBeGreaterThanOrEqual(1.5);
    expect(v.gap).toBeLessThanOrEqual(3.5);
    expect(v.angle).toBeLessThanOrEqual(15);
  });

  it('(b) no wall across in the band: the TV goes onto the seat\'s wall and the seat floats in front of it', () => {
    // 7 m wide: the right wall is 7 m away (out of band); the left wall is deep enough (7 >= 0.45 + 2 + 0.9 + 0.6).
    const input = inputOf(roomOf(7, 4.5), [
      { item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
    ]);
    const out = livingPairRetarget(input);
    expect(out.changes).toEqual([{ tv: 'tv', seat: 'sofa', option: 'b', tvWall: { from: 2, to: 3 }, seatWall: 3 }]);
    expect(out.relations.items).toEqual([{ item: 'sofa', facing: 'tv' }, { item: 'tv', against: { wallIndex: 3 }, facing: 'sofa' }]);
    const v = viewing({ ...input, relations: out.relations }, 'sofa', 'tv');
    expect(v.result.unplaced).toEqual([]);
    expect(v.gap).toBeGreaterThanOrEqual(1.5);
    expect(v.gap).toBeLessThanOrEqual(3.5);
    expect(v.angle).toBeLessThanOrEqual(15);
  });

  it('(b) the seat keeps its zone when its front-pair point lies in it, and loses it otherwise; the TV takes the seat zone only when it can mount in it', () => {
    const left = { id: 'z-left', polygon: [[0, 0], [3.5, 0], [3.5, 4.5], [0, 4.5]] as [number, number][] };
    const strip = { id: 'z-strip', polygon: [[0, 0], [1.5, 0], [1.5, 4.5], [0, 4.5]] as [number, number][] };
    const run = (zone: typeof left) => livingPairRetarget(inputOf(roomOf(7, 4.5), [
      { item: 'sofa', against: { wallIndex: 3 }, zone: zone.id, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
    ], { zones: [zone] }));
    const keeps = run(left);
    expect(keeps.relations.items).toEqual([{ item: 'sofa', zone: 'z-left', facing: 'tv' }, { item: 'tv', against: { wallIndex: 3 }, zone: 'z-left', facing: 'sofa' }]);
    // The front-pair point (0.45 + 2 + 0.45 = 2.9 m from the wall) is outside a 1.5 m strip: the zone goes.
    const loses = run(strip);
    expect(loses.changes[0]).toMatchObject({ option: 'b', seatZoneDropped: true });
    expect(loses.relations.items[0]).toEqual({ item: 'sofa', facing: 'tv' });
  });

  it('a centeredOn wall counts as the named wall; a centeredOn zone of the seat becomes its zone when it floats', () => {
    const input = inputOf(roomOf(7, 4.5), [
      { item: 'sofa', centeredOn: { type: 'wall', wallIndex: 3 }, facing: 'tv' },
      { item: 'tv', centeredOn: { type: 'wall', wallIndex: 2 } },
    ]);
    expect(livingPairRetarget(input).relations.items).toEqual([{ item: 'sofa', facing: 'tv' }, { item: 'tv', against: { wallIndex: 3 } }]);
  });

  it('(c) a fixed TV keeps its wall: the seat floats in front of it; (d) a locked seat and no wall across: the TV stands free', () => {
    const fixedTv: PlacedItem = { id: 'tv', productId: 'tv', variantId: null, assetVersion: 1, position: { x: 3.5, y: 0, z: 4.275 }, rotationY: Math.PI, anchor: 'FLOOR', origin: 'MANUAL', wallIndex: 2 };
    const c = livingPairRetarget(inputOf(roomOf(7, 4.5), [{ item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' }], { requests: [request('sofa')], scene: [fixedTv] }));
    expect(c.changes).toEqual([{ tv: 'tv', seat: 'sofa', option: 'c', tvWall: { from: 2, to: 2 }, seatWall: 3 }]);
    expect(c.relations.items).toEqual([{ item: 'sofa', facing: 'tv' }]);
    const d = livingPairRetarget(inputOf(roomOf(7, 4.5), [
      { item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, zone: 'z', facing: 'sofa' },
    ], { zones: [{ id: 'z', polygon: [[0, 0], [7, 0], [7, 4.5], [0, 4.5]] }] }), { locked: new Set(['sofa']) });
    expect(d.changes).toEqual([{ tv: 'tv', seat: 'sofa', option: 'd', tvWall: { from: 2, to: undefined }, seatWall: 3 }]);
    expect(d.relations.items[1]).toEqual({ item: 'tv', facing: 'sofa' });
  });

  it('a seat and its TV on the same wall: (a) moves the TV to the wall across when that is in the band', () => {
    const out = livingPairRetarget(inputOf(roomOf(7, 4.5), [
      { item: 'sofa', against: { wallIndex: 0 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 0 }, facing: 'sofa' },
    ]));
    // The bottom wall is 4.5 m across: edge gap 3.15 m, in band: (a) moves the TV there.
    expect(out.changes[0]).toMatchObject({ option: 'a', tvWall: { from: 0, to: 2 } });
  });

  it('free length: another request named on the only wall across keeps the TV off it; windows count only below the TV height', () => {
    const blocked = livingPairRetarget(inputOf(roomOf(4.5, 4.5), [
      { item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
      { item: 'shelf', against: { wallIndex: 1 } },
    ], { requests: [request('sofa'), request('tv'), request('shelf')] }));
    expect(blocked.changes[0]!.option).not.toBe('a');
    const highWindow = { id: 'w', type: 'WINDOW' as const, swing: 'NONE' as const, width: 3, height: 1.2, offset: 0.5, wallIndex: 1, sillHeight: 0.9 };
    const lowWindow = { ...highWindow, sillHeight: 0.3 };
    const rel: LayoutRelations['items'] = [{ item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' }, { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' }];
    expect(livingPairRetarget(inputOf(roomOf(4.5, 4.5, [highWindow]), rel)).changes[0]!.option).toBe('a');
    expect(livingPairRetarget(inputOf(roomOf(4.5, 4.5, [lowWindow]), rel)).changes[0]!.option).not.toBe('a');
  });

  it('pairs a TV with its largest seat only; an armchair facing it is untouched; a seat facing two TVs is skipped', () => {
    const input = inputOf(roomOf(4.5, 7), [
      { item: 'arm', against: { wallIndex: 1 }, facing: 'tv' },
      { item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 } },
    ], { requests: [request('arm'), request('sofa'), request('tv')] });
    const out = livingPairRetarget(input);
    expect(out.changes.map((c) => [c.seat, c.option])).toEqual([['sofa', 'a']]);
    expect(out.relations.items[0]).toEqual({ item: 'arm', against: { wallIndex: 1 }, facing: 'tv' });
    const two = inputOf(roomOf(4.5, 7), [
      { item: 'sofa', against: { wallIndex: 3 } },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
      { item: 'tv2', against: { wallIndex: 0 }, facing: 'sofa' },
    ], { requests: [request('sofa'), request('tv'), request('tv2', 'tv')] });
    expect(livingPairRetarget(two).changes).toEqual([]);
  });

  it('L-room: an in-band opposite wall that overlaps the seat wall by less than the TV width is not a TV wall', () => {
    // Wall 1 (x 6, z 0..4) faces wall 5 (x 2.5, z 0..1: in band, 1 m overlap < 1.6 m TV) and wall 3 (x 0, z 1..4: 6 m, out of band).
    const l = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, openings: [],
      floorPolygon: [[2.5, 0], [6, 0], [6, 4], [0, 4], [0, 1], [2.5, 1]],
    });
    const out = livingPairRetarget(inputOf(l, [
      { item: 'sofa', against: { wallIndex: 1 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 0 }, facing: 'sofa' },
    ]));
    expect(out.changes).toHaveLength(1);
    expect(out.changes[0]!.option).not.toBe('a');
  });

  it('review fix 4: a floating seat always faces its TV, even when the model had it facing something else', () => {
    const out = livingPairRetarget(inputOf(roomOf(7, 4.5), [
      { item: 'sofa', against: { wallIndex: 3 }, facing: 'arm' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
      { item: 'arm' },
    ], { requests: [request('sofa'), request('tv'), request('arm')] }));
    expect(out.changes[0]).toMatchObject({ option: 'b' });
    expect(out.relations.items[0]).toEqual({ item: 'sofa', facing: 'tv' });
  });

  it('review fix 4: (a) measures free length over the span facing the seat wall, not the whole wall', () => {
    // L-room: the seat wall 2 (z 4.5, x 3..7) faces wall 0 (z 0, x 0..7) over x 3..7 only; a low 3 m window at x 3.2..6.2 leaves
    // 1 m of that span (< 1.6 + 0.2), although the whole 7 m wall has 4 m free.
    const lRoom = (openings: RoomDocument['openings']) => RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, openings,
      floorPolygon: [[0, 0], [7, 0], [7, 4.5], [3, 4.5], [3, 3], [0, 3]],
    });
    const rel: LayoutRelations['items'] = [{ item: 'sofa', against: { wallIndex: 2 }, facing: 'tv' }, { item: 'tv', against: { wallIndex: 1 }, facing: 'sofa' }];
    expect(livingPairRetarget(inputOf(lRoom([]), rel)).changes[0]).toMatchObject({ option: 'a', tvWall: { from: 1, to: 0 } });
    const window = { id: 'w', type: 'WINDOW' as const, swing: 'NONE' as const, width: 3, height: 1.2, offset: 3.2, wallIndex: 0, sillHeight: 0.3 };
    expect(livingPairRetarget(inputOf(lRoom([window]), rel)).changes[0]!.option).not.toBe('a');
    // The same window outside the span (x 0..3) does not count.
    expect(livingPairRetarget(inputOf(lRoom([{ ...window, offset: 0 }]), rel)).changes[0]).toMatchObject({ option: 'a', tvWall: { to: 0 } });
  });

  it('review fix 4: a wall-mounted request hung above the TV unit does not take free length; one reaching below its top does', () => {
    // A 3.5 m tablo on the only wall across: its default bottom is 1.5 - 0.6 / 2 = 1.2 m.
    const art: ProductDims = { productId: 'art', categorySlug: 'tablo', width: 3.5, depth: 0.05, height: 0.6, anchorType: 'WALL' };
    const artRequest: LayoutRequest = { ...request('art'), anchor: 'WALL' };
    const run = (tv: ProductDims) => livingPairRetarget(inputOf(roomOf(4.5, 4.5), [
      { item: 'sofa', against: { wallIndex: 3 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
      { item: 'art', against: { wallIndex: 1 } },
    ], { products: [art, tv], requests: [request('sofa'), request('tv'), artRequest] })).changes[0]!.option;
    expect(run(TV)).toBe('a'); // a 0.5 m unit stands under it
    expect(run(product('tv', 'tv-unitesi', 1.6, 0.45, 1.3))).not.toBe('a'); // a 1.3 m unit does not: 4.5 - 3.5 = 1 m < 1.8 m
  });

  it('viewingOf: the edge gap and the angle off the seat\'s front; ok only inside the band and within 30°', () => {
    const at = (id: string, x: number, z: number, rotationY: number): PlacedItem => ({ id, productId: id, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'AI' });
    const input = inputOf(roomOf(7, 4.5), []);
    const scene = (sofa: PlacedItem, tv: PlacedItem) => ({ ...emptyScene('v'), items: [sofa, tv] });
    // Sofa facing +z at z 0.45, TV at z 4.275 facing -z: gap 4.275 - 0.225 - 0.9 = 3.15 m, straight ahead.
    const facing = viewingOf(input, scene(at('sofa', 3.5, 0.45, 0), at('tv', 3.5, 4.275, Math.PI)), 'sofa', 'tv')!;
    expect(facing.gapM).toBeCloseTo(3.15, 6);
    expect(facing.angleRad).toBeCloseTo(0, 6);
    expect(facing.ok).toBe(true);
    // Turned 90° away: not ok, whatever the gap.
    expect(viewingOf(input, scene(at('sofa', 3.5, 0.45, Math.PI / 2), at('tv', 3.5, 4.275, Math.PI)), 'sofa', 'tv')!.ok).toBe(false);
    // Too close (gap 4.05 - 3.25 = 0.8 m): not ok.
    expect(viewingOf(input, scene(at('sofa', 3.5, 2.8, 0), at('tv', 3.5, 4.275, Math.PI)), 'sofa', 'tv')!.ok).toBe(false);
    expect(viewingOf(input, { ...emptyScene('v'), items: [] }, 'sofa', 'tv')).toBeUndefined();
  });
});
