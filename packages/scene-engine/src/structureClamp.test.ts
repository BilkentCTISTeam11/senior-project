import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import {
  type RoomDocument,
  type RoomStructure,
  type SceneDocument,
  type Vec2,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import {
  clampFootprintToPolygon,
  convexPolygonsOverlap,
  footprintCorners,
  footprintInsidePolygon,
  type Footprint,
} from './geometry';
import { wallsOf } from './polygon';
import { SNAP_INSET } from './snap';
import { blockedWallSpans, clampFootprintClear } from './structureClamp';
import { interiorWallFromAttachment, structureCorners } from './structures';
import { type ProductDims, validateScene } from './validation';

const room = (structures: RoomStructure[], polygon: Vec2[] = rectangularRoomPolygon(6, 4)): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: polygon,
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures,
});

const structure = (patch: Partial<RoomStructure> & { id: string }): RoomStructure => ({
  kind: 'WALL',
  shape: 'RECT',
  x: 3,
  z: 2,
  width: 2,
  depth: 0.1,
  rotationY: 0,
  ...patch,
});

const chairDims: ProductDims = { productId: 'chair', width: 0.6, depth: 0.6, height: 0.9, anchorType: 'FLOOR' };
const products = new Map<string, ProductDims>([['chair', chairDims]]);

const sceneWith = (cx: number, cz: number, rotationY = 0): SceneDocument =>
  ({
    schemaVersion: 1,
    roomId: 'r',
    items: [
      {
        id: 'i',
        productId: 'chair',
        variantId: null,
        assetVersion: 1,
        position: { x: cx, y: 0, z: cz },
        rotationY,
        anchor: 'FLOOR',
        origin: 'MANUAL',
      },
    ],
    floor: { key: 'oak' },
    defaultWall: { key: 'white' },
    walls: [],
    lighting: { mode: 'DAY', fixtureItemId: null },
  }) as unknown as SceneDocument;

const hasStructureCollision = (r: RoomDocument, cx: number, cz: number, rotationY = 0) =>
  validateScene(r, sceneWith(cx, cz, rotationY), products, { skipWalkway: true }).issues.some(
    (i) => i.code === 'STRUCTURE_COLLISION',
  );

const chair = (cx: number, cz: number, rotationY = 0): Footprint => ({ cx, cz, width: 0.6, depth: 0.6, rotationY });
const outlines = (r: RoomDocument) => (r.structures ?? []).map((s) => structureCorners(s));
const polygon6x4 = rectangularRoomPolygon(6, 4);
const clamp = (r: RoomDocument, fp: Footprint, from?: { cx: number; cz: number }) =>
  clampFootprintClear(fp, r.floorPolygon, { obstacles: outlines(r), from });
const clear = (r: RoomDocument, c: { cx: number; cz: number }, rotationY = 0) =>
  footprintInsidePolygon(footprintCorners(chair(c.cx, c.cz, rotationY)), r.floorPolygon) &&
  outlines(r).every((o) => !convexPolygonsOverlap(footprintCorners(chair(c.cx, c.cz, rotationY)), o));

describe('clampFootprintClear', () => {
  const wallRoom = room([structure({ id: 'w' })]); // x 2..4, z 1.95..2.05

  it('returns a free target unchanged', () => {
    expect(clamp(wallRoom, chair(1, 1), { cx: 1, cz: 0.9 })).toEqual({ cx: 1, cz: 1 });
    expect(clamp(wallRoom, chair(1, 1))).toEqual({ cx: 1, cz: 1 });
  });

  it('delegates to the room clamp when there is nothing to avoid', () => {
    const fp = chair(7, 1);
    expect(clampFootprintClear(fp, polygon6x4, { from: { cx: 5, cz: 1 } })).toEqual(clampFootprintToPolygon(fp, polygon6x4));
  });

  it('stops flush at the face of an interior wall on the side it came from, with no STRUCTURE_COLLISION', () => {
    const result = clamp(wallRoom, chair(3, 2), { cx: 3, cz: 1 });
    expect(result.cx).toBeCloseTo(3, 9);
    expect(result.cz).toBeCloseTo(1.95 - 0.3 - SNAP_INSET, 6);
    expect(hasStructureCollision(wallRoom, result.cx, result.cz)).toBe(false);
    // From the north side it stops on the north face.
    const north = clamp(wallRoom, chair(3, 2), { cx: 3, cz: 3 });
    expect(north.cz).toBeCloseTo(2.05 + 0.3 + SNAP_INSET, 6);
    expect(hasStructureCollision(wallRoom, north.cx, north.cz)).toBe(false);
  });

  it('slides along the face while the pointer keeps moving along the wall', () => {
    const rest = 1.95 - 0.3 - SNAP_INSET;
    let from = { cx: 2.5, cz: rest };
    for (const x of [2.7, 3, 3.3, 3.6]) {
      from = clamp(wallRoom, chair(x, 2.0), from);
      expect(from.cx).toBeCloseTo(x, 9);
      expect(from.cz).toBeCloseTo(rest, 9);
    }
  });

  it('stays on the from side while the footprint still overlaps, and crosses only when the target is fully free', () => {
    const rest = 1.95 - 0.3 - SNAP_INSET;
    // Pointer 0.2 m past the wall's centre line: the footprint (z 1.9..2.5) still overlaps the 10 cm wall.
    const stay = clamp(wallRoom, chair(3, 2.2), { cx: 3, cz: 1.4 });
    expect(stay.cz).toBeCloseTo(rest, 6);
    // Pointer at z = 2.4: the footprint (z 2.1..2.7) is clear on the far side: the item goes there as is.
    expect(clamp(wallRoom, chair(3, 2.4), { cx: 3, cz: 1.4 })).toEqual({ cx: 3, cz: 2.4 });
  });

  it('never tunnels through a wall within one big pointer jump', () => {
    // Jump from z = 1.4 to z = 2.0 in one go, no intermediate frames: lands on the near face, not the far one.
    const result = clamp(wallRoom, chair(3, 2.0), { cx: 3, cz: 1.4 });
    expect(result.cz).toBeLessThan(1.95);
  });

  it('touches both walls at a corner between a room wall and an interior wall', () => {
    // Interior wall square to room wall 0 (z = 0) at x = 3, running z 0..1.2.
    const attached = interiorWallFromAttachment(polygon6x4, { wallIndex: 0, offset: 3 }, { length: 1.2, thickness: 0.1 }, 'a')!;
    const r = room([attached]);
    // Right of the wall (x 3..3.05 face at 3.05), pointer pushed into the corner and past it.
    const result = clamp(r, chair(2.9, -0.2), { cx: 3.6, cz: 0.9 });
    expect(clear(r, result)).toBe(true);
    expect(hasStructureCollision(r, result.cx, result.cz)).toBe(false);
    expect(result.cx).toBeGreaterThanOrEqual(3.05 + 0.3 - 1e-6);
    expect(result.cz).toBeCloseTo(0.3, 6);
    // Stable at the inside corner: same pointer again, from the result, gives the same result (no jitter between two faces).
    const again = clamp(r, chair(2.9, -0.2), result);
    expect(again.cx).toBeCloseTo(result.cx, 9);
    expect(again.cz).toBeCloseTo(result.cz, 9);
  });

  it('stops at the 24-gon outline of a round column', () => {
    const r = room([structure({ id: 'c', kind: 'COLUMN', shape: 'ROUND', width: 1, depth: 1 })]);
    for (const [fx, fz] of [[1.5, 2], [3, 0.8], [4.4, 3.3], [1.9, 3.1]] as const) {
      const result = clamp(r, chair(3, 2), { cx: fx, cz: fz });
      expect(clear(r, result)).toBe(true);
      expect(hasStructureCollision(r, result.cx, result.cz)).toBe(false);
      // Close to the column, not far away: the centre is within the footprint's reach of the outline.
      expect(Math.hypot(result.cx - 3, result.cz - 2)).toBeLessThan(0.5 + 0.43 + 0.01);
    }
  });

  it('keeps a rotated item clear of a rotated wall', () => {
    const r = room([structure({ id: 'w', rotationY: (15 * Math.PI) / 180, width: 3 })]);
    const rotation = (30 * Math.PI) / 180;
    for (const [fx, fz] of [[2.4, 1.2], [3.6, 2.9], [3, 1.2]] as const) {
      const fp = { ...chair(3, 2, rotation) };
      const result = clamp(r, fp, { cx: fx, cz: fz });
      expect(clear(r, result, rotation)).toBe(true);
      expect(hasStructureCollision(r, result.cx, result.cz, rotation)).toBe(false);
    }
  });

  it('takes the plain nearest position when `from` is inside a structure', () => {
    const inside = { cx: 3, cz: 2 };
    const withFrom = clamp(wallRoom, chair(3, 2.04), inside);
    const plain = clamp(wallRoom, chair(3, 2.04));
    expect(withFrom).toEqual(plain);
    expect(clear(wallRoom, plain)).toBe(true);
    // Nearest of the two faces to the target (z 2.04): the north one.
    expect(plain.cz).toBeGreaterThan(2);
  });

  it('leaves a legacy overlapping item unchanged when the target equals `from`', () => {
    const legacy = { cx: 3, cz: 2 };
    expect(clamp(wallRoom, chair(3, 2), legacy)).toEqual(legacy);
  });

  it('returns `from` when the room has no valid position at all', () => {
    const tiny = room([structure({ id: 'w', x: 0.5, z: 0.5, width: 1, depth: 0.5 })], rectangularRoomPolygon(1, 1));
    const from = { cx: 0.5, cz: 0.1 }; // itself outside the room: invalid
    expect(clamp(tiny, chair(0.5, 0.5), from)).toEqual(from);
  });

  it('never yields STRUCTURE_COLLISION over random structures, rooms and drags', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    let slides = 0;
    for (let n = 0; n < 150; n++) {
      const structures: RoomStructure[] = [];
      const count = 1 + Math.floor(rnd() * 5);
      for (let i = 0; i < count; i++) {
        const round = rnd() < 0.3;
        structures.push(
          structure({
            id: `s${i}`,
            kind: round || rnd() < 0.4 ? 'COLUMN' : 'WALL',
            shape: round ? 'ROUND' : 'RECT',
            x: 0.6 + rnd() * 4.8,
            z: 0.6 + rnd() * 2.8,
            width: round ? 0.3 + rnd() * 0.5 : 0.4 + rnd() * 1.6,
            depth: round ? 0.3 + rnd() * 0.5 : 0.1 + rnd() * 0.3,
            rotationY: rnd() * Math.PI,
          }),
        );
      }
      const r = room(structures);
      const rotation = rnd() * Math.PI * 2;
      const fromFp = chair(0.3 + rnd() * 5.4, 0.3 + rnd() * 3.4, rotation);
      const from = { cx: fromFp.cx, cz: fromFp.cz };
      const target = chair(-0.5 + rnd() * 7, -0.5 + rnd() * 5, rotation);
      const result = clamp(r, target, from);
      if (clear(r, from, rotation)) {
        slides++;
        expect(clear(r, result, rotation)).toBe(true);
        expect(hasStructureCollision(r, result.cx, result.cz, rotation)).toBe(false);
      }
      // Without `from` the nearest valid position is clear whenever one exists.
      const plain = clamp(r, target);
      if (clear(r, plain, rotation)) expect(hasStructureCollision(r, plain.cx, plain.cz, rotation)).toBe(false);
    }
    expect(slides).toBeGreaterThan(50);
  });

  it('slides past a wall end over many frames without a jump', () => {
    // The wall spans x 2..4. The pointer runs along z = 1.9 (inside the wall's 10 cm and the footprint's reach) from x = 2.5 to 5.5.
    const step = 0.1;
    const rest = 1.95 - 0.3 - SNAP_INSET;
    let from = { cx: 2.5, cz: 1.4 };
    let previous = from;
    let crossed = false;
    let slid = 0;
    for (let x = 2.5; x <= 5.5001; x += step) {
      const result = clamp(wallRoom, chair(x, 1.9), from);
      expect(clear(wallRoom, result)).toBe(true);
      expect(hasStructureCollision(wallRoom, result.cx, result.cz)).toBe(false);
      expect(Math.hypot(result.cx - previous.cx, result.cz - previous.cz)).toBeLessThanOrEqual(step + 0.6 + 1e-9);
      if (Math.abs(result.cz - rest) < 1e-6 && Math.abs(result.cx - x) < 1e-9) slid++;
      if (result.cz > 1.95) crossed = true;
      previous = from = result;
    }
    // It slid along the south face under the pointer, then followed the pointer's own position once that was free past the wall end.
    expect(slid).toBeGreaterThan(10);
    expect(crossed).toBe(false);
    expect(from.cx).toBeCloseTo(5.5, 9);
    expect(from.cz).toBe(1.9);
  });

  it('a pointer dragged along the wall line itself stops at the wall end and jumps once the target is free beyond it', () => {
    let from = { cx: 1, cz: 1.4 };
    for (let x = 1; x <= 5.5001; x += 0.1) {
      from = clamp(wallRoom, chair(x, 2.0), from);
      expect(clear(wallRoom, from)).toBe(true);
    }
    expect(from.cx).toBeCloseTo(5.5, 9);
    expect(from.cz).toBe(2);
  });

  it('is fast with the maximum 20 structures', () => {
    const structures: RoomStructure[] = [];
    for (let i = 0; i < 20; i++) {
      const round = i % 3 === 0;
      structures.push(
        structure({
          id: `s${i}`,
          kind: round ? 'COLUMN' : 'WALL',
          shape: round ? 'ROUND' : 'RECT',
          x: 0.6 + (i % 5) * 1.1,
          z: 0.6 + Math.floor(i / 5) * 0.9,
          width: round ? 0.4 : 0.8,
          depth: round ? 0.4 : 0.1,
          rotationY: i * 0.3,
        }),
      );
    }
    const r = room(structures);
    const obstacles = outlines(r);
    const frames = 400;
    const t0 = performance.now();
    let from = { cx: 0.3, cz: 3.7 };
    let withFrom = 0;
    for (let f = 0; f < frames; f++) {
      const target = chair(0.3 + (f / frames) * 5.4, 3.7 - (f / frames) * 3.4 + Math.sin(f) * 0.2, 0);
      const result = clampFootprintClear(target, r.floorPolygon, { obstacles, from });
      from = result;
      withFrom++;
    }
    const slideMs = (performance.now() - t0) / withFrom;
    const t1 = performance.now();
    for (let f = 0; f < frames; f++) {
      clampFootprintClear(chair(0.3 + (f / frames) * 5.4, 1.5 + Math.sin(f) * 1.5), r.floorPolygon, { obstacles });
    }
    const plainMs = (performance.now() - t1) / frames;
    console.log(`[bench] 20 structures: ${slideMs.toFixed(3)} ms per call with from, ${plainMs.toFixed(3)} ms without`);
    // Loose bounds: the self-hosted CI runner shares the machine with other jobs (27 ms once under load for a path
    // that takes ~3 ms here); they still catch an order-of-magnitude regression.
    expect(slideMs).toBeLessThan(perfBudget(20));
    expect(plainMs).toBeLessThan(perfBudget(100));
  }, perfBudget(60_000));
});

describe('blockedWallSpans', () => {
  const polygon = rectangularRoomPolygon(6, 4);
  const wall0 = wallsOf(polygon)[0]!; // z = 0, along +x, inward +z

  it('a 10 cm wall attached at 1.5 m blocks [1.45, 1.55], grown by half the item width', () => {
    const attached = interiorWallFromAttachment(polygon, { wallIndex: 0, offset: 1.5 }, { length: 1.2, thickness: 0.1 }, 'a')!;
    const [only] = blockedWallSpans(wall0, [attached], 0.3, 0);
    expect(only![0]).toBeCloseTo(1.45, 9);
    expect(only![1]).toBeCloseTo(1.55, 9);
    const [wide] = blockedWallSpans(wall0, [attached], 0.3, 0.6);
    expect(wide![0]).toBeCloseTo(1.15, 9);
    expect(wide![1]).toBeCloseTo(1.85, 9);
  });

  it('a free-standing wall farther from the wall than the item depth blocks nothing', () => {
    const free = structure({ id: 'f', x: 3, z: 2, width: 2, depth: 0.1 });
    expect(blockedWallSpans(wall0, [free], 0.4, 0.5)).toEqual([]);
    // Touching the strip's edge only (its near face exactly at depth) blocks nothing either.
    const touching = structure({ id: 't', x: 3, z: 0.4 + 0.05, width: 2, depth: 0.1 });
    expect(blockedWallSpans(wall0, [touching], 0.4, 0.5)).toEqual([]);
    // Within the depth, it blocks its along-wall extent.
    const near = structure({ id: 'n', x: 3, z: 0.25, width: 2, depth: 0.1 });
    const [span] = blockedWallSpans(wall0, [near], 0.4, 0);
    expect(span![0]).toBeCloseTo(2, 9);
    expect(span![1]).toBeCloseTo(4, 9);
  });

  it('clips a rotated structure exactly to the strip and merges overlapping ranges', () => {
    // A 45-degree square column (diagonal 0.6) with its lowest corner at z = 0.1: only its tip is inside a 0.2 m strip.
    const half = 0.3 / Math.SQRT2;
    const diamond = structure({ id: 'd', kind: 'COLUMN', x: 2, z: 0.1 + 0.3, width: 0.3 * Math.SQRT2 * 1, depth: 0.3 * Math.SQRT2 * 1, rotationY: Math.PI / 4 });
    const spans = blockedWallSpans(wall0, [diamond], 0.2, 0);
    expect(spans).toHaveLength(1);
    // The strip z 0..0.2 cuts the diamond (half-diagonal 0.3) 0.1 above its tip: half-width 0.1 at the cut.
    expect(spans[0]![0]).toBeCloseTo(1.9, 6);
    expect(spans[0]![1]).toBeCloseTo(2.1, 6);
    expect(half).toBeGreaterThan(0);
    // Two columns 0.1 apart, each grown by half the item width, merge into one range, sorted.
    const a = structure({ id: 'a', kind: 'COLUMN', x: 1, z: 0.2, width: 0.4, depth: 0.4 });
    const b = structure({ id: 'b', kind: 'COLUMN', x: 1.7, z: 0.2, width: 0.4, depth: 0.4 });
    const c = structure({ id: 'c', kind: 'COLUMN', x: 4.5, z: 0.2, width: 0.4, depth: 0.4 });
    const merged = blockedWallSpans(wall0, [c, b, a], 0.5, 0.6);
    expect(merged).toHaveLength(2);
    expect(merged[0]![0]).toBeCloseTo(0.5, 9);
    expect(merged[0]![1]).toBeCloseTo(2.2, 9);
    expect(merged[1]![0]).toBeCloseTo(4, 9);
    expect(merged[1]![1]).toBeCloseTo(5, 9);
  });
});
