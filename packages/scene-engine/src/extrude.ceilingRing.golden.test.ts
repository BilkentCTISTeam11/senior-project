import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type CeilingArea, type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom, type MeshData } from './extrude';
import { pointInPolygon } from './polygon';
import { validateCeilingAreas } from './ceilingAreas';
import { RECT_5X4, room } from './areaTestKit';

/** LV-8b step 2: the ceiling ring (a dropped area with holes). Golden numbers for 1 and 8 holes; every room WITHOUT ceiling holes is unchanged. */
const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
const ring = (holes: Vec2[][]): CeilingArea => ({
  id: 'ring',
  x: 0.5,
  z: 0.5,
  width: 4,
  depth: 3,
  elevation: 0.3,
  polygon: rect(0.5, 0.5, 4.5, 3.5),
  holes,
});
const oneHole = [rect(1.5, 1.2, 3.5, 2.8)]; // 2.0 x 1.6, either winding is accepted
const eightHoles: Vec2[][] = Array.from({ length: 8 }, (_, i) => {
  const x0 = 0.9 + (i % 4) * 0.95;
  const z0 = 1.0 + Math.floor(i / 4) * 1.2;
  return rect(x0, z0, x0 + 0.6, z0 + 0.8);
});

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

describe('ceiling ring geometry (LV-8b step 2)', () => {
  for (const [n, holes, holeArea] of [
    [1, oneHole, 2.0 * 1.6],
    [8, eightHoles, 8 * 0.6 * 0.8],
  ] as const) {
    it(`golden: ${n} hole(s) - one soffit mesh, area = outline - holes, faces down, outer risers kept, one riser per hole edge facing into the hole`, () => {
      const r = room(RECT_5X4, { ceilingAreas: [ring([...holes])] });
      expect(validateCeilingAreas(r, { ceilingMax: 64 })).toEqual([]);
      const geo = extrudeRoom(r);
      expect(geo.droppedCeilingTops).toHaveLength(1);
      const top = geo.droppedCeilingTops[0]!;
      // vertices = outline + holes (4 + 4n)
      expect(top.positions.length / 3).toBe(4 + 4 * n);
      expect(top.indices.length / 3).toBe(n === 1 ? 8 : 38); // earcut with hole indices (pinned)
      expect(meshArea(top)).toBeCloseTo(4 * 3 - holeArea, 5);
      // soffit at the dropped height, normal -Y, triangles wound like planeMesh(..., false) (geometric normal -Y... same sign as today's soffit)
      expect(Array.from(top.positions).filter((_, i) => i % 3 === 1).every((v) => Math.abs(v - 2.4) < 1e-6)).toBe(true);
      expect(Array.from(top.normals).filter((_, i) => i % 3 === 1).every((v) => v === -1)).toBe(true);
      const plain = extrudeRoom(room(RECT_5X4, { ceilingAreas: [{ ...ring([]), holes: undefined }] })).droppedCeilingTops[0]!;
      const sign = (m: MeshData) => Math.sign(triangles(m)[0]!.ny);
      expect(sign(top)).toBe(sign(plain));
      expect(triangles(top).every((t) => Math.sign(t.ny) === sign(plain))).toBe(true);
      for (const t of triangles(top)) {
        const c: Vec2 = [(t.pts[0]![0] + t.pts[1]![0] + t.pts[2]![0]) / 3, (t.pts[0]![1] + t.pts[1]![1] + t.pts[2]![1]) / 3];
        for (const h of holes) expect(pointInPolygon(c, h)).toBe(false);
      }
      // 4 outer risers + one per hole edge, all 0.3 m high, from the soffit (2.4) up to the ceiling (2.7)
      expect(geo.droppedCeilingRisers).toHaveLength(4 + 4 * n);
      for (const m of geo.droppedCeilingRisers) {
        expect(m.positions[1]).toBeCloseTo(2.4, 6);
        expect(m.positions[10]).toBeCloseTo(2.7, 6);
      }
      const holeRisers = geo.droppedCeilingRisers.slice(4);
      for (const m of holeRisers) {
        const nx = m.normals[0]!;
        const nz = m.normals[2]!;
        const cx = (m.positions[0]! + m.positions[3]!) / 2;
        const cz = (m.positions[2]! + m.positions[5]!) / 2;
        // normal points INTO the hole (visible from inside the opening)
        expect(holes.some((h) => pointInPolygon([cx + nx * 0.01, cz + nz * 0.01], h))).toBe(true);
      }
      for (const m of geo.droppedCeilingRisers.slice(0, 4)) {
        const probe: Vec2 = [(m.positions[0]! + m.positions[3]!) / 2 + m.normals[0]! * 0.01, (m.positions[2]! + m.positions[5]!) / 2 + m.normals[2]! * 0.01];
        expect(holes.some((h) => pointInPolygon(probe, h))).toBe(false); // outer risers face away from the ring body
      }
    });
  }

  it('either hole winding gives the same geometry (clockwise and counter-clockwise inputs)', () => {
    const cw = extrudeRoom(room(RECT_5X4, { ceilingAreas: [ring([[...oneHole[0]!].reverse()])] }));
    const ccw = extrudeRoom(room(RECT_5X4, { ceilingAreas: [ring(oneHole)] }));
    const hash = (g: ReturnType<typeof extrudeRoom>) => {
      const h = createHash('sha256');
      for (const m of [...g.droppedCeilingTops, ...g.droppedCeilingRisers]) for (const a of [m.positions, m.normals, m.uvs, m.indices]) h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
      return h.digest('hex');
    };
    expect(hash(cw)).toBe(hash(ccw));
  });

  it('a ring leaves every other mesh of the room untouched; a room whose area has an empty holes list is byte-identical to one without the key', () => {
    const without = extrudeRoom(room(RECT_5X4, { ceilingAreas: [{ ...ring([]), holes: undefined }] }));
    const withRing = extrudeRoom(room(RECT_5X4, { ceilingAreas: [ring(oneHole)] }));
    const empty = extrudeRoom(room(RECT_5X4, { ceilingAreas: [ring([])] }));
    const meshHash = (g: ReturnType<typeof extrudeRoom>, keys: (keyof ReturnType<typeof extrudeRoom>)[]) => {
      const h = createHash('sha256');
      for (const k of keys) {
        const v = g[k] as MeshData | MeshData[];
        for (const m of Array.isArray(v) ? v : [v]) for (const a of [m.positions, m.normals, m.uvs, m.indices]) h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
      }
      return h.digest('hex');
    };
    const rest = ['floor', 'ceiling', 'ceilingTop', 'ceilingEdge', 'raisedTops', 'droppedCeilingWallCaps'] as const;
    expect(meshHash(withRing, [...rest])).toBe(meshHash(without, [...rest]));
    const all = ['floor', 'ceiling', 'ceilingTop', 'droppedCeilingTops', 'droppedCeilingRisers', 'droppedCeilingWallCaps'] as const;
    expect(meshHash(empty, [...all])).toBe(meshHash(without, [...all]));
  });
});
