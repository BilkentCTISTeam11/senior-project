import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { placedItemRotationY } from '../geometry';
import type { ProductDims } from '../validation';
import { groupCohesion } from './cohesion';
import { detectGroups, groupTypesOf } from './groups';
import { BAR_STOOLS } from './kinds';
import { AXIS_SNAP_RAD, axisSnapped, PAIR_OFFSETS, preferredFacingAngle } from './effective';
import type { LayoutRelations } from './relations';
import { angleError, candidateScore, curtainStripArea, curtainStrips, EXPLICIT_VIOLATION_WEIGHT } from './scoring';
import { keepReseatFallback, reseatedSeats, solveLayout } from './solve';
import { viewingOf } from './livingPair';
import { effectiveRelations } from './effective';
import type { LayoutInput, LayoutRequest, LayoutResult } from './types';

/** AI-19: square, architect-like layouts. Synthetic rooms. */

const roomOf = (width: number, depth: number): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, openings: [],
    floorPolygon: [[0, 0], [width, 0], [width, depth], [0, depth]],
  });
const product = (productId: string, categorySlug: string, width: number, depth: number, height: number): ProductDims => ({
  productId, categorySlug, width, depth, height, anchorType: 'FLOOR',
});
const request = (itemId: string, productId: string): LayoutRequest => ({ itemId, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR' });
const PRODUCTS = [
  product('sofa', 'kanepe', 2.2, 0.9, 0.8),
  product('tv', 'tv-unitesi', 1.8, 0.45, 0.5),
  product('dt', 'yemek-masasi', 1.6, 0.9, 0.75),
  product('ct', 'sehpa', 1.0, 0.6, 0.4),
  product('arm', 'berjer', 0.8, 0.8, 0.9),
  product('chair', 'sandalye', 0.45, 0.5, 0.9),
  product('stool', 'bar-taburesi', 0.4, 0.4, 0.75),
  product('lamp', 'lambader', 0.35, 0.35, 1.6),
];
/** `ids`: item id, or `id:productId`. */
const inputOf = (room: RoomDocument, ids: string[], items: LayoutRelations['items'], zones: LayoutRelations['zones'] = []): LayoutInput => ({
  room,
  scene: emptyScene('ai19'),
  products: new Map(PRODUCTS.map((p) => [p.productId, p])),
  fixtures: new Map(),
  requests: ids.map((id) => {
    const [itemId, productId] = id.split(':');
    return request(itemId!, productId ?? itemId!);
  }),
  relations: { items, zones },
});
const at = (r: LayoutResult, id: string) => r.scene.items.find((i) => i.id === id)!;
const deg = (rad: number) => (rad * 180) / Math.PI;
/** Degrees an item is off the nearest quarter turn of `reference` (0 = square to it). */
const offSquare = (input: LayoutInput, item: PlacedItem, reference = 0) => {
  const a = placedItemRotationY(item, input.room.floorPolygon) - reference;
  return deg(Math.abs(Math.atan2(Math.sin(a * 4), Math.cos(a * 4))) / 4);
};

describe('AI-19 A: preferredFacingAngle', () => {
  const table: PlacedItem = { id: 'dt', productId: 'dt', variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'AI', position: { x: 3, y: 0, z: 3 }, rotationY: 0 };
  const base = inputOf(roomOf(6, 6), [], []);
  const scene = { ...emptyScene('ai19'), items: [table] };
  const chair = PRODUCTS.find((p) => p.productId === 'chair')!;
  const pair = { rule: 'seat' as const, target: 'dt', offsetM: PAIR_OFFSETS.tuck };

  it('a seat on a long side looks across the table, an end seat along it, whatever its offset along the side', () => {
    // Front long side (+Z) at x offsets 0, 0.3 (half pitch), 0.6: always facing -Z (rotation π), never the centre diagonal.
    for (const dx of [0, 0.3, 0.6]) {
      const angle = preferredFacingAngle(base, scene, { facing: 'dt', pair }, chair, [3 + dx, 3 + 0.45 + 0.1])!;
      expect(angleError(angle, Math.PI)).toBeLessThan(1e-9);
    }
    const back = preferredFacingAngle(base, scene, { facing: 'dt', pair }, chair, [3.3, 3 - 0.55])!;
    expect(angleError(back, 0)).toBeLessThan(1e-9);
    const end = preferredFacingAngle(base, scene, { facing: 'dt', pair }, chair, [3 + 0.9, 3.1])!;
    expect(angleError(end, -Math.PI / 2)).toBeLessThan(1e-9);
  });

  it('turns with a rotated table, and is the exact centre angle without a seat/ring pair or for another target', () => {
    const rotated = { ...scene, items: [{ ...table, rotationY: Math.PI / 6 }] };
    const front: [number, number] = [3 + Math.sin(Math.PI / 6) * 0.55, 3 + Math.cos(Math.PI / 6) * 0.55];
    expect(angleError(preferredFacingAngle(base, rotated, { facing: 'dt', pair }, chair, front)!, Math.PI / 6 + Math.PI)).toBeLessThan(1e-9);
    const point: [number, number] = [3.6, 3.55];
    const exact = Math.atan2(3 - point[0], 3 - point[1]);
    expect(preferredFacingAngle(base, scene, { facing: 'dt' }, chair, point)).toBeCloseTo(exact, 12);
    expect(preferredFacingAngle(base, scene, { facing: 'dt', pair: { ...pair, rule: 'front' } }, chair, point)).toBeCloseTo(exact, 12);
    expect(preferredFacingAngle(base, scene, { facing: 'missing', pair }, chair, point)).toBeUndefined();
  });

  it('a corner tie goes to the long side', () => {
    // Equidistant from the front side's end and the right end's corner region: the long (front) side wins.
    const corner: [number, number] = [3 + 0.8 + 0.3, 3 + 0.45 + 0.3];
    expect(angleError(preferredFacingAngle(base, scene, { facing: 'dt', pair }, chair, corner)!, Math.PI)).toBeLessThan(1e-9);
  });
});

describe('AI-19 A: dining chairs are square to the table', () => {
  const chairs = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'];
  const dining = () =>
    inputOf(
      roomOf(6, 5),
      ['dt', ...chairs.map((c) => `${c}:chair`)],
      [{ item: 'dt' }, ...chairs.map((c) => ({ item: c, facing: 'dt' }))],
    );

  it('every placed chair is within 5° of square to the table, and cohesion counts them all', () => {
    const input = dining();
    const result = solveLayout(input);
    const table = at(result, 'dt');
    const tableRot = placedItemRotationY(table, input.room.floorPolygon);
    const placed = chairs.filter((c) => result.scene.items.some((i) => i.id === c));
    expect(placed.length).toBeGreaterThanOrEqual(6);
    for (const c of placed) expect(offSquare(input, at(result, c), tableRot)).toBeLessThanOrEqual(5);
    const cohesion = groupCohesion(input, result.scene, (input.relations as LayoutRelations).items);
    expect(cohesion.satisfied).toBe(cohesion.predicates);
  });
});

describe('AI-19 A: the reseat fallback is not vetoed by the re-seated seats\' own drift', () => {
  it('c34|3 (e10e-hs capture, every request essential): square re-seated chairs no longer cost the wardrobe', () => {
    // Before the exemption: the re-seated winner's square chairs drifted less from their model `beside` points than the
    // fallback's chair row, so `pinnedDrift` vetoed the fallback and the essential wardrobe was lost (5 -> 4 placed).
    const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'ai19-c34-e10e.json'), 'utf8'));
    const input: LayoutInput = { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
    expect(reseatedSeats(input)).toBe(2);
    const result = solveLayout(input);
    const wardrobe = input.requests.find((r) => input.products.get(r.productId)?.categorySlug === 'gardirop')!.itemId;
    expect(result.placed.some((i) => i.id === wardrobe)).toBe(true);
    expect(result.search.reseatFallback).toBe('kept');
    expect(result.validation.ok).toBe(true);
  });

  it('review 2: a fallback that drops a re-seated chair is still vetoed (only its relative drift is exempt)', () => {
    const raw = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'ai19-c34-e10e.json'), 'utf8'));
    const input: LayoutInput = { ...raw, products: new Map(raw.products), fixtures: new Map(raw.fixtures) };
    const kept = solveLayout(input);
    const slugOf = (id: string) => input.products.get(input.requests.find((r) => r.itemId === id)!.productId)?.categorySlug;
    const without = (id: string): LayoutResult => ({
      ...kept,
      placed: kept.placed.filter((i) => i.id !== id),
      scene: { ...kept.scene, items: kept.scene.items.filter((i) => i.id !== id) },
    });
    const wardrobe = kept.placed.find((i) => slugOf(i.id) === 'gardirop')!.id;
    const chair = kept.placed.find((i) => slugOf(i.id) === 'sandalye')!.id;
    const first = without(wardrobe);
    expect(keepReseatFallback(input, first, kept)).toBe(true);
    // Equal count, one more root (the wardrobe) for a dropped re-seated chair: rejected.
    expect(keepReseatFallback(input, first, without(chair))).toBe(false);
  });
});

describe('AI-19 C: an exact facing angle near a room axis snaps square', () => {
  const rect = inputOf(roomOf(6, 5), [], []);
  it('snaps within AXIS_SNAP_RAD of a wall quarter turn, keeps a true diagonal, follows a rotated room', () => {
    expect(deg(AXIS_SNAP_RAD)).toBeCloseTo(15, 9);
    expect(angleError(axisSnapped(rect, (10 * Math.PI) / 180), 0)).toBeLessThan(1e-9);
    expect(angleError(axisSnapped(rect, (100 * Math.PI) / 180), Math.PI / 2)).toBeLessThan(1e-9);
    expect(axisSnapped(rect, (20 * Math.PI) / 180)).toBeCloseTo((20 * Math.PI) / 180, 12);
    expect(axisSnapped(rect, Math.PI / 4)).toBeCloseTo(Math.PI / 4, 12);
    // A room turned by 30°: 40° is 10° off its axis and snaps to 30°.
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    const turned = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, openings: [],
      floorPolygon: [[0, 0], [4 * c, -4 * s], [4 * c + 3 * s, -4 * s + 3 * c], [3 * s, 3 * c]],
    });
    expect(angleError(axisSnapped({ room: turned }, (40 * Math.PI) / 180), Math.PI / 6)).toBeLessThan(1e-9);
  });

  it('preferredFacingAngle without a seat/ring pair is the snapped exact angle', () => {
    const tv: PlacedItem = { id: 'tv', productId: 'tv', variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'AI', position: { x: 3.4, y: 0, z: 4.7 }, rotationY: Math.PI };
    const scene = { ...emptyScene('ai19'), items: [tv] };
    const sofa = PRODUCTS.find((p) => p.productId === 'sofa')!;
    // From (3, 1.5) the TV is 7° off straight ahead (+Z): snapped to 0.
    expect(angleError(preferredFacingAngle(rect, scene, { facing: 'tv' }, sofa, [3, 1.5])!, 0)).toBeLessThan(1e-9);
  });

  it('a free armchair facing a TV off its axis ends square to the room, and still within the viewing angle', () => {
    const input = inputOf(roomOf(6, 5), ['tv', 'arm'], [
      { item: 'tv', against: { wallIndex: 2 } },
      { item: 'arm', centeredOn: { type: 'zone', zoneId: 'z' }, facing: 'tv' },
    ], [{ id: 'z', polygon: [[3.2, 1.2], [4.2, 1.2], [4.2, 2.2], [3.2, 2.2]] }]);
    const result = solveLayout(input);
    const arm = at(result, 'arm'), tv = at(result, 'tv');
    expect(offSquare(input, arm)).toBeLessThanOrEqual(0.5);
    const exact = Math.atan2(tv.position.x - arm.position.x, tv.position.z - arm.position.z);
    expect(deg(angleError(placedItemRotationY(arm, input.room.floorPolygon), exact))).toBeLessThanOrEqual(30);
  });
});

describe('AI-19 B: bar stools join a dining group only through a model edge', () => {
  const PRODUCT_MAP = new Map(PRODUCTS.map((p) => [p.productId, p]));
  const tabure = product('tabure', 'tabure', 0.4, 0.4, 0.75);
  const products = new Map([...PRODUCT_MAP, ['tabure', tabure]]);
  const entities = [
    { id: 'dt', productId: 'dt', anchor: 'FLOOR' as const },
    { id: 'c1', productId: 'chair', anchor: 'FLOOR' as const },
    { id: 's1', productId: 'stool', anchor: 'FLOOR' as const },
    { id: 's2', productId: 'tabure', anchor: 'FLOOR' as const },
  ];
  it('by kind a chair is a dining seat and a stool is not; with a facing edge the stool joins', () => {
    expect([...BAR_STOOLS].sort()).toEqual(['bar-taburesi', 'tabure']);
    const byKind = detectGroups(entities, products, []);
    expect(byKind.find((g) => g.type === 'dining')!.members.map((m) => m.id)).toEqual(['c1']);
    const withEdge = detectGroups(entities, products, [{ item: 's2', facing: 'dt' }]);
    expect(withEdge.find((g) => g.type === 'dining')!.members.map((m) => m.id).sort()).toEqual(['c1', 's2']);
  });
  it('groupTypesOf is unchanged for stools (AI-17b chunks read it)', () => {
    expect(groupTypesOf('tabure')).toEqual([{ type: 'dining', role: 'seat' }, { type: 'desk', role: 'seat' }]);
  });
  it('a free stool is not seated around the dining table by the group defaults', () => {
    const input: LayoutInput = {
      ...inputOf(roomOf(6, 5), ['dt', 'c1:chair', 's1:tabure'], [{ item: 'dt' }, { item: 'c1' }, { item: 's1' }]),
      products,
    };
    const result = solveLayout(input);
    const groups = detectGroups(result.scene.items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })), products, []);
    expect(groups.find((g) => g.type === 'dining')!.members.map((m) => m.id)).toEqual(['c1']);
    expect(result.placed.map((i) => i.id).sort()).toEqual(['c1', 'dt', 's1']);
  });
});

describe('AI-19 G: a secondary seat facing the same TV flanks the main seat', () => {
  // The ai18-h4 shape: sofa and berjer both only `facing` the TV in one zone; the TV against the short west wall.
  const room = roomOf(9.73, 5.7);
  const zones: LayoutRelations['zones'] = [{ id: 'z-left', polygon: [[0, 0], [4.8, 0], [4.8, 5.7], [0, 5.7]] }];
  const input = () => inputOf(room, ['sofa', 'arm', 'tv'], [
    { item: 'sofa', facing: 'tv', zone: 'z-left' },
    { item: 'arm', facing: 'tv', zone: 'z-left' },
    { item: 'tv', against: { wallIndex: 3 }, centeredOn: { type: 'wall', wallIndex: 3 }, facing: 'sofa' },
  ], zones);

  it('the berjer gets the flank pair on the sofa (order only), the sofa keeps the front pair', () => {
    const e = effectiveRelations(input(), input().relations as LayoutRelations);
    expect(e.get('sofa')!.pair).toMatchObject({ rule: 'front', target: 'tv' });
    expect(e.get('arm')!.pair).toMatchObject({ rule: 'flank', target: 'sofa' });
    expect(e.get('arm')!.after).toBe('sofa');
  });

  it('the sofa ends in the viewing band facing the TV; the berjer is beside it, not between it and the TV, facing the TV', () => {
    const i = input();
    const result = solveLayout(i);
    expect(result.unplaced).toEqual([]);
    const v = viewingOf(i, result.scene, 'sofa', 'tv')!;
    expect(v.gapM).toBeGreaterThanOrEqual(1.4);
    expect(v.gapM).toBeLessThanOrEqual(3.6);
    expect(deg(v.angleRad)).toBeLessThanOrEqual(30);
    const sofa = at(result, 'sofa'), arm = at(result, 'arm'), tv = at(result, 'tv');
    // Not between: the berjer's projection on the sofa-TV line lies outside it or far to the side.
    const dx = tv.position.x - sofa.position.x, dz = tv.position.z - sofa.position.z, len = Math.hypot(dx, dz);
    const t = ((arm.position.x - sofa.position.x) * dx + (arm.position.z - sofa.position.z) * dz) / (len * len);
    const lateral = Math.abs((arm.position.x - sofa.position.x) * dz - (arm.position.z - sofa.position.z) * dx) / len;
    expect(t <= 0.05 || t >= 0.95 || lateral >= 1.1).toBe(true);
    // Review 13: at a flank point (beside the sofa's end, backs aligned), never in the sofa's front slot.
    const sa = placedItemRotationY(sofa, i.room.floorPolygon);
    const right: [number, number] = [Math.cos(sa), -Math.sin(sa)], front: [number, number] = [Math.sin(sa), Math.cos(sa)];
    const reach = 1.1 + 0.3 + 0.4, back = 0.4 - 0.45;
    const flankPoints = [1, -1].map((k) => [sofa.position.x + right[0] * reach * k + front[0] * back, sofa.position.z + right[1] * reach * k + front[1] * back]);
    expect(Math.min(...flankPoints.map(([x, z]) => Math.hypot(arm.position.x - x!, arm.position.z - z!)))).toBeLessThanOrEqual(0.3);
    const armToTv = angleError(placedItemRotationY(arm, i.room.floorPolygon), Math.atan2(tv.position.x - arm.position.x, tv.position.z - arm.position.z));
    expect(deg(armToTv)).toBeLessThanOrEqual(30);
  });
});

describe('AI-19 H: a curtained window wins over the TV unit', () => {
  // 6 x 4 m; a window on the bottom wall (wall 2 runs x 6 -> 0) centred on it (along 2.3..3.7). The TV unit (1.8 x 0.45 m, below
  // the sill, 0.81 m² < CURTAIN_STRIP_LARGE_M2) centred on that wall took the window span and the curtain was NO_FIT.
  const windowed = RoomDocumentSchema.parse({
    ...roomOf(6, 4),
    openings: [{ id: 'w', type: 'WINDOW', wallIndex: 2, offset: 2.3, width: 1.4, height: 1.4, sillHeight: 0.9, swing: 'NONE' }],
  });
  const CURTAIN: ProductDims = { productId: 'curtain', categorySlug: 'perde', width: 1.7, depth: 0.07, height: 2.2, anchorType: 'WALL' };
  const input = (withCurtain: boolean): LayoutInput => ({
    room: windowed,
    scene: emptyScene('ai19-h'),
    products: new Map([...PRODUCTS.map((p) => [p.productId, p] as const), [CURTAIN.productId, CURTAIN]]),
    fixtures: new Map(),
    requests: [request('tv', 'tv'), ...(withCurtain ? [{ ...request('curtain', 'curtain'), anchor: 'WALL' as const }] : [])],
    relations: {
      items: [
        { item: 'tv', against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } },
        ...(withCurtain ? [{ item: 'curtain', onWindow: 'w', onWindowAlign: 'centre' as const }] : []),
      ],
      zones: [],
    },
  });

  it('with a curtain the TV leaves the strip (along the wall or standing out of it, still against the wall) and the curtain is placed', () => {
    const i = input(true);
    const result = solveLayout(i);
    expect(result.unplaced).toEqual([]);
    const tv = at(result, 'tv');
    // Wall 2 runs x 6 -> 0: the strip is x 2.15..3.85 (window 2.3..3.7 widened to the centred 1.7 m curtain), 0.255 m deep.
    const along = tv.position.x + 0.9 <= 2.15 + 1e-6 || tv.position.x - 0.9 >= 3.85 - 1e-6;
    const standsOut = tv.position.z <= 4 - 0.255 - 0.225 + 1e-3;
    expect(along || standsOut).toBe(true);
    expect(curtainStripArea(i, tv, PRODUCTS.find((p) => p.productId === 'tv')!, i.relations as LayoutRelations)).toBe(0);
    // Not a violation: the stand-off still counts as against wall 2.
    expect(tv.position.z).toBeGreaterThan(3.4);
  });

  it('ai18-h4 shape: a wall too short for the TV beside the curtain: the TV stands out of the strip under the window', () => {
    // A 3.12 m wall with a 1.2 m window: the centred 1.69 m curtain leaves at most 0.78 m beside it for a 1.8 m TV unit.
    const short = RoomDocumentSchema.parse({
      ...roomOf(6, 3.12),
      openings: [{ id: 'w', type: 'WINDOW', wallIndex: 1, offset: 0.9, width: 1.2, height: 1.4, sillHeight: 0.9, swing: 'NONE' }],
    });
    const i: LayoutInput = {
      ...input(true),
      room: short,
      relations: { zones: [], items: [
        { item: 'tv', against: { wallIndex: 1 }, centeredOn: { type: 'wall', wallIndex: 1 } },
        { item: 'curtain', onWindow: 'w', onWindowAlign: 'centre' },
      ] },
    };
    const result = solveLayout(i);
    expect(result.unplaced).toEqual([]);
    const tv = at(result, 'tv');
    // Wall 1 is x = 6: the TV's back stands about the strip depth (0.255 m) off it.
    expect(6 - tv.position.x - 0.225).toBeGreaterThan(0.24);
    expect(6 - tv.position.x - 0.225).toBeLessThan(0.3);
  });

  it('without a curtain the TV keeps the wall centre (glare accepted, no penalty)', () => {
    const result = solveLayout(input(false));
    expect(at(result, 'tv').position.x).toBeCloseTo(3, 6);
  });
});

describe('AI-19 (rev 2 item 12): a coffee table centred on its own sofa stands in front of it', () => {
  it('the model `centeredOn` the sofa yields to the group default: in front of the sofa, never behind it (live ai19-h4b shape)', () => {
    const input = inputOf(roomOf(9.73, 5.7), ['sofa', 'ct', 'tv'], [
      { item: 'sofa', facing: 'tv', zone: 'z' },
      { item: 'ct', centeredOn: { type: 'item', itemId: 'sofa' } },
      { item: 'tv', against: { wallIndex: 2 }, facing: 'sofa', zone: 'z' },
    ], [{ id: 'z', polygon: [[0, 2.85], [4.87, 2.85], [4.87, 5.7], [0, 5.7]] }]);
    const e = effectiveRelations(input, input.relations as LayoutRelations).get('ct')!;
    expect(e.centeredOn).toBeUndefined();
    expect(e.pair).toMatchObject({ rule: 'front', target: 'sofa' });
    const result = solveLayout(input);
    expect(result.unplaced).toEqual([]);
    const sofa = at(result, 'sofa'), ct = at(result, 'ct');
    const a = placedItemRotationY(sofa, input.room.floorPolygon);
    const local = (ct.position.x - sofa.position.x) * Math.sin(a) + (ct.position.z - sofa.position.z) * Math.cos(a);
    expect(local).toBeGreaterThan(0.45 + 0.3);
  });
});

describe('AI-19 review: G guards and H limits', () => {
  it('no flank when the main seat is positioned against the secondary seat (cycle guard), nor for a second sofa', () => {
    const zones: LayoutRelations['zones'] = [{ id: 'z', polygon: [[0, 0], [5, 0], [5, 5], [0, 5]] }];
    const guarded = inputOf(roomOf(6, 5), ['sofa', 'arm', 'tv'], [
      { item: 'sofa', facing: 'tv', beside: { itemId: 'arm', side: 'left', gapM: 0.2 } },
      { item: 'arm', facing: 'tv', zone: 'z' },
      { item: 'tv', against: { wallIndex: 3 }, facing: 'sofa' },
    ], zones);
    expect(effectiveRelations(guarded, guarded.relations as LayoutRelations).get('arm')!.pair?.rule).not.toBe('flank');
    const twoSofas = inputOf(roomOf(6, 5), ['sofa', 's2:sofa', 'tv'], [
      { item: 'sofa', facing: 'tv', zone: 'z' },
      { item: 's2', facing: 'tv', zone: 'z' },
      { item: 'tv', against: { wallIndex: 3 }, facing: 'sofa' },
    ], zones);
    expect(effectiveRelations(twoSofas, twoSofas.relations as LayoutRelations).get('s2')!.pair?.rule).not.toBe('flank');
  });

  const windowed = RoomDocumentSchema.parse({
    ...roomOf(6, 4),
    openings: [{ id: 'w', type: 'WINDOW', wallIndex: 2, offset: 1.0, width: 4.0, height: 1.4, sillHeight: 0.9, swing: 'NONE' }],
  });
  const CURTAIN: ProductDims = { productId: 'curtain', categorySlug: 'perde', width: 4.2, depth: 0.07, height: 2.2, anchorType: 'WALL' };
  const CONSOLE: ProductDims = { productId: 'console', categorySlug: 'konsol-dresuar', width: 1.8, depth: 0.4, height: 0.8, anchorType: 'FLOOR' };
  const products = new Map([...PRODUCTS.map((p) => [p.productId, p] as const), [CURTAIN.productId, CURTAIN], [CONSOLE.productId, CONSOLE]]);
  const wallGap = (z: number, depth: number) => 4 - (z + depth / 2);

  it('the stand-off counts as against the wall only for a FLOOR TV over a strip; a console there is off its wall', () => {
    const input: LayoutInput = {
      room: windowed, scene: emptyScene('r'), products, fixtures: new Map(),
      requests: [request('tv', 'tv'), request('console', 'console'), { ...request('curtain', 'curtain'), anchor: 'WALL' }],
      relations: { zones: [], items: [
        { item: 'tv', against: { wallIndex: 2 } }, { item: 'console', against: { wallIndex: 2 } },
        { item: 'curtain', onWindow: 'w', onWindowAlign: 'centre' },
      ] },
    };
    const relations = input.relations as LayoutRelations;
    const reach = curtainStrips(input, relations)[0]!.reach;
    const standing = (id: string, depth: number): PlacedItem => ({
      id, productId: id, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'AI', position: { x: 3, y: 0, z: 4 - depth / 2 - reach - 0.001 }, rotationY: Math.PI,
    });
    const score = (item: PlacedItem) =>
      candidateScore(input, emptyScene('r'), item, { item: item.id, against: { wallIndex: 2 } }, relations, { ok: true, issues: [], clearances: [] } as never, 0);
    expect(score(standing('tv', 0.45))[1]).toBe(0);
    expect(score(standing('console', 0.4))[1]).toBe(EXPLICIT_VIOLATION_WEIGHT);
  });

  it('review 5: only a curtain this solve places makes a strip', () => {
    const input: LayoutInput = {
      room: windowed, scene: emptyScene('r'), products, fixtures: new Map(), requests: [request('tv', 'tv')],
      relations: { zones: [], items: [{ item: 'tv' }, { item: 'curtain', onWindow: 'w', onWindowAlign: 'centre' }] },
    };
    expect(curtainStrips(input, input.relations as LayoutRelations)).toEqual([]);
  });
});
