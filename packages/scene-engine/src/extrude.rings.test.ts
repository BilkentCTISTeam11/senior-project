import { describe, expect, it } from 'vitest';
import { type RaisedArea, type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom, planeMeshWithHoles, type MeshData } from './extrude';
import { pointInPolygon } from './polygon';
import { RECT_5X4, room } from './areaTestKit';

const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
const ringArea = (holes: Vec2[][]): RaisedArea => ({
  id: 'ring',
  x: 0.5,
  z: 0.5,
  width: 4,
  depth: 3,
  elevation: 0.2,
  polygon: rect(0.5, 0.5, 4.5, 3.5),
  holes,
});

/** Triangles of a mesh as [a, b, c] points (x, z) plus the signed Y of the geometric normal. */
function triangles(m: MeshData) {
  const out: { pts: Vec2[]; ny: number }[] = [];
  const p = (i: number): [number, number, number] => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [p(m.indices[i]!), p(m.indices[i + 1]!), p(m.indices[i + 2]!)];
    const ux = b[0] - a[0];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vz = c[2] - a[2];
    out.push({ pts: [[a[0], a[2]], [b[0], b[2]], [c[0], c[2]]], ny: vx * uz - vz * ux });
  }
  return out;
}
const meshArea = (m: MeshData) => triangles(m).reduce((s, t) => s + Math.abs(t.ny) / 2, 0);

describe('raised tops with holes (LV-8a)', () => {
  for (const n of [1, 8]) {
    it(`a ring with ${n} hole(s): area = outline minus holes, faces up, nothing inside a hole, risers on every hole edge`, () => {
      const holes: Vec2[][] = Array.from({ length: n }, (_, i) => {
        const col = i % 4;
        const row = Math.floor(i / 4);
        const x0 = 0.9 + col * 0.95;
        const z0 = n === 1 ? 1.2 : 1.0 + row * 1.2;
        return n === 1 ? rect(1.5, 1.2, 3.5, 2.8) : rect(x0, z0, x0 + 0.6, z0 + 0.8);
      });
      const r = room(RECT_5X4, { raisedAreas: [ringArea(holes)] });
      const geo = extrudeRoom(r);
      expect(geo.raisedTops).toHaveLength(1);
      const top = geo.raisedTops[0]!;
      const holeArea = holes.reduce((s, h) => s + Math.abs((h[2]![0] - h[0]![0]) * (h[2]![1] - h[0]![1])), 0);
      expect(meshArea(top)).toBeCloseTo(4 * 3 - holeArea, 5);
      const tris = triangles(top);
      expect(tris.every((t) => t.ny > 0)).toBe(true); // geometric normal +Y, like planeMesh(…, up)
      for (const t of tris) {
        const c: Vec2 = [(t.pts[0]![0] + t.pts[1]![0] + t.pts[2]![0]) / 3, (t.pts[0]![1] + t.pts[1]![1] + t.pts[2]![1]) / 3];
        for (const h of holes) expect(pointInPolygon(c, h)).toBe(false);
      }
      expect(Array.from(top.normals).filter((_, i) => i % 3 === 1).every((v) => v === 1)).toBe(true);
      expect(geo.raisedRisers).toHaveLength(4 + 4 * n);
      // hole risers face into the hole: normal = the right-hand side of the clockwise ring = toward the hole centre
      for (const m of geo.raisedRisers) {
        const nx = m.normals[0]!;
        const nz = m.normals[2]!;
        const cx = (m.positions[0]! + m.positions[3]!) / 2;
        const cz = (m.positions[2]! + m.positions[5]!) / 2;
        const probe: Vec2 = [cx + nx * 0.01, cz + nz * 0.01];
        const inHole = holes.some((h) => pointInPolygon(probe, h));
        const outside = !pointInPolygon(probe, rect(0.5, 0.5, 4.5, 3.5));
        expect(inHole || outside).toBe(true); // every riser faces away from the platform body
      }
    });
  }

  it('planeMeshWithHoles has no vertex beyond outline + holes and matches planeMesh output for no holes in area', () => {
    const m = planeMeshWithHoles(rect(0, 0, 2, 2), [rect(0.5, 0.5, 1.5, 1.5).reverse()], 0.1, true);
    expect(m.positions.length / 3).toBe(8);
    expect(meshArea(m)).toBeCloseTo(4 - 1, 6);
  });

  it('a room without holes is unchanged: planeMesh path, same vertex count as the outline', () => {
    const r = room(RECT_5X4, { raisedAreas: [{ id: 'p', x: 1, z: 1, width: 2, depth: 1, elevation: 0.2 }] });
    expect(extrudeRoom(r).raisedTops[0]!.positions.length / 3).toBe(4);
  });
});
