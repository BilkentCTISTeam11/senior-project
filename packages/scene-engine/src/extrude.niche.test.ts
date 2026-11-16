import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { extrudeRoom, type MeshData } from './extrude';
import { designWallNiches, resolveDesign } from './designZones';

/** LV-8f-2: the blind niche in the wall shell. */
const room = (over: Partial<RoomDocument> = {}): RoomDocument =>
  ({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], ...over }) as RoomDocument;

const area = (m: MeshData): number => {
  let sum = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!];
    const p = (k: number) => [m.positions[k * 3]!, m.positions[k * 3 + 1]!, m.positions[k * 3 + 2]!];
    const [pa, pb, pc] = [p(a), p(b), p(c)];
    const u = [pb[0]! - pa[0]!, pb[1]! - pa[1]!, pb[2]! - pa[2]!];
    const v = [pc[0]! - pa[0]!, pc[1]! - pa[1]!, pc[2]! - pa[2]!];
    const cx = u[1]! * v[2]! - u[2]! * v[1]!, cy = u[2]! * v[0]! - u[0]! * v[2]!, cz = u[0]! * v[1]! - u[1]! * v[0]!;
    sum += Math.hypot(cx, cy, cz) / 2;
  }
  return sum;
};
const niche = { zoneId: 'n', wallIndex: 0, u0: 1, u1: 2.5, y0: 0.6, y1: 1.8, depth: 0.06 };

describe('extrudeRoom niches', () => {
  it('without niches (absent or empty) the geometry is the legacy one, byte for byte, and no `nicheBacks` key exists', () => {
    const base = extrudeRoom(room());
    const empty = extrudeRoom(room(), undefined, { niches: [] });
    expect(JSON.stringify(empty.walls.map((w) => [...w.positions]))).toBe(JSON.stringify(base.walls.map((w) => [...w.positions])));
    for (const w of empty.walls) expect(w).not.toHaveProperty('nicheBacks');
    expect(empty.walls[0]!.reveals.positions.length).toBe(base.walls[0]!.reveals.positions.length);
  });

  it('a niche cuts a hole of its rectangle in the inner face, adds four reveals of its depth and one back at that depth; the outer face is untouched', () => {
    const base = extrudeRoom(room());
    const cut = extrudeRoom(room(), undefined, { niches: [niche] });
    const w0 = cut.walls[0]!;
    const rect = (niche.u1 - niche.u0) * (niche.y1 - niche.y0);
    expect(area(base.walls[0]!)).toBeCloseTo(4 * 2.6, 6);
    expect(area(w0)).toBeCloseTo(4 * 2.6 - rect, 6);
    expect(area(w0.outer)).toBeCloseTo(area(base.walls[0]!.outer), 9);
    // reveals: two sides (depth x height), top and bottom (depth x width)
    expect(area(w0.reveals)).toBeCloseTo(2 * 0.06 * 1.2 + 2 * 0.06 * 1.5, 6);
    expect(w0.nicheBacks).toHaveLength(1);
    expect(w0.nicheBacks![0]!.zoneId).toBe('n');
    expect(area(w0.nicheBacks![0]!.mesh)).toBeCloseTo(rect, 6);
    // the back lies `depth` behind the inner face: wall 0 runs along z = 0, the room is at z > 0, so the back is at z = -0.06
    const zs = [...w0.nicheBacks![0]!.mesh.positions].filter((_, i) => i % 3 === 2);
    for (const z of zs) expect(z).toBeCloseTo(-0.06, 6);
    // the other walls are the legacy ones
    expect(area(cut.walls[1]!)).toBeCloseTo(area(base.walls[1]!), 9);
    expect(cut.walls[1]).not.toHaveProperty('nicheBacks');
  });

  it('a niche beside a door leaves the door hole alone; a niche reaching the ceiling closes against the wall cap', () => {
    const door = { id: 'd', wallIndex: 0, type: 'DOOR', offset: 0.1, width: 0.8, height: 2.1, sillHeight: 0, swing: 'NONE' } as never;
    const base = extrudeRoom(room({ openings: [door] }));
    const cut = extrudeRoom(room({ openings: [door] }), undefined, { niches: [{ ...niche, u0: 1.5, u1: 3, y0: 0.5, y1: 2.6 }] });
    expect(area(cut.walls[0]!)).toBeCloseTo(area(base.walls[0]!) - 1.5 * 2.1, 6);
    expect(cut.walls[0]!.nicheBacks).toHaveLength(1);
  });

  it('the design layer feeds it: designWallNiches reads the resolved niche depth (clamped to the cap), nothing without a niche', () => {
    const r = room();
    const zones = [
      { id: 'a', kind: 'WALL_ZONE', wallId: 'w0', from: 1, to: 2, top: 2, bottom: 0.5, niche: 0.12 },
      { id: 'b', kind: 'WALL_ZONE', wallId: 'w1', from: 0.5, to: 1.5, finish: { key: 'wall/paint-white' } },
    ] as never;
    const { design } = resolveDesign(r, zones);
    expect(designWallNiches(design)).toEqual([{ zoneId: 'a', wallIndex: 0, u0: 1, u1: 2, y0: 0.5, y1: 2, depth: 0.08 }]);
    expect(designWallNiches(resolveDesign(r, []).design)).toEqual([]);
  });
});
