import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import { rectangularRoomPolygon, type Composition, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  applyCompositionLayout,
  clampComposition,
  compositionBounds,
  compositionIssues,
  findCompositionSpot,
  MODULAR_WALL_CLEARANCE,
  moveComposition,
  rederiveCompositionY,
  rotateComposition,
} from './compositions';
import { convexPolygonsOverlap, footprintCorners } from './geometry';
import { structureCorners } from './structures';
import { bagley, bagleyProducts, catalogOf, compositionOf, membersOf, sceneOf } from './compositionTestKit';

const room = (extra: Partial<RoomDocument> = {}, w = 8, d = 8): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(w, d),
  ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...extra,
});
const L = (extra: Partial<Composition> = {}) =>
  compositionOf(
    [
      { itemId: 'm0', moduleKey: 'laf-sofa' },
      { itemId: 'm1', moduleKey: 'corner', attach: { toItemId: 'm0', toConnector: 'r', connector: 'l' } },
      { itemId: 'm2', moduleKey: 'raf-loveseat', attach: { toItemId: 'm1', toConnector: 'f', connector: 'l' } },
    ],
    { position: { x: 4, z: 4 }, ...extra },
  );
const catalog = catalogOf({ 1: bagley });
const codes = (scene: SceneDocument, r: RoomDocument) => compositionIssues(scene, catalog, undefined, { room: r }).map((i) => i.code);
const sceneFor = (comp: Composition, guests: PlacedItem[] = []) => sceneOf([...membersOf(comp, bagley), ...guests], [comp]);
const floorItem = (id: string, productId: string, x: number, z: number): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});
const guestOn = (host: string, x: number, z: number): PlacedItem => ({
  id: 'g1', productId: 'lamp', variantId: null, assetVersion: 1, position: { x, y: 0.9, z }, rotationY: 0.2,
  anchor: 'SURFACE', origin: 'MANUAL', parentItemId: host,
});

describe('MOD-3b group helpers', () => {
  it('move and rotate keep the layout consistent (no LAYOUT_MISMATCH)', () => {
    const r = room();
    let comp = L();
    for (const next of [moveComposition(comp, bagley, { dx: 0.7, dz: -0.4 }), rotateComposition(comp, bagley, 0.9), rotateComposition(comp, bagley, Math.PI / 2)]) {
      const placed = applyCompositionLayout(sceneFor(comp), comp.id, bagley, r);
      const scene = applyCompositionLayout({ ...placed, compositions: [next] }, next.id, bagley, r);
      expect(codes(scene, r)).not.toContain('COMPOSITION_LAYOUT_MISMATCH');
    }
    comp = rotateComposition(comp, bagley, 1);
    const before = compositionBounds(L(), bagley)!.rect;
    const after = compositionBounds(comp, bagley)!.rect;
    // The pivot is the old bounds centre: the rotated group is still centred on it up to the changed extent of the rectangle.
    expect(Math.abs((before.minX + before.maxX) / 2 - (after.minX + after.maxX) / 2)).toBeLessThan(1);
    expect(comp.rotationY).toBeCloseTo(1);
  });

  it('turns are exactly invertible: four quarter turns and +θ then −θ', () => {
    const comp = L({ position: { x: 3.3, z: 2.9 }, rotationY: 0.4 });
    let quarter = comp;
    for (let i = 0; i < 4; i++) quarter = rotateComposition(quarter, bagley, Math.PI / 2);
    const theta = (15 * Math.PI) / 180;
    const back = rotateComposition(rotateComposition(comp, bagley, theta), bagley, -theta);
    for (const out of [quarter, back]) {
      expect(out.position.x).toBeCloseTo(comp.position.x, 9);
      expect(out.position.z).toBeCloseTo(comp.position.z, 9);
      expect(out.rotationY).toBeCloseTo(comp.rotationY, 9);
    }
  });

  it('clamps against a wall and snaps to a column', () => {
    const r = room();
    const wide = clampComposition(L({ position: { x: 7.9, z: 4 } }), bagley, r);
    expect(wide.ok).toBe(true);
    if (wide.ok) expect(compositionBounds(wide.comp, bagley)!.rect.maxX).toBeLessThanOrEqual(8 + 1e-6);
    const wall = clampComposition(L({ position: { x: 0.2, z: 4 } }), bagley, r);
    expect(wall.ok && compositionBounds(wall.comp, bagley)!.rect.minX).toBeGreaterThanOrEqual(-1e-6);

    const rect = compositionBounds(L(), bagley)!.rect;
    const column = { id: 's1', kind: 'COLUMN' as const, shape: 'RECT' as const, x: rect.maxX + 0.25, z: 4, width: 0.4, depth: 0.4, rotationY: 0 };
    const withColumn = room({ structures: [column] });
    const snapped = clampComposition(L(), bagley, withColumn);
    expect(snapped.ok).toBe(true);
    // MOD-7 7a-5: the group stops the wall clearance (5 mm) short of the column face.
    if (snapped.ok) expect(compositionBounds(snapped.comp, bagley)!.rect.maxX).toBeCloseTo(column.x - 0.2 - MODULAR_WALL_CLEARANCE, 3);
    expect(clampComposition(L(), bagley, room({}, 1, 1))).toEqual({ ok: false, reason: 'outside' });
  });

  it('task 64: with `avoid` the group stops at an interior wall; without it, nothing changes', () => {
    const rect = compositionBounds(L(), bagley)!.rect;
    const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 4, z: rect.maxZ + 1, width: 7, depth: 0.1, rotationY: 0 };
    const r = room({ structures: [wall] });
    const obstacles = [structureCorners(wall)];
    const moved = L({ position: { x: 4, z: 4 + 2.5 } });
    const stopped = clampComposition(moved, bagley, r, { obstacles, from: L() });
    expect(stopped.ok && compositionBounds(stopped.comp, bagley)!.rect.maxZ).toBeLessThanOrEqual(wall.z - 0.05 + 1e-6);
    // Plain clamp: through the wall (the room only holds it inside the floor).
    const plain = clampComposition(moved, bagley, r);
    expect(plain.ok && compositionBounds(plain.comp, bagley)!.rect.maxZ).toBeGreaterThan(wall.z + 0.05);
    // Not moving and already overlapping a structure (an older design): returned as it is.
    const over = L({ position: { x: 4, z: rect.maxZ + 1 - (rect.maxZ - 4) } });
    const legacy = clampComposition(over, bagley, room({ structures: [{ ...wall, z: 4 }] }), { obstacles: [structureCorners({ ...wall, z: 4 })], from: over });
    expect(legacy).toEqual({ ok: true, comp: over });
  });

  it('task 64: an L-shaped group wrapped around a column does not jump when nudged 1 cm', () => {
    // The L's bounding rectangle covers the notch where the column stands; no member touches it.
    const column = { id: 'col', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 4, z: 5.3, width: 0.4, depth: 0.4, rotationY: 0 };
    const r = room({ structures: [column] });
    const obstacles = [structureCorners(column)];
    const start = L();
    const rect = compositionBounds(start, bagley)!;
    expect(convexPolygonsOverlap([[rect.rect.minX, rect.rect.minZ], [rect.rect.maxX, rect.rect.minZ], [rect.rect.maxX, rect.rect.maxZ], [rect.rect.minX, rect.rect.maxZ]], obstacles[0]!)).toBe(true);
    for (const member of rect.members.values()) expect(convexPolygonsOverlap(member.corners, obstacles[0]!)).toBe(false);
    const nudged = clampComposition(L({ position: { x: 4.01, z: 4 } }), bagley, r, { obstacles, from: start });
    expect(nudged.ok).toBe(true);
    if (nudged.ok) {
      expect(nudged.comp.position.x).toBeCloseTo(4.01, 6);
      expect(nudged.comp.position.z).toBeCloseTo(4, 6);
    }
    // A move that does not move: returned as it is.
    expect(clampComposition(start, bagley, r, { obstacles, from: start })).toEqual({ ok: true, comp: start });
  });

  it('a group that fits and is clear of every wall (> 0.12 m) comes back unmoved', () => {
    const comp = L();
    const out = clampComposition(comp, bagley, room());
    expect(out).toEqual({ ok: true, comp });
  });

  it('MOD-FIX-01 C: `snap: false` leaves a fitting group near a wall unmoved; the default still snaps', () => {
    const r = room();
    const start = L();
    const rect = compositionBounds(start, bagley)!.rect;
    // 5 cm from the left wall: inside the 0.12 m snap distance.
    const near = L({ position: { x: start.position.x - rect.minX + 0.05, z: 4 } });
    expect(compositionBounds(near, bagley)!.rect.minX).toBeCloseTo(0.05, 9);
    expect(clampComposition(near, bagley, r, undefined, { snap: false })).toEqual({ ok: true, comp: near });
    const snapped = clampComposition(near, bagley, r);
    expect(snapped.ok).toBe(true);
    // Snapped against the wall (the snap leaves its own sub-millimetre gap), not left 5 cm off it. MOD-7 7a-5: plus the
    // 5 mm wall clearance.
    if (snapped.ok) {
      expect(compositionBounds(snapped.comp, bagley)!.rect.minX).toBeGreaterThanOrEqual(MODULAR_WALL_CLEARANCE - 1e-9);
      expect(compositionBounds(snapped.comp, bagley)!.rect.minX).toBeLessThan(MODULAR_WALL_CLEARANCE + 0.002);
    }
    expect(clampComposition(near, bagley, r, undefined, { snap: true })).toEqual(snapped);
  });

  it('MOD-FIX-01 C: `snap: false` still clamps a group that sticks out, and reports one that cannot fit', () => {
    const r = room();
    const out = clampComposition(L({ position: { x: 7.9, z: 4 } }), bagley, r, undefined, { snap: false });
    expect(out.ok).toBe(true);
    if (out.ok) {
      const rect = compositionBounds(out.comp, bagley)!.rect;
      expect(rect.maxX).toBeLessThanOrEqual(8 + 1e-6);
      expect(rect.minX).toBeGreaterThanOrEqual(-1e-6);
    }
    expect(clampComposition(L(), bagley, room({}, 1, 1), undefined, { snap: false })).toEqual({ ok: false, reason: 'outside' });
  });

  it('a group on a raised-area edge is COMPOSITION_UNEVEN_FLOOR', () => {
    const comp = L();
    const rect = compositionBounds(comp, bagley)!.rect;
    const r = room({ raisedAreas: [{ id: 'a', x: (rect.minX + rect.maxX) / 2, z: 0, width: 4, depth: 8, elevation: 0.2 }] });
    expect(codes(applyCompositionLayout(sceneFor(comp), comp.id, bagley, r), r)).toContain('COMPOSITION_UNEVEN_FLOOR');
  });

  it('guests follow a move and a rotation, riding the host', () => {
    const r = room();
    const comp = L();
    const scene = sceneFor(comp, [guestOn('m0', 3.6, 3.9)]);
    const host = scene.items.find((i) => i.id === 'm0')!;
    const g0 = scene.items.find((i) => i.id === 'g1')!;
    const local = (s: SceneDocument) => {
      const h = s.items.find((i) => i.id === 'm0')!;
      const g = s.items.find((i) => i.id === 'g1')!;
      const dx = g.position.x - h.position.x;
      const dz = g.position.z - h.position.z;
      const c = Math.cos(h.rotationY);
      const sn = Math.sin(h.rotationY);
      return { x: dx * c - dz * sn, z: dx * sn + dz * c, turn: g.rotationY - h.rotationY };
    };
    const base = local(scene);
    const moved = moveComposition(comp, bagley, { dx: 1, dz: 0.5 });
    const afterMove = applyCompositionLayout({ ...scene, compositions: [moved] }, comp.id, bagley, r);
    expect(afterMove.items.find((i) => i.id === 'g1')!.position.x).toBeCloseTo(g0.position.x + 1, 6);
    expect(afterMove.items.find((i) => i.id === 'g1')!.position.z).toBeCloseTo(g0.position.z + 0.5, 6);
    const turned = rotateComposition(comp, bagley, 0.8);
    const afterTurn = applyCompositionLayout({ ...scene, compositions: [turned] }, comp.id, bagley, r);
    const l2 = local(afterTurn);
    expect(l2.x).toBeCloseTo(base.x, 6);
    expect(l2.z).toBeCloseTo(base.z, 6);
    expect(l2.turn).toBeCloseTo(base.turn, 6);
    expect(afterTurn.items.find((i) => i.id === 'm0')!.rotationY).not.toBe(host.rotationY);
  });

  it('applyCompositionLayout writes y from the raised area', () => {
    const comp = L();
    const r = room({ raisedAreas: [{ id: 'a', x: 0, z: 0, width: 8, depth: 8, elevation: 0.15 }] });
    const out = applyCompositionLayout(sceneFor(comp, [guestOn('m0', 3.6, 3.9)]), comp.id, bagley, r);
    expect(out.items.filter((i) => i.compositionId).every((i) => i.position.y === 0.15)).toBe(true);
    expect(out.items.find((i) => i.id === 'g1')!.position.y).toBeCloseTo(1.05);
  });

  it('rederiveCompositionY leaves x/z and rotation untouched', () => {
    const comp = L();
    const scene = sceneFor(comp, [guestOn('m1', 4.2, 4.5)]);
    const r = room({ raisedAreas: [{ id: 'a', x: 0, z: 0, width: 8, depth: 8, elevation: 0.3 }] });
    const out = rederiveCompositionY(scene, r);
    scene.items.forEach((item, i) => {
      expect(out.items[i]!.position.x).toBe(item.position.x);
      expect(out.items[i]!.position.z).toBe(item.position.z);
      expect(out.items[i]!.rotationY).toBe(item.rotationY);
    });
    expect(out.items.find((i) => i.id === 'm0')!.position.y).toBe(0.3);
    expect(rederiveCompositionY(scene, room())).toBe(scene);
  });

  it('findCompositionSpot finds a gap that is clear of the blocker, inside the room', () => {
    const comp = L();
    const r = room();
    const blocker = floorItem('b', 'blocker', 4, 4);
    const all = new Map([...bagleyProducts(), ['blocker', { productId: 'blocker', width: 2, depth: 2, height: 1, anchorType: 'FLOOR' as const }]]);
    const spot = findCompositionSpot(sceneOf([blocker]), r, comp, bagley, all, { x: 4, z: 4 });
    expect(spot.ok).toBe(true);
    if (!spot.ok) return;
    const placed = moveComposition(comp, bagley, { dx: spot.position.x - comp.position.x, dz: spot.position.z - comp.position.z });
    const bounds = compositionBounds(placed, bagley)!;
    expect(bounds.rect.minX).toBeGreaterThanOrEqual(-1e-6);
    expect(bounds.rect.maxX).toBeLessThanOrEqual(8 + 1e-6);
    expect(bounds.rect.minZ).toBeGreaterThanOrEqual(-1e-6);
    expect(bounds.rect.maxZ).toBeLessThanOrEqual(8 + 1e-6);
    for (const box of bounds.members.values())
      expect(convexPolygonsOverlap(box.corners, footprintCorners({ cx: 4, cz: 4, width: 2, depth: 2, rotationY: 0 }))).toBe(false);
    // An empty room gives the start itself.
    const free = findCompositionSpot(sceneOf([]), r, comp, bagley, all, { x: 4, z: 4 });
    expect(free.ok).toBe(true);
    if (free.ok) {
      const rect = compositionBounds(moveComposition(comp, bagley, { dx: free.position.x - comp.position.x, dz: free.position.z - comp.position.z }), bagley)!.rect;
      expect((rect.minX + rect.maxX) / 2).toBeCloseTo(4, 9);
      expect((rect.minZ + rect.maxZ) / 2).toBeCloseTo(4, 9);
    }
  });

  it('findCompositionSpot refuses a full room, ignores items of unknown size, and stays fast in a cluttered large room', () => {
    const comp = L();
    const sized = (w: number) => new Map([...bagleyProducts(), ['blocker', { productId: 'blocker', width: w, depth: w, height: 1, anchorType: 'FLOOR' as const }]]);
    expect(findCompositionSpot(sceneOf([floorItem('b', 'blocker', 4, 4)]), room(), comp, bagley, sized(7.9), { x: 4, z: 4 })).toEqual({ ok: false });
    // Unknown dims: the item is not avoided, so the start itself is free.
    const unknown = findCompositionSpot(sceneOf([floorItem('b', 'mystery', 4, 4)]), room(), comp, bagley, bagleyProducts(), { x: 4, z: 4 });
    expect(unknown.ok).toBe(true);
    // 60 × 60 m with 400 blockers everywhere: the capped search ends quickly.
    const big = room({}, 60, 60);
    const items = Array.from({ length: 400 }, (_, i) => floorItem(`c${i}`, 'blocker', 1 + (i % 20) * 3, 1 + Math.floor(i / 20) * 3));
    const t0 = Date.now();
    const out = findCompositionSpot(sceneOf(items), big, comp, bagley, sized(3.2), { x: 30, z: 30 });
    expect(out).toEqual({ ok: false });
    expect(Date.now() - t0).toBeLessThan(perfBudget(2000));
  });
});
