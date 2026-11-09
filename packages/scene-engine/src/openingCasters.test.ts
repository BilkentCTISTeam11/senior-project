import { describe, expect, it } from 'vitest';
import { OPENING_FRAME_DEPTH } from './geometry';
import { OPENING_FRAME_WIDTH, openingFrameCaster } from './openingCasters';
import { wallsOf } from './polygon';

const walls = wallsOf([
  [0, 0],
  [8, 0],
  [8, 6],
  [0, 6],
]);
const window = { type: 'WINDOW' as const, offset: 3, width: 1, height: 1.2, sillHeight: 0.8 };

function points(mesh: ReturnType<typeof openingFrameCaster>): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < mesh.positions.length; i += 3)
    out.push([mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!]);
  return out;
}

/** Does any box face cover the point (x, y) on the wall plane? Tested via the triangles' bounding rectangles. */
function blocksRay(mesh: ReturnType<typeof openingFrameCaster>, x: number, y: number): boolean {
  const p = points(mesh);
  for (let q = 0; q < p.length; q += 4) {
    const quad = p.slice(q, q + 4);
    const xs = quad.map((v) => v[0]);
    const ys = quad.map((v) => v[1]);
    const zs = quad.map((v) => v[2]);
    // Faces parallel to the wall (constant z) are the ones a ray through the opening must cross.
    if (Math.max(...zs) - Math.min(...zs) > 1e-6) continue;
    if (x > Math.min(...xs) && x < Math.max(...xs) && y > Math.min(...ys) && y < Math.max(...ys)) return true;
  }
  return false;
}

describe('openingFrameCaster (task 57-B)', () => {
  it('is a frame ring around a window: jambs, head and bottom bar, with the clear opening free', () => {
    const mesh = openingFrameCaster(window, walls[0]!);
    expect(mesh.indices.length).toBe(4 * 6 * 6);
    const ps = points(mesh);
    const xs = ps.map((v) => v[0]);
    const ys = ps.map((v) => v[1]);
    const zs = ps.map((v) => v[2]);
    expect(Math.min(...xs)).toBeCloseTo(3);
    expect(Math.max(...xs)).toBeCloseTo(4);
    expect(Math.min(...ys)).toBeCloseTo(0.8);
    expect(Math.max(...ys)).toBeCloseTo(2);
    // From the wall plane OPENING_FRAME_DEPTH into the room (+z for wall 0).
    expect(Math.min(...zs)).toBeCloseTo(0);
    expect(Math.max(...zs)).toBeCloseTo(OPENING_FRAME_DEPTH);
    expect(blocksRay(mesh, 3.5, 1.4)).toBe(false);
    expect(blocksRay(mesh, 3 + OPENING_FRAME_WIDTH / 2, 1.4)).toBe(true);
    expect(blocksRay(mesh, 3.5, 2 - OPENING_FRAME_WIDTH / 2)).toBe(true);
    expect(blocksRay(mesh, 3.5, 0.8 + OPENING_FRAME_WIDTH / 2)).toBe(true);
  });

  it('gives a door no bottom bar, and a full leaf when asked', () => {
    const door = { type: 'DOOR' as const, offset: 1, width: 0.9, height: 2.1, sillHeight: 0 };
    const ring = openingFrameCaster(door, walls[0]!);
    expect(ring.indices.length).toBe(3 * 6 * 6);
    expect(blocksRay(ring, 1.45, 0.03)).toBe(false);
    const leaf = openingFrameCaster(door, walls[0]!, { fullLeaf: true });
    expect(leaf.indices.length).toBe(6 * 6);
    expect(blocksRay(leaf, 1.45, 1)).toBe(true);
  });

  it('cuts the glass bounds out of a shut leaf, clamped to the opening', () => {
    const door = { type: 'DOOR' as const, offset: 1, width: 0.8, height: 2, sillHeight: 0 };
    // Opening-local: the pane 0.44 × 0.7 centred across, its centre 0.4 m above the door's middle.
    const hole = { minX: -0.22, maxX: 0.22, minY: 0.05, maxY: 0.75 };
    const leaf = openingFrameCaster(door, walls[0]!, { fullLeaf: true, glassHole: hole });
    expect(leaf.indices.length).toBe(4 * 6 * 6);
    expect(blocksRay(leaf, 1.4, 1.4)).toBe(false); // through the pane
    expect(blocksRay(leaf, 1.4, 0.5)).toBe(true); // below it
    expect(blocksRay(leaf, 1.4, 1.9)).toBe(true); // above it
    expect(blocksRay(leaf, 1.05, 1.4)).toBe(true); // beside it
    // A hole spilling past the leaf is clamped; a sliver of one leaves the leaf solid.
    const wide = openingFrameCaster(door, walls[0]!, { fullLeaf: true, glassHole: { minX: -1, maxX: 1, minY: -0.2, maxY: 0.2 } });
    expect(wide.indices.length).toBe(2 * 6 * 6);
    expect(blocksRay(wide, 1.02, 1)).toBe(false);
    const sliver = openingFrameCaster(door, walls[0]!, { fullLeaf: true, glassHole: { minX: 0, maxX: 0.001, minY: 0, maxY: 0.5 } });
    expect(sliver.indices.length).toBe(6 * 6);
  });

  it('follows its wall into world space', () => {
    const mesh = openingFrameCaster(window, walls[1]!);
    const wall = walls[1]!;
    const ps = points(mesh);
    const across = ps.map(
      (v) => (v[0] - wall.start[0]) * wall.inwardNormal[0] + (v[2] - wall.start[1]) * wall.inwardNormal[1],
    );
    const along = ps.map((v) => (v[0] - wall.start[0]) * wall.dir[0] + (v[2] - wall.start[1]) * wall.dir[1]);
    expect(Math.min(...across)).toBeCloseTo(0);
    expect(Math.max(...across)).toBeCloseTo(OPENING_FRAME_DEPTH);
    expect(Math.min(...along)).toBeCloseTo(3);
    expect(Math.max(...along)).toBeCloseTo(4);
    for (let i = 0; i < mesh.normals.length; i += 3)
      expect(Math.hypot(mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!)).toBeCloseTo(1);
  });

  it('casts nothing for a bare (open frame-less sliding) hole, and a full leaf wins over bare (CV2-16g1b-1b-render)', () => {
    const door = { type: 'DOOR' as const, offset: 3, width: 1, height: 2.1, sillHeight: 0 };
    expect(openingFrameCaster(door, walls[0]!, { bare: true }).indices.length).toBe(0);
    expect(openingFrameCaster(door, walls[0]!, { bare: true }).positions.length).toBe(0);
    // Not bare: the jamb ring as before; shut: the solid leaf as before.
    expect(openingFrameCaster(door, walls[0]!, { bare: false }).indices.length).toBe(3 * 6 * 6);
    expect(openingFrameCaster(door, walls[0]!, { bare: true, fullLeaf: true }).indices.length).toBe(6 * 6);
  });
});
