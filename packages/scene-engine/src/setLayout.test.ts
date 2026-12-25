import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { arrangeSet, layOutSet, setConflicts, type SetPiece } from './setLayout';
import { perfBudget } from './testing/perfBudget';
import { validateScene, type ProductDims } from './validation';

const dims = (id: string, categorySlug: string, width: number, depth: number, height = 0.8, extra: Partial<ProductDims> = {}): ProductDims => ({
  productId: id, categorySlug, width, depth, height, anchorType: 'FLOOR', ...extra,
});
const rug = dims('rug', 'hali', 2, 3, 0.01);
const sofa = dims('sofa', 'kanepe', 1.68, 0.88);
const coffee = dims('coffee', 'sehpa', 0.88, 0.88, 0.4);
const armchair = dims('armchair', 'berjer', 0.74, 0.78);
const table = dims('table', 'yemek-masasi', 1.6, 0.9, 0.75);
const chair = dims('chair', 'sandalye', 0.45, 0.5, 0.9);
const bed = dims('bed', 'yatak', 1.6, 2.1, 0.5);
const stand = dims('stand', 'komodin', 0.45, 0.4, 0.5);
const plant = dims('plant', 'bitki', 0.4, 0.4);
const catalogue = new Map([rug, sofa, coffee, armchair, table, chair, bed, stand, plant].map((d) => [d.productId, d]));

const piece = (id: string, d: ProductDims, x = 0, z = 0, rotationY = 0): SetPiece => ({ id, dims: d, x, z, rotationY });
const seedSet = [piece('rug', rug), piece('sofa', sofa, 0, -1.3), piece('coffee', coffee, 0, 0.3), piece('armchair', armchair, 1.2, -0.2, -Math.PI / 4)];
const diningSet = (chairs: number) => [piece('table', table), ...Array.from({ length: chairs }, (_, i) => piece(`c${i}`, chair))];
const bedroomSet = [piece('bed', bed), piece('s1', stand), piece('s2', stand), piece('rug', rug), piece('plant', plant)];

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const roomOf = (floorPolygon: Vec2[]): RoomDocument => ({ schemaVersion: 1, floorPolygon, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] }) as unknown as RoomDocument;
const sceneOf = (items: PlacedItem[] = []) => ({ schemaVersion: 1, items, surfaces: {}, lighting: {} }) as unknown as SceneDocument;

/** The set dropped at `at`, then judged by the validator together with what was there. */
function drop(pieces: SetPiece[], room: RoomDocument, scene: SceneDocument, at: { x: number; z: number }, prefix = 'a') {
  const items: PlacedItem[] = pieces.map((p) => ({
    id: `${prefix}-${p.id}`, productId: p.dims.productId, assetVersion: 1, variantId: null, anchor: 'FLOOR',
    position: { x: at.x + p.x, y: 0, z: at.z + p.z }, rotationY: p.rotationY,
  }));
  const result = layOutSet({ room, scene, products: catalogue, items, at, yOf: () => 0 });
  const next = { ...scene, items: [...scene.items, ...result.items] };
  const issues = validateScene(room, next, catalogue, { skipWalkway: true }).issues;
  return { ...result, authored: items, scene: next, issues: issues.filter((i) => ['ITEM_OVERLAP', 'ROOM_BOUNDARY', 'STRUCTURE_COLLISION', 'DOOR_SWING'].includes(i.code)) };
}

describe('arrangeSet', () => {
  it('keeps a sound authored set as it is', () => {
    expect(arrangeSet(seedSet)).toEqual({ pieces: seedSet, rearranged: false });
  });

  it('puts repeated chairs on the long sides first, facing the table', () => {
    const { pieces, rearranged } = arrangeSet(diningSet(4));
    expect(rearranged).toBe(true);
    expect(setConflicts(pieces)).toEqual([]);
    const t = pieces[0]!;
    const chairs = pieces.slice(1);
    expect(chairs.filter((c) => c.z > t.z)).toHaveLength(2);
    expect(chairs.filter((c) => c.z < t.z)).toHaveLength(2);
    for (const c of chairs) {
      // The front (+Z turned by rotationY) points at the table's side.
      expect(Math.cos(c.rotationY) * (t.z - c.z)).toBeGreaterThan(0);
      expect(Math.abs(c.x - t.x)).toBeLessThan(table.width / 2);
    }
  });

  it('seats eight chairs: three a long side, one at each end', () => {
    const { pieces } = arrangeSet(diningSet(8));
    const t = pieces[0]!;
    expect(setConflicts(pieces)).toEqual([]);
    expect(pieces.slice(1).filter((c) => Math.abs(c.x - t.x) > table.width / 2)).toHaveLength(2);
  });

  it('faces sofa and armchairs to the coffee table with the rug under it', () => {
    const stacked = seedSet.map((p) => ({ ...p, x: 0, z: 0, rotationY: 0 }));
    const { pieces } = arrangeSet(stacked);
    const by = Object.fromEntries(pieces.map((p) => [p.id, p]));
    expect(setConflicts(pieces)).toEqual([]);
    expect(by.sofa!.z).toBeLessThan(by.coffee!.z);
    expect(by.armchair!.x).toBeGreaterThan(by.coffee!.x);
    expect(by.armchair!.rotationY).toBeCloseTo(-Math.PI / 2);
    expect([by.rug!.x, by.rug!.z]).toEqual([by.coffee!.x, by.coffee!.z]);
  });

  it('puts the nightstands beside the headboard and the rest further out', () => {
    const { pieces } = arrangeSet(bedroomSet);
    const by = Object.fromEntries(pieces.map((p) => [p.id, p]));
    expect(setConflicts(pieces)).toEqual([]);
    expect(by.s1!.x).toBeLessThan(by.bed!.x);
    expect(by.s2!.x).toBeGreaterThan(by.bed!.x);
    expect(by.s1!.z).toBeLessThan(by.bed!.z);
    expect(by.plant!.x).toBeGreaterThan(by.s2!.x);
  });

  it('lines anything else up with a walking gap', () => {
    const { pieces } = arrangeSet([piece('p1', plant), piece('p2', plant), piece('p3', plant)]);
    expect(setConflicts(pieces)).toEqual([]);
    expect(pieces[1]!.x - pieces[0]!.x).toBeCloseTo(plant.width + 0.6);
  });
});

describe('layOutSet', () => {
  it('leaves a sound set exactly at its authored place when it is free', () => {
    const r = drop(seedSet, roomOf(rect(8, 8)), sceneOf(), { x: 4, z: 4 });
    expect(r.fits).toBe(true);
    expect(r.items).toEqual(r.authored);
    expect(r.issues).toEqual([]);
  });

  it('puts a second set beside the first', () => {
    const room = roomOf(rect(8, 7));
    const first = drop(seedSet, room, sceneOf(), { x: 4, z: 3.5 });
    const second = drop(seedSet, room, first.scene, { x: 4.3, z: 3.5 }, 'b');
    expect(second.fits).toBe(true);
    expect(second.issues).toEqual([]);
  });

  it('keeps the set inside a small room, turned as one body when that is what fits', () => {
    const r = drop(seedSet, roomOf(rect(3.4, 2.9)), sceneOf(), { x: 1.7, z: 1.45 });
    expect(r.fits).toBe(true);
    expect(r.issues).toEqual([]);
    const [a, b] = [r.items[1]!, r.items[2]!];
    expect(Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z)).toBeCloseTo(1.6, 2);
  });

  it('stays out of the notch of an L-shaped room', () => {
    const l: Vec2[] = [[0, 0], [7, 0], [7, 3.5], [3.5, 3.5], [3.5, 7], [0, 7]];
    const r = drop(seedSet, roomOf(l), sceneOf(), { x: 4.5, z: 4.5 });
    expect(r.fits).toBe(true);
    expect(r.issues).toEqual([]);
  });

  it('says so when the room is full, and still places inside it', () => {
    const room = roomOf(rect(4, 4));
    const filled = drop(seedSet, room, sceneOf(), { x: 2, z: 2 });
    const more = drop(seedSet, room, filled.scene, { x: 2, z: 2 }, 'b');
    expect(more.fits).toBe(false);
    expect(more.items).toHaveLength(4);
    expect(more.issues.filter((i) => i.code === 'ROOM_BOUNDARY')).toEqual([]);
  });

  it('still places a set no room can hold', () => {
    const r = drop(seedSet, roomOf(rect(1.5, 1.5)), sceneOf(), { x: 0.75, z: 0.75 });
    expect(r.fits).toBe(false);
    expect(r.items).toHaveLength(4);
  });

  it('avoids an interior wall', () => {
    const room: RoomDocument = { ...roomOf(rect(8, 6)), structures: [{ id: 'w', kind: 'WALL', start: [4, 0], end: [4, 4], thickness: 0.1 }] } as RoomDocument;
    const r = drop(seedSet, room, sceneOf(), { x: 4, z: 3 });
    expect(r.fits).toBe(true);
    expect(r.issues).toEqual([]);
  });

  it('stays fast for eight pieces among sixty items, free or full', () => {
    const items: PlacedItem[] = Array.from({ length: 60 }, (_, i) => ({
      id: `p${i}`, productId: 'plant', assetVersion: 1, variantId: null, anchor: 'FLOOR',
      position: { x: 0.6 + (i % 10) * 1.1, y: 0, z: 0.6 + Math.floor(i / 10) * 1.1 }, rotationY: 0,
    }));
    for (const [w, d] of [[14, 12], [11.2, 7]] as const) {
      const at = { x: w / 2, z: 3 };
      const set: PlacedItem[] = diningSet(7).map((p) => ({
        id: `a-${p.id}`, productId: p.dims.productId, assetVersion: 1, variantId: null, anchor: 'FLOOR', position: { x: at.x, y: 0, z: at.z }, rotationY: 0,
      }));
      const started = performance.now();
      layOutSet({ room: roomOf(rect(w, d)), scene: sceneOf(items), products: catalogue, items: set, at, yOf: () => 0 });
      const ms = performance.now() - started;
      console.info(`set layout ${w}x${d}: ${ms.toFixed(1)} ms`);
      expect(ms).toBeLessThan(perfBudget(500));
    }
  });
});
