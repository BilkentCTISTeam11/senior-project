import { beforeEach, describe, expect, it } from 'vitest';
import {
  clampFootprintClear,
  floorElevationAt,
  geometricSize,
  snapFootprintToWalls,
  structureCorners,
  structureFaces,
} from '@keyif/scene-engine';
import type { PlacedItem, RaisedArea, RoomDocument, RoomStructure } from '@keyif/scene-schema';
import { buildPlacedItem } from './buildPlacedItem';
import { useEditorStore } from './editor.store';
import { product, room as flatRoom, sceneOf, state, loadScene, hostItem } from './recessTestKit';

/**
 * LV-8h step 3 (spec §7 rows 1, 5, 6, 7, 9): the floor level rule at the editor call sites. Room 6 x 6. First a differential
 * against the pre-change behaviour in a room WITHOUT raised areas (the reference functions below are the old code paths, kept
 * test-local), then the store behaviour at a raised edge.
 */
const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
const rug = product('rug', { anchorType: 'FLOOR', width: 1.5, depth: 1, height: 0.02, categorySlug: 'hali' });
const column: RoomStructure = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 4.5, z: 4.5, width: 0.4, depth: 0.4, rotationY: 0 };
const withRoom = (extra: Partial<RoomDocument>): RoomDocument => ({ ...flatRoom, ...extra });
const podium = (extra: Partial<RaisedArea> = {}): RaisedArea => ({ id: 'P', x: 3, z: 0, width: 3, depth: 6, elevation: 0.15, ...extra });

const item = (id: string, productId: string, x: number, z: number, y = 0): PlacedItem => ({
  ...hostItem(id, productId, { position: { x, y, z } }),
});
const pos = (id: string) => state().scene!.items.find((i) => i.id === id)!.position;
const codes = () => (state().validation?.issues ?? []).map((i) => i.code);

beforeEach(() => {
  state().setDragging(false);
});

// ---------------------------------------------------------------------------------------------------------------------
// Differential: no raised areas, byte-identical

/** The pre-change `settleOnFloor` for a FLOOR item (snap, clear clamp, `floorElevationAt`), test-local. */
function referenceSettle(room: RoomDocument, product_: typeof chair, position: { x: number; y: number; z: number }, snap: boolean, from: { x: number; z: number }) {
  const size = geometricSize(product_);
  const fp = { cx: position.x, cz: position.z, width: size.width, depth: size.depth, rotationY: 0 };
  const obstacles = (room.structures ?? []).map((s) => structureCorners(s));
  let { cx, cz } = fp;
  if (snap) {
    const s = snapFootprintToWalls(fp, room.floorPolygon, undefined, { openings: room.openings, y: position.y, height: size.height, heightMap: undefined }, structureFaces(room.structures ?? []));
    cx = s.cx;
    cz = s.cz;
  }
  const c = clampFootprintClear({ ...fp, cx, cz }, room.floorPolygon, { obstacles, from: { cx: from.x, cz: from.z } });
  return { x: c.cx, y: floorElevationAt(room, c.cx, c.cz), z: c.cz };
}

describe('differential: a room without raised areas behaves as before', () => {
  const room = withRoom({ structures: [column] });
  const targets: [number, number][] = [];
  for (let x = 0.1; x < 6; x += 0.53) for (let z = 0.1; z < 6; z += 0.61) targets.push([x, z]);

  it.each([true, false])('moveItem (settleOnFloor, row 1), snap=%s', (snap) => {
    for (const [x, z] of targets) {
      loadScene(sceneOf([item('c', 'chair', 2, 2)]), [chair], room);
      state().moveItem('c', { x, y: 0, z }, undefined, { snap });
      const want = referenceSettle(room, chair, { x, y: 0, z }, snap, { x: 2, z: 2 });
      const got = pos('c');
      expect([got.x, got.y, got.z]).toEqual([want.x, want.y, want.z]);
      expect(Object.is(got.y, 0)).toBe(true);
    }
  });

  it('moveItem differential with rotation, a rug, a lifted y and an opening', () => {
    const openRoom = withRoom({
      structures: [column],
      openings: [{ id: 'w', type: 'WINDOW', wallIndex: 0, offset: 1, width: 1.2, height: 1, sillHeight: 0.8 } as never],
    });
    for (const [prod, rot, y] of [[chair, 0.7, 0], [rug, 0, 0], [chair, Math.PI / 2, 0.3], [chair, 0, 0.5]] as const) {
      for (const [x, z] of targets.slice(0, 25)) {
        for (const snap of [true, false]) {
          loadScene(sceneOf([{ ...item('c', prod.id, 2, 2, y), rotationY: rot }]), [prod], openRoom);
          state().moveItem('c', { x, y, z }, undefined, { snap });
          const size = geometricSize(prod);
          const fp = { cx: x, cz: z, width: size.width, depth: size.depth, rotationY: rot };
          const obstacles = prod.id === 'rug' ? [] : (openRoom.structures ?? []).map((st) => structureCorners(st));
          let { cx, cz } = fp;
          if (snap) {
            const sn = snapFootprintToWalls(fp, openRoom.floorPolygon, undefined, { openings: openRoom.openings, y, height: size.height, heightMap: undefined }, structureFaces(openRoom.structures ?? []));
            cx = sn.cx;
            cz = sn.cz;
          }
          const c = clampFootprintClear({ ...fp, cx, cz }, openRoom.floorPolygon, { obstacles, from: { cx: 2, cz: 2 } });
          const got = pos('c');
          expect([got.x, got.z]).toEqual([c.cx, c.cz]);
          expect(got.y).toBe(0);
        }
      }
    }
  });

  it('a wall-mounted item is untouched by the floor rule', () => {
    const mirror = product('mirror', { anchorType: 'WALL', width: 0.5, depth: 0.1, height: 0.8 });
    loadScene(sceneOf([{ ...hostItem('m', 'mirror', { position: { x: 3, y: 1.4, z: 0.05 } }), anchor: 'WALL', wallIndex: 0 }]), [mirror], flatRoom);
    state().moveItem('m', { x: 3.5, y: 1.4, z: 0.05 });
    expect(pos('m').y).toBe(1.4);
  });

  it('addItem (row 6) keeps the dropped position and y 0', () => {
    for (const [x, z] of targets.slice(0, 40)) {
      loadScene(sceneOf([]), [chair], flatRoom);
      state().addItem(chair, { x, z });
      const p = state().scene!.items[0]!.position;
      expect([p.x, p.y, p.z]).toEqual([x, floorElevationAt(flatRoom, x, z), z]);
    }
  });

  it('buildPlacedItem (row 9) equals the old clamp plus floorElevationAt', () => {
    for (const [x, z] of targets) {
      const built = buildPlacedItem(room, sceneOf([]), chair, { position: { x, z }, rotationY: 0 });
      const size = geometricSize(chair);
      const c = clampFootprintClear({ cx: x, cz: z, width: size.width, depth: size.depth, rotationY: 0 }, room.floorPolygon, {
        obstacles: (room.structures ?? []).map((s) => structureCorners(s)),
      });
      expect([built.position.x, built.position.y, built.position.z]).toEqual([c.cx, floorElevationAt(room, c.cx, c.cz), c.cz]);
    }
  });

  it('replaceItem (row 5) and addBundle (row 7) stand on y 0', () => {
    loadScene(sceneOf([item('c', 'chair', 2, 2)]), [chair, rug], flatRoom);
    expect(state().replaceItem('c', rug).ok).toBe(true);
    expect(pos('c')).toEqual({ x: 2, y: 0, z: 2 });
    loadScene(sceneOf([]), [chair], flatRoom);
    const bundle = product('set', {
      isBundle: true,
      anchorType: 'FLOOR',
      bundleMembers: [{ offsetX: 0.4, offsetY: 0.1, offsetZ: 0, rotationDelta: 0, product: chair }],
    });
    expect(state().addBundle(bundle, { x: 2, z: 2 }).ok).toBe(true);
    expect(state().scene!.items[0]!.position.y).toBe(0.1);
  });

  it('a drag never produces a placement hint', () => {
    loadScene(sceneOf([item('c', 'chair', 2, 2)]), [chair], room);
    state().setDragging(true);
    state().moveItem('c', { x: 3, y: 0, z: 3 }, undefined, { snap: true });
    expect(state().placementHint).toBeNull();
    state().setDragging(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// A raised edge

const SEAT = 0.0005; // FLUSH_INSET

describe('a podium edge at x = 3 (3 .. 6 raised 0.15 m)', () => {
  const room = withRoom({ raisedAreas: [podium()] });
  const start = () => loadScene(sceneOf([item('c', 'chair', 2, 3)]), [chair], room);

  it('holds against the edge: pushed 1 cm, 10 cm and 20 cm into it the item stays on the floor, flush', () => {
    start();
    for (const x of [2.76, 2.85, 2.95, 3.2]) {
      state().moveItem('c', { x, y: 0, z: 3 });
      expect(pos('c').y).toBe(0);
      expect(pos('c').x).toBeCloseTo(2.75 - SEAT, 6);
      expect(codes()).not.toContain('STEP_STRADDLE');
    }
  });

  it('steps up when the footprint fits fully on the podium (STEPPED_UP), keeping the pointer position', () => {
    start();
    state().setDragging(true);
    state().moveItem('c', { x: 3.2, y: 0, z: 3 });
    expect(state().placementHint?.kind).toBe('magnet'); // held and made flush by the edge
    state().moveItem('c', { x: 3.5, y: 0, z: 3 });
    expect(pos('c')).toEqual({ x: 3.5, y: 0.15, z: 3 });
    expect(state().placementHint?.kind).toBe('stepped');
    state().setDragging(false);
    expect(state().placementHint).toBeNull();
    expect(codes()).not.toContain('STEP_STRADDLE');
  });

  it('steps back down the same way (STEPPED_DOWN)', () => {
    loadScene(sceneOf([item('c', 'chair', 4.5, 3, 0.15)]), [chair], room);
    state().moveItem('c', { x: 3.1, y: 0, z: 3 });
    expect(pos('c').y).toBe(0.15);
    expect(pos('c').x).toBeCloseTo(3.25 + SEAT, 6);
    state().moveItem('c', { x: 2.5, y: 0, z: 3 });
    expect(pos('c')).toEqual({ x: 2.5, y: 0, z: 3 });
  });

  it('never steps up when the podium is too small for the footprint (stays held)', () => {
    const small = withRoom({ raisedAreas: [podium({ x: 5.6, width: 0.4 })] });
    loadScene(sceneOf([item('c', 'chair', 4, 3)]), [chair], small);
    for (const x of [5.4, 5.7, 5.85]) {
      state().moveItem('c', { x, y: 0, z: 3 });
      expect(pos('c').y).toBe(0);
      expect(pos('c').x).toBeLessThanOrEqual(5.6 - 0.25 + 1e-6);
    }
  });

  it('hysteresis: a 1 cm sweep forth and back changes level exactly twice, only where the footprint fits fully', () => {
    start();
    const levels: number[] = [];
    const xs: number[] = [];
    for (let i = 0; i <= 200; i++) xs.push(2 + i * 0.01);
    for (let i = 199; i >= 0; i--) xs.push(2 + i * 0.01);
    for (const x of xs) {
      state().moveItem('c', { x: Math.round(x * 100) / 100, y: 0, z: 3 });
      levels.push(pos('c').y);
    }
    const changes = levels.flatMap((y, i) => (i > 0 && y !== levels[i - 1] ? [i] : []));
    expect(changes).toHaveLength(2);
    // Up at pointer 3.25 (footprint 3.00 .. 3.50), down at pointer 2.75 on the way back.
    expect(Math.round(xs[changes[0]!]! * 100)).toBe(325);
    expect(Math.round(xs[changes[1]!]! * 100)).toBe(275);
  });

  it('a drop within 3 cm is pulled flush to the edge (magnet) only when asked to snap', () => {
    start();
    state().setDragging(true);
    state().moveItem('c', { x: 2.73, y: 0, z: 3 }, undefined, { snap: true });
    expect(pos('c').x).toBeCloseTo(2.75 - SEAT, 6);
    expect(state().placementHint).toMatchObject({ kind: 'magnet', edge: { areaId: 'P' } });
    state().setDragging(false);
    start();
    state().moveItem('c', { x: 2.73, y: 0, z: 3 }, undefined, { snap: false });
    expect(pos('c').x).toBe(2.73);
  });

  it('the wall wins: the magnet never pulls an item off the wall it sits flush against', () => {
    // A 0.52 m strip between the wall (x = 0) and the riser (x = 0.52); the chair is 0.5 m wide.
    const strip = withRoom({ raisedAreas: [podium({ x: 0.52, width: 5.48 })] });
    loadScene(sceneOf([item('c', 'chair', 2, 3, 0)]), [chair], strip);
    state().moveItem('c', { x: 0.3, y: 0, z: 3 }, undefined, { snap: true });
    expect(pos('c').x).toBeCloseTo(0.25 + SEAT, 6);
    expect(pos('c').y).toBe(0);
  });

  it('new items: addItem lands on the podium, a small straddle slides to fit, a big one stays put (red state)', () => {
    loadScene(sceneOf([]), [chair], room);
    state().addItem(chair, { x: 4.5, z: 3 });
    expect(state().scene!.items[0]!.position).toEqual({ x: 4.5, y: 0.15, z: 3 });
    loadScene(sceneOf([]), [chair], room);
    state().addItem(chair, { x: 2.77, z: 3 });
    expect(state().scene!.items[0]!.position.x).toBeCloseTo(2.75 - SEAT, 6);
    expect(state().scene!.items[0]!.position.y).toBe(0);
    loadScene(sceneOf([]), [chair], room);
    state().addItem(chair, { x: 3.2, z: 3 });
    expect(state().scene!.items[0]!.position.x).toBe(3.2);
    expect(state().scene!.items[0]!.position.y).toBe(0); // held at the lower level; the validator shows STEP_STRADDLE
    expect(codes()).toContain('STEP_STRADDLE');
  });

  it('buildPlacedItem (a captured replacement) stands on the podium', () => {
    const built = buildPlacedItem(room, sceneOf([]), chair, { position: { x: 4.5, z: 3 }, rotationY: 0 });
    expect(built.position).toEqual({ x: 4.5, y: 0.15, z: 3 });
  });

  it('addBundle members stand on the level their footprint fits; replace keeps the podium', () => {
    loadScene(sceneOf([]), [chair], room);
    const bundle = product('set', {
      isBundle: true,
      anchorType: 'FLOOR',
      bundleMembers: [{ offsetX: 0, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: chair }],
    });
    expect(state().addBundle(bundle, { x: 4.5, z: 3 }).ok).toBe(true);
    expect(state().scene!.items[0]!.position.y).toBe(0.15);
    loadScene(sceneOf([item('c', 'chair', 4.5, 3, 0.15)]), [chair, rug], room);
    expect(state().replaceItem('c', rug).ok).toBe(true);
    expect(pos('c').y).toBe(0.15);
  });
});

describe('hint lifecycle and duplicates (raised room)', () => {
  const room = withRoom({ raisedAreas: [podium()] });
  const start = () => loadScene(sceneOf([item('c', 'chair', 2, 3)]), [chair], room);
  const drag = () => {
    start();
    state().setDragging(true);
    state().moveItem('c', { x: 3.2, y: 0, z: 3 });
    expect(state().placementHint?.kind).toBe('magnet');
  };

  it('is cleared on release, on cancel, on the next drag start and on load', () => {
    drag();
    state().setDragging(false);
    expect(state().placementHint).toBeNull();
    drag();
    useEditorStore.setState({ dragPointerId: 1 });
    state().cancelDrag();
    expect(state().placementHint).toBeNull();
    drag();
    state().setDragging(false);
    useEditorStore.setState({ placementHint: { kind: 'stepped', seq: 9 } });
    state().setDragging(true);
    expect(state().placementHint).toBeNull();
    state().setDragging(false);
    useEditorStore.setState({ placementHint: { kind: 'stepped', seq: 9 } });
    start();
    expect(state().placementHint).toBeNull();
  });

  it('hysteresis driven with setDragging(true): two level changes, one undo entry', () => {
    start();
    state().setDragging(true);
    const ys: number[] = [];
    const xs = [...Array.from({ length: 151 }, (_, i) => 2 + i * 0.01), ...Array.from({ length: 100 }, (_, i) => 3.49 - i * 0.01)];
    for (const x of xs) {
      state().moveItem('c', { x: Math.round(x * 100) / 100, y: 0, z: 3 });
      ys.push(pos('c').y);
    }
    state().setDragging(false);
    expect(ys.filter((y, i) => i > 0 && y !== ys[i - 1])).toHaveLength(2);
    expect(state().past.length).toBe(1);
  });

  it('a duplicate across the riser is a level-only call: it never slides back toward the original', () => {
    loadScene(sceneOf([item('c', 'chair', 2.2, 3)]), [chair], room);
    useEditorStore.setState({ placementLimit: null });
    const r = state().duplicateItem('c');
    expect(r.ok).toBe(true);
    const copy = state().scene!.items.find((i) => i.id !== 'c')!;
    expect(copy.position.x).not.toBeCloseTo(2.75 - SEAT, 6);
    expect(codes()).not.toContain('STEP_STRADDLE');
  });
});

describe('a ring (a lower middle) and its band', () => {
  const ring: RaisedArea = {
    id: 'R',
    x: 1,
    z: 1,
    width: 4,
    depth: 4,
    elevation: 0.15,
    polygon: [[1, 1], [5, 1], [5, 5], [1, 5]],
    holes: [[[2, 2], [2, 4], [4, 4], [4, 2]]],
  };
  const room = withRoom({ raisedAreas: [ring] });

  it('stands in the hole on the floor, on the band at the ring level, and is held at the hole edge', () => {
    loadScene(sceneOf([item('c', 'chair', 3, 3, 0)]), [chair], room);
    expect(codes()).not.toContain('STEP_STRADDLE');
    state().moveItem('c', { x: 1.5, y: 0, z: 3 }); // fully on the band (1 .. 2)
    expect(pos('c')).toEqual({ x: 1.5, y: 0.15, z: 3 });
    state().moveItem('c', { x: 1.9, y: 0, z: 3 }); // over the hole edge at x = 2
    expect(pos('c').y).toBe(0.15);
    expect(pos('c').x).toBeCloseTo(1.75 - SEAT, 6);
    state().moveItem('c', { x: 3, y: 0, z: 3 }); // fully in the hole again
    expect(pos('c')).toEqual({ x: 3, y: 0, z: 3 });
  });
});
