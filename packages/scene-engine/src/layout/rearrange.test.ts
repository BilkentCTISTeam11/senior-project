import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, SceneDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import { placedItemRotationY } from '../geometry';
import { pointInPolygon } from '../polygon';
import { footprintCorners } from '../geometry';
import { footprintOf, type ProductDims } from '../validation';
import { solveLayout } from './coffeeFront';
import { VIEWING_ANGLE_RAD } from './effective';
import { detectGroups } from './groups';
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
const rot = (input: LayoutInput, item: PlacedItem) => placedItemRotationY(item, input.room.floorPolygon);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Radians off the nearest quarter turn (the room is axis-aligned). */
const offSquare = (a: number) => Math.abs(wrap(a * 4)) / 4;
const front = (input: LayoutInput, item: PlacedItem): [number, number] => [Math.sin(rot(input, item)), Math.cos(rot(input, item))];
const towards = (from: PlacedItem, to: PlacedItem) => Math.atan2(to.position.x - from.position.x, to.position.z - from.position.z);

describe('rearrange review: two sofas, a wing chair, TV unit, coffee table and rug form one living group', () => {
  it('the second sofa joins the largest sofa as a seat of its group (one seating group)', () => {
    const input = inputOf(ANSWERS.live!);
    const groups = detectGroups(input.requests.map((r) => ({ id: r.itemId, productId: r.productId, anchor: r.anchor })), input.products, []);
    const seating = groups.filter((g) => g.type === 'seating');
    expect(seating).toHaveLength(1);
    expect(seating[0]!.anchor).toBe('sofa');
    expect(seating[0]!.members).toEqual(expect.arrayContaining([
      { id: 'loveseat', role: 'armchair', viaEdge: false }, { id: 'wing', role: 'armchair', viaEdge: false },
      { id: 'coffee', role: 'coffee', viaEdge: false }, { id: 'rug', role: 'rug', viaEdge: false },
    ]));
  });

  it.each(Object.keys(ANSWERS))('%s answer: square, the sofa faces the TV, coffee table and rug in front of it, the second sofa in an L', (key) => {
    const input = inputOf(ANSWERS[key]!);
    const result = solveLayout(input);
    expect(result.status).toBe('COMPLETE');
    const [tv, sofa, loveseat, wing, coffee, rug] = ['tvstand', 'sofa', 'loveseat', 'wing', 'coffee', 'rug'].map((id) => at(result, id));
    // Everything stands square to the room.
    for (const item of [tv!, sofa!, loveseat!, wing!, coffee!]) expect(offSquare(rot(input, item))).toBeLessThan(1e-6);
    // The sofa looks straight at the TV wall and the TV is inside its viewing angle, 1.5-3.5 m away.
    expect(Math.abs(wrap(rot(input, sofa!) - rot(input, tv!) - Math.PI))).toBeLessThan(1e-6);
    expect(Math.abs(wrap(towards(sofa!, tv!) - rot(input, sofa!)))).toBeLessThanOrEqual(VIEWING_ANGLE_RAD);
    const sofaFront = front(input, sofa!);
    const along = (p: PlacedItem) => (p.position.x - sofa!.position.x) * sofaFront[0] + (p.position.z - sofa!.position.z) * sofaFront[1];
    const lateral = (p: PlacedItem) => Math.abs((p.position.x - sofa!.position.x) * sofaFront[1] - (p.position.z - sofa!.position.z) * sofaFront[0]);
    expect(along(tv!)).toBeGreaterThan(1.5);
    expect(along(tv!)).toBeLessThan(4.5);
    // The coffee table is centred in front of the sofa, between it and the TV.
    expect(lateral(coffee!)).toBeLessThan(0.1);
    expect(along(coffee!)).toBeGreaterThan(0.6);
    expect(along(coffee!)).toBeLessThan(along(tv!));
    // The rug lies in front of the sofa (not centred under it) and covers the coffee table's centre.
    expect(along(rug!)).toBeGreaterThan(0.3);
    const rugDims = input.products.get('rug')!;
    const rugCorners = footprintCorners(footprintOf(rug!, rugDims, input.room.floorPolygon));
    expect(pointInPolygon([coffee!.position.x, coffee!.position.z], rugCorners)).toBe(true);
    // The second sofa sits at an end of the coffee table, square to the sofa (an L) and facing the table.
    expect(Math.abs(Math.cos(rot(input, loveseat!) - rot(input, sofa!)))).toBeLessThan(1e-6);
    expect(Math.abs(wrap(towards(loveseat!, coffee!) - rot(input, loveseat!)))).toBeLessThan(Math.PI / 4);
    expect(Math.hypot(loveseat!.position.x - coffee!.position.x, loveseat!.position.z - coffee!.position.z)).toBeLessThan(1.8);
    // The wing chair is no longer pressed against the sofa's arm facing the same way.
    expect(Math.abs(wrap(rot(input, wing!) - rot(input, sofa!)))).toBeGreaterThan(1e-6);
  });
});
