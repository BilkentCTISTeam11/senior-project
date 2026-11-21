/**
 * MOD-7 7a-5: the wall clearance for the footprint tolerance. A mapped product may be up to `MODULAR_FOOTPRINT_TOLERANCE`
 * larger than its module, and validation checks the product, so group placement keeps `MODULAR_WALL_CLEARANCE` off walls,
 * columns and interior walls (per member, in the member's own axes), with a plain-rectangle fallback for an exact niche.
 */
import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type Composition, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  MODULAR_FOOTPRINT_TOLERANCE,
  MODULAR_WALL_CLEARANCE,
  applyCompositionLayout,
  clampComposition,
  compositionBounds,
  compositionPlacementBounds,
  findCompositionSpot,
  moveComposition,
} from './compositions';
import { convexPolygonsOverlap } from './geometry';
import { structureCorners } from './structures';
import { validateScene } from './validation';
import { bagley, bagleyProducts, catalogOf, compositionOf, membersOf, moduleDef, revisionOf, sceneOf, straightModules } from './compositionTestKit';

const room = (extra: Partial<RoomDocument> = {}, w = 8, d = 8): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(w, d),
  ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...extra,
});
const catalog = catalogOf({ 1: bagley });
/** Every product the full tolerance (1 cm) wider AND deeper than its module: 5 mm past the module on each side. */
const grown = new Map(
  [...bagleyProducts()].map(([id, p]) => [id, { ...p, width: p.width + MODULAR_FOOTPRINT_TOLERANCE, depth: p.depth + MODULAR_FOOTPRINT_TOLERANCE }] as const),
);
const straight = (extra: Partial<Composition> = {}) =>
  compositionOf(straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat']), { position: { x: 4, z: 4 }, ...extra });
const placed = (comp: Composition, r: RoomDocument): SceneDocument =>
  applyCompositionLayout(sceneOf(membersOf(comp, bagley), [comp]), comp.id, bagley, r);
const blockCodes = (comp: Composition, r: RoomDocument) =>
  validateScene(r, placed(comp, r), grown, { modular: catalog })
    .issues.filter((i) => i.severity === 'BLOCK')
    .map((i) => i.code);
/** The group moved so its plain rectangle's min corner is at (x, z). */
const withMinAt = (comp: Composition, x: number, z: number): Composition => {
  const rect = compositionBounds(comp, bagley)!.rect;
  return moveComposition(comp, bagley, { dx: x - rect.minX, dz: z - rect.minZ });
};

describe('MOD-7 7a-5 wall clearance', () => {
  it('the clearance is half the footprint tolerance; the padded bounds grow every member box in its own axes', () => {
    expect(MODULAR_WALL_CLEARANCE).toBeCloseTo(0.005, 12);
    const comp = straight({ rotationY: Math.PI / 4 });
    const plain = compositionBounds(comp, bagley)!;
    const padded = compositionBounds(comp, bagley, { pad: MODULAR_WALL_CLEARANCE })!;
    for (const [id, box] of plain.members) {
      const grownBox = padded.members.get(id)!;
      expect(grownBox.cx).toBe(box.cx);
      expect(grownBox.width).toBeCloseTo(box.width + 2 * MODULAR_WALL_CLEARANCE, 12);
      expect(grownBox.depth).toBeCloseTo(box.depth + 2 * MODULAR_WALL_CLEARANCE, 12);
    }
    // At 45° a box grown by p in its own axes reaches p·√2 farther along x and z.
    expect(plain.rect.minX - padded.rect.minX).toBeCloseTo(MODULAR_WALL_CLEARANCE * Math.SQRT2, 9);
    expect(compositionPlacementBounds(comp, bagley, room().floorPolygon)!.pad).toBe(MODULAR_WALL_CLEARANCE);
  });

  it('a group flush to a wall on its module footprints is a ROOM_BOUNDARY BLOCK with 1 cm larger products (the bug)', () => {
    const r = room();
    expect(blockCodes(withMinAt(straight(), 0, 3), r)).toContain('ROOM_BOUNDARY');
  });

  it('a group snapped into a corner stands 5 mm off both walls and validates without ROOM_BOUNDARY', () => {
    const r = room();
    const out = clampComposition(withMinAt(straight(), 0.05, 0.04), bagley, r);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const rect = compositionBounds(out.comp, bagley)!.rect;
    expect(rect.minX).toBeGreaterThanOrEqual(MODULAR_WALL_CLEARANCE - 1e-9);
    expect(rect.minX).toBeLessThan(MODULAR_WALL_CLEARANCE + 0.002);
    expect(rect.minZ).toBeGreaterThanOrEqual(MODULAR_WALL_CLEARANCE - 1e-9);
    expect(rect.minZ).toBeLessThan(MODULAR_WALL_CLEARANCE + 0.002);
    expect(blockCodes(out.comp, r)).not.toContain('ROOM_BOUNDARY');
    // `snap: false` (rotate, remove-module) also keeps the clearance: a flush group moves 5 mm inward once.
    const kept = clampComposition(withMinAt(straight(), 0, 3), bagley, r, undefined, { snap: false });
    expect(kept.ok && compositionBounds(kept.comp, bagley)!.rect.minX).toBeCloseTo(MODULAR_WALL_CLEARANCE, 9);
  });

  it('a new group placed into a corner by findCompositionSpot validates without ROOM_BOUNDARY', () => {
    const r = room();
    const comp = straight();
    const plain = compositionBounds(comp, bagley)!.rect;
    // Start where the PLAIN rectangle would sit flush in the corner.
    const start = { x: (plain.maxX - plain.minX) / 2, z: (plain.maxZ - plain.minZ) / 2 };
    const spot = findCompositionSpot(sceneOf([]), r, comp, bagley, grown, start);
    expect(spot.ok).toBe(true);
    if (!spot.ok) return;
    const at = moveComposition(comp, bagley, { dx: spot.position.x - comp.position.x, dz: spot.position.z - comp.position.z });
    const rect = compositionBounds(at, bagley)!.rect;
    expect(rect.minX).toBeGreaterThanOrEqual(MODULAR_WALL_CLEARANCE - 1e-9);
    expect(rect.minZ).toBeGreaterThanOrEqual(MODULAR_WALL_CLEARANCE - 1e-9);
    expect(blockCodes(at, r)).not.toContain('ROOM_BOUNDARY');
  });

  it('a 45°-rotated group clamped against a wall validates without ROOM_BOUNDARY', () => {
    const r = room();
    const comp = straight({ rotationY: Math.PI / 4 });
    const out = clampComposition(withMinAt(comp, -0.3, 2), bagley, r);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const padded = compositionBounds(out.comp, bagley, { pad: MODULAR_WALL_CLEARANCE })!.rect;
    expect(padded.minX).toBeGreaterThanOrEqual(-1e-9);
    expect(blockCodes(out.comp, r)).not.toContain('ROOM_BOUNDARY');
  });

  it('a group pushed into a column stops 5 mm off it; one already flush to it stays clear on its plain rectangle', () => {
    const comp = straight();
    const plain = compositionBounds(comp, bagley)!.rect;
    const column = { id: 'col', kind: 'COLUMN' as const, shape: 'RECT' as const, x: plain.maxX + 0.25, z: 4, width: 0.4, depth: 0.4, rotationY: 0 };
    const face = column.x - 0.2;
    const r = room({ structures: [column] });
    const obstacles = [structureCorners(column)];
    // 5 cm off the column, pushed 10 cm into it: stops the clearance short of the face, and validates.
    const out = clampComposition(moveComposition(comp, bagley, { dx: 0.1, dz: 0 }), bagley, r, { obstacles, from: comp });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const rect = compositionBounds(out.comp, bagley)!.rect;
    expect(rect.maxX).toBeLessThanOrEqual(face - MODULAR_WALL_CLEARANCE + 1e-6);
    expect(rect.maxX).toBeGreaterThan(face - MODULAR_WALL_CLEARANCE - 0.002);
    expect(blockCodes(out.comp, r)).not.toContain('STRUCTURE_COLLISION');
    // Flush to the face (placed before the clearance) and pushed 5 cm into it: the plain rectangle keeps the avoidance.
    const flush = moveComposition(comp, bagley, { dx: 0.05, dz: 0 });
    const again = clampComposition(moveComposition(flush, bagley, { dx: 0.05, dz: 0 }), bagley, r, { obstacles, from: flush });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    const after = compositionBounds(again.comp, bagley)!;
    expect(after.rect.maxX).toBeLessThanOrEqual(face + 1e-6);
    for (const box of after.members.values()) expect(convexPolygonsOverlap(box.corners, obstacles[0]!)).toBe(false);
  });

  it('a group flush to an interior wall slides along it (collide and slide), never jumping across', () => {
    const comp = straight();
    const plain = compositionBounds(comp, bagley)!.rect;
    const width = plain.maxX - plain.minX;
    // A thin interior wall whose left face touches the group's plain rectangle (placed before the clearance).
    const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: plain.maxX + 0.05, z: 4, width: 0.1, depth: 7, rotationY: 0 };
    const r = room({ structures: [wall] }, 12, 8);
    const obstacles = [structureCorners(wall)];
    // Pushed far enough into the wall that its far side is the nearer free spot (rule 3 would jump there), and down 0.3 m.
    const dx = 0.6 * width + 0.06;
    const out = clampComposition(moveComposition(comp, bagley, { dx, dz: 0.3 }), bagley, r, { obstacles, from: comp });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const rect = compositionBounds(out.comp, bagley)!.rect;
    expect(rect.maxX).toBeLessThanOrEqual(wall.x - 0.05 + 1e-6);
    expect(rect.maxX).toBeGreaterThan(wall.x - 0.05 - 0.002);
    // It slid along the face: the z part of the move is kept.
    expect(out.comp.position.z).toBeCloseTo(comp.position.z + 0.3, 3);
  });

  it('a non-moving group over a column with a 30° ottoman (padded centre differs) stays exactly where it is', () => {
    const rev = revisionOf([...bagley.modules, moduleDef('footrest', 'OTTOMAN', 0.93, 0.93)], { presets: bagley.presets });
    const base = compositionOf(
      [...straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat']), { itemId: 'o1', moduleKey: 'footrest', pose: { x: 1, z: 1.3, rotationY: Math.PI / 6 } }],
      { position: { x: 4, z: 4 } },
    );
    const plain = compositionBounds(base, rev)!.rect;
    const padded = compositionBounds(base, rev, { pad: MODULAR_WALL_CLEARANCE })!.rect;
    // The precondition: the grown rectangle's centre is not the plain one's.
    expect(Math.abs((padded.minZ + padded.maxZ) / 2 - (plain.minZ + plain.maxZ) / 2)).toBeGreaterThan(1e-5);
    // 5 cm from the left wall (inside the snap distance) and over a column (an older design).
    const comp = moveComposition(base, rev, { dx: 0.05 - plain.minX, dz: 0 });
    const at = compositionBounds(comp, rev)!.rect;
    const column = { id: 'col', kind: 'COLUMN' as const, shape: 'RECT' as const, x: (at.minX + at.maxX) / 2, z: (at.minZ + at.maxZ) / 2, width: 0.3, depth: 0.3, rotationY: 0 };
    const r = room({ structures: [column] });
    expect(clampComposition(comp, rev, r, { obstacles: [structureCorners(column)], from: comp })).toEqual({ ok: true, comp });
  });

  it('a group that exactly fits a niche falls back to the plain rectangle', () => {
    const comp = straight();
    const plain = compositionBounds(comp, bagley)!.rect;
    const w = plain.maxX - plain.minX;
    const niche = room({}, w, 3);
    expect(compositionPlacementBounds(comp, bagley, niche.floorPolygon)!.pad).toBe(0);
    const out = clampComposition(withMinAt(comp, 0.001, 1), bagley, niche);
    expect(out.ok).toBe(true);
    if (out.ok) {
      const rect = compositionBounds(out.comp, bagley)!.rect;
      expect(rect.minX).toBeGreaterThanOrEqual(-1e-6);
      expect(rect.maxX).toBeLessThanOrEqual(w + 1e-6);
    }
  });
});
