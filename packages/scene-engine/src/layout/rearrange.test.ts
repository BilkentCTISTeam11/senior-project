import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { solveLayout } from './coffeeFront';
import type { LayoutRelations } from './relations';
import type { LayoutInput, LayoutResult } from './types';

/**
 * Rearrange review (2026-11-10): the live "rearrange my room" proposal (PLACE_ONLY + allowMoveManual, every item moved) in the
 * 4.8 x 5.6 m Studio Flat with a door on wall 0: the main sofa stood diagonal near the right wall with the rug centred under it,
 * the coffee table alone, the wing chair jammed beside the sofa and the second sofa floating in z-sw facing the door wall. The
 * fixture is that room and its seven items (catalogue sizes); the relations are model-shaped answers (the live answer was not
 * captured): the one that reproduces the symptom and the one the relations prompt asks for.
 */

const fx = JSON.parse(readFileSync(join(__dirname, '__fixtures__/ai-rearrange-living.json'), 'utf8'));
const IDS = ['tvstand', 'tv', 'sofa', 'loveseat', 'wing', 'coffee', 'rug'];
const ZONES: LayoutRelations['zones'] = [
  { id: 'z-right', polygon: [[2.4, 0], [4.8, 0], [4.8, 5.6], [2.4, 5.6]] },
  { id: 'z-sw', polygon: [[0, 2.8], [2.4, 2.8], [2.4, 5.6], [0, 5.6]] },
  { id: 'z-centre', polygon: [[1.6, 1.87], [3.2, 1.87], [3.2, 3.73], [1.6, 3.73]] },
];
const inputOf = (items: LayoutRelations['items']): LayoutInput => ({
  room: RoomDocumentSchema.parse(fx.room),
  scene: SceneDocumentSchema.parse(fx.scene),
  products: new Map((fx.products as ProductDims[]).map((p) => [p.productId, p])),
  fixtures: new Map(),
  // As the pipeline sends moved items: their own anchor, priority 5, essential.
  requests: IDS.map((id) => ({ itemId: id, productId: id, variantId: null, assetVersion: 1, anchor: id === 'tv' ? 'SURFACE' : 'FLOOR', priority: 5, essential: true })),
  relations: { zones: ZONES, items },
  allowMoveManual: true,
  deviceTier: 'touch',
  dropMovedGhosts: true,
});
const TV: LayoutRelations['items'] = [{ item: 'tvstand', against: { wallIndex: 3 }, facing: 'sofa' }, { item: 'tv', onSurface: 'tvstand' }];
const ANSWERS: Record<string, LayoutRelations['items']> = {
  // The symptom: sofa in a zone, second sofa in another zone facing the coffee table, wing beside the sofa facing the TV, coffee
  // table centred on z-centre, rug under the sofa alone.
  live: [
    ...TV,
    { item: 'sofa', facing: 'tvstand', zone: 'z-right' },
    { item: 'loveseat', facing: 'coffee', zone: 'z-sw' },
    { item: 'wing', beside: { itemId: 'sofa', side: 'right' }, facing: 'tvstand' },
    { item: 'coffee', centeredOn: { type: 'zone', zoneId: 'z-centre' } },
    { item: 'rug', under: ['sofa'] },
  ],
  // The prompt's own pattern: every seat facing the TV unit, the sofa centred on a zone.
  prompt: [
    ...TV,
    { item: 'sofa', facing: 'tvstand', centeredOn: { type: 'zone', zoneId: 'z-right' } },
    { item: 'loveseat', facing: 'tvstand' },
    { item: 'wing', facing: 'tvstand' },
    { item: 'coffee', facing: 'sofa' },
    { item: 'rug', under: ['sofa', 'coffee'] },
  ],
};

const at = (r: LayoutResult, id: string) => r.scene.items.find((i) => i.id === id)!;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/**
 * Ghost obstacles (2026-11-10): in a rearrange every moved item is a request, and a request that is not placed yet used to stay
 * in the base scene of the other placements, an obstacle at its OLD position. The layout was squeezed around the old arrangement.
 */
describe('rearrange: moved items are no obstacles at their old positions', () => {
  /** The same requests and relations solved FULL_ROOM-style: from an empty scene, so there is no old arrangement at all. */
  const fromEmpty = (items: LayoutRelations['items']): LayoutInput => {
    const input = inputOf(items);
    return { ...input, scene: { ...input.scene, items: [] } };
  };
  const ROOM_CENTRE: [number, number] = [2.4, 2.8];

  it.each(Object.keys(ANSWERS))('%s answer: PLACE_ONLY poses equal the FULL_ROOM-equivalent solve', (key) => {
    const rearranged = solveLayout(inputOf(ANSWERS[key]!));
    const fresh = solveLayout(fromEmpty(ANSWERS[key]!));
    expect(rearranged.status).toBe('COMPLETE');
    expect(fresh.status).toBe('COMPLETE');
    for (const id of IDS) {
      const a = at(rearranged, id),
        b = at(fresh, id);
      expect(a.position.x).toBeCloseTo(b.position.x, 6);
      expect(a.position.y).toBeCloseTo(b.position.y, 6);
      expect(a.position.z).toBeCloseTo(b.position.z, 6);
      expect(Math.abs(wrap(a.rotationY - b.rotationY))).toBeLessThan(1e-6);
    }
  });

  it('the rearranged group is not held to the old positions: the coffee table sits as near the centre as in the fresh solve', () => {
    const dist = (r: LayoutResult) => {
      const c = at(r, 'coffee');
      return Math.hypot(c.position.x - ROOM_CENTRE[0], c.position.z - ROOM_CENTRE[1]);
    };
    const rearranged = solveLayout(inputOf(ANSWERS.prompt!));
    const fresh = solveLayout(fromEmpty(ANSWERS.prompt!));
    expect(dist(rearranged)).toBeCloseTo(dist(fresh), 6);
    // The old coffee table stood at x 1.642 (0.76 m left of the centre); the group must have moved.
    expect(Math.hypot(at(rearranged, 'coffee').position.x - 1.642, at(rearranged, 'coffee').position.z - 2.8)).toBeGreaterThan(0.01);
  });

  it('nothing floats: floor items stand on the floor and the TV stays on its unit', () => {
    const result = solveLayout(inputOf(ANSWERS.prompt!));
    for (const id of ['tvstand', 'sofa', 'loveseat', 'wing', 'coffee', 'rug']) expect(at(result, id).position.y).toBe(0);
    const tv = at(result, 'tv'),
      stand = at(result, 'tvstand');
    expect(tv.parentItemId).toBe('tvstand');
    expect(tv.position.y).toBeCloseTo(input0Height('tvstand'), 2);
    expect(Math.hypot(tv.position.x - stand.position.x, tv.position.z - stand.position.z)).toBeLessThan(0.3);
  });
});

/**
 * Fallback: a moved item that ends up unplaced keeps its old position, so the solve is repeated with every moved item an
 * obstacle at its old position (the old way). Here a fixed (MANUAL) chest is the target of a stool the stool cannot follow
 * (DEPENDENCY_UNPLACED: it stays where it stood, against the south wall), while a 4 m cabinet wants exactly that wall.
 */
describe('rearrange: an unplaced moved item falls back to the old-way solve', () => {
  const dims = (productId: string, width: number, depth: number, height = 0.8): ProductDims =>
    ({ productId, categorySlug: 'test', width, depth, height, anchorType: 'FLOOR' }) as ProductDims;
  const products = new Map([dims('chest', 0.8, 0.5), dims('stool', 0.5, 0.5, 0.45), dims('cabinet', 4, 0.6, 1.8)].map((p) => [p.productId, p]));
  const item = (id: string, x: number, z: number, rotationY: number, origin: 'AI' | 'MANUAL'): PlacedItem => ({
    id, productId: id, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin, position: { x, y: 0, z }, rotationY,
  }) as PlacedItem;
  const request = (itemId: string) => ({ itemId, productId: itemId, variantId: null, assetVersion: 1, anchor: 'FLOOR' as const, priority: 5, essential: true });
  const base = (requestIds: string[], items: LayoutRelations['items']): LayoutInput => ({
    room: RoomDocumentSchema.parse(fx.room),
    scene: SceneDocumentSchema.parse({
      ...fx.scene,
      items: [item('chest', 0.6, 1.2, 0, 'MANUAL'), item('stool', 2.4, 5.3, Math.PI, 'AI'), item('cabinet', 2.4, 3.0, 0, 'AI')],
    }),
    products,
    fixtures: new Map(),
    requests: requestIds.map(request),
    relations: { zones: [], items },
    allowMoveManual: false,
    deviceTier: 'touch',
    dropMovedGhosts: true,
  });

  it('keeps the unplaced stool at its old position and the cabinet clear of it; equals the solve with the stool as a fixed obstacle', () => {
    const rearrange = solveLayout(base(['chest', 'stool', 'cabinet'], [{ item: 'chest' }, { item: 'stool', beside: { itemId: 'chest', side: 'right' } }, { item: 'cabinet', against: { wallIndex: 2 } }]));
    // Old way: the stool and the chest are fixed obstacles, only the cabinet is solved.
    const oldWay = solveLayout(base(['cabinet'], [{ item: 'cabinet', against: { wallIndex: 2 } }]));
    expect(rearrange.unplaced.map((u) => [u.itemId, u.reason])).toEqual(expect.arrayContaining([['stool', 'DEPENDENCY_UNPLACED']]));
    expect(rearrange.validation.ok).toBe(true);
    expect(rearrange.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP')).toEqual([]);
    expect(at(rearrange, 'stool').position).toEqual({ x: 2.4, y: 0, z: 5.3 });
    expect(at(rearrange, 'chest').position).toEqual({ x: 0.6, y: 0, z: 1.2 });
    expect(rearrange.placed.map((i) => i.id)).toEqual(oldWay.placed.map((i) => i.id));
    for (const id of ['cabinet', 'stool', 'chest']) {
      expect(at(rearrange, id).position.x).toBeCloseTo(at(oldWay, id).position.x, 6);
      expect(at(rearrange, id).position.z).toBeCloseTo(at(oldWay, id).position.z, 6);
      expect(Math.abs(wrap(at(rearrange, id).rotationY - at(oldWay, id).rotationY))).toBeLessThan(1e-6);
    }
  });
});

function input0Height(id: string): number {
  return (fx.products as ProductDims[]).find((p) => p.productId === id)!.height;
}
