/**
 * MOD-9b (spec MOD-9 §3, binding §8.3): orient-to-wall for a new storage group. The group's back faces the nearest axis
 * wall that has room, clear of opening frames and door swings; an L group goes into a matching room corner; slanted walls
 * and "nothing fits" return null (the caller keeps today's placement).
 */
import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type Composition, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import {
  MODULAR_WALL_CLEARANCE,
  applyCompositionLayout,
  clampComposition,
  compositionBounds,
  findCompositionSpot,
  layoutComposition,
  modularMappingKey,
  presetToComposition,
  reanchorComposition,
} from './compositions';
import { orientedStorageSpot, type StorageWallSpot } from './compositionOrient';
import { SYSTEM_ID, catalogOf, compositionOf, membersOf, moduleDef, revisionOf, sceneOf, straightModules } from './compositionTestKit';
import { SNAP_INSET } from './snap';
import { validateScene, type ProductDims } from './validation';

/** The 7a-5 clearance plus the wall snap's own inset: where a snapped group's plain rectangle ends. */
const FLUSH = MODULAR_WALL_CLEARANCE + SNAP_INSET;

// Iris Ohyama CX (MOD-9 §0.1): CX-1 is 30.5 cm tall, CX-3 87.6 cm; 29 cm deep; the corner piece 29 × 29.
const storage = revisionOf(
  [moduleDef('cx1', 'UNIT', 0.415, 0.29), moduleDef('cx3', 'UNIT', 0.414, 0.29), moduleDef('cx3c', 'CORNER_UNIT', 0.29, 0.29)],
  {
    finishes: [{ key: 'brown', labelTr: 'Kahve', labelEn: 'Brown' }],
    presets: [{ key: 'l', labelTr: 'L', shape: 'L_RIGHT', chain: ['cx3', 'cx3c', 'cx1'] }],
    rules: { maxModules: 8, openEnd: 'ALLOW' },
  },
);
const HEIGHTS: Record<string, number> = { cx1: 0.305, cx3: 0.876, cx3c: 0.872 };
const mapping = new Map(storage.modules.map((m) => [modularMappingKey(m.key, 'brown'), { productId: `p-${m.key}`, variantId: null }] as const));
const dims = new Map<string, ProductDims>(
  storage.modules.map((m) => [
    `p-${m.key}`,
    { productId: `p-${m.key}`, width: m.footprint.w, depth: m.footprint.d, height: HEIGHTS[m.key]!, anchorType: 'FLOOR' },
  ]),
);
const catalog = catalogOf({ 1: storage }, { mapping });

const roomOf = (floorPolygon: Vec2[], extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon,
  ceilingHeight: 2.6, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...extra,
});
const run = (key: string, extra: Partial<Composition> = {}) =>
  compositionOf(straightModules([key, key, key]), { finishKey: 'brown', position: { x: 1, z: 1 }, ...extra });
const lGroup = (): Composition => {
  let n = 0;
  const l = presetToComposition(storage, 'l', 'brown', mapping, () => `id${n++}`);
  if (!l.ok) throw new Error(l.reason);
  return { ...l.comp, systemId: SYSTEM_ID, systemRev: 1, position: { x: 1, z: 1 } } as Composition;
};

/** The group's members in a scene, the spot, and the group clamped there (7a-5) and validated. */
function orient(comp: Composition, room: RoomDocument, start: { x: number; z: number }) {
  const scene = sceneOf(membersOf(comp, storage, mapping), [comp]);
  const spot = orientedStorageSpot(scene, room, comp, storage, dims, start);
  if (!spot) return { spot, placed: null, blocks: null };
  const clamped = clampComposition({ ...comp, position: spot.position, rotationY: spot.rotationY }, storage, room, {
    obstacles: [],
  });
  if (!clamped.ok) throw new Error(clamped.reason);
  const laid = applyCompositionLayout({ ...scene, compositions: [clamped.comp] }, comp.id, storage, room);
  const blocks = validateScene(room, laid, dims, { modular: catalog })
    .issues.filter((i) => i.severity === 'BLOCK')
    .map((i) => i.code);
  return { spot, placed: clamped.comp, blocks };
}

/** The anchor's front direction (+Z turned by the rotation): the wall's inward normal when its back faces that wall. */
const front = (spot: StorageWallSpot): Vec2 => [Math.round(Math.sin(spot.rotationY)) || 0, Math.round(Math.cos(spot.rotationY)) || 0];

describe('MOD-9b orientedStorageSpot', () => {
  const room = roomOf(rectangularRoomPolygon(4, 3));

  it.each([
    ['south', { x: 2, z: 0.4 }, [0, 1]],
    ['east', { x: 3.6, z: 1.5 }, [-1, 0]],
    ['north', { x: 2, z: 2.6 }, [0, -1]],
    ['west', { x: 0.4, z: 1.5 }, [1, 0]],
  ] as const)('turns the back to the nearest wall (%s) and stands flush with the 7a-5 clearance, validation-clean', (_w, start, normal) => {
    const { spot, placed, blocks } = orient(run('cx3', { rotationY: 0.7 }), room, start);
    expect(spot).not.toBeNull();
    expect(spot!.corner).toBe(false);
    expect(front(spot!)).toEqual(normal);
    const rect = compositionBounds(placed!, storage)!.rect;
    const gap = { south: rect.minZ, east: 4 - rect.maxX, north: 3 - rect.maxZ, west: rect.minX }[_w];
    expect(gap).toBeCloseTo(FLUSH, 6);
    expect(blocks).toEqual([]);
  });

  it('stays near the start along the wall', () => {
    const { placed } = orient(run('cx3'), room, { x: 1, z: 0.3 });
    const rect = compositionBounds(placed!, storage)!.rect;
    expect(Math.abs((rect.minX + rect.maxX) / 2 - 1)).toBeLessThan(0.11);
  });

  it('never orients to a slanted wall: the nearest axis wall instead; a room with no axis wall gives null', () => {
    // The north-east corner is cut by a 45° wall; the start is next to it.
    const cut = roomOf([[0, 0], [4, 0], [4, 2], [3, 3], [0, 3]]);
    const { spot, blocks } = orient(run('cx3'), cut, { x: 3.6, z: 2.6 });
    expect(spot).not.toBeNull();
    expect([[-1, 0], [0, -1]]).toContainEqual(front(spot!));
    expect(blocks).toEqual([]);
    const diamond = roomOf([[2, 0], [4, 2], [2, 4], [0, 2]]);
    const comp = run('cx3');
    expect(orientedStorageSpot(sceneOf(membersOf(comp, storage, mapping), [comp]), diamond, comp, storage, dims, { x: 2, z: 2 })).toBeNull();
  });

  it('skips a window wall for a tall run (opening frame) and takes the next wall; a low run fits under the window', () => {
    // 2.5 m south wall with a 1.6 m window from 0.45 m: neither side stretch takes a 1.24 m run.
    const r = roomOf(rectangularRoomPolygon(2.5, 4), {
      openings: [{ id: 'w', wallIndex: 0, type: 'WINDOW', offset: 0.45, width: 1.6, height: 1.2, sillHeight: 0.5, swing: 'NONE' }],
    });
    const start = { x: 1.25, z: 0.3 };
    const tall = orient(run('cx3'), r, start);
    expect(front(tall.spot!)).not.toEqual([0, 1]);
    expect(tall.blocks).toEqual([]);
    // The same run turned to the window wall would collide (the check is validation's own).
    const facingSouth = orient(run('cx1'), r, start);
    expect(front(facingSouth.spot!)).toEqual([0, 1]);
    expect(facingSouth.blocks).toEqual([]);
  });

  it('skips a door wall (door swing) and takes the next wall', () => {
    const r = roomOf(rectangularRoomPolygon(2.5, 4), {
      openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', offset: 0.8, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' }],
    });
    const { spot, blocks } = orient(run('cx1'), r, { x: 1.25, z: 0.3 });
    expect(spot).not.toBeNull();
    expect(front(spot!)).not.toEqual([0, 1]);
    expect(blocks).toEqual([]);
  });

  /** Every member's back direction (−Z turned), rounded to the axes, as a sorted set of strings. */
  const backs = (comp: Composition): string[] => {
    const layout = layoutComposition(comp, storage);
    if (!layout.ok) throw new Error('layout');
    return [...new Set([...layout.transforms.values()].map(({ rotationY: t }) => `${Math.round(-Math.sin(t)) || 0},${Math.round(-Math.cos(t)) || 0}`))].sort();
  };

  it('puts an L group (L_RIGHT from the head) into the nearest corner with its handedness: front into the room, both backs on their walls', () => {
    // Near the south-west corner: the head arm on the west wall, the other arm along the south wall.
    const sw = orient(lGroup(), room, { x: 0.5, z: 0.2 });
    expect(sw.spot!.corner).toBe(true);
    expect(front(sw.spot!)).toEqual([1, 0]);
    expect(backs(sw.placed!)).toEqual(['-1,0', '0,-1']);
    let rect = compositionBounds(sw.placed!, storage)!.rect;
    expect(rect.minX).toBeCloseTo(FLUSH, 6);
    expect(rect.minZ).toBeCloseTo(FLUSH, 6);
    expect(sw.blocks).toEqual([]);
    // Near the north-east corner: the head on the east wall, the other arm's back on the north wall.
    const ne = orient(lGroup(), room, { x: 3.7, z: 2.7 });
    expect(ne.spot!.corner).toBe(true);
    expect(front(ne.spot!)).toEqual([-1, 0]);
    expect(backs(ne.placed!)).toEqual(['0,1', '1,0']);
    rect = compositionBounds(ne.placed!, storage)!.rect;
    expect(4 - rect.maxX).toBeCloseTo(FLUSH, 6);
    expect(3 - rect.maxZ).toBeCloseTo(FLUSH, 6);
    expect(ne.blocks).toEqual([]);
  });

  it('an L_LEFT group (anchored on the other arm, so the second arm turns left of the head) takes the mirrored corner wall', () => {
    const base = lGroup();
    const moved = reanchorComposition(base, storage, base.modules.at(-1)!.itemId);
    if (!moved.ok) throw new Error(moved.reason);
    const sw = orient(moved.comp, room, { x: 0.5, z: 0.2 });
    expect(sw.spot!.corner).toBe(true);
    // Mirrored handedness: in the south-west corner the head now stands on the SOUTH wall (front +Z), not the west one.
    expect(front(sw.spot!)).toEqual([0, 1]);
    expect(backs(sw.placed!)).toEqual(['-1,0', '0,-1']);
    const rect = compositionBounds(sw.placed!, storage)!.rect;
    expect(rect.minX).toBeCloseTo(FLUSH, 6);
    expect(rect.minZ).toBeCloseTo(FLUSH, 6);
    expect(sw.blocks).toEqual([]);
  });

  it('accept: a refused spot continues the search with the next one', () => {
    const comp = run('cx3');
    const scene = sceneOf(membersOf(comp, storage, mapping), [comp]);
    const first = orientedStorageSpot(scene, room, comp, storage, dims, { x: 2, z: 0.4 })!;
    const seen: StorageWallSpot[] = [];
    const next = orientedStorageSpot(scene, room, comp, storage, dims, { x: 2, z: 0.4 }, {
      accept: (spot) => (seen.push(spot), seen.length > 1),
    })!;
    expect(seen[0]).toEqual(first);
    expect(next).toEqual(seen[1]);
    expect(next.position).not.toEqual(first.position);
    expect(orientedStorageSpot(scene, room, comp, storage, dims, { x: 2, z: 0.4 }, { accept: () => false })).toBeNull();
  });

  it('an L group with no usable corner orients its head arm only', () => {
    // Every corner is cut by a slanted wall: no 90° corner, but the axis walls remain.
    const octagon = roomOf([[1, 0], [3, 0], [4, 1], [4, 2], [3, 3], [1, 3], [0, 2], [0, 1]]);
    const { spot, blocks } = orient(lGroup(), octagon, { x: 2, z: 0.3 });
    expect(spot).not.toBeNull();
    expect(spot!.corner).toBe(false);
    expect(front(spot!)).toEqual([0, 1]);
    expect(blocks).toEqual([]);
  });

  it('nothing fits: null (the caller keeps findCompositionSpot), whose spot is unchanged', () => {
    // Every wall is shorter than the 1.245 m run.
    const small = roomOf(rectangularRoomPolygon(1.1, 1.2));
    const comp = run('cx1');
    const scene = sceneOf(membersOf(comp, storage, mapping), [comp]);
    expect(orientedStorageSpot(scene, small, comp, storage, dims, { x: 0.5, z: 0.5 })).toBeNull();
    // A 1.3 m square room with a window on every wall: a tall run fits only away from the walls.
    const r = roomOf(rectangularRoomPolygon(1.3, 1.3), {
      openings: [0, 1, 2, 3].map((wallIndex) => ({
        id: `w${wallIndex}`, wallIndex, type: 'WINDOW' as const, offset: 0.2, width: 0.9, height: 1.2, sillHeight: 0.4, swing: 'NONE' as const,
      })),
    });
    const tall = run('cx3');
    const tallScene = sceneOf(membersOf(tall, storage, mapping), [tall]);
    expect(orientedStorageSpot(tallScene, r, tall, storage, dims, { x: 0.65, z: 0.65 })).toBeNull();
    expect(findCompositionSpot(tallScene, r, tall, storage, dims, { x: 0.65, z: 0.65 }).ok).toBe(true);
  });
});
