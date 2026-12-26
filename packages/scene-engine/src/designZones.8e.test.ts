/**
 * LV-8e (8e-1) engine tests: CEILING_ZONE, A1 partition, A5 levels, A2 planes, exact net areas, zone pricing and the base reduction,
 * paint suggestion, zoneSplit, add/edit adapter and the same-commit re-level. Designs without a layer stay byte-identical (effectiveRoom.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { DESIGN_BODY_LIMIT, DESIGN_LIMITS, SceneDocumentSchema, designZonesBytes, emptyScene, type DesignZone, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { designLayerIssues, shiftDesignZones, snapDesignZones, withSnappedLayer } from './designZones';
import { addZone, editZone, editZoneVertex, relevelUnderZoneChange, zoneHandles, zoneNetArea, zonePaintSuggestion, zoneSplit, type EditableZone } from './designZoneEdit';
import { designOf, effectiveRoom } from './effectiveRoom';
import { summarizeCost, type PricedProduct } from './cost';
import { ceilingArea, floorArea, surfaceProductIds, surfaceReferences } from './surfaces';
import { pricedSurface } from './surfaceWaste';
import { floorElevationAt } from './raisedAreas';

const UUID_A = '00000000-0000-4000-8000-0000000000a1';
const UUID_B = '00000000-0000-4000-8000-0000000000b2';
const PAINT = '00000000-0000-4000-8000-0000000000c3';

/** 5 x 4 room (20 m2), one scanned podium (1.5 x 1.5 at x0 z2.5, 0.2 high), a round column at (4, 3). */
const baseRoom = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [{ id: 'podium', x: 0, z: 2.5, width: 1.5, depth: 1.5, elevation: 0.2 }],
  ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  ...over,
});
const sq = (x: number, z: number, w: number, d = w): [number, number][] => [[x, z], [x + w, z], [x + w, z + d], [x, z + d]];
const zones = (list: unknown[]): DesignZone[] => SceneDocumentSchema.parse({ ...emptyScene('room-1'), designZones: list }).designZones as DesignZone[];
const sceneOf = (list: unknown[] = []): SceneDocument => ({ ...emptyScene('room-1'), ...(list.length ? { designZones: zones(list) } : {}) });
const resolved = (list: unknown[], room = baseRoom()) => designOf(effectiveRoom(room, sceneOf(list)));

const floorZone = (id: string, polygon: [number, number][], extra: Record<string, unknown> = {}) => ({ id, kind: 'FLOOR_ZONE', polygon, finish: { key: 'floor/tile-grey' }, ...extra });
const ceilingZone = (id: string, polygon: [number, number][], extra: Record<string, unknown> = {}) => ({ id, kind: 'CEILING_ZONE', polygon, finish: { key: 'ceiling/paint-white' }, ...extra });
const rise = (id: string, polygon: [number, number][], elevation = 0.15, extra: Record<string, unknown> = {}) => floorZone(id, polygon, { elevation, ...extra });

describe('CEILING_ZONE (A2)', () => {
  it('resolves a finish-only zone on the flat ceiling with its net area; merges no geometry', () => {
    const room = baseRoom();
    const eff = effectiveRoom(room, sceneOf([ceilingZone('cz', sq(1, 1, 2))]));
    expect(eff.ceilingAreas).toBe(room.ceilingAreas);
    expect(eff.raisedAreas).toBe(room.raisedAreas);
    expect(designOf(eff).ceilingZones).toEqual([expect.objectContaining({ zoneId: 'cz', planeKey: 'flat', planeY: 2.7, area: 4 })]);
    expect(designOf(eff).conflicts).toEqual([]);
  });

  it('subtracts holes and every structure footprint, a hanging wall included', () => {
    const room = baseRoom({
      structures: [
        { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2, z: 2, width: 0.4, depth: 0.4, rotationY: 0 },
        { id: 'hang', kind: 'WALL', shape: 'RECT', x: 1.5, z: 1.2, width: 0.5, depth: 0.2, rotationY: 0, drop: 0.3 },
      ],
    });
    const list = [ceilingZone('cz', sq(1, 1, 2), { holes: [sq(1.1, 2.4, 0.4)] })];
    // 2 x 2 = 4, minus the 0.4 x 0.4 hole, minus the column (0.16) inside, minus the hanging wall (0.1) inside
    expect(designOf(effectiveRoom(room, sceneOf(list))).ceilingZones[0]!.area).toBeCloseTo(4 - 0.16 - 0.16 - 0.1, 9);
  });

  it('refuses a zone that straddles a ceiling step (SPANS_PLANES) and one on the sloped frame band', () => {
    const stepped = baseRoom({ ceilingAreas: [{ id: 'drop', x: 0, z: 0, width: 2, depth: 4, elevation: 0.2 }] });
    expect(resolved([ceilingZone('cz', sq(1, 1, 2))], stepped).conflicts).toEqual([{ code: 'DESIGN_ZONE_SPANS_PLANES', zoneId: 'cz', details: { planes: 'flat,area:0' } }]);
    // wholly inside the dropped area: that plane, at its height
    const inside = resolved([ceilingZone('cz', sq(0.2, 0.2, 1))], stepped);
    expect(inside.conflicts).toEqual([]);
    expect(inside.ceilingZones[0]).toMatchObject({ planeKey: 'area:0', planeY: 2.5 });
    // wholly on the flat part beside it
    expect(resolved([ceilingZone('cz', sq(3, 1, 1))], stepped).ceilingZones[0]).toMatchObject({ planeKey: 'flat', planeY: 2.7 });
    const framed = baseRoom({ ceilingFrame: { width: 0.5, elevation: 0.1 } });
    expect(resolved([ceilingZone('cz', sq(0.05, 0.05, 0.3))], framed).conflicts).toEqual([{ code: 'DESIGN_ZONE_SPANS_PLANES', zoneId: 'cz', details: { reason: 'FRAME_SLOPE', plane: 'frame' } }]);
  });

  it('a ceiling area nested inside another one makes a zone touching both SPANS_PLANES; inside the inner one only it passes', () => {
    const nested = baseRoom({ ceilingAreas: [{ id: 'outer', x: 0, z: 0, width: 4, depth: 4, elevation: 0.1 }, { id: 'inner', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 }] });
    expect(resolved([ceilingZone('cz', sq(0.5, 0.5, 1.2))], nested).conflicts.map((c) => c.code)).toEqual(['DESIGN_ZONE_SPANS_PLANES']);
    expect(resolved([ceilingZone('cz', sq(1.1, 1.1, 0.5))], nested).conflicts.map((c) => c.code)).toEqual(['DESIGN_ZONE_SPANS_PLANES']);
  });

  it('A1: ceiling zones never overlap (the earlier wins; touching is fine; 0.05 m2 is refused)', () => {
    expect(resolved([ceilingZone('a', sq(1, 1, 1)), ceilingZone('b', sq(2, 1, 1))]).conflicts).toEqual([]);
    expect(resolved([ceilingZone('a', sq(1, 1, 1)), ceilingZone('b', sq(1.5, 1, 1))]).conflicts).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_ZONE', zoneId: 'b', details: { otherZoneId: 'a' } }]);
    // a 0.04 m2 sliver is not an overlap, 0.06 is
    expect(resolved([ceilingZone('a', sq(1, 1, 1)), ceilingZone('b', [[1.96, 1], [3, 1], [3, 2], [1.96, 2]])]).conflicts).toEqual([]);
    expect(resolved([ceilingZone('a', sq(1, 1, 1)), ceilingZone('b', [[1.94, 1], [3, 1], [3, 2], [1.94, 2]])]).conflicts).toHaveLength(1);
  });

  it('an invalid or outside zone is dropped; a zone is never changed by a hanging scene without finish (schema requires it)', () => {
    expect(resolved([ceilingZone('cz', sq(4.5, 1, 1))]).conflicts).toEqual([{ code: 'DESIGN_ZONE_OUTSIDE_ROOM', zoneId: 'cz' }]);
    expect(resolved([ceilingZone('cz', [[1, 1], [2, 2], [2, 1], [1, 2]])]).conflicts).toEqual([{ code: 'DESIGN_ZONE_GEOMETRY', zoneId: 'cz' }]);
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('r'), designZones: [{ id: 'cz', kind: 'CEILING_ZONE', polygon: sq(1, 1, 1) }] }).success).toBe(false);
  });

  it('shiftDesignZones moves a ceiling zone with the frame', () => {
    const moved = shiftDesignZones(zones([ceilingZone('cz', sq(1, 1, 1), { holes: [sq(1.2, 1.2, 0.2)] })]), 2, 3)[0] as EditableZone;
    expect(moved.polygon[0]).toEqual([3, 4]);
    expect(moved.holes![0]![0]).toEqual([3.2, 4.2]);
  });

  it('counts in the vertex total, the per-kind cap and the 160 container; the layer reports ceilingZones over 32', () => {
    const many = zones(Array.from({ length: 33 }, (_, i) => ceilingZone(`c${i}`, sq(0.1 * i, 0.1, 0.05))));
    const issues = designLayerIssues(many, resolved([]));
    expect(issues.map((i) => [i.code, i.severity, i.details?.list])).toContainEqual(['DESIGN_ZONES_OVER_CAP', 'BLOCK', 'ceilingZones']);
  });
});

describe('floor finish zones: A1 partition, A5 levels, layering exception', () => {
  it('finish-only zones of one level must not overlap (the earlier wins), also on a podium', () => {
    expect(resolved([floorZone('a', sq(1, 0.5, 1)), floorZone('b', sq(1.5, 0.5, 1))]).conflicts).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_ZONE', zoneId: 'b', details: { otherZoneId: 'a' } }]);
    expect(resolved([floorZone('a', sq(1, 0.5, 1)), floorZone('b', sq(2, 0.5, 1))]).conflicts).toEqual([]);
    expect(resolved([floorZone('a', sq(0.1, 2.6, 0.6)), floorZone('b', sq(0.4, 2.6, 0.6))]).conflicts).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_ZONE', zoneId: 'b', details: { otherZoneId: 'a' } }]);
  });

  it('a zone on a scanned podium is lifted to the podium level; straddling the podium edge is refused (SPANS_LEVELS naming the area)', () => {
    const onPodium = resolved([floorZone('a', sq(0.2, 2.6, 1))]);
    expect(onPodium.conflicts).toEqual([]);
    expect(onPodium.floorFinishes[0]).toMatchObject({ zoneId: 'a', elevation: 0.2, level: 'podium' });
    expect(resolved([floorZone('a', sq(1, 2.6, 1))]).conflicts).toEqual([{ code: 'DESIGN_ZONE_SPANS_LEVELS', zoneId: 'a', details: { areaId: 'podium' } }]);
    // beside the podium: the base floor
    expect(resolved([floorZone('a', sq(2, 0.5, 1))]).floorFinishes[0]).toMatchObject({ elevation: 0, level: null });
  });

  it('a zone on a designed rise sits at its height and straddling it is refused (the earlier-or-later order does not matter)', () => {
    for (const list of [[rise('r', sq(2.5, 0.5, 1.5)), floorZone('f', sq(3, 1, 0.5))], [floorZone('f', sq(3, 1, 0.5)), rise('r', sq(2.5, 0.5, 1.5))]]) {
      const r = resolved(list);
      expect(r.conflicts).toEqual([]);
      expect(r.floorFinishes.find((f) => f.zoneId === 'f')).toMatchObject({ elevation: 0.15, level: 'dz:r' });
    }
    expect(resolved([rise('r', sq(2.5, 0.5, 1.5)), floorZone('f', sq(3.5, 1, 1))]).conflicts).toEqual([{ code: 'DESIGN_ZONE_SPANS_LEVELS', zoneId: 'f', details: { areaId: 'dz:r' } }]);
  });

  it('layering exception: a rise\'s own finish gives up the area of the finish-only zones on it (exact, no double count)', () => {
    const r = resolved([rise('r', sq(2.5, 0.5, 1.5)), floorZone('f1', sq(2.6, 0.6, 0.5)), floorZone('f2', sq(3.4, 1.4, 0.5))]);
    expect(r.conflicts).toEqual([]);
    const byId = Object.fromEntries(r.floorFinishes.map((f) => [f.zoneId, f]));
    expect(byId.r).toMatchObject({ area: 2.25 - 0.25 - 0.25, coveredBy: ['f1', 'f2'] });
    expect(byId.f1!.area).toBeCloseTo(0.25, 9);
    // total covered = the rise's footprint, every square metre painted once
    expect(r.floorFinishes.reduce((s, f) => s + f.area, 0)).toBeCloseTo(2.25, 9);
    // two finish zones on the rise still must not overlap each other
    expect(resolved([rise('r', sq(2.5, 0.5, 1.5)), floorZone('f1', sq(2.6, 0.6, 0.5)), floorZone('f2', sq(2.8, 0.6, 0.5))]).conflicts).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_ZONE', zoneId: 'f2', details: { otherZoneId: 'f1' } }]);
  });

  it('a rise without a finish adds no finish entry (it keeps the base finish); a finish zone under a column loses its footprint', () => {
    const room = baseRoom({ structures: [{ id: 'col', kind: 'COLUMN', shape: 'ROUND', x: 3, z: 1.5, width: 0.4, depth: 0.4, rotationY: 0 }] });
    expect(resolved([{ id: 'r', kind: 'FLOOR_ZONE', polygon: sq(2.5, 0.5, 1.5), elevation: 0.15 }]).floorFinishes).toEqual([]);
    const f = designOf(effectiveRoom(room, sceneOf([floorZone('f', sq(2, 1, 2))]))).floorFinishes[0]!;
    const column = (24 / 2) * 0.2 ** 2 * Math.sin((2 * Math.PI) / 24); // the 24-gon the engine uses for a round column
    expect(f.area).toBeCloseTo(4 - column, 6);
  });

  it('the existing rise rules still hold (a rise over a scanned podium is refused, two rises do not overlap)', () => {
    expect(resolved([rise('r', sq(1, 2.5, 1))]).conflicts).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_FACT', zoneId: 'r', details: { areaId: 'podium' } }]);
    expect(resolved([rise('a', sq(2.5, 0.5, 1)), rise('b', sq(3, 0.8, 1), 0.1)]).conflicts).toEqual([{ code: 'DESIGN_ZONE_OVERLAPS_ZONE', zoneId: 'b', details: { otherZoneId: 'a' } }]);
  });
});

// ───────────── pricing ─────────────

const tile: PricedProduct = {
  productId: UUID_A,
  name: 'Tile',
  price: 100,
  currency: 'TRY',
  vendor: { id: 'v1', slug: 'v1', companyName: 'Vendor' },
  variants: [],
  surface: pricedSurface({ priceUnit: 'M2', wastePct: 0 }, 'fayans'),
};
const parquet: PricedProduct = { ...tile, productId: UUID_B, name: 'Parquet', price: 50 };
const paint: PricedProduct = {
  ...tile,
  productId: PAINT,
  name: 'Paint',
  price: 200,
  surface: pricedSurface({ priceUnit: 'LITRE', coverageM2PerLitre: 10, coats: 2 }, 'boya'),
};
const catalog = new Map([[UUID_A, tile], [UUID_B, parquet], [PAINT, paint]]);
const withBase = (list: unknown[], floor?: SceneDocument['floor'], ceiling?: SceneDocument['ceiling']): SceneDocument => ({ ...sceneOf(list), ...(floor ? { floor } : {}), ...(ceiling ? { ceiling } : {}) });

describe('zone pricing and the base reduction (§2.4)', () => {
  it('base + zones = room area when the zones carry finishes; a zone product merges into the line of the same base product', () => {
    const room = baseRoom({ raisedAreas: [] });
    const scene = withBase([floorZone('z1', sq(1, 1, 2), { finish: { key: 'floor/tile', productId: UUID_A } }), floorZone('z2', sq(3, 1, 1), { finish: { key: 'floor/x', colorHex: '#aabbcc' } })], { key: 'floor/tile', productId: UUID_A });
    const eff = effectiveRoom(room, scene);
    const cost = summarizeCost(scene, catalog, room);
    // base 20 - 4 (z1) - 1 (z2, a free colour also leaves the base) = 15, plus z1's 4 = 19 m2 of the same product, one line
    expect(cost.surfaceLines).toHaveLength(1);
    expect(cost.surfaceLines[0]).toMatchObject({ target: 'FLOOR', area: 19, quantity: 19, total: 1900, zoneIds: ['z1'] });
    expect(floorArea(eff) - 5).toBeCloseTo(15, 9);
    expect(cost.total).toBe(1900);
  });

  it('a different product on a zone makes its own line; the base line shrinks; vendor snapshot totals add up', () => {
    const room = baseRoom({ raisedAreas: [] });
    const scene = withBase([floorZone('z1', sq(1, 1, 2), { finish: { key: 'floor/parquet', productId: UUID_B } })], { key: 'floor/tile', productId: UUID_A });
    const cost = summarizeCost(scene, catalog, room);
    const byProduct = Object.fromEntries(cost.surfaceLines.map((l) => [l.productId, l]));
    expect(byProduct[UUID_A]).toMatchObject({ area: 16, total: 1600 });
    expect(byProduct[UUID_A]!.zoneIds).toBeUndefined();
    expect(byProduct[UUID_B]).toMatchObject({ area: 4, total: 200, zoneIds: ['z1'] });
    expect(cost.vendors).toEqual([expect.objectContaining({ vendorId: 'v1', subtotal: 1800 })]);
    expect(cost.total).toBe(1800);
  });

  it('packs and waste are applied once on the summed net area of base and zone', () => {
    const room = baseRoom({ raisedAreas: [] });
    const packed: PricedProduct = { ...tile, surface: pricedSurface({ priceUnit: 'M2', wastePct: 10, packM2: 2.5 }, 'fayans') };
    const scene = withBase([floorZone('z1', sq(1, 1, 2), { finish: { key: 'f', productId: UUID_A } })], { key: 'floor/tile', productId: UUID_A });
    const [line] = summarizeCost(scene, new Map([[UUID_A, packed]]), room).surfaceLines;
    // 16 base + 4 zone = 20 m2 net, +10 % = 22 -> ceil(22 / 2.5) = 9 packs = 22.5 m2
    expect(line).toMatchObject({ area: 20, packs: 9, packM2: 2.5, quantity: 22.5, wastePct: 10 });
  });

  it('ceiling zones take the ceiling the same way and a rise\'s own finish excludes the zones on it', () => {
    const room = baseRoom();
    const scene = withBase(
      [ceilingZone('c1', sq(1, 1, 2), { finish: { key: 'ceiling/x', productId: UUID_B } }), rise('r', sq(2.5, 0.5, 1.5), 0.15, { finish: { key: 'floor/p', productId: UUID_B } }), floorZone('f', sq(2.6, 0.6, 0.5), { finish: { key: 'f/t', productId: UUID_B } })],
      { key: 'floor/tile', productId: UUID_A },
      { key: 'ceiling/base', productId: UUID_A },
    );
    const lines = summarizeCost(scene, catalog, room).surfaceLines;
    const floor = Object.fromEntries(lines.filter((l) => l.target === 'FLOOR').map((l) => [l.productId, l]));
    // podium 2.25 is not a zone: base 20 - rise 2.25 = 17.75 stays tile; the parquet line holds rise (2.25 - 0.25) + f (0.25) = 2.25
    expect(floor[UUID_A]!.area).toBeCloseTo(20 - 2.25, 9);
    expect(floor[UUID_B]!.area).toBeCloseTo(2.25, 9);
    expect(floor[UUID_B]!.zoneIds).toEqual(['r', 'f']);
    const ceiling = Object.fromEntries(lines.filter((l) => l.target === 'CEILING').map((l) => [l.productId, l]));
    expect(ceiling[UUID_A]!.area).toBeCloseTo(16, 9);
    expect(ceiling[UUID_B]).toMatchObject({ area: 4, zoneIds: ['c1'] });
  });

  it('ROUND columns: the zone clips the 24-gon the engine draws while floorArea uses pi d^2/4; the gap is under 1.2 % of the column (documented bound)', () => {
    const room = baseRoom({ raisedAreas: [], structures: [{ id: 'col', kind: 'COLUMN', shape: 'ROUND', x: 3, z: 2, width: 0.6, depth: 0.6, rotationY: 0 }] });
    const scene = withBase([floorZone('z', sq(0, 0, 5, 4), { finish: { key: 'f', productId: UUID_B } })], { key: 'floor/tile', productId: UUID_A });
    const eff = effectiveRoom(room, scene);
    const zone = designOf(eff).floorFinishes[0]!.area;
    expect(Math.abs(floorArea(eff) - zone)).toBeLessThan(0.012 * Math.PI * 0.09);
    const lines = summarizeCost(scene, catalog, room).surfaceLines;
    expect(lines.reduce((s, l) => s + l.area, 0)).toBeCloseTo(floorArea(eff), 1);
  });

  it('a base finish the zones cover completely gets no empty line; clamped at 0', () => {
    const room = baseRoom({ raisedAreas: [], floorPolygon: [[0, 0], [2, 0], [2, 1], [0, 1]], walls: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] });
    const scene = withBase([floorZone('z', [[0, 0], [2, 0], [2, 1], [0, 1]], { finish: { key: 'f', productId: UUID_B } })], { key: 'floor/tile', productId: UUID_A });
    const lines = summarizeCost(scene, catalog, room).surfaceLines;
    expect(lines.map((l) => l.productId)).toEqual([UUID_B]);
    expect(lines[0]!.area).toBe(2);
  });

  it('an unpublished or missing zone product is unpriced as surface:zone:<id> and never throws; the base area is still reduced', () => {
    const room = baseRoom({ raisedAreas: [] });
    const scene = withBase([floorZone('z1', sq(1, 1, 2), { finish: { key: 'floor/missing', productId: UUID_B } })], { key: 'floor/tile', productId: UUID_A });
    const cost = summarizeCost(scene, new Map([[UUID_A, tile]]), room);
    expect(cost.unpriced).toEqual(['surface:zone:z1']);
    expect(cost.surfaceLines[0]).toMatchObject({ productId: UUID_A, area: 16 });
  });

  it('designs without zones are unchanged: same lines, no zoneIds key', () => {
    const room = baseRoom();
    const scene: SceneDocument = { ...emptyScene('r'), floor: { key: 'floor/tile', productId: UUID_A } };
    const [line] = summarizeCost(scene, catalog, room).surfaceLines;
    expect(line).toMatchObject({ area: floorArea(room), total: floorArea(room) * 100 });
    expect('zoneIds' in line!).toBe(false);
    expect(surfaceReferences(scene, room).every((r) => r.zoneId === undefined)).toBe(true);
  });

  it('a dropped zone (overlap) is neither priced nor subtracted', () => {
    const room = baseRoom({ raisedAreas: [] });
    const scene = withBase([floorZone('a', sq(1, 1, 2), { finish: { key: 'f', productId: UUID_B } }), floorZone('b', sq(2, 1, 2), { finish: { key: 'f', productId: UUID_B } })], { key: 'floor/tile', productId: UUID_A });
    const lines = summarizeCost(scene, catalog, room).surfaceLines;
    expect(lines.find((l) => l.productId === UUID_B)).toMatchObject({ area: 4, zoneIds: ['a'] });
    expect(lines.find((l) => l.productId === UUID_A)!.area).toBe(16);
  });

  it('surfaceProductIds (editor batch, share allow-list) lists floor and ceiling zone products', () => {
    const scene = withBase([floorZone('f', sq(1, 1, 1), { finish: { key: 'f', productId: UUID_A } }), ceilingZone('c', sq(1, 1, 1), { finish: { key: 'c', productId: UUID_B } })]);
    expect(new Set(surfaceProductIds(scene))).toEqual(new Set([UUID_A, UUID_B]));
  });

  it('a layer of every priced kind never changes the area helpers of the facts', () => {
    const room = baseRoom();
    const eff = effectiveRoom(room, sceneOf([ceilingZone('c', sq(1, 1, 1)), floorZone('f', sq(1, 0.5, 1))]));
    expect(floorArea(eff)).toBe(floorArea(room));
    expect(ceilingArea(eff)).toBe(ceilingArea(room));
  });
});

describe('zone paint suggestion (nearest paint on the net area)', () => {
  const candidates = [{ productId: PAINT, paintHex: '#aabbcc' as never, priceUnit: 'LITRE' as const, targets: ['FLOOR', 'CEILING'] as never }];
  it('uses the zone net area for the litre estimate; null without a colour, a paint within 12, or an effective zone', () => {
    const room = baseRoom({ raisedAreas: [] });
    const list = [ceilingZone('c', sq(1, 1, 2), { finish: { key: 'ceiling/paint-white', colorHex: '#aabbcc' } })];
    const eff = effectiveRoom(room, sceneOf(list));
    const zone = zones(list)[0] as EditableZone;
    const out = zonePaintSuggestion(eff, zone, candidates, catalog)!;
    expect(out.suggestion).toMatchObject({ productId: PAINT, tier: 'EXACT' });
    // 4 m2 x 2 coats / 10 m2 per litre = 0.8 l at 200
    expect(out).toMatchObject({ area: 4, quantity: 0.8, total: 160, currency: 'TRY' });
    expect(zonePaintSuggestion(eff, { ...zone, finish: { key: 'k' } } as EditableZone, candidates)).toBeNull();
    expect(zonePaintSuggestion(eff, { ...zone, finish: { key: 'k', colorHex: '#ff0000' } } as EditableZone, candidates)).toBeNull();
    expect(zonePaintSuggestion(eff, { ...zone, id: 'gone' } as EditableZone, candidates)).toBeNull();
    expect(zoneNetArea(eff, 'c')).toBe(4);
  });
});

describe('zoneSplit ("Çizgiyle böl")', () => {
  it('cuts a rectangle into two polygons covering it exactly', () => {
    const r = zoneSplit({ polygon: sq(0, 0, 4, 2) }, { a: [2, -1], b: [2, 3] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const area = (p: [number, number][]) => Math.abs(p.reduce((s, q, i) => s + (q[0] * p[(i + 1) % p.length]![1] - p[(i + 1) % p.length]![0] * q[1]), 0) / 2);
    expect(area(r.first.polygon) + area(r.second.polygon)).toBeCloseTo(8, 9);
    expect(area(r.first.polygon)).toBeCloseTo(4, 9);
    // the first piece is on the side of the normal (-dz, dx) of a -> b: x < 2 for a line going +z
    expect(Math.max(...r.first.polygon.map((p) => p[0]))).toBeLessThanOrEqual(2 + 1e-9);
  });

  it('a hole lying entirely on the cut line goes to the second piece, deterministically', () => {
    const r = zoneSplit({ polygon: sq(0, 0, 4, 2), holes: [[[2, 0.5], [2, 1], [2, 1.5]]] }, { a: [2, -1], b: [2, 3] });
    expect(r.ok && r.first.holes).toHaveLength(0);
    expect(r.ok && r.second.holes).toHaveLength(1);
  });

  it('hands a hole whole to the side holding it and refuses a line through a hole or a sliver piece', () => {
    const ok = zoneSplit({ polygon: sq(0, 0, 4, 2), holes: [sq(0.5, 0.5, 0.5)] }, { a: [2, -1], b: [2, 3] });
    expect(ok.ok && ok.first.holes).toHaveLength(1);
    expect(ok.ok && ok.second.holes).toHaveLength(0);
    expect(zoneSplit({ polygon: sq(0, 0, 4, 2), holes: [sq(1.8, 0.5, 0.5)] }, { a: [2, -1], b: [2, 3] })).toMatchObject({ ok: false, reason: 'LINE_CROSSES_HOLE' });
    expect(zoneSplit({ polygon: sq(0, 0, 4, 2) }, { a: [0.01, -1], b: [0.01, 3] })).toMatchObject({ ok: false, reason: 'PIECE_TOO_SMALL' });
    expect(zoneSplit({ polygon: sq(0, 0, 4, 2) }, { a: [9, 9], b: [9, 10] })).toMatchObject({ ok: false, reason: 'LINE' });
  });

  it('the whole floor can be split by passing the room polygon', () => {
    expect(zoneSplit({ polygon: baseRoom().floorPolygon }, { a: [-1, 2], b: [6, 2] }).ok).toBe(true);
  });
});

describe('addZone / editZone (scratch-room adapter over the 8b drag model)', () => {
  const room = baseRoom({ raisedAreas: [] });
  const z = (id: string, polygon: [number, number][]) => zones([floorZone(id, polygon)])[0] as EditableZone;

  it('8e-3: a reverted drag says why, in layer wording (the web shows editor.issues.<code>)', () => {
    const start = zones([floorZone('a', sq(1, 1, 1))]);
    const out = editZone(room, start, 'a', { type: 'vertex', index: 2 }, [9, 9], { snap: false });
    expect(out.ok ? [] : out.issues.map((i) => [i.code, i.severity, i.zoneIds])).toEqual([['DESIGN_ZONE_OUTSIDE_ROOM', 'BLOCK', ['a']]]);
  });

  it('editZoneVertex (8e-3): insert a corner at an edge midpoint, delete it again, add a hole; a refused command reverts', () => {
    const start = zones([floorZone('a', sq(1, 1, 2))]);
    const ins = editZoneVertex(room, start, 'a', { type: 'insert', edge: 0 });
    expect(ins.ok && ins.zone.polygon).toHaveLength(5);
    const del = ins.ok ? editZoneVertex(room, ins.zones, 'a', { type: 'delete', index: 1 }) : ins;
    expect(del.ok && del.zone.polygon).toHaveLength(4);
    const hole = editZoneVertex(room, start, 'a', { type: 'addHole' });
    expect(hole.ok && hole.zone.holes).toHaveLength(1);
    const tri = zones([floorZone('t', [[1, 1], [3, 1], [2, 3]])]);
    expect(editZoneVertex(room, tri, 't', { type: 'delete', index: 0 })).toMatchObject({ ok: false, reverted: true });
    expect(editZoneVertex(room, start, 'nope', { type: 'addHole' })).toMatchObject({ ok: false, reverted: true });
  });

  it('addZone appends; an unbuildable zone is refused and the layer is returned unchanged; overlap keeps the zone with a BLOCK', () => {
    const start = zones([floorZone('a', sq(1, 1, 1))]);
    const added = addZone(room, start, z('b', sq(3, 1, 1)));
    expect(added).toMatchObject({ ok: true, changed: true, issues: [] });
    expect(added.ok && added.zones.map((q) => q.id)).toEqual(['a', 'b']);
    const outside = addZone(room, start, z('b', sq(4.5, 1, 1)));
    expect(outside).toMatchObject({ ok: false, reverted: true });
    expect(outside.zones).toBe(start);
    const dup = addZone(room, start, z('a', sq(3, 1, 1)));
    expect(dup.ok).toBe(false);
    const clash = addZone(room, start, z('b', sq(1.5, 1, 1)));
    expect(clash.ok).toBe(true);
    expect(clash.ok && clash.issues.map((i) => [i.code, i.severity])).toEqual([['DESIGN_ZONE_OVERLAPS_ZONE', 'BLOCK']]);
  });

  it('editZone drags a vertex through applyDrag and runs the layer rules once; a drag outside the room reverts; no-op keeps the array', () => {
    const start = zones([floorZone('a', sq(1, 1, 1)), floorZone('b', sq(3, 1, 1))]);
    const handles = zoneHandles(room, start, 'a');
    expect(handles.filter((h) => h.handle.type === 'vertex')).toHaveLength(4);
    const moved = editZone(room, start, 'a', { type: 'vertex', index: 2 }, [1.8, 1.8], { snap: false });
    expect(moved.ok && moved.changed).toBe(true);
    expect(moved.ok && (moved.zone.polygon[2])).toEqual([1.8, 1.8]);
    expect(moved.ok && moved.zones[1]).toBe(start[1]);
    expect(moved.ok && moved.issues).toEqual([]);
    // dragged into zone b: kept, red (A1 overlap BLOCK; the earlier zone wins, so it names the other zone)
    const onto = editZone(room, start, 'a', { type: 'vertex', index: 2 }, [3.6, 1.9], { snap: false });
    expect(onto.ok && onto.issues.map((i) => i.code)).toEqual(['DESIGN_ZONE_OVERLAPS_ZONE']);
    const out = editZone(room, start, 'a', { type: 'vertex', index: 2 }, [9, 9], { snap: false });
    expect(out).toMatchObject({ ok: false, reverted: true });
    expect(out.zones).toBe(start);
    const same = editZone(room, start, 'a', { type: 'vertex', index: 2 }, [2, 2], { snap: false });
    expect(same.ok && same.zones).toBe(start);
    expect(editZone(room, start, 'nope', { type: 'vertex', index: 0 }, [1, 1], { snap: false })).toMatchObject({ ok: false });
  });

  it('works for ceiling zones too', () => {
    const start = zones([ceilingZone('c', sq(1, 1, 1))]);
    const moved = editZone(room, start, 'c', { type: 'vertex', index: 2 }, [2.5, 2.5], { snap: false });
    expect(moved.ok && moved.zone.kind).toBe('CEILING_ZONE');
    expect(moved.ok && moved.zone.polygon[2]).toEqual([2.5, 2.5]);
    expect(moved.ok && moved.issues).toEqual([]);
  });
});

describe('relevelUnderZoneChange (same commit as the zone edit)', () => {
  const item = (id: string, x: number, z: number, y = 0, extra: Partial<PlacedItem> = {}): PlacedItem =>
    ({ id, productId: 'p', anchor: 'FLOOR', position: { x, y, z }, rotationY: 0, ...extra }) as PlacedItem;
  const room = baseRoom({ raisedAreas: [] });

  it('lifts the item under a new rise, leaves the others, and the count is the notice number; undo = the old scene', () => {
    const before: SceneDocument = { ...sceneOf(), items: [item('under', 3, 1.2), item('outside', 0.5, 3.5), item('hover', 3.2, 1.2, 0.5)] };
    const after: SceneDocument = { ...before, designZones: zones([rise('r', sq(2.5, 0.5, 1.5), 0.15)]) };
    const out = relevelUnderZoneChange(room, before, after);
    expect(out).toMatchObject({ moved: ['under'], count: 1, skippedOffLevel: 1 });
    expect(out.scene.items.find((i) => i.id === 'under')!.position.y).toBe(0.15);
    expect(out.scene.items.find((i) => i.id === 'outside')).toBe(after.items[1]);
    expect(out.scene.items.find((i) => i.id === 'hover')).toBe(after.items[2]); // not on the old floor: not "fixed"
    expect(before.items[0]!.position.y).toBe(0); // the old scene is the undo state, untouched
    expect(floorElevationAt(effectiveRoom(room, out.scene), 3, 1.2)).toBe(0.15);
  });

  it('lowers it when the rise is deleted or edited, and is the very same scene when nothing moves', () => {
    const withRise: SceneDocument = { ...sceneOf(), designZones: zones([rise('r', sq(2.5, 0.5, 1.5), 0.15)]), items: [item('under', 3, 1.2, 0.15)] };
    const removed: SceneDocument = { ...withRise, designZones: undefined };
    delete (removed as { designZones?: unknown }).designZones;
    expect(relevelUnderZoneChange(room, withRise, removed).scene.items[0]!.position.y).toBe(0);
    const raised: SceneDocument = { ...withRise, designZones: zones([rise('r', sq(2.5, 0.5, 1.5), 0.3)]) };
    expect(relevelUnderZoneChange(room, withRise, raised).scene.items[0]!.position.y).toBe(0.3);
    const colour: SceneDocument = { ...withRise, designZones: zones([rise('r', sq(2.5, 0.5, 1.5), 0.15, { finish: { key: 'x', colorHex: '#aabbcc' } })]) };
    expect(relevelUnderZoneChange(room, withRise, colour).scene).toBe(colour);
  });

  it('options.dims: the SURFACE guest of a moved host follows it (a guest of an unmoved host does not)', () => {
    const dims = new Map([
      ['cabinet', { productId: 'cabinet', width: 0.8, depth: 0.5, height: 1.8, anchorType: 'FLOOR' as const, carriesItems: true }],
      ['vase', { productId: 'vase', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE' as const }],
    ]);
    const mk = (id: string, productId: string, x: number, y: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
      ({ id, productId, variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor: productId === 'vase' ? 'SURFACE' : 'FLOOR', origin: 'MANUAL', ...extra }) as PlacedItem;
    const before: SceneDocument = { ...sceneOf(), items: [mk('c', 'cabinet', 3, 0, 1.2), mk('v', 'vase', 3, 1.8, 1.2, { parentItemId: 'c' }), mk('c2', 'cabinet', 0.5, 0, 3.5), mk('v2', 'vase', 0.5, 1.8, 3.5, { parentItemId: 'c2' })] };
    const after: SceneDocument = { ...before, designZones: zones([rise('r', sq(2.5, 0.5, 1.5), 0.15)]) };
    const out = relevelUnderZoneChange(room, before, after, { dims });
    expect(out.scene.items.find((i) => i.id === 'c')!.position.y).toBe(0.15);
    expect(out.scene.items.find((i) => i.id === 'v')!.position.y).toBeCloseTo(1.95, 6);
    expect(out.scene.items.find((i) => i.id === 'v2')).toBe(after.items[3]);
    expect(out.moved.sort()).toEqual(['c', 'v']);
    expect(out.count).toBe(2);
  });

  it('a finish-only zone (no level change) moves nothing', () => {
    const before: SceneDocument = { ...sceneOf(), items: [item('a', 3, 1.2)] };
    const after: SceneDocument = { ...before, designZones: zones([floorZone('f', sq(2.5, 0.5, 1.5))]) };
    expect(relevelUnderZoneChange(room, before, after)).toMatchObject({ moved: [], count: 0, skippedOffLevel: 0, scene: after });
  });
});

describe('performance (lenient; the measured time is logged)', () => {
  it('resolves 64 floor + 32 ceiling + 64 wall zones (the 160 container) with pairwise overlap rules well inside a generous bound', () => {
    const room = baseRoom({ floorPolygon: [[0, 0], [20, 0], [20, 20], [0, 20]], raisedAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] });
    const list = [
      ...Array.from({ length: 64 }, (_, i) => floorZone(`f${i}`, sq(2 * (i % 8) + 0.1, 2 * Math.floor(i / 8) + 0.1, 1.8))),
      ...Array.from({ length: 32 }, (_, i) => ceilingZone(`c${i}`, sq(2 * (i % 8) + 0.1, 2 * Math.floor(i / 8) + 0.1, 1.8))),
      ...Array.from({ length: 64 }, (_, i) => ({ id: `w${i}`, kind: 'WALL_ZONE', wallId: 'w1', from: 0.2 * i, to: 0.2 * i + 0.15, finish: { key: 'wall/paint-white' } })),
    ];
    const layer = zones(list);
    const start = performance.now();
    const d = designOf(effectiveRoom(room, sceneOf(list)));
    const ms = performance.now() - start;
    console.info(`resolveDesign with ${layer.length} zones (64 floor, 32 ceiling, 64 wall): ${ms.toFixed(2)} ms`);
    expect(d.conflicts).toEqual([]);
    expect(d.floorFinishes).toHaveLength(64);
    expect(d.ceilingZones).toHaveLength(32);
    expect(ms).toBeLessThan(500);
  });

  it('a layer over its byte budget is refused as DESIGN_ZONES_TOO_LARGE, whatever the body limit leaves room for', () => {
    // 64 floor and 32 ceiling zones of 8 corners at full precision, as a client that does not round could send them (scene-schema, payload.test.ts).
    const ring = (i: number) => Array.from({ length: 8 }, (_, k) => [1.123456789012345 + (k % 4) + i, 2.123456789012345 + Math.floor(k / 4) + (i % 9)] as [number, number]);
    const list = [...Array.from({ length: 64 }, (_, i) => floorZone(`f${i}`, ring(i))), ...Array.from({ length: 32 }, (_, i) => ceilingZone(`c${i}`, ring(i)))];
    expect(designZonesBytes(zones(list))).toBeGreaterThan(DESIGN_LIMITS.bytes);
    expect(designZonesBytes(zones(list))).toBeLessThan(DESIGN_BODY_LIMIT);
    expect(designLayerIssues(zones(list), resolved(list)).filter((i) => i.code === 'DESIGN_ZONES_TOO_LARGE')).toMatchObject([{ severity: 'BLOCK' }]);
  });
});

describe('snapDesignZones (1 cm server snap) and the sliver tolerances', () => {
  const polygon = baseRoom().floorPolygon;
  it('rounds polygon points to 1 cm (the in-room rule keeps a wall-flush point inside), spans and rectangles; same array when nothing changes', () => {
    const list = zones([floorZone('a', [[1.004, 1.003], [2.001, 1], [2, 2.0049], [1, 2]]), floorZone('flush', [[0.0004, 0], [1, 0], [1, 1], [0, 1]]), { id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0.123, to: 1.456, top: 2.001 }]);
    const snapped = snapDesignZones(list, polygon)!;
    expect((snapped[0] as EditableZone).polygon).toEqual([[1, 1], [2, 1], [2, 2], [1, 2]]);
    expect((snapped[1] as EditableZone).polygon[0]).toEqual([0, 0]);
    expect(snapped[2]).toMatchObject({ from: 0.12, to: 1.46, top: 2 });
    expect(snapDesignZones(snapped, polygon)).toBe(snapped);
    expect(snapDesignZones(undefined, polygon)).toBeUndefined();
    expect(withSnappedLayer(sceneOf(), polygon).designZones).toBeUndefined();
  });
  it('a zone flush with a podium edge does not flip between whole and part after a 5 mm snap; unrounded and snapped layers agree', () => {
    // podium: x 0-1.5, z 2.5-4. Inside by 4 mm / spilling out by 4 mm / outside by 4 mm.
    for (const [x1, x2] of [[0.004, 1.496], [0.004, 1.504], [1.504, 2.5], [1.496, 2.5]] as const) {
      const list = [floorZone('a', [[x1, 2.504], [x2, 2.504], [x2, 3.996], [x1, 3.996]])];
      const raw = resolved(list).conflicts;
      const snapped = designOf(effectiveRoom(baseRoom(), { ...sceneOf(), designZones: snapDesignZones(zones(list), baseRoom().floorPolygon) as DesignZone[] })).conflicts;
      expect(snapped).toEqual(raw);
    }
  });
  it('the combined 1 cm worst case of 160 zones resolves with no snap-made conflict', () => {
    const room = baseRoom({ floorPolygon: [[0, 0], [20, 0], [20, 20], [0, 20]], raisedAreas: [] });
    const list = zones(Array.from({ length: 64 }, (_, i) => floorZone(`f${i}`, sq(2 * (i % 8) + 0.1004, 2 * Math.floor(i / 8) + 0.1004, 1.7996))));
    const eff = designOf(effectiveRoom(room, { ...sceneOf(), designZones: snapDesignZones(list, room.floorPolygon) as DesignZone[] }));
    expect(eff.conflicts).toEqual([]);
  });
});
