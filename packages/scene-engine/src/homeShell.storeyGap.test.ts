import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { applyPlacementDraft } from './placementDraft';
import { homeDollhouseRooms, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { bakeHomeLevels, homeShellMeshes } from './homeShell';
import type { MeshData } from './extrude';

/**
 * E22f: the closed home must not show a vertical gap between two stacked storeys. The exterior face above a lower wall is closed by
 * the shell (top-ups, cap edge) and the upper walls start on it; this samples the actual meshes on a vertical line at a boundary
 * point and checks that the union of vertical faces covers the whole height from the lower floor to the upper wall top.
 */
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const L_SHAPE: Vec2[] = [[0, 0], [4, 0], [4, 1.5], [2, 1.5], [2, 3], [0, 3]];
type Opening = DollhouseSpace['room']['openings'][number];
const opening = (o: Partial<Opening> & Pick<Opening, 'id' | 'wallIndex' | 'type' | 'offset' | 'width' | 'height' | 'sillHeight'>): Opening => ({ swing: 'NONE', ...o }) as Opening;
const space = (id: string, levelId: string, x: number, ceil: number, elev = 0, w = 4, d = 3, extra: { poly?: Vec2[]; z?: number; openings?: Opening[] } = {}): DollhouseSpace => ({
  id, levelId, kind: 'ROOM', roomType: null, x, z: extra.z ?? 0, rotationY: 0, elevation: elev, placed: true,
  room: { id: `r-${id}`, name: id, floorPolygon: extra.poly ?? rect(w, d), ceilingHeight: ceil, openings: extra.openings ?? [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
});
const input = (spaces: DollhouseSpace[], spacing: number): DollhouseInput => ({
  levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: spacing }], spaces, connections: [],
});

/** y intervals of the vertical faces (x-normal) lying on x = `x0` (+-6 mm) and spanning z = `z0`. */
function faceIntervals(meshes: readonly MeshData[], x0: number, z0: number): [number, number][] {
  const out: [number, number][] = [];
  for (const m of meshes) {
    for (let i = 0; i < m.indices.length; i += 3) {
      const v = [0, 1, 2].map((k) => { const j = m.indices[i + k]! * 3; return [m.positions[j]!, m.positions[j + 1]!, m.positions[j + 2]!] as const; });
      if (!v.every((p) => Math.abs(p[0] - x0) < 0.006)) continue;
      const zs = v.map((p) => p[2]);
      if (Math.min(...zs) > z0 + 1e-6 || Math.max(...zs) < z0 - 1e-6) continue;
      const ys = v.map((p) => p[1]);
      if (Math.max(...ys) - Math.min(...ys) < 1e-6) continue;
      out.push([Math.min(...ys), Math.max(...ys)]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}
/** The largest uncovered stretch of [lo, hi] by the intervals (0 = fully covered). */
function largestHole(intervals: [number, number][], lo: number, hi: number): number {
  let covered = lo, hole = 0;
  for (const [a, b] of intervals) {
    if (a > covered) hole = Math.max(hole, Math.min(a, hi) - covered);
    covered = Math.max(covered, b);
    if (covered >= hi) return hole;
  }
  return Math.max(hole, hi - covered);
}

function exteriorHole(spaces: DollhouseSpace[], spacing: number, x0: number, upperTop: number, from = -0.05, z0 = 1.5): number {
  const inp = input(spaces, spacing);
  const shell = homeShellMeshes(inp);
  const baked = bakeHomeLevels(homeDollhouseRooms(inp).rooms);
  const meshes: MeshData[] = [...shell.levels.flatMap((l) => [l.gapSides, l.topUps, l.cap]), ...baked.flatMap((b) => [b.walls, b.slabs])];
  return largestHole(faceIntervals(meshes, x0, z0), from, upperTop);
}

describe('E22f: no vertical gap between stacked storeys on the exterior', () => {
  const cases: { name: string; elev: number; dx: number; upper: (ceil: number) => DollhouseSpace[] }[] = [
    { name: 'upper room flush with the lower one', elev: 0, dx: 0, upper: (c) => [space('u', 'L1', 0, c)] },
    { name: 'upper room overhanging the lower wall by 0.2 m', elev: 0, dx: 0.2, upper: (c) => [space('u', 'L1', 0.2, c)] },
    { name: 'upper room inset by 0.2 m', elev: 0, dx: -0.2, upper: (c) => [space('u', 'L1', -0.2, c)] },
    { name: 'upper room on a raised floor (+0.3 m)', elev: 0.3, dx: 0, upper: (c) => [space('u', 'L1', 0, c, 0.3)] },
    { name: 'upper room on a lowered floor (-0.2 m)', elev: -0.2, dx: 0, upper: (c) => [space('u', 'L1', 0, c, -0.2)] },
  ];
  for (const spacing of [2.7, 3.0, 3.3]) for (const ceil of [2.4, 2.6, 2.9]) for (const c of cases) {
    it(`${c.name}, spacing ${spacing}, ceilings ${ceil}`, () => {
      const spaces = [space('lo', 'L0', 0, ceil), ...c.upper(ceil)];
      // The lower storey's east outer face (x = 4.1) stands from the ground to its ceiling in every case...
      const lower = exteriorHole(spaces, spacing, 4 + 0.1, ceil, -0.05);
      expect(lower, `lower wall ${c.name} ${spacing}/${ceil}`).toBeLessThan(0.02);
      // ...and the upper room's own east face (x = 4.1 + dx) from its floor to its top; flush, one line carries both and the gap between them.
      const upperFloor = spacing + c.elev;
      const upper = exteriorHole(spaces, spacing, 4 + 0.1 + c.dx, upperFloor + ceil, upperFloor);
      expect(upper, `upper wall ${c.name} ${spacing}/${ceil}`).toBeLessThan(0.02);
      if (c.dx === 0) expect(exteriorHole(spaces, spacing, 4 + 0.1, upperFloor + ceil, -0.05), `${c.name} ${spacing}/${ceil}`).toBeLessThan(0.02);
    });
  }
});

/** First x (from +x looking towards -x) at which a horizontal ray at height `y`, z = `z0` meets any triangle; -Infinity when it misses. */
function firstHitX(meshes: readonly MeshData[], y: number, z0: number): number {
  let best = -Infinity;
  for (const m of meshes) {
    for (let i = 0; i < m.indices.length; i += 3) {
      const v = [0, 1, 2].map((k) => { const j = m.indices[i + k]! * 3; return [m.positions[j]!, m.positions[j + 1]!, m.positions[j + 2]!] as const; });
      // Intersect the segment y = y0, z = z0 with the triangle's plane through its (y, z) projection, then read x.
      const [a, b, c] = v as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
      const d = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
      if (Math.abs(d) < 1e-12) continue; // parallel to the ray
      const u = ((y - a[1]) * (c[2] - a[2]) - (z0 - a[2]) * (c[1] - a[1])) / d;
      const w = ((b[1] - a[1]) * (z0 - a[2]) - (b[2] - a[2]) * (y - a[1])) / d;
      if (u < -1e-9 || w < -1e-9 || u + w > 1 + 1e-9) continue;
      best = Math.max(best, a[0] + u * (b[0] - a[0]) + w * (c[0] - a[0]));
    }
  }
  return best;
}

describe('E22f: a horizontal view between two storeys does not see into the lower storey', () => {
  for (const [name, upperX] of [['flush', 0], ['overhanging 0.2 m', 0.2], ['overhanging 0.1 m', 0.1], ['overhanging 0.3 m', 0.3], ['inset 0.2 m', -0.2]] as const) for (const spacing of [2.8, 3.0]) {
    it(`${name}, spacing ${spacing}: rays between the lower wall top and the upper floor stop at the outside`, () => {
      const inp = input([space('lo', 'L0', 0, 2.6), space('u', 'L1', upperX, 2.6)], spacing);
      const shell = homeShellMeshes(inp);
      const baked = bakeHomeLevels(homeDollhouseRooms(inp).rooms);
      const meshes: MeshData[] = [...shell.levels.flatMap((l) => [l.gapSides, l.topUps, l.cap]), ...baked.flatMap((b) => [b.walls, b.slabs])];
      const worst: number[] = [];
      // Heights across the whole span from the lower wall top to the upper floor; a hit west of the outer wall means the ray saw inside.
      for (let y = 2.5; y < spacing + 0.05; y += 0.025) worst.push(firstHitX(meshes, y, 1.5));
      expect(Math.min(...worst), `${name} ${spacing}`).toBeGreaterThan(3.5); // the outer faces are at x = 3.9 to 4.3; the lower storey's far wall is at x = 0
    });
  }
});

/** All meshes of the closed home: the shell's own faces and the baked storeys. */
function homeMeshes(inp: DollhouseInput): { shell: MeshData[]; baked: MeshData[] } {
  const shell = homeShellMeshes(inp);
  const baked = bakeHomeLevels(homeDollhouseRooms(inp).rooms);
  return { shell: shell.levels.flatMap((l) => [l.gapSides, l.topUps, l.cap]), baked: baked.flatMap((b) => [b.walls, b.slabs]) };
}

describe('E22f: two rooms and an L-shaped outline close the same way', () => {
  const spacing = 3.0, ceil = 2.6;
  const twoRooms = (upperX: number) => [
    space('lo-a', 'L0', 0, ceil), space('lo-b', 'L0', 4.2, ceil), // 0.2 m between the two lower rooms: a gap the shell closes
    space('u', 'L1', upperX, ceil, 0, 8.2, 3),
  ];
  const lShaped = (upperX: number) => [space('lo', 'L0', 0, ceil, 0, 4, 3, { poly: L_SHAPE }), space('u', 'L1', upperX, ceil, 0, 4, 3, { poly: L_SHAPE })];
  const rayThrough = (name: string, spaces: DollhouseSpace[], z0: number, minX: number) => it(`${name}: rays between the lower wall top and the upper floor stop at the outside (z ${z0})`, () => {
    const { shell, baked } = homeMeshes(input(spaces, spacing));
    const worst: number[] = [];
    for (let y = ceil - 0.1; y < spacing + 0.05; y += 0.025) worst.push(firstHitX([...shell, ...baked], y, z0));
    expect(Math.min(...worst), name).toBeGreaterThan(minX);
  });
  for (const dx of [0, 0.2, -0.2]) {
    rayThrough(`two rooms, upper ${dx === 0 ? 'flush' : dx > 0 ? 'overhanging' : 'inset'}`, twoRooms(dx), 1.5, 8.2 + 0.1 - 0.5);
    rayThrough(`L-shaped, upper ${dx === 0 ? 'flush' : dx > 0 ? 'overhanging' : 'inset'}`, lShaped(dx), 0.75, 3.5);
  }
  it('L-shaped: the lower storey\'s notch wall (x = 2.1) and the east wall are vertically continuous up to the upper roofline', () => {
    const spaces = lShaped(0);
    expect(exteriorHole(spaces, spacing, 4 + 0.1, spacing + ceil, -0.05, 0.75), 'east face').toBeLessThan(0.02);
    expect(exteriorHole(spaces, spacing, 2 + 0.1, spacing + ceil, -0.05, 2.25), 'notch face').toBeLessThan(0.02);
  });
  it('two rooms: the gap closed between the lower rooms is vertically continuous with the upper wall above it', () => {
    // East face of the second room (x = 4.2 + 4 + 0.1) up to the roofline of the wide upper room.
    expect(exteriorHole(twoRooms(0), spacing, 4.2 + 4 + 0.1, spacing + ceil, -0.05), 'east face').toBeLessThan(0.02);
  });
});

describe('E22f: the faces that close the cap region never cover an opening of the lower wall', () => {
  const spacing = 3.0, ceil = 2.6;
  const cases: { name: string; ops: Opening[] }[] = [
    { name: 'a tall door (2.55 m of a 2.6 m wall)', ops: [opening({ id: 'd', wallIndex: 1, type: 'DOOR', offset: 0.5, width: 1.0, height: 2.55, sillHeight: 0 })] },
    { name: 'a window near the ceiling (sill 2.0, top 2.55)', ops: [opening({ id: 'w', wallIndex: 1, type: 'WINDOW', offset: 0.5, width: 1.0, height: 0.55, sillHeight: 2.0 })] },
  ];
  for (const c of cases) for (const upperX of [0, 0.2]) {
    it(`${c.name}, upper room ${upperX === 0 ? 'flush' : 'overhanging 0.2 m'}`, () => {
      const inp = input([space('lo', 'L0', 0, ceil, 0, 4, 3, { openings: c.ops }), space('u', 'L1', upperX, ceil)], spacing);
      const { shell } = homeMeshes(inp);
      // Over the opening's span (wall 1 is the east wall, z = offset .. offset + width), every shell face on the outer line starts at the
      // wall top or above: a face lower than that would be drawn across the door or window.
      const o = c.ops[0]!;
      const zMid = o.offset + o.width / 2;
      const lows = faceIntervals(shell, 4.1, zMid).map(([lo]) => lo);
      expect(lows.length, `${c.name}: the shell has faces over the span (the check is not vacuous)`).toBeGreaterThan(0);
      for (const lo of lows) expect(lo, `${c.name}: a shell face starts at y = ${lo}`).toBeGreaterThanOrEqual(ceil - 0.01);
      // The same for the span's ends (the opening is a hole in the wall, not only at its middle).
      for (const z of [o.offset + 0.02, o.offset + o.width - 0.02]) for (const [lo] of faceIntervals(shell, 4.1, z)) expect(lo).toBeGreaterThanOrEqual(ceil - 0.01);
    });
  }
});

describe('E22f: a flush upper wall does not z-fight with the closing faces at the 3 mm lift', () => {
  it('no shell face is coplanar (within 1 mm) with, and overlapping in height, a baked wall face on the same outer line', () => {
    const { shell, baked } = homeMeshes(input([space('lo', 'L0', 0, 2.6), space('u', 'L1', 0, 2.6)], 3.0));
    const lift = 0.003;
    // Collect the x of every vertical face on the east line with its y interval, split by source.
    const faces = (meshes: readonly MeshData[]) => {
      const out: { x: number; lo: number; hi: number }[] = [];
      for (const m of meshes) for (let i = 0; i < m.indices.length; i += 3) {
        const v = [0, 1, 2].map((k) => { const j = m.indices[i + k]! * 3; return [m.positions[j]!, m.positions[j + 1]!, m.positions[j + 2]!] as const; });
        const x = v[0]![0];
        if (!v.every((p) => Math.abs(p[0] - x) < 1e-6) || Math.abs(x - 4.1) > 0.01) continue;
        if (!v.some((p) => p[2] > 1.5 - 1e-6) || !v.some((p) => p[2] < 1.5 + 1e-6)) continue;
        const ys = v.map((p) => p[1]);
        if (Math.max(...ys) - Math.min(...ys) < 1e-6) continue;
        out.push({ x, lo: Math.min(...ys), hi: Math.max(...ys) });
      }
      return out;
    };
    const closing = faces(shell), walls = faces(baked);
    expect(closing.length, 'the cap region has closing faces on this line').toBeGreaterThan(0);
    for (const a of closing) for (const b of walls) {
      const overlap = Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);
      if (overlap > 1e-3) expect(Math.abs(a.x - b.x), `closing face x ${a.x} over wall face x ${b.x}`).toBeGreaterThanOrEqual(lift - 1e-4);
    }
  });
});

describe('E22f: an XZ-only placement edit leaves every vertical value and the shell heights unchanged', () => {
  it('moves only the upper room, repeats and restores, and the shell Y extents never change', () => {
    const base = input([space('lo', 'L0', 0, 2.6), space('up', 'L1', 0, 2.6, 0.2)], 3);
    const spaces = base.spaces.map((s) => ({ ...s }));
    const y = (inp: DollhouseInput) => homeShellMeshes(inp).levels.map((l) => [l.levelId, l.floorY, l.baseY, l.capTopY, l.capBottomY]);
    const before = y(base);
    let cur = { ...base, spaces };
    for (const [dx, dz] of [[0.4, 0.2], [-0.4, -0.2], [0.4, 0.2], [-0.4, -0.2]]) {
      const moved = applyPlacementDraft(cur as never, { up: { x: cur.spaces[1]!.x + dx, z: cur.spaces[1]!.z + dz, rotationY: 0.1 } } as never) as unknown as DollhouseInput;
      moved.spaces.forEach((s, i) => { expect(s.elevation).toBe(base.spaces[i]!.elevation); expect(s.levelId).toBe(base.spaces[i]!.levelId); expect(s.room.ceilingHeight).toBe(base.spaces[i]!.room.ceilingHeight); });
      expect(moved.levels).toEqual(base.levels);
      expect(y(moved).map((r) => r.slice(1))).toEqual(before.map((r) => r.slice(1)));
      cur = moved;
    }
  });
});
