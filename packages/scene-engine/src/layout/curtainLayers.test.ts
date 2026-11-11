/**
 * CV2-21 R10: the AI solver places a curtain on a layered rail on the auto-order free layer (a tül behind, a fon in front), writes the
 * slot on the rail of the candidate (the result scene), never moves an existing curtain, and gives no placement when the rail is full.
 */
import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, type CurtainRail, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { curtainOnRail, layerOfCurtain, railLayerStandoff } from '../curtainRails';
import { wallsOf } from '../polygon';
import type { ProductDims } from '../validation';
import { curtainStrips } from './scoring';
import { solveLayout } from './solve';
import type { LayoutInput, LayoutRequest } from './types';

const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'TEMPLATE',
  originClass: 'C',
  floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]],
  ceilingHeight: 3,
  openings: [{ id: 'win', type: 'WINDOW', wallIndex: 2, offset: 1.4, width: 1.2, height: 1.3, sillHeight: 0.9, swing: 'NONE' }],
});
const wall = wallsOf(room.floorPolygon)[2]!;
const curtain = (id: string, extra: Partial<ProductDims> = {}): ProductDims => ({
  productId: id, anchorType: 'WALL', width: 1.4, depth: 0.1, height: 2.2, categorySlug: 'perde', ...extra,
});
const products = new Map<string, ProductDims>([
  ['tul', curtain('tul', { curtainType: 'SHEER' })],
  ['fon', curtain('fon', { curtainType: 'DRAPE' })],
  ['black', curtain('black', { curtainType: 'BLACKOUT' })],
]);
const rail = (n: 1 | 2 | 3, slots: (string | undefined)[] = []): CurtainRail => ({
  id: 'rail', wallIndex: 2, offset: 1.25, length: 1.5, height: 2.45,
  layers: Array.from({ length: n }, (_, k) => (slots[k] ? { itemId: slots[k]! } : {})),
});
const existing = (id: string, productId: string, r: CurtainRail, layer: number): PlacedItem => {
  const d = products.get(productId)!;
  const p = curtainOnRail(r, wall, 2, d.height, r.height, d.width, layer);
  return { id, productId, variantId: null, assetVersion: 1, anchor: 'WALL', wallIndex: 2, position: { x: p.x, y: p.y, z: p.z }, rotationY: Math.PI, origin: 'MANUAL' };
};
const request = (itemId: string, productId: string): LayoutRequest => ({ itemId, productId, variantId: null, assetVersion: 1, anchor: 'WALL' });
const inputOf = (scene: SceneDocument, ids: [string, string][]): LayoutInput => ({
  room, scene, products, fixtures: new Map(),
  requests: ids.map(([id, productId]) => request(id, productId)),
  relations: { items: ids.map(([item]) => ({ item, onWindow: 'win', onWindowAlign: 'centre' as const })) },
});
/** How far a centre is in front of the window wall. */
const offWall = (i: PlacedItem) => (i.position.x - wall.start[0]) * wall.inwardNormal[0] + (i.position.z - wall.start[1]) * wall.inwardNormal[1];
const sceneOf = (r: CurtainRail, items: PlacedItem[]): SceneDocument => ({ ...emptyScene('ai'), curtainRails: [r], items });

describe('AI placement on a layered rail', () => {
  it('a fon is added to a 2-layer rail holding a tül and lands on the FRONT layer; the tül is untouched', () => {
    const r = rail(2, ['t']);
    const tul = existing('t', 'tul', r, 0);
    const result = solveLayout(inputOf(sceneOf(r, [tul]), [['f', 'fon']]));
    expect(result.status).toBe('COMPLETE');
    const placed = result.placed.find((i) => i.id === 'f')!;
    expect(offWall(placed)).toBeCloseTo(railLayerStandoff(r, 1), 9);
    expect(layerOfCurtain(result.scene, 'rail', 'f')).toBe(1);
    expect(layerOfCurtain(result.scene, 'rail', 't')).toBe(0);
    expect(result.scene.curtainRails).toHaveLength(1);
    expect(result.scene.items.find((i) => i.id === 't')).toEqual(tul);
    expect(result.validation.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(result.validation.issues.filter((i) => i.code.startsWith('CURTAIN_LAYER') || i.code === 'WALL_ITEM_DETACHED')).toEqual([]);
  });

  it('a tül on a rail holding a fon on the front layer takes the back layer', () => {
    const r = rail(2, [undefined, 'f']);
    const result = solveLayout(inputOf(sceneOf(r, [existing('f', 'fon', r, 1)]), [['t', 'tul']]));
    expect(layerOfCurtain(result.scene, 'rail', 't')).toBe(0);
    expect(offWall(result.placed.find((i) => i.id === 't')!)).toBeCloseTo(railLayerStandoff(r, 0), 9);
  });

  it('two curtains in one solve go to two layers in rank order (tül back, fon front) whatever the request order', () => {
    const result = solveLayout(inputOf(sceneOf(rail(2), []), [['f', 'fon'], ['t', 'tul']]));
    expect(result.status).toBe('COMPLETE');
    expect(layerOfCurtain(result.scene, 'rail', 'f')).toBe(1);
    expect(layerOfCurtain(result.scene, 'rail', 't')).toBe(0);
  });

  it('a full rail takes nothing: no candidate, the curtain stays unplaced and the rail is unchanged', () => {
    const r = rail(2, ['t', 'f']);
    const scene = sceneOf(r, [existing('t', 'tul', r, 0), existing('f', 'fon', r, 1)]);
    const result = solveLayout(inputOf(scene, [['x', 'black']]));
    expect(result.placed.map((i) => i.id)).not.toContain('x');
    expect(result.unplaced.map((u) => u.itemId)).toEqual(['x']);
    expect(result.scene.curtainRails).toEqual([r]);
  });

  it('a rail without layers is unchanged: layer 0 line, no slot written', () => {
    const legacy: CurtainRail = { id: 'rail', wallIndex: 2, offset: 1.25, length: 1.5, height: 2.45 };
    const result = solveLayout(inputOf(sceneOf(legacy, []), [['f', 'fon']]));
    expect(result.scene.curtainRails).toEqual([legacy]);
    expect(offWall(result.placed[0]!)).toBeCloseTo(0.22, 9);
  });

  it('the strip of a layered rail reaches the frontmost layer', () => {
    const r = rail(3);
    const value = inputOf(sceneOf(r, []), [['f', 'fon']]);
    const strips = curtainStrips(value, { items: [{ item: 'f', onWindow: 'win', onWindowAlign: 'centre' }], zones: [] } as never);
    expect(strips[0]!.reach).toBeCloseTo(railLayerStandoff(r, 2) + 0.05, 9);
  });
});
