import { RoomDocumentSchema, SceneDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { footprintCorners, convexPolygonsOverlap } from '../geometry';
import type { ProductDims } from '../validation';
import { placeOrphanCoffee } from './orphanCoffee';
import { evaluateRules } from './rules/evaluate';
import { orphanCoffeeRule } from './rules/orphanCoffee';
import { REGISTRY } from './rules/registry';
import { createRuleCaches } from './rules/types';
import { item as kitItem, PRODUCTS, rectangle } from './rules/servingTestKit';
import type { LayoutInput } from './types';

/* AI-31 C1: the orphan coffee table post-pass and its report rule, on an s31-3 shaped room (TV unit, dining group, no seat). */
const dims = (productId: string, categorySlug: string, width: number, depth: number, height: number) =>
  ({ productId, categorySlug, width, depth, height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] }) as unknown as ProductDims;
const products = new Map(PRODUCTS);
products.set('sehpa', dims('sehpa', 'sehpa', 1.1, 0.62, 0.45));
products.set('tv', dims('tv', 'televizyon', 0.906, 0.298, 0.554));
products.set('unit', dims('unit', 'tv-unitesi', 1.4, 0.42, 0.31));
products.set('cabinet', dims('cabinet', 'dolap', 1.8, 0.5, 1.8));
products.set('pillar', dims('pillar', 'dolap', 0.25, 0.5, 1.8));
products.set('board', dims('board', 'dolap', 1.6, 0.45, 0.5));
products.set('shelf', dims('shelf', 'raf', 1.0, 0.3, 0.3));

const item = (...args: Parameters<typeof kitItem>): PlacedItem => ({ variantId: null, assetVersion: 1, ...kitItem(...args) }) as PlacedItem;
const door = (id: string, wallIndex: number, offset: number, width: number) => ({ id, type: 'DOOR', swing: 'INWARD_RIGHT', width, height: 2.1, offset, wallIndex, sillHeight: 0 });
const room = (width = 4.6, depth = 5.6, openings: unknown[] = []): RoomDocument => RoomDocumentSchema.parse({
  source: 'TEMPLATE', openings, originClass: 'C', raisedAreas: [], ceilingAreas: [], floorPolygon: rectangle(width, depth), ceilingHeight: 2.7, schemaVersion: 1, capturedObjects: [],
});
const sceneOf = (items: PlacedItem[]): SceneDocument => SceneDocumentSchema.parse({ schemaVersion: 1, roomId: 'room-1', floor: { key: 'floor/oak-light', productId: 'cf98bd48-181e-5328-85e8-e6d207f7cbc8' }, items });

/** Unit at the north-of-plan wall (z 0.21, front +z), TV on it, dining table (x 1.8..2.7, z 2.8..4.4) with four chairs, the sehpa beside a chair. */
const baseItems = (): PlacedItem[] => [
  item('unit', 'unit', 2.25, 0.21, 0),
  item('tv', 'tv', 2.25, 0.21, 0, { parentItemId: 'unit', anchor: 'SURFACE' } as Partial<PlacedItem>),
  item('table', 'table', 2.25, 3.6, Math.PI / 2),
  item('c1', 'chair', 1.5, 3.2, Math.PI / 2), item('c2', 'chair', 1.5, 4.0, Math.PI / 2),
  item('c3', 'chair', 3.0, 3.2, -Math.PI / 2), item('c4', 'chair', 3.0, 4.0, -Math.PI / 2),
  item('coffee', 'sehpa', 3.38, 4.62, 0),
];
const call = (items: PlacedItem[], extra: Partial<Parameters<typeof placeOrphanCoffee>[0]> = {}, r: RoomDocument = room()) =>
  placeOrphanCoffee({ room: r, scene: sceneOf(items), products, ids: ['coffee'], ...extra });

describe('placeOrphanCoffee (AI-31 C1)', () => {
  it('s31-3 geometry: the table lands on the TV axis between the TV unit and the dining group', () => {
    const out = call(baseItems());
    expect('item' in out).toBe(true);
    const placed = (out as { item: PlacedItem }).item;
    expect(placed.position.x).toBeGreaterThan(2.2); expect(placed.position.x).toBeLessThan(2.3);
    expect(placed.position.z).toBeGreaterThanOrEqual(1.3); expect(placed.position.z).toBeLessThanOrEqual(1.6);
    expect(placed.rotationY).toBe(0); // long side (1.1 m) along the TV wall
    expect(placed.id).toBe('coffee');
    // 0.6 m gap to the unit's front (z 0.42) and 0.6 m to the dining table edge inflated by 0.1 (z 2.8 - 0.1)
    const nearEdge = placed.position.z - 0.31, farEdge = placed.position.z + 0.31;
    expect(nearEdge).toBeGreaterThanOrEqual(0.42 + 0.6 - 1e-9);
    expect(farEdge).toBeLessThanOrEqual(2.8 - 0.1 - 0.6 + 1e-9);
  });

  it('is deterministic and idempotent: the same scene, and the result scene, give the same pose', () => {
    const a = call(baseItems()), b = call(baseItems());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const placed = (a as { item: PlacedItem }).item;
    const again = call(baseItems().map((i) => (i.id === 'coffee' ? placed : i)));
    expect(JSON.stringify(again)).toBe(JSON.stringify(a));
  });

  it('a blocked lane gives ORPHAN_COFFEE_NO_SPOT and nothing else', () => {
    // a cabinet in the lane right in front of the unit leaves no interval
    const out = call([...baseItems(), item('cab', 'cabinet', 2.25, 1.3, 0)]);
    expect(out).toEqual({ reason: 'ORPHAN_COFFEE_NO_SPOT' });
  });

  it('a dining table too close to the TV (no interval) gives NO_SPOT', () => {
    const out = call(baseItems().map((i) => (i.id === 'table' ? item('table', 'table', 2.25, 2.2, Math.PI / 2) : i)));
    expect(out).toEqual({ reason: 'ORPHAN_COFFEE_NO_SPOT' });
  });

  it('a door swing on the axis forces NO_SPOT, or a lateral offset when a small shift clears it', () => {
    const shifted = baseItems().map((i) => ({ ...i, position: { ...i.position, x: i.position.x - 1.05 } })); // the TV axis at x 1.2
    // a 1.2 m door on the west wall (z 1.0..2.2) swings over the whole lane
    expect(call(shifted, {}, room(3.2, 5.6, [door('d', 3, 3.4, 1.2)]))).toEqual({ reason: 'ORPHAN_COFFEE_NO_SPOT' });
    // a 0.9 m door (z 1.1..2.0) reaches x 0.9: the table (x 0.65..1.75 on the axis) must slide east, within the +-0.3 m limit
    const out = call(shifted, {}, room(3.2, 5.6, [door('d', 3, 3.6, 0.9)]));
    expect('item' in out).toBe(true);
    const x = (out as { item: PlacedItem }).item.position.x;
    expect(x).toBeGreaterThan(1.2 + 1e-6);
    expect(x).toBeLessThanOrEqual(1.5 + 1e-9);
    expect(call(shifted)).toMatchObject({ item: { position: { x: 1.2 } } }); // the same scene without the door stays on the axis
  });

  it('a sehpa with a child on it is skipped', () => {
    const out = call([...baseItems(), item('vase', 'unit', 3.38, 4.62, 0, { parentItemId: 'coffee', anchor: 'SURFACE' } as Partial<PlacedItem>)]);
    expect(out).toEqual({ reason: 'ORPHAN_COFFEE_NOT_APPLICABLE' });
  });

  it('a MANUAL sehpa is skipped when allowMoveManual is false, and moved when it was moved in this request', () => {
    const manual = baseItems().map((i) => (i.id === 'coffee' ? { ...i, origin: 'MANUAL' as const } : i));
    expect(call(manual, { allowMoveManual: false })).toEqual({ reason: 'ORPHAN_COFFEE_NOT_APPLICABLE' });
    expect('item' in call(manual, { allowMoveManual: true })).toBe(true);
    expect(call(manual, { allowMoveManual: true, ids: [] })).toEqual({ reason: 'ORPHAN_COFFEE_NOT_APPLICABLE' });
  });

  it('only an item of this request may move: an AI-origin sehpa the request left fixed stays (PLACE_ONLY without allowMoveManual, FULL_ROOM existing items)', () => {
    expect(call(baseItems(), { ids: [] })).toEqual({ reason: 'ORPHAN_COFFEE_NOT_APPLICABLE' });
    expect(call(baseItems(), { ids: ['table', 'unit'], allowMoveManual: false })).toEqual({ reason: 'ORPHAN_COFFEE_NOT_APPLICABLE' });
    expect('item' in call(baseItems(), { ids: ['coffee'], allowMoveManual: false })).toBe(true);
  });

  it('only a living room, an open-plan room (LIVING) or an unknown room type runs the pass; a bedroom or an office does not', () => {
    for (const roomType of ['BEDROOM', 'OFFICE', 'DINING', 'KIDS'] as const) expect(call(baseItems(), { roomType }), roomType).toEqual({ reason: 'ORPHAN_COFFEE_NOT_APPLICABLE' });
    for (const roomType of ['LIVING', undefined, null] as const) expect('item' in call(baseItems(), { roomType })).toBe(true);
  });

  it('a wall TV over a low floor sideboard: the sideboard is part of the TV wall (no NO_SPOT) and the 0.6 m gap is measured from its front', () => {
    const wall = baseItems().filter((i) => i.id !== 'unit' && i.id !== 'tv');
    const out = call([...wall, item('tvw', 'tv', 2.25, 0.149, 0, { anchor: 'WALL', wallIndex: 0 } as Partial<PlacedItem>), item('board', 'board', 2.25, 0.225, 0)]);
    expect('item' in out).toBe(true);
    const z = (out as { item: PlacedItem }).item.position.z;
    expect(z - 0.31).toBeGreaterThanOrEqual(0.45 + 0.6 - 1e-9); // board front at z 0.45
    // the same board in front of a TV UNIT is an obstacle in the lane
    expect(call([...baseItems(), item('board', 'board', 2.25, 0.9, 0)])).toEqual({ reason: 'ORPHAN_COFFEE_NO_SPOT' });
  });

  it('a low wall-anchored item (underside below the table top + margin) is an obstacle; a high one is not', () => {
    const shelf = (y: number) => item('shelf', 'shelf', 2.25, 1.4, 0, { anchor: 'WALL', wallIndex: 0, position: { x: 2.25, y, z: 1.4 } } as Partial<PlacedItem>);
    expect(call([...baseItems(), shelf(0.2)])).toEqual({ reason: 'ORPHAN_COFFEE_NO_SPOT' });
    expect('item' in call([...baseItems(), shelf(1.5)])).toBe(true);
  });

  it('the lane is judged again at every lateral offset: a tall pillar at the lane edge makes the table slide clear of it', () => {
    // pillar x 1.7..1.95, z 1.05..1.55: in the lane (table x 1.7..2.8) at offsets up to +0.2; at +0.25 the table's west edge is at 1.95 and the lane is clear
    const out = call([...baseItems(), item('pillar', 'pillar', 1.825, 1.3, 0)]);
    expect('item' in out).toBe(true);
    expect((out as { item: PlacedItem }).item.position.x).toBeCloseTo(2.5, 3);
    // an offset-0 only judgement would have found the pillar's edge in the lane and given NO_SPOT
  });

  it('not applicable with a seat or without a TV', () => {
    expect(call([...baseItems(), item('sofa', 'sofa', 1, 5, Math.PI)])).toEqual({ reason: 'ORPHAN_COFFEE_NOT_APPLICABLE' });
    expect(call(baseItems().filter((i) => i.id !== 'unit' && i.id !== 'tv'))).toEqual({ reason: 'ORPHAN_COFFEE_NOT_APPLICABLE' });
  });

  it('a wall TV is the reference when there is no unit; with two TVs the lowest id wins', () => {
    const wall = baseItems().filter((i) => i.id !== 'unit' && i.id !== 'tv');
    const out = call([...wall, item('tvw', 'tv', 2.25, 0.1, 0, { anchor: 'WALL', wallIndex: 0 } as Partial<PlacedItem>)]);
    expect('item' in out).toBe(true);
    const two = call([...baseItems(), item('a-tv', 'tv', 0.6, 0.1, 0, { anchor: 'WALL', wallIndex: 0 } as Partial<PlacedItem>)]);
    expect((two as { item: PlacedItem }).item.position.x).toBeLessThan(1.2); // the wall TV 'a-tv' (x 0.6) sorts before 'tv'
  });

  it('the placed table overlaps nothing solid', () => {
    const out = call(baseItems()) as { item: PlacedItem };
    const corners = footprintCorners({ cx: out.item.position.x, cz: out.item.position.z, width: 1.1, depth: 0.62, rotationY: out.item.rotationY });
    for (const other of baseItems().filter((i) => i.id !== 'coffee' && i.anchor === 'FLOOR')) {
      const d = products.get(other.productId)!;
      expect(convexPolygonsOverlap(corners, footprintCorners({ cx: other.position.x, cz: other.position.z, width: d.width, depth: d.depth, rotationY: other.rotationY }))).toBe(false);
    }
  });
});

describe('seating.orphanCoffee rule', () => {
  const evalAt = (items: PlacedItem[], roomType?: string) => {
    const r = room();
    const input = { room: r, scene: sceneOf(items), products, fixtures: new Map(), requests: [], relations: { items: [] }, ...(roomType ? { context: { roomType, openings: [], servingSources: [] } } : {}) } as unknown as LayoutInput;
    return evaluateRules({ input, items, caches: createRuleCaches() }, { 'seating.orphanCoffee': 'shadow' }, [orphanCoffeeRule])[0]!;
  };
  it('is a registered rule, active by default (owner rating 2026-11-25)', () => {
    expect(REGISTRY.map((r) => r.id)).toContain('seating.orphanCoffee');
    expect(orphanCoffeeRule.defaultMode).toBe('active');
  });
  it('the solver pose is a penalty that names the offset; the post-pass pose passes', () => {
    const before = evalAt(baseItems());
    expect(before.status).toBe('penalty');
    expect(before.cost).toBeCloseTo(1 + before.metrics.axisOffsetM!, 9);
    expect(before.metrics).toMatchObject({ betweenTvAndForeign: 0 });
    expect(before.metrics.axisOffsetM).toBeCloseTo(1.13, 2);
    expect(before.explain).toMatch(/1\.13 m off the TV axis/);
    const placed = (call(baseItems()) as { item: PlacedItem }).item;
    const after = evalAt(baseItems().map((i) => (i.id === 'coffee' ? placed : i)));
    expect(after).toMatchObject({ status: 'pass', cost: 0, metrics: { betweenTvAndForeign: 1 } });
    expect(after.metrics.axisOffsetM).toBeLessThanOrEqual(0.3);
    expect(after.explain).toBe('The coffee table stands in front of the TV, between the screen and the dining group.');
  });
  it('applies to living and unknown rooms only (the same set as the pass); skipped results do not appear for a bedroom or an office', () => {
    expect(orphanCoffeeRule.rooms).toEqual(['LIVING']);
    expect(evalAt(baseItems(), 'LIVING').status).toBe('penalty');
    expect(evalAt(baseItems()).status).toBe('penalty');
    const bedroom = evaluateRules({ input: { room: room(), scene: sceneOf(baseItems()), products, fixtures: new Map(), requests: [], relations: { items: [] }, context: { roomType: 'BEDROOM', openings: [], servingSources: [] } } as unknown as LayoutInput, items: baseItems(), caches: createRuleCaches() }, { 'seating.orphanCoffee': 'shadow' }, [orphanCoffeeRule]);
    expect(bedroom).toEqual([]);
  });
  it('counts only coffee tables the pass could move: a MANUAL sehpa or one with a child on it is n/a', () => {
    expect(evalAt(baseItems().map((i) => (i.id === 'coffee' ? { ...i, origin: 'MANUAL' as const } : i))).status).toBe('n/a');
    expect(evalAt([...baseItems(), item('vase', 'unit', 3.38, 4.62, 0, { parentItemId: 'coffee', anchor: 'SURFACE' } as Partial<PlacedItem>)]).status).toBe('n/a');
  });
  it('n/a with a seat or without a coffee table or TV', () => {
    expect(evalAt([...baseItems(), item('sofa', 'sofa', 1, 5, Math.PI)]).status).toBe('n/a');
    expect(evalAt(baseItems().filter((i) => i.id !== 'coffee')).status).toBe('n/a');
    expect(evalAt(baseItems().filter((i) => i.id !== 'unit' && i.id !== 'tv')).status).toBe('n/a');
  });
});
