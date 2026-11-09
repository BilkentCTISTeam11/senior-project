import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { placedItemRotationY } from '../geometry';
import type { ProductDims } from '../validation';
import { COHESION_LIMITS } from './cohesion';
import { effectiveRelations, VIEWING_ANGLE_RAD } from './effective';
import { floatingSeatRetarget, viewingOf } from './livingPair';
import { LayoutRelationsSchema, type LayoutRelations } from './relations';
import { angleError, candidateScore, FACING_VIOLATION_WEIGHT, facingAngle, pointRelationDistance } from './scoring';
import { solveLayout } from './solve';
import type { LayoutInput, LayoutRequest, LayoutResult } from './types';

/** AI-18: seats face their TV (F1) and armchairs never turn their back to the coffee table (F3). Synthetic rooms. */

const roomOf = (width: number, depth: number): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, openings: [],
    floorPolygon: [[0, 0], [width, 0], [width, depth], [0, depth]],
  });
const product = (productId: string, categorySlug: string, width: number, depth: number, height: number): ProductDims => ({
  productId, categorySlug, width, depth, height, anchorType: 'FLOOR',
});
const request = (itemId: string, productId = itemId): LayoutRequest => ({ itemId, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR' });
const PRODUCTS = [
  product('sofa', 'kanepe', 2.2, 0.9, 0.8),
  product('tv', 'tv-unitesi', 1.8, 0.45, 0.5),
  product('dt', 'yemek-masasi', 1.6, 0.9, 0.75),
  product('ct', 'sehpa', 1.0, 0.6, 0.4),
  product('arm', 'berjer', 0.8, 0.8, 0.9),
  product('arm2', 'koltuk', 0.8, 0.8, 0.9),
  product('side', 'yan-sehpa', 0.45, 0.45, 0.55),
];
const inputOf = (room: RoomDocument, ids: string[], items: LayoutRelations['items'], zones: LayoutRelations['zones'] = []): LayoutInput => ({
  room,
  scene: emptyScene('ai18'),
  products: new Map(PRODUCTS.map((p) => [p.productId, p])),
  fixtures: new Map(),
  requests: ids.map((id) => request(id)),
  relations: { items, zones },
});
const at = (r: LayoutResult, id: string) => r.scene.items.find((i) => i.id === id)!;
/** Degrees between an item's front and the direction to `target`'s centre. */
const offDeg = (input: LayoutInput, item: PlacedItem, target: PlacedItem) =>
  (angleError(placedItemRotationY(item, input.room.floorPolygon), facingAngle(item, target)) * 180) / Math.PI;
const reversed = (input: LayoutInput): LayoutInput => ({
  ...input,
  requests: [...input.requests].reverse(),
  relations: { ...input.relations, items: [...input.relations.items].reverse() },
});
const signature = (r: LayoutResult) => JSON.stringify([...r.scene.items].sort((a, b) => (a.id < b.id ? -1 : 1)).map((i) => [i.id, i.position, i.rotationY]));

/** The AI-17 h4 shape: the dining zone lies in the TV's viewing line, so the sofa's `front` point (2.41 m before the TV) is taken. */
const H4_ROOM = roomOf(9.73, 5.7);
const H4_ZONES: LayoutRelations['zones'] = [
  { id: 'z-bottom', polygon: [[0, 2.85], [9.73, 2.85], [9.73, 5.7], [0, 5.7]] },
  { id: 'z-centre', polygon: [[3.24, 1.9], [6.49, 1.9], [6.49, 3.8], [3.24, 3.8]] },
];
const h4Input = (sofa: Partial<LayoutRelations['items'][number]> = {}) =>
  inputOf(H4_ROOM, ['sofa', 'tv', 'dt', 'ct', 'arm'], [
    { item: 'sofa', zone: 'z-bottom', facing: 'tv', ...sofa },
    { item: 'arm', beside: { itemId: 'sofa', side: 'right', gapM: 0.5 }, zone: 'z-bottom' },
    { item: 'tv', against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 }, facing: 'sofa' },
    { item: 'dt', centeredOn: { type: 'zone', zoneId: 'z-centre' } },
    { item: 'ct', centeredOn: { type: 'zone', zoneId: 'z-bottom' }, zone: 'z-bottom' },
  ], H4_ZONES);

describe('AI-18 F1: a seat turned away from what it faces is a violation', () => {
  it('VIEWING_ANGLE_RAD is the groupCohesion focal angle (30°)', () => {
    expect(VIEWING_ANGLE_RAD).toBeCloseTo((30 * Math.PI) / 180, 12);
    expect(COHESION_LIMITS.focalAngleRad).toBe(VIEWING_ANGLE_RAD);
    expect(FACING_VIOLATION_WEIGHT).toBe(1);
  });

  it('1: a zone-only sofa facing a TV whose front point is blocked by the dining table faces the TV (before: 147° off, back to it)', () => {
    const input = h4Input();
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    const v = viewingOf(input, result.scene, 'sofa', 'tv')!;
    expect((v.angleRad * 180) / Math.PI).toBeLessThanOrEqual(30);
    // Order-independent: reversed requests and relations give the same placement.
    expect(signature(solveLayout(reversed(input)))).toBe(signature(result));
  });

  it('2: F1 never moves a seat out of its model zone: with no facing pose inside the zone the sofa stays in it, turned away', () => {
    // A 1 m strip along the left wall: inside it the 2.2 m sofa can only stand side-on (facing east or west); the TV is on the
    // same wall further down, so every pose in the zone is ~90° off it. Outside the zone it could face the TV.
    const strip = { id: 'z-strip', polygon: [[0, 0], [1.0, 0], [1.0, 3.0], [0, 3.0]] as [number, number][] };
    const tvZone = { id: 'z-tv', polygon: [[0, 4.2], [1.0, 4.2], [1.0, 6], [0, 6]] as [number, number][] };
    const input = inputOf(roomOf(7, 6), ['sofa', 'tv'], [
      { item: 'sofa', zone: 'z-strip', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 3 }, zone: 'z-tv' },
    ], [strip, tvZone]);
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    const sofa = at(result, 'sofa');
    expect(sofa.position.x).toBeLessThanOrEqual(1.0);
    expect(sofa.position.z).toBeLessThanOrEqual(3.0);
    expect(offDeg(input, sofa, at(result, 'tv'))).toBeGreaterThan(30);
  });

  it('1b (regression guard, also true before AI-18): a seat with a model `beside` point and a TV to face faces it within one grid step of the point', () => {
    // The sofa against the top wall faces the TV across the room; the armchair beside it (right, 0.3 m) faces the TV too.
    const input = inputOf(roomOf(7, 5), ['sofa', 'tv', 'arm'], [
      { item: 'sofa', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 }, facing: 'tv' },
      { item: 'arm', beside: { itemId: 'sofa', side: 'right', gapM: 0.3 }, facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } },
    ]);
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    const arm = at(result, 'arm');
    const relations = LayoutRelationsSchema.parse(input.relations);
    expect(pointRelationDistance(input, result.scene, arm, relations.items[1]!, relations)).toBeLessThanOrEqual(0.25 + 1e-9);
    expect(offDeg(input, arm, at(result, 'tv'))).toBeLessThanOrEqual(30);
  });

  it('4: an armchair `facing` a sofa (not a TV) is never placed more than 90° off it (before AI-18: 122°)', () => {
    // The c15 shape: a side table in a far corner zone, the armchair `beside` it, `facing` the sofa (so F1's 90° rule, not F3).
    const corner = { id: 'z-corner', polygon: [[4.5, 3.5], [6, 3.5], [6, 5], [4.5, 5]] as [number, number][] };
    const input = inputOf(roomOf(7, 5), ['sofa', 'ct', 'side', 'arm2'], [
      { item: 'sofa', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 } },
      { item: 'ct', facing: 'sofa' },
      { item: 'side', centeredOn: { type: 'zone', zoneId: 'z-corner' } },
      { item: 'arm2', beside: { itemId: 'side', side: 'right', gapM: 0.1 }, facing: 'sofa' },
    ], [corner]);
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    expect(offDeg(input, at(result, 'arm2'), at(result, 'sofa'))).toBeLessThanOrEqual(90);
  });

  it('review M1: F1 (faceWall) and F3 together count once, below leaving a model zone', () => {
    // An armchair `beside` a side table in a corner zone, no `facing`; the TV `against` wall 3 faces it (F9b: faceWall 3) and the
    // group's coffee table gives it notAwayFrom. Turned away from both inside its zone must still beat facing both outside it.
    const corner = { id: 'z-corner', polygon: [[4.5, 3.5], [6, 3.5], [6, 5], [4.5, 5]] as [number, number][] };
    const input = inputOf(roomOf(7, 5), ['sofa', 'ct', 'side', 'arm2', 'tv'], [
      { item: 'sofa', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 } },
      { item: 'ct', facing: 'sofa' },
      { item: 'side', centeredOn: { type: 'zone', zoneId: 'z-corner' } },
      { item: 'arm2', beside: { itemId: 'side', side: 'right', gapM: 0.1 }, zone: 'z-corner' },
      { item: 'tv', against: { wallIndex: 3 }, facing: 'arm2' },
    ], [corner]);
    const relations = LayoutRelationsSchema.parse(input.relations);
    const effective = effectiveRelations(input, relations).get('arm2')!;
    expect(effective.faceWall).toBe(3);
    expect(effective.notAwayFrom).toBe('ct');
    const ct: PlacedItem = { id: 'ct', productId: 'ct', variantId: null, assetVersion: 1, position: { x: 3.5, y: 0, z: 1.65 }, rotationY: Math.PI, anchor: 'FLOOR', origin: 'AI' };
    const arm = (x: number, z: number, rotationY: number): PlacedItem => ({ ...ct, id: 'arm2', productId: 'arm2', position: { x, y: 0, z }, rotationY });
    const score = (item: PlacedItem) =>
      candidateScore(input, { ...emptyScene('ai18'), items: [ct, item] }, item, effective, relations, { ok: true, issues: [], clearances: [] } as never, 0);
    // In the zone, facing east (+x): away from the TV wall (west) and from the coffee table: one facing default only.
    const inside = score(arm(5.5, 4.2, Math.PI / 2));
    expect(inside[1]).toBe(FACING_VIOLATION_WEIGHT);
    // Outside the zone, facing west towards the TV wall and the coffee table: the zone is broken (explicit).
    const outside = score(arm(4.0, 2.0, -Math.PI / 2));
    expect(outside[1]).toBe(2);
    expect(inside[1]!).toBeLessThan(outside[1]!);
  });
});

describe('AI-18 F1: candidateScore keys', () => {
  const room = roomOf(7, 5);
  const input = inputOf(room, ['sofa', 'tv'], [
    { item: 'sofa', against: { wallIndex: 0 }, facing: 'tv' },
    { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa' },
  ]);
  const relations = LayoutRelationsSchema.parse(input.relations);
  const pose = (rotationY: number, x = 3.5, z = 0.45): PlacedItem => ({
    id: 'sofa', productId: 'sofa', variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'AI',
  });
  const score = (item: PlacedItem, relation: ReturnType<typeof effectiveRelations> extends Map<string, infer R> ? R : never, scene: SceneDocument) =>
    candidateScore(input, scene, item, relation, relations, { ok: true, issues: [], clearances: [] } as never, 0);
  const effective = effectiveRelations(input, relations).get('sofa')!;

  it('3: faceWall (TV not placed yet): facing the TV wall is no violation, side-on to it is one (FACING_VIOLATION_WEIGHT)', () => {
    expect(effective.faceWall).toBe(2);
    const scene = { ...emptyScene('ai18'), items: [] };
    // rotationY 0 faces +z (the TV wall at z = 5); +-90° faces east/west. The back-to-wall-0 pose is rotation 0 too.
    expect(score(pose(0), effective, scene)[1]).toBe(0);
    // Side-on: one broken wall pose (explicit) plus the missed facing default.
    expect(score(pose(Math.PI / 2, 3.5, 1.1), effective, scene)[1]).toBe(2 + FACING_VIOLATION_WEIGHT);
  });

  it('3: in the no-loss retry (`relaxWallPose`) a side-on seat keeps its pre-AI-18 key: no facing violation', () => {
    const relaxed = { ...effective, relaxWallPose: true as const };
    const scene = { ...emptyScene('ai18'), items: [] };
    // Side-on on its named wall is the relaxed pose (0); back to the wall is the missed relax default (1), facing or not.
    expect(score(pose(Math.PI / 2, 3.5, 1.1), relaxed, scene)[1]).toBe(0);
    expect(score(pose(0), relaxed, scene)[1]).toBe(1);
  });

  it('3: a placed TV: up to 30° off is no violation, beyond it is one', () => {
    const tv: PlacedItem = { ...pose(Math.PI, 3.5, 4.775), id: 'tv', productId: 'tv' };
    const scene = { ...emptyScene('ai18'), items: [tv] };
    expect(score(pose(0), effective, scene)[1]).toBe(0);
    const wallFree = { ...effective, against: undefined };
    expect(score(pose((25 * Math.PI) / 180), wallFree, scene)[1]).toBe(0);
    expect(score(pose((35 * Math.PI) / 180), wallFree, scene)[1]).toBe(FACING_VIOLATION_WEIGHT);
  });
});

describe('AI-18 F3: an armchair never turns its back to its coffee table', () => {
  const room = roomOf(7, 5);
  // The c15 shape: a side table the model put in a far corner zone and an armchair `beside` it, with no `facing`. The side table
  // faces +z (towards the wall), so the armchair's neighbour rotation and its other first-pass quarter turn (90°) both turn its
  // back to the coffee table in front of the sofa (before AI-18: 132° off).
  const corner = { id: 'z-corner', polygon: [[4.5, 3.5], [6, 3.5], [6, 5], [4.5, 5]] as [number, number][] };
  const groupInput = (arm: Partial<LayoutRelations['items'][number]> = {}) =>
    inputOf(room, ['sofa', 'ct', 'side', 'arm2'], [
      { item: 'sofa', against: { wallIndex: 0 }, centeredOn: { type: 'wall', wallIndex: 0 } },
      { item: 'ct', facing: 'sofa' },
      { item: 'side', centeredOn: { type: 'zone', zoneId: 'z-corner' } },
      { item: 'arm2', beside: { itemId: 'side', side: 'right', gapM: 0.1 }, ...arm },
    ], [corner]);

  it('5: an armchair `beside` a side table gets notAwayFrom = the coffee table; one with a model `facing` does not', () => {
    const input = groupInput();
    expect(effectiveRelations(input, LayoutRelationsSchema.parse(input.relations)).get('arm2')?.notAwayFrom).toBe('ct');
    const faced = groupInput({ facing: 'sofa' });
    expect(effectiveRelations(faced, LayoutRelationsSchema.parse(faced.relations)).get('arm2')?.notAwayFrom).toBeUndefined();
  });

  it('5: placed beside its side table (< 0.1 m off the point), at most 90° off the coffee table', () => {
    const input = groupInput();
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    const relations = LayoutRelationsSchema.parse(input.relations);
    const arm = at(result, 'arm2');
    expect(pointRelationDistance(input, result.scene, arm, relations.items[3]!, relations)).toBeLessThan(0.1);
    expect(offDeg(input, arm, at(result, 'ct'))).toBeLessThanOrEqual(90);
    // Square to its side table (a quarter turn of it), never the exact diagonal towards the table.
    const quarter = (placedItemRotationY(arm, room.floorPolygon) - placedItemRotationY(at(result, 'side'), room.floorPolygon)) / (Math.PI / 2);
    expect(Math.abs(quarter - Math.round(quarter))).toBeLessThan(1e-6);
    expect(signature(solveLayout(reversed(input)))).toBe(signature(result));
  });

  it('5: an armchair with a model `facing` keeps it (F3 adds nothing): it faces the sofa', () => {
    const input = groupInput({ facing: 'sofa' });
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    expect(offDeg(input, at(result, 'arm2'), at(result, 'sofa'))).toBeLessThanOrEqual(90);
  });
});

describe('AI-18 EXT: floatingSeatRetarget', () => {
  const retarget = (input: LayoutInput, scene = solveLayout(input).scene, locked?: ReadonlySet<string>) =>
    floatingSeatRetarget({ ...input, relations: LayoutRelationsSchema.parse(input.relations) }, scene, { locked });

  it('7a: a wall-less zoned seat left out of the band floats (zone dropped, facing the TV); members zoned only by it follow', () => {
    const input = h4Input();
    const solved = solveLayout(input);
    expect(viewingOf(input, solved.scene, 'sofa', 'tv')!.ok).toBe(false);
    const before = JSON.stringify(input.relations);
    const out = retarget(input, solved.scene);
    // 7f: pure.
    expect(JSON.stringify(input.relations)).toBe(before);
    expect(out.changes).toEqual([
      { tv: 'tv', seat: 'sofa', option: 'e', tvWall: { from: 2, to: 2 }, seatZoneDropped: true, membersZoneDropped: ['ct'] },
    ]);
    const byItem = new Map(out.relations.items.map((r) => [r.item, r]));
    expect(byItem.get('sofa')).toEqual({ item: 'sofa', facing: 'tv' });
    expect(byItem.get('ct')).toEqual({ item: 'ct' });
    // The armchair is `beside` the sofa (a position of its own): it keeps its zone.
    expect(byItem.get('arm')).toEqual({ item: 'arm', beside: { itemId: 'sofa', side: 'right', gapM: 0.5 }, zone: 'z-bottom' });
    expect(byItem.get('tv')).toEqual(input.relations.items.find((r) => r.item === 'tv'));
  });

  it('7b: a pair already inside the band is left alone (the input relations are returned)', () => {
    const input = inputOf(roomOf(7, 5), ['sofa', 'tv'], [
      { item: 'sofa', zone: 'z', facing: 'tv' },
      { item: 'tv', against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } },
    ], [{ id: 'z', polygon: [[0, 0], [7, 0], [7, 5], [0, 5]] }]);
    const solved = solveLayout(input);
    expect(viewingOf(input, solved.scene, 'sofa', 'tv')!.ok).toBe(true);
    const relations = LayoutRelationsSchema.parse(input.relations);
    const out = floatingSeatRetarget({ ...input, relations }, solved.scene);
    expect(out.changes).toEqual([]);
    expect(out.relations).toBe(relations);
  });

  it('7c/7d/7g: a seat with a named wall, a locked or scene seat, or one positioned beyond its zone is never floated', () => {
    const solved = solveLayout(h4Input()).scene;
    // 7c: a named wall (left to livingPairRetarget).
    expect(retarget(h4Input({ against: { wallIndex: 1 } }), solved).changes).toEqual([]);
    // 7d: locked (a moved instance).
    expect(retarget(h4Input(), solved, new Set(['sofa'])).changes).toEqual([]);
    // 7g: `centeredOn` an item stays a position after the zone goes: no float.
    expect(retarget(h4Input({ centeredOn: { type: 'item', itemId: 'ct' } }), solved).changes).toEqual([]);
    // 7d: a scene seat (not a request).
    const sofa = solved.items.find((i) => i.id === 'sofa')!;
    const base = h4Input();
    const sceneSeat: LayoutInput = {
      ...base,
      scene: { ...base.scene, items: [sofa] },
      requests: base.requests.filter((r) => r.itemId !== 'sofa'),
      relations: { ...base.relations, items: base.relations.items.filter((r) => r.item !== 'sofa') },
    };
    expect(retarget(sceneSeat, solved).changes).toEqual([]);
  });

  it('review S4: a locked member and a member with another zone keep theirs; a seat zoned only by `centeredOn` floats; no TV placed, no change', () => {
    const solved = solveLayout(h4Input()).scene;
    // The coffee table locked: the sofa still floats, the coffee table keeps its zone.
    const locked = retarget(h4Input(), solved, new Set(['ct']));
    expect(locked.changes[0]).toMatchObject({ option: 'e', seat: 'sofa' });
    expect(locked.changes[0]!.membersZoneDropped).toBeUndefined();
    // A coffee table also zoned in z-centre (not a subset of the sofa's zones) keeps its zones.
    const base = h4Input();
    const other: LayoutInput = {
      ...base,
      relations: { ...base.relations, items: base.relations.items.map((r) => (r.item === 'ct' ? { item: 'ct', centeredOn: { type: 'zone' as const, zoneId: 'z-bottom' }, zone: 'z-centre' } : r)) },
    };
    const kept = retarget(other, solved);
    expect(kept.changes[0]!.membersZoneDropped).toBeUndefined();
    expect(kept.relations.items.find((r) => r.item === 'ct')).toMatchObject({ zone: 'z-centre' });
    // The seat zoned only by `centeredOn` a zone floats too.
    const centred = retarget(h4Input({ zone: undefined, centeredOn: { type: 'zone', zoneId: 'z-bottom' } }), solved);
    expect(centred.changes[0]).toMatchObject({ option: 'e', seatZoneDropped: true });
    expect(centred.relations.items.find((r) => r.item === 'sofa')).toEqual({ item: 'sofa', facing: 'tv' });
    // No TV in the solved scene: `viewingOf` cannot judge, nothing changes.
    expect(retarget(h4Input(), { ...solved, items: solved.items.filter((i) => i.id !== 'tv') }).changes).toEqual([]);
  });

  it('7e: a seat chosen by two TVs is skipped', () => {
    const base = h4Input();
    const input: LayoutInput = {
      ...base,
      products: new Map([...base.products, ['tv2', product('tv2', 'tv-unitesi', 1.8, 0.45, 0.5)]]),
      requests: [...base.requests, request('tv2')],
      relations: { ...base.relations, items: [...base.relations.items, { item: 'tv2', against: { wallIndex: 1 }, facing: 'sofa' }] },
    };
    const solved = solveLayout(input);
    expect(solved.scene.items.some((i) => i.id === 'tv2')).toBe(true);
    expect(retarget(input, solved.scene).changes).toEqual([]);
  });
});
