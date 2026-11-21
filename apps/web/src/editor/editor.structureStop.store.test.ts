import { beforeEach, describe, expect, it } from 'vitest';
import { footprintCorners, geometricSize, structureCorners, wallsOf, convexPolygonsOverlap, compositionBounds } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, RoomStructure } from '@keyif/scene-schema';
import { buildPlacedItem } from './buildPlacedItem';
import { product, room as baseRoom, sceneOf, state, loadScene, hostItem } from './recessTestKit';
import { SYSTEM_ID, issueCodes as groupIssueCodes, loadGroup, presetDraft, rev, sceneItem, storedGroup, compOf } from './modularStore.fixtures';
import { useEditorStore } from './editor.store';
import { clampAlongClear, wallHasRoomFor } from './wallSpans';

/**
 * Task 64: columns and interior walls stop a dragged item like a room wall. Room 6 x 6 (x, z in 0..6); an interior wall along x at
 * z = 3 from x = 1 to x = 5 (0.1 m thick, so its faces are z = 2.95 and 3.05) and a column at (4.5, 4.5).
 */
const wall: RoomStructure = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 3, z: 3, width: 4, depth: 0.1, rotationY: 0 };
const column: RoomStructure = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 4.5, z: 4.5, width: 0.4, depth: 0.4, rotationY: 0 };
const withStructures = (structures: RoomStructure[]): RoomDocument => ({ ...baseRoom, structures });

const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
const rug = product('rug', { anchorType: 'FLOOR', width: 1.5, depth: 1, height: 0.02, categorySlug: 'hali' });
const lamp = product('pendant', { anchorType: 'CEILING', width: 0.4, depth: 0.4, height: 0.1 });
const mirror = product('mirror', { anchorType: 'WALL', width: 0.5, depth: 0.1, height: 0.8 });

const item = (id: string, productId: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  ...hostItem(id, productId, { position: { x, y: 0, z } }),
  ...extra,
});
const at = (id: string) => state().scene!.items.find((i) => i.id === id)!.position;
const codes = () => (state().validation?.issues ?? []).map((i) => `${i.severity}:${i.code}`);
const hasCollision = () => codes().includes('BLOCK:STRUCTURE_COLLISION');

beforeEach(() => {
  state().setDragging(false);
});

describe('floor item (task 64)', () => {
  it('stops flush at an interior wall and validates clean', () => {
    loadScene(sceneOf([item('c', 'chair', 3, 2)]), [chair], withStructures([wall]));
    state().moveItem('c', { x: 3, y: 0, z: 3.02 });
    // Flush at the south face (2.95) minus half the depth, and never inside the wall.
    expect(at('c').z).toBeLessThanOrEqual(2.95 - 0.25 + 1e-6);
    expect(at('c').z).toBeGreaterThan(2.95 - 0.25 - 0.01);
    expect(at('c').x).toBeCloseTo(3, 9);
    expect(hasCollision()).toBe(false);
  });

  it('slides along the wall while the pointer keeps moving', () => {
    loadScene(sceneOf([item('c', 'chair', 3, 2.69)]), [chair], withStructures([wall]));
    state().moveItem('c', { x: 3.4, y: 0, z: 3.2 });
    expect(at('c').x).toBeCloseTo(3.4, 6);
    expect(at('c').z).toBeLessThanOrEqual(2.7 + 1e-6);
    expect(hasCollision()).toBe(false);
  });

  it('crosses to the other side only when the pointer target there is free', () => {
    loadScene(sceneOf([item('c', 'chair', 3, 2.69)]), [chair], withStructures([wall]));
    state().moveItem('c', { x: 3, y: 0, z: 3.5 });
    expect(at('c').z).toBeCloseTo(3.5, 9);
    expect(hasCollision()).toBe(false);
  });

  it('does not move a rug, which STRUCTURE_COLLISION exempts', () => {
    loadScene(sceneOf([item('r', 'rug', 3, 2)]), [rug], withStructures([wall]));
    state().moveItem('r', { x: 3, y: 0, z: 3 });
    expect(at('r')).toMatchObject({ x: 3, z: 3 });
    expect(hasCollision()).toBe(false);
  });

  it('a drop without a move leaves an older overlapping item where it is', () => {
    loadScene(sceneOf([item('c', 'chair', 3, 3)]), [chair], withStructures([wall]));
    expect(hasCollision()).toBe(true);
    state().moveItem('c', { x: 3, y: 0, z: 3 }, undefined, { snap: true });
    state().moveItem('c', { x: 3, y: 0, z: 3 });
    expect(at('c')).toMatchObject({ x: 3, z: 3 });
    // Dragged on, it leaves by the nearest free position.
    state().moveItem('c', { x: 3, y: 0, z: 3.01 });
    expect(hasCollision()).toBe(false);
  });

  it('a new item dropped on a column lands beside it (addItem and buildPlacedItem)', () => {
    loadScene(sceneOf([]), [chair], withStructures([column]));
    const added = state().addItem(chair, { x: 4.5, z: 4.5 });
    expect(added.ok).toBe(true);
    const id = (added as { ok: true; value: string }).value;
    const corners = footprintCorners({ cx: at(id).x, cz: at(id).z, width: 0.5, depth: 0.5, rotationY: 0 });
    expect(convexPolygonsOverlap(corners, structureCorners(column))).toBe(false);
    expect(Math.hypot(at(id).x - 4.5, at(id).z - 4.5)).toBeLessThan(0.7);
    expect(hasCollision()).toBe(false);

    const built = buildPlacedItem(withStructures([column]), sceneOf([]), chair, { position: { x: 4.5, z: 4.5 }, rotationY: 0 });
    const builtCorners = footprintCorners({ cx: built.position.x, cz: built.position.z, width: 0.5, depth: 0.5, rotationY: 0 });
    expect(convexPolygonsOverlap(builtCorners, structureCorners(column))).toBe(false);
    // A drop that overlaps nothing keeps its exact position.
    expect(buildPlacedItem(withStructures([column]), sceneOf([]), chair, { position: { x: 1.5, z: 1.5 }, rotationY: 0 }).position).toMatchObject({ x: 1.5, z: 1.5 });
  });

  it('a duplicate whose first spot is inside the wall is put flush at its face, on the original side', () => {
    // Rotated -90 degrees so the first duplicate offset (0.6 m) points at the wall: 2.15 + 0.6 = 2.75, which overlaps the wall's
    // south face (2.95) by 0.05. Without the clamp that spot is a BLOCK and the copy goes elsewhere (x != 3).
    loadScene(sceneOf([item('c', 'chair', 3, 2.15, { rotationY: -Math.PI / 2 })]), [chair], withStructures([wall]));
    useEditorStore.setState({ placementLimit: null });
    const copy = state().duplicateItem('c');
    expect(copy.ok).toBe(true);
    const id = (copy as { ok: true; value: string }).value;
    expect(at(id).x).toBeCloseTo(3, 6);
    expect(at(id).z).toBeLessThanOrEqual(2.95 - 0.25 + 1e-6);
    expect(at(id).z).toBeGreaterThan(2.95 - 0.25 - 0.01);
    expect(hasCollision()).toBe(false);
  });
});

describe('ceiling item (task 64)', () => {
  it('stops at an interior wall and validates clean', () => {
    loadScene(sceneOf([item('p', 'pendant', 3, 2, { anchor: 'CEILING' })]), [lamp], withStructures([wall]));
    state().moveItem('p', { x: 3, y: 2.9, z: 3.02 });
    expect(at('p').z).toBeLessThanOrEqual(2.95 - 0.2 + 1e-6);
    expect(codes()).not.toContain('BLOCK:STRUCTURE_COLLISION');
  });
});

describe('modular group (task 64)', () => {
  const rectOf = () => compositionBounds(compOf()!, rev)!.rect;
  const wallAt = (z: number): RoomStructure => ({ id: 'iw', kind: 'WALL', shape: 'RECT', x: 3, z, width: 5.6, depth: 0.1, rotationY: 0 });
  let wallZ: number;
  beforeEach(() => {
    const stored = storedGroup();
    wallZ = 3.6;
    loadGroup(stored.scene, { room: withStructures([wallAt(wallZ)]) });
    expect(rectOf().maxZ).toBeLessThan(wallZ - 0.05);
  });

  it('a drag stops at the wall', () => {
    state().moveItem('m1', { x: sceneItem('m1').position.x, y: 0, z: sceneItem('m1').position.z + 2 });
    expect(rectOf().maxZ).toBeLessThanOrEqual(wallZ - 0.05 + 1e-6);
    expect(rectOf().maxZ).toBeGreaterThan(wallZ - 0.05 - 0.05);
    expect(groupIssueCodes()).not.toContain('BLOCK:STRUCTURE_COLLISION');
  });

  it('an arrow-key nudge stops at the wall', () => {
    state().select('m1');
    const before = rectOf().maxZ;
    for (let i = 0; i < 40; i++) expect(state().nudgeComposition(0, 0.1).ok).toBe(true);
    expect(rectOf().maxZ).toBeGreaterThan(before);
    expect(rectOf().maxZ).toBeLessThanOrEqual(wallZ - 0.05 + 1e-6);
    expect(groupIssueCodes()).not.toContain('BLOCK:STRUCTURE_COLLISION');
  });

  it('a new group lands beside a column dropped on', () => {
    loadGroup(emptyGroupScene(), { room: withStructures([column]) });
    const result = state().addComposition(presetDraft('straight'), { systemId: SYSTEM_ID, rev: 1, start: { x: 4.5, z: 4.5 } });
    expect(result.ok).toBe(true);
    expect(groupIssueCodes()).not.toContain('BLOCK:STRUCTURE_COLLISION');
  });
});

function emptyGroupScene() {
  return { ...storedGroup().scene, items: [], compositions: undefined };
}

describe('wall item (task 64, part B)', () => {
  // A 2 m interior wall perpendicular to room wall 0, touching it at 3 m along.
  const wall0 = wallsOf(baseRoom.floorPolygon)[0]!;
  const along = (a: number, inward = 0) => ({
    x: wall0.start[0] + wall0.dir[0] * a + wall0.inwardNormal[0] * inward,
    z: wall0.start[1] + wall0.dir[1] * a + wall0.inwardNormal[1] * inward,
  });
  const alongOf = (id: string) => {
    const p = at(id);
    return (p.x - wall0.start[0]) * wall0.dir[0] + (p.z - wall0.start[1]) * wall0.dir[1];
  };
  const partition = (): RoomStructure => {
    const c = along(3, 1);
    return { id: 'p', kind: 'WALL', shape: 'RECT', x: c.x, z: c.z, width: 2, depth: 0.1, rotationY: Math.atan2(wall0.inwardNormal[0], wall0.inwardNormal[1]) + Math.PI / 2 };
  };
  const hung = (a: number): PlacedItem => {
    const p = along(a, 0.05);
    return item('m', 'mirror', p.x, p.z, { anchor: 'WALL', wallIndex: 0, position: { x: p.x, y: 1.4, z: p.z }, rotationY: Math.atan2(wall0.inwardNormal[0], wall0.inwardNormal[1]) });
  };

  it('stops flush at an interior wall attached to its wall, on the side it came from', () => {
    loadScene(sceneOf([hung(1)]), [mirror], withStructures([partition()]));
    const to = along(3.0, 0.05);
    state().moveItem('m', { x: to.x, y: 1.4, z: to.z }, 0);
    // The partition spans 2.95..3.05 along the wall; the mirror (0.5 wide) stops at 2.95 - 0.25.
    expect(alongOf('m')).toBeLessThanOrEqual(2.7 + 1e-6);
    expect(alongOf('m')).toBeGreaterThan(2.69);
    expect(hasCollision()).toBe(false);
  });

  it('reaches the other side only when the target there is free', () => {
    loadScene(sceneOf([hung(1)]), [mirror], withStructures([partition()]));
    const to = along(4.5, 0.05);
    state().moveItem('m', { x: to.x, y: 1.4, z: to.z }, 0);
    expect(alongOf('m')).toBeCloseTo(4.5, 6);
    expect(hasCollision()).toBe(false);
  });

  it('leaves an interior wall that does not touch the wall alone', () => {
    const far = along(3, 2.5);
    const free = { ...partition(), x: far.x, z: far.z };
    loadScene(sceneOf([hung(1)]), [mirror], withStructures([free]));
    const to = along(3.0, 0.05);
    state().moveItem('m', { x: to.x, y: 1.4, z: to.z }, 0);
    expect(alongOf('m')).toBeCloseTo(3, 6);
  });
});

describe('new wall item next to an interior wall (task 64, part B review)', () => {
  const wall0 = wallsOf(baseRoom.floorPolygon)[0]!;
  const wall2 = wallsOf(baseRoom.floorPolygon)[2]!;
  const point = (w: typeof wall0, a: number, inward = 0) => ({
    x: w.start[0] + w.dir[0] * a + w.inwardNormal[0] * inward,
    z: w.start[1] + w.dir[1] * a + w.inwardNormal[1] * inward,
  });
  const alongOn = (w: typeof wall0, p: { x: number; z: number }) => (p.x - w.start[0]) * w.dir[0] + (p.z - w.start[1]) * w.dir[1];
  // A 2 m partition attached to wall 0 at along = 3 m (it covers 2.95..3.05 along the wall).
  const partition = (): RoomStructure => {
    const c = point(wall0, 3, 1);
    return { id: 'p', kind: 'WALL', shape: 'RECT', x: c.x, z: c.z, width: 2, depth: 0.1, rotationY: Math.atan2(wall0.inwardNormal[0], wall0.inwardNormal[1]) + Math.PI / 2 };
  };
  const clearOfPartition = (along: number) => along <= 2.7 + 1e-6 || along >= 3.3 - 1e-6;
  const wallable = product('wallable', { anchorType: 'WALL', allowedAnchors: ['FLOOR', 'WALL'], width: 0.5, depth: 0.1, height: 0.5 });
  const hungAt = (id: string, w: typeof wall0, a: number, extra: Partial<PlacedItem> = {}): PlacedItem => {
    const p = point(w, a, 0.05);
    return item(id, 'mirror', p.x, p.z, { anchor: 'WALL', wallIndex: w.index, position: { x: p.x, y: 1.4, z: p.z }, rotationY: Math.atan2(w.inwardNormal[0], w.inwardNormal[1]), ...extra });
  };

  it('addItem with a drop point on the partition lands beside it and validates clean', () => {
    loadScene(sceneOf([]), [mirror], withStructures([partition()]));
    const added = state().addItem(mirror, point(wall0, 3, 0.05));
    expect(added.ok).toBe(true);
    const id = (added as { ok: true; value: string }).value;
    expect(clearOfPartition(alongOn(wall0, at(id)))).toBe(true);
    expect(hasCollision()).toBe(false);
  });

  it('addItem without a position (default along = the wall centre, 3 m) lands beside the partition', () => {
    loadScene(sceneOf([]), [mirror], withStructures([partition()]));
    const added = state().addItem(mirror);
    expect(added.ok).toBe(true);
    const id = (added as { ok: true; value: string }).value;
    expect(clearOfPartition(alongOn(wall0, at(id)))).toBe(true);
    expect(hasCollision()).toBe(false);
  });

  it('addItem without a position skips a wall whose whole strip is blocked', () => {
    // A 6 m wall right on wall 0 leaves nothing there; the first usable wall is the next one.
    const along: RoomStructure = { id: 'a', kind: 'WALL', shape: 'RECT', x: 3, z: 0.05, width: 6, depth: 0.1, rotationY: 0 };
    loadScene(sceneOf([]), [mirror], withStructures([along]));
    const added = state().addItem(mirror);
    expect(added.ok).toBe(true);
    const id = (added as { ok: true; value: string }).value;
    expect(state().scene!.items.find((i) => i.id === id)!.wallIndex).not.toBe(0);
    expect(hasCollision()).toBe(false);
  });

  it('floor-to-wall mount next to the partition moves clear of it', () => {
    const p = point(wall0, 3, 0.3);
    loadScene(sceneOf([item('w', 'wallable', p.x, p.z)]), [wallable], withStructures([partition()]));
    expect(state().setItemAnchor('w', 'WALL')).toBe(true);
    const mounted = state().scene!.items.find((i) => i.id === 'w')!;
    expect(mounted.anchor).toBe('WALL');
    expect(mounted.wallIndex).toBe(0);
    expect(clearOfPartition(alongOn(wall0, mounted.position))).toBe(true);
    expect(hasCollision()).toBe(false);
  });

  it('buildPlacedItem WALL on a blocked span (with and without a pose) stays off the partition', () => {
    const room = withStructures([partition()]);
    for (const pose of [{ position: point(wall0, 3, 0.05), rotationY: 0 }, undefined]) {
      const built = buildPlacedItem(room, sceneOf([]), mirror, pose);
      expect(built.wallIndex).toBe(0);
      expect(clearOfPartition(alongOn(wall0, built.position))).toBe(true);
    }
  });

  it('a no-op move keeps an older wall item inside the partition exactly where it is', () => {
    loadScene(sceneOf([hungAt('m', wall0, 3)]), [mirror], withStructures([partition()]));
    expect(hasCollision()).toBe(true);
    const before = { ...at('m') };
    state().moveItem('m', { ...before }, 0);
    expect(at('m')).toEqual(before);
    expect(state().scene!.items.find((i) => i.id === 'm')!.position).toEqual(before);
  });

  it('a height edit of a wall item flush at the partition face changes only y', () => {
    // Flush exactly at the face: along 2.95 - 0.25 = 2.7, which is a free position (SNAP_INSET must not push it).
    loadScene(sceneOf([hungAt('m', wall0, 2.7)]), [mirror], withStructures([partition()]));
    const before = { ...at('m') };
    state().moveItem('m', { x: before.x, y: 1.1, z: before.z }, 0);
    const after = at('m');
    expect(after.x).toBe(before.x);
    expect(after.z).toBe(before.z);
    expect(after.y).toBeCloseTo(1.1, 9);
  });

  it('`from` is ignored when the wall changes: the item goes to the nearest free place, not the far side', () => {
    // On the opposite wall, 1 m from its start; projected on wall 0 it sits at along ~5, so a `from` taken from it would keep the
    // item on the far side of the partition.
    const start = hungAt('m', wall2, 1);
    expect(alongOn(wall0, start.position)).toBeGreaterThan(4);
    expect(alongOn(wall0, start.position)).toBeLessThan(5.7);
    loadScene(sceneOf([start]), [mirror], withStructures([partition()]));
    const to = point(wall0, 2.9, 0.05);
    state().moveItem('m', { x: to.x, y: 1.4, z: to.z }, 0);
    expect(alongOn(wall0, at('m'))).toBeLessThanOrEqual(2.7 + 1e-6);
    expect(hasCollision()).toBe(false);
  });
});

describe('wallSpans helpers (task 64, part B)', () => {
  it('clampAlongClear: free target unchanged, blocked target stops on the near side, nearest without from', () => {
    const spans: [number, number][] = [[2.7, 3.3]];
    expect(clampAlongClear(4, spans, 0.25, 5.75, 1)).toBe(4);
    expect(clampAlongClear(3, spans, 0.25, 5.75, 1)).toBeCloseTo(2.7 - 0.0005, 9);
    expect(clampAlongClear(3, spans, 0.25, 5.75, 5)).toBeCloseTo(3.3 + 0.0005, 9);
    expect(clampAlongClear(2.8, spans, 0.25, 5.75)).toBeCloseTo(2.7 - 0.0005, 9);
    expect(clampAlongClear(3.2, spans, 0.25, 5.75)).toBeCloseTo(3.3 + 0.0005, 9);
    expect(clampAlongClear(3, [[0, 6]], 0.25, 5.75)).toBeNull();
  });

  it('wallHasRoomFor is false when structures block the whole wall for the item', () => {
    const wall0 = wallsOf(baseRoom.floorPolygon)[0]!;
    // A wall running along the room wall (x 0..6, 0.1 m off it): nothing wide enough can go in its strip.
    const along: RoomStructure = { id: 'a', kind: 'WALL', shape: 'RECT', x: 3, z: 0.05, width: 6, depth: 0.1, rotationY: 0 };
    expect(wallHasRoomFor(wall0, [along], { width: 0.5, depth: 0.1 })).toBe(false);
    expect(wallHasRoomFor(wall0, [wall], { width: 0.5, depth: 0.1 })).toBe(true);
    expect(wallHasRoomFor(wall0, undefined, { width: 0.5, depth: 0.1 })).toBe(true);
    expect(geometricSize(mirror).width).toBe(0.5);
  });
});
