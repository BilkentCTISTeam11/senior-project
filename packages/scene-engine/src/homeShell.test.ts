import { describe, expect, it } from 'vitest';
import { perfBudget } from './testing/perfBudget';
import { spaceToHome, type RoomOpening, type Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { homeDollhouseRooms, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import type { HomeStair } from './homeStairs';
import {
  bakeHomeLevels,
  HOME_BAKE_COLORS,
  homeShellMeshes,
  levelOutline,
  SHELL_CAP_LIFT,
  transformMesh,
  upFacingArea,
  type HomeShell,
  type HomeShellLevel,
} from './homeShell';
import { offsetPolygon } from './offset';
import { multiArea, offsetMulti, differenceMulti, type MultiPoly2 } from './offsetRing';
import { pointInPolygon, signedArea } from './polygon';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

type SpaceOver = Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> };
function space(id: string, over: SpaceOver = {}): DollhouseSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: {
      id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], structureOpenings: [],
      structures: [], raisedAreas: [], invalid: false, ...room,
    },
    ...rest,
  };
}
const home = (spaces: DollhouseSpace[], levels = 2): DollhouseInput => ({
  levels: [0, 1, 2, 3].slice(0, levels).map((i) => ({ id: `L${i}`, sortOrder: i, elevation: i * 2.8 })),
  spaces,
  connections: [],
});
const opening = (over: Partial<RoomOpening>): RoomOpening =>
  ({ id: 'o', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE', ...over }) as RoomOpening;
/** Height of the cap's top face: the logical `capTopY` plus the anti-z-fighting lift. */
const capY = (l: HomeShellLevel): number => l.capTopY + SHELL_CAP_LIFT;
/** Area of the region as the cap mesh draws it: every ring pushed out by the lift. */
const liftedArea = (mp: MultiPoly2): number =>
  mp.reduce((s, poly) => s + poly.reduce((a, r, i) => a + (i === 0 ? 1 : -1) * Math.abs(signedArea(offsetPolygon(r, SHELL_CAP_LIFT))), 0), 0);
const level = (shell: HomeShell, id: string): HomeShellLevel => shell.levels.find((l) => l.levelId === id)!;

function checkMesh(m: MeshData, name = 'mesh'): void {
  expect(m.positions.length % 3, name).toBe(0);
  expect(m.normals.length, name).toBe(m.positions.length);
  expect(m.uvs.length, name).toBe((m.positions.length / 3) * 2);
  expect(m.indices.length % 3, name).toBe(0);
  const n = m.positions.length / 3;
  for (const v of m.positions) expect(Number.isFinite(v), name).toBe(true);
  for (const v of m.normals) expect(Number.isFinite(v), name).toBe(true);
  for (const v of m.uvs) expect(Number.isFinite(v), name).toBe(true);
  for (const i of m.indices) expect(i >= 0 && i < n, name).toBe(true);
}
function shellMeshes(s: HomeShell): [string, MeshData][] {
  return [
    ...s.levels.flatMap((l) => [['cap', l.cap], ['gapSides', l.gapSides], ['topUps', l.topUps], ['windows', l.windows], ['doors', l.doors], ['outdoor', l.outdoor]] as [string, MeshData][]),
    ...(s.ground ? ([['ground', s.ground]] as [string, MeshData][]) : []),
  ];
}
const yRange = (m: MeshData): [number, number] => {
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < m.positions.length; i += 3) {
    lo = Math.min(lo, m.positions[i]!);
    hi = Math.max(hi, m.positions[i]!);
  }
  return [lo, hi];
};
/** Geometric normal y of every triangle of `m` whose vertices all sit at height `y`. */
function flatTriangleNormalsY(m: MeshData, y: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [m.indices[i]! * 3, m.indices[i + 1]! * 3, m.indices[i + 2]! * 3];
    if (![a, b, c].every((k) => Math.abs(m.positions[k + 1]! - y) < 1e-5)) continue;
    out.push((m.positions[b + 2]! - m.positions[a + 2]!) * (m.positions[c]! - m.positions[a]!) - (m.positions[b]! - m.positions[a]!) * (m.positions[c + 2]! - m.positions[a + 2]!));
  }
  return out;
}

describe('levelOutline', () => {
  it('unions an L-shaped home into one polygon grown by the wall thickness, no gaps', () => {
    const input = home([
      space('a', { room: { floorPolygon: rect(6, 3) } }),
      space('b', { z: 3, room: { floorPolygon: rect(3, 2) } }),
    ]);
    const o = levelOutline(input, 'L0');
    expect(o.fallback).toBe(false);
    expect(o.outline).toHaveLength(1);
    expect(o.outline[0]).toHaveLength(1);
    // L (24 m2, perimeter 22, 5 convex and 1 reflex corner) grown by 0.1.
    expect(multiArea(o.outline)).toBeCloseTo(24 + 0.1 * 22 + 4 * 0.01, 6);
    expect(multiArea(o.closed)).toBeCloseTo(multiArea(o.outline), 6);
    expect(o.gaps).toEqual([]);
  });

  it('closes two wings 0.5 m apart and reports the strip as a gap', () => {
    const input = home([space('a'), space('b', { x: 4.5 })]);
    const o = levelOutline(input, 'L0');
    expect(o.outline).toHaveLength(2);
    expect(o.closed).toHaveLength(1);
    expect(o.gaps).toHaveLength(1);
    expect(multiArea(o.gaps)).toBeCloseTo(0.3 * 3.2, 3);
  });

  it('leaves wings 0.7 m apart open', () => {
    const o = levelOutline(home([space('a'), space('b', { x: 4.7 })]), 'L0');
    expect(o.closed).toHaveLength(2);
    expect(o.gaps).toEqual([]);
  });

  it('keeps a courtyard over 2 m2 and fills a shaft under 2 m2', () => {
    // Four rooms around a hole; the hole is the space between the walls grown by 0.1.
    const ring = (holeW: number, holeD: number) => home([
      space('n', { room: { floorPolygon: rect(8, 3) } }),
      space('s', { z: 3.2 + holeD, room: { floorPolygon: rect(8, 3) } }),
      space('w', { z: 3, room: { floorPolygon: rect(3, holeD + 0.4) } }),
      space('e', { x: 3.2 + holeW, z: 3, room: { floorPolygon: rect(8 - (3.2 + holeW), holeD + 0.4) } }),
    ]);
    const courtyard = levelOutline(ring(1.8, 2.3), 'L0'); // 4.1 m2
    expect(courtyard.closed[0]!).toHaveLength(2);
    expect(courtyard.gaps).toEqual([]);
    const shaft = levelOutline(ring(1.2, 1.5), 'L0'); // 1.8 m2
    expect(shaft.outline[0]!).toHaveLength(2);
    expect(shaft.closed[0]!).toHaveLength(1);
    expect(multiArea(shaft.gaps)).toBeCloseTo(1.2 * 1.5, 2);
  });

  it('survives rooms rotated 2 degrees against each other (a sliver is closed, edges stay on the boundary)', () => {
    const rot = (2 * Math.PI) / 180;
    const input = home([space('a'), space('b', { x: 4.25, rotationY: rot })]);
    const o = levelOutline(input, 'L0');
    expect(o.fallback).toBe(false);
    expect(o.closed).toHaveLength(1);
    expect(multiArea(o.gaps)).toBeGreaterThan(0.01);
    const shell = homeShellMeshes(input);
    for (const [name, m] of shellMeshes(shell)) checkMesh(m, name);
    expect(shell.levels[0]!.gapSides.indices.length).toBeGreaterThan(0);
  });

  it('is empty for an unknown level, outdoor-only and unplaced levels', () => {
    const input = home([space('o', { kind: 'OUTDOOR' }), space('u', { placed: false })]);
    for (const id of ['L0', 'nope']) expect(levelOutline(input, id)).toEqual({ outline: [], closed: [], gaps: [], fallback: false });
  });
});

describe('homeShellMeshes', () => {
  it('draws a cap with edges and a ground plate, all finite, caps and plate facing up', () => {
    const shell = homeShellMeshes(home([space('a')], 1));
    const l = level(shell, 'L0');
    expect(l.capTopY).toBeCloseTo(2.6, 9);
    expect(l.capBottomY).toBeCloseTo(2.4, 9);
    for (const [name, m] of shellMeshes(shell)) checkMesh(m, name);
    const normals = flatTriangleNormalsY(l.cap, capY(l));
    expect(normals.length).toBeGreaterThan(0);
    expect(normals.every((n) => n > 0)).toBe(true);
    // Every vertex of a top-face triangle carries the up normal (the edge faces use their own vertices).
    for (let i = 0; i < l.cap.indices.length; i += 3) {
      const k = [0, 1, 2].map((j) => l.cap.indices[i + j]! * 3);
      if (!k.every((v) => Math.abs(l.cap.positions[v + 1]! - capY(l)) < 1e-6)) continue;
      for (const v of k) expect([l.cap.normals[v], l.cap.normals[v + 1], l.cap.normals[v + 2]]).toEqual([0, 1, 0]);
    }
    expect(upFacingArea(l.cap)).toBeCloseTo(liftedArea(l.capRegion), 4);
    expect(multiArea(l.capRegion)).toBeCloseTo(4.2 * 3.2, 6);
    const g = shell.ground!;
    expect(flatTriangleNormalsY(g, yRange(g)[0]).every((n) => n > 0)).toBe(true);
    for (let i = 0; i < g.normals.length; i += 3) expect([g.normals[i], g.normals[i + 1], g.normals[i + 2]]).toEqual([0, 1, 0]);
    // The plate sits just under the lowest slab and reaches 3 m past the outline.
    expect(yRange(g)[0]).toBeLessThan(l.baseY);
    expect(upFacingArea(g)).toBeGreaterThan(4.2 * 3.2 + 3 * 2 * (4.2 + 3.2));
  });

  it('closes two wings with a gap prism that has faces only on the closed boundary', () => {
    const shell = homeShellMeshes(home([space('a'), space('b', { x: 4.5 })], 1));
    const l = level(shell, 'L0');
    expect(l.closed).toHaveLength(1);
    // Two faces (north and south end of the 0.3 m strip), no face on the edges that touch the room walls.
    expect(l.gapSides.indices.length / 3).toBe(4);
    const xs = new Set<number>();
    for (let i = 0; i < l.gapSides.positions.length; i += 3) xs.add(Math.round(l.gapSides.positions[i]! * 1000) / 1000);
    expect([...xs].sort((a, b) => a - b)).toEqual([4.1, 4.4]);
    // The cap spans the strip.
    expect(upFacingArea(l.cap)).toBeCloseTo(liftedArea(l.closed), 4);
    expect(multiArea(l.capRegion)).toBeCloseTo(multiArea(l.closed), 6);
  });

  it('makes the cap of a lower level the terrace: closed outline minus the shrunk upper outline', () => {
    const shell = homeShellMeshes(home([
      space('a', { room: { floorPolygon: rect(8, 6) } }),
      space('b', { levelId: 'L1', x: 1, z: 1 }),
    ]));
    const l0 = level(shell, 'L0');
    const l1 = level(shell, 'L1');
    expect(l0.capTopY).toBeCloseTo(2.8 - 0.1, 9);
    expect(multiArea(l0.capRegion)).toBeCloseTo(8.2 * 6.2 - 4.1 * 3.1, 4);
    expect(upFacingArea(l0.cap)).toBeCloseTo(liftedArea(l0.capRegion), 4);
    // The top level's cap is its whole outline at its highest ceiling.
    expect(l1.capTopY).toBeCloseTo(2.8 + 2.6, 9);
    expect(upFacingArea(l1.cap)).toBeCloseTo(liftedArea(l1.capRegion), 4);
    for (const [name, m] of shellMeshes(shell)) checkMesh(m, name);
  });

  it('subtracts stairwell rings from the cap of the lower level', () => {
    // The upper level covers x 4..8 only; the well (x 3..5) pokes 0.95 m into the terrace, which is where the cap has to be cut.
    const input = home([space('a', { room: { floorPolygon: rect(8, 6) } }), space('b', { levelId: 'L1', x: 4, room: { floorPolygon: rect(4, 6) } })]);
    const well: Vec2[] = [[3, 1], [5, 1], [5, 3], [3, 3]];
    const stair = { layout: {}, params: {}, lowerLevelId: 'L0', upperLevelId: 'L1', stairwell: [well] } as unknown as HomeStair;
    const without = level(homeShellMeshes(input, { stairs: [] }), 'L0');
    const withWell = level(homeShellMeshes(input, { stairs: [stair] }), 'L0');
    expect(multiArea(withWell.capRegion)).toBeCloseTo(multiArea(without.capRegion) - 0.95 * 2, 4);
    expect(upFacingArea(withWell.cap)).toBeCloseTo(liftedArea(withWell.capRegion), 4);
  });

  it('closes the slit above lower rooms with top-ups and leaves no vertical gap on an outline edge', () => {
    const input = home([
      space('low', { room: { ceilingHeight: 2.4 } }),
      space('high', { x: 4, room: { ceilingHeight: 3.0 } }),
    ], 1);
    const shell = homeShellMeshes(input);
    const l = level(shell, 'L0');
    expect(l.capTopY).toBeCloseTo(3.0, 9);
    expect(l.capBottomY).toBeCloseTo(2.8, 9);
    const [lo, hi] = yRange(l.topUps);
    expect(lo).toBeCloseTo(2.4, 6); // wall top of the low room
    expect(hi).toBeCloseTo(2.8, 6); // cap bottom
    // Only the low room's own walls (x up to its outer face 4.1), none on the shared edge or the high room.
    for (let i = 0; i < l.topUps.positions.length; i += 3) expect(l.topUps.positions[i]!).toBeLessThanOrEqual(4.1 + 1e-6);
    for (let i = 1; i < l.topUps.normals.length; i += 3) expect(l.topUps.normals[i]).toBe(0);
    // Coverage along the south outline edge (z = -0.1) at x = 2: walls to 2.4, top-up to 2.8, cap side to 3.0.
    const spans: [number, number][] = [[0, 2.4]];
    const strip = (m: MeshData, z: number): [number, number] | null => {
      let a = Infinity, b = -Infinity;
      for (let i = 0; i < m.positions.length; i += 3) {
        if (Math.abs(m.positions[i + 2]! - z) < 1e-6 && m.positions[i]! >= -0.2 && m.positions[i]! <= 4.2) {
          a = Math.min(a, m.positions[i + 1]!);
          b = Math.max(b, m.positions[i + 1]!);
        }
      }
      return a <= b ? [a, b] : null;
    };
    spans.push(strip(l.topUps, -0.1)!, strip(l.cap, -0.1 - SHELL_CAP_LIFT)!); // the cap's edge faces stand 3 mm outside the wall face
    spans.sort((p, q) => p[0] - q[0]);
    for (let i = 1; i < spans.length; i++) expect(spans[i]![0]).toBeLessThanOrEqual(spans[i - 1]![1] + 1e-6);
    expect(Math.max(...spans.map((s) => s[1]))).toBeCloseTo(3.0 + SHELL_CAP_LIFT, 6);
  });

  it('cuts a double-height room out of the cap of its level', () => {
    const base = (hB: number) => home([
      space('a', { room: { ceilingHeight: 2.6 } }),
      space('b', { x: 4, room: { ceilingHeight: hB } }),
      space('up', { levelId: 'L1', room: { ceilingHeight: 2.6 } }),
    ]);
    const tall = level(homeShellMeshes(base(5.4)), 'L0');
    const normal = level(homeShellMeshes(base(2.6)), 'L0');
    const centroidInsideB = (m: MeshData) => {
      for (let i = 0; i < m.indices.length; i += 3) {
        const p = [0, 1, 2].map((k) => m.indices[i + k]! * 3);
        if (Math.abs(m.positions[p[0]! + 1]! - capY(tall)) > 1e-6) continue;
        const cx = (m.positions[p[0]!]! + m.positions[p[1]!]! + m.positions[p[2]!]!) / 3;
        const cz = (m.positions[p[0]! + 2]! + m.positions[p[1]!+ 2]! + m.positions[p[2]! + 2]!) / 3;
        if (pointInPolygon([cx, cz], [[4.02, 0.02], [7.98, 0.02], [7.98, 2.98], [4.02, 2.98]])) return true;
      }
      return false;
    };
    expect(centroidInsideB(tall.cap)).toBe(false);
    expect(centroidInsideB(normal.cap)).toBe(true);
    // The tall room's footprint (4 x 3) is removed from the cap region, less the 0.05 strip the shrunk upper outline took anyway.
    expect(multiArea(normal.capRegion) - multiArea(tall.capRegion)).toBeCloseTo(12 - 0.15, 6);
    // (6, 1.5) is inside the room: not covered by any ring-with-holes polygon of the region.
    const covered = (pt: Vec2, mp: MultiPoly2) => mp.some((poly) => pointInPolygon(pt, poly[0]!) && !poly.slice(1).some((h) => pointInPolygon(pt, h)));
    expect(covered([6, 1.5], tall.capRegion)).toBe(false);
    expect(covered([6, 1.5], normal.capRegion)).toBe(true);
    expect(upFacingArea(normal.cap) - upFacingArea(tall.cap)).toBeCloseTo(liftedArea(normal.capRegion) - liftedArea(tall.capRegion), 4);
  });

  it('draws an outdoor space as slab and 1.10 m parapet, outside the outline, with no parapet along the building', () => {
    const balcony = (z: number) => space('bal', { kind: 'OUTDOOR', x: 1, z, room: { floorPolygon: rect(2, 1.2), ceilingHeight: 2.6 } });
    const near = homeShellMeshes(home([space('a'), balcony(-1.2)], 1));
    const far = homeShellMeshes(home([space('a'), balcony(-6)], 1));
    const l = level(near, 'L0');
    expect(multiArea(l.outline)).toBeCloseTo(4.2 * 3.2, 6);
    expect(multiArea(l.closed)).toBeCloseTo(4.2 * 3.2, 6);
    const [lo, hi] = yRange(l.outdoor);
    expect(lo).toBeCloseTo(-0.1, 6);
    expect(hi).toBeCloseTo(1.1, 6);
    expect(far.levels[0]!.outdoor.indices.length).toBeGreaterThan(l.outdoor.indices.length);
    // A room typed OUTDOOR counts too.
    const typed = homeShellMeshes(home([space('a'), space('t', { roomType: 'OUTDOOR', z: -6, room: { floorPolygon: rect(2, 1.2) } })], 1));
    expect(typed.levels[0]!.outdoor.indices.length).toBeGreaterThan(0);
    expect(multiArea(typed.levels[0]!.outline)).toBeCloseTo(4.2 * 3.2, 6);
    for (const [name, m] of [...shellMeshes(near), ...shellMeshes(far)]) checkMesh(m, name);
  });

  it('puts dark rectangles slightly proud of outline walls only, windows and doors apart', () => {
    const input = home([
      space('a', {
        room: {
          openings: [
            opening({ id: 'w' }),
            opening({ id: 'd', type: 'DOOR', offset: 2.5, width: 0.9, height: 2.1, sillHeight: 0 }),
            opening({ id: 'shared', wallIndex: 1, offset: 0.5 }), // east wall touches room b: not on the outline
            opening({ id: 'pass', type: 'OPENING', offset: 0.1, width: 0.5 }),
          ],
        },
      }),
      space('b', { x: 4 }),
    ], 1);
    const l = level(homeShellMeshes(input), 'L0');
    expect(l.windows.indices.length / 3).toBe(2);
    expect(l.doors.indices.length / 3).toBe(2);
    // South wall z = 0: outer face at -0.1, rectangle at -0.11.
    for (let i = 2; i < l.windows.positions.length; i += 3) expect(l.windows.positions[i]).toBeCloseTo(-0.11, 5);
    expect(yRange(l.windows)[0]).toBeCloseTo(0.9, 6);
    expect(yRange(l.windows)[1]).toBeCloseTo(2.1, 6);
    expect(yRange(l.doors)).toEqual([expect.closeTo(0, 6), expect.closeTo(2.1, 6)]);
    // They face outward (-z).
    for (let i = 2; i < l.windows.normals.length; i += 3) expect(l.windows.normals[i]).toBe(-1);
  });

  it('ignores unplaced rooms and counts them', () => {
    const input = home([space('a'), space('u1', { placed: false, x: 20 }), space('u2', { placed: false, levelId: 'L1' })]);
    const shell = homeShellMeshes(input);
    expect(shell.unplaced).toBe(2);
    expect(shell.levels.map((l) => l.levelId)).toEqual(['L0']);
    expect(multiArea(shell.levels[0]!.outline)).toBeCloseTo(4.2 * 3.2, 6);
  });

  it('returns an empty shell for a home without drawable rooms', () => {
    const shell = homeShellMeshes(home([space('u', { placed: false })]));
    expect(shell).toEqual({ levels: [], ground: null, unplaced: 1, triangles: 0 });
  });
});

describe('transformMesh', () => {
  it('matches spaceToHome for positions and rotates the normals', () => {
    const mesh: MeshData = {
      positions: new Float32Array([1, 0.5, 2, -3, 1, 0.25]),
      normals: new Float32Array([1, 0, 0, 0, 1, 0]),
      uvs: new Float32Array([0, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 0]),
    };
    const t = { x: 5, y: 1.5, z: -7, rotationY: 0.7 };
    const out = transformMesh(mesh, t);
    for (const k of [0, 1]) {
      const h = spaceToHome({ x: t.x, z: t.z, rotationY: t.rotationY, elevation: 0 }, t.y, [mesh.positions[k * 3]!, mesh.positions[k * 3 + 2]!]);
      expect(out.positions[k * 3]).toBeCloseTo(h.x, 5);
      expect(out.positions[k * 3 + 1]).toBeCloseTo(mesh.positions[k * 3 + 1]! + t.y, 6);
      expect(out.positions[k * 3 + 2]).toBeCloseTo(h.z, 5);
    }
    expect(out.normals[0]).toBeCloseTo(Math.cos(0.7), 6);
    expect(out.normals[2]).toBeCloseTo(-Math.sin(0.7), 6);
    expect([out.normals[3], out.normals[4], out.normals[5]]).toEqual([0, 1, 0]);
    expect(out.indices).toBe(mesh.indices);
    expect(mesh.positions[0]).toBe(1);
  });
});

describe('bakeHomeLevels', () => {
  it('bakes each level into one wall and one slab mesh with colours and leaves outdoor rooms out', () => {
    const input = home([
      space('a', { x: 1, z: 2, rotationY: 0.3, roomType: 'BATHROOM' }),
      space('o', { kind: 'OUTDOOR', x: 10 }),
      space('b', { levelId: 'L1' }),
    ]);
    const baked = bakeHomeLevels(homeDollhouseRooms(input).rooms);
    expect(baked.map((l) => l.levelId)).toEqual(['L0', 'L1']);
    for (const l of baked) {
      for (const m of [l.walls, l.slabs]) {
        checkMesh(m);
        expect(m.colors.length).toBe(m.positions.length);
        for (const c of m.colors) expect(c >= 0 && c <= 1).toBe(true);
      }
      expect(l.triangles).toBe((l.walls.indices.length + l.slabs.indices.length) / 3);
    }
    // The wet floor tone is in the slab colours, the wall colour in the wall mesh.
    const wet = [0xf0, 0xdd, 0xc8].map((v) => v / 255);
    const slab = baked[0]!.slabs.colors;
    let found = false;
    for (let i = 0; i < slab.length; i += 3) if (Math.abs(slab[i]! - wet[0]!) < 1e-6 && Math.abs(slab[i + 1]! - wet[1]!) < 1e-6) found = true;
    expect(found).toBe(true);
    expect(HOME_BAKE_COLORS.wall).toBe('#dcdad5');
    // Home-frame positions: the outdoor room (x = 10) is not in the baked bounds of L0.
    let maxX = -Infinity;
    for (let i = 0; i < baked[0]!.walls.positions.length; i += 3) maxX = Math.max(maxX, baked[0]!.walls.positions[i]!);
    expect(maxX).toBeLessThan(8);
  });
});

/** 4 levels, 17 rooms (6 / 5 / 4 / 2), each with a few openings, some L-shaped, one wing 0.5 m off. */
function bigHome(): DollhouseInput {
  const spaces: DollhouseSpace[] = [];
  const ops = (): RoomOpening[] => [
    opening({ id: 'w1', wallIndex: 0, offset: 0.8 }),
    opening({ id: 'w2', wallIndex: 2, offset: 1 }),
    opening({ id: 'd1', wallIndex: 1, type: 'DOOR', offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0 }),
    opening({ id: 'd2', wallIndex: 3, type: 'DOOR', offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0 }),
  ];
  const counts = [6, 5, 4, 2];
  const lShape: Vec2[] = [[0, 0], [4, 0], [4, 1.5], [2, 1.5], [2, 3.5], [0, 3.5]];
  counts.forEach((n, li) => {
    for (let k = 0; k < n; k++) {
      const col = k % 3, row = Math.floor(k / 3);
      spaces.push(space(`L${li}-${k}`, {
        levelId: `L${li}`,
        x: col * 4.1 + (k === 2 ? 0.5 : 0) + (li === 3 ? 1 : 0),
        z: row * 3.6,
        rotationY: k === 4 ? 0.035 : 0,
        room: { floorPolygon: k === 1 ? lShape : rect(4, 3.4), ceilingHeight: k === 3 ? 3.0 : 2.6, openings: ops() },
      }));
    }
  });
  return home(spaces, 4);
}

describe('budget', () => {
  it('keeps a 4-level 17-room home within the triangle and time budget', () => {
    const input = bigHome();
    expect(input.spaces).toHaveLength(17);
    const t0 = performance.now();
    const shell = homeShellMeshes(input);
    const rooms = homeDollhouseRooms(input).rooms;
    const baked = bakeHomeLevels(rooms);
    const ms = performance.now() - t0;
    const bakedTriangles = baked.reduce((s, l) => s + l.triangles, 0);
    expect(rooms).toHaveLength(17);
    expect(shell.levels).toHaveLength(4);
    expect(shell.triangles).toBeLessThan(5000);
    expect(bakedTriangles).toBeLessThan(15000);
    expect(shell.levels.some((l) => l.approximate)).toBe(false);
    expect(shell.levels.reduce((s, l) => s + l.windows.indices.length, 0)).toBeGreaterThan(0);
    expect(ms).toBeLessThan(perfBudget(500));
    for (const [name, m] of shellMeshes(shell)) checkMesh(m, name);
    for (const l of baked) { checkMesh(l.walls, 'walls'); checkMesh(l.slabs, 'slabs'); }
    // Report the figures for the run log.
    console.info(`[homeShell budget] shell ${shell.triangles} tris, baked ${bakedTriangles} tris, ${ms.toFixed(0)} ms`);
  });
});

describe('cap area helper cross-check', () => {
  it('matches the polygon-clipping difference of the two outlines', () => {
    const input = home([
      space('a', { room: { floorPolygon: rect(8, 6) } }),
      space('b', { levelId: 'L1', x: 2, z: 2 }),
    ]);
    const shell = homeShellMeshes(input);
    const expected: MultiPoly2 = differenceMulti(level(shell, 'L0').closed, offsetMulti(level(shell, 'L1').closed, -0.05));
    expect(multiArea(level(shell, 'L0').capRegion)).toBeCloseTo(multiArea(expected), 6);
    expect(upFacingArea(level(shell, 'L0').cap)).toBeCloseTo(liftedArea(expected), 4);
  });
});

// ───────────────────────────── review fixes (1e0e34cd) ─────────────────────────────

const circle = (r: number, n = 40): Vec2[] => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as Vec2);
/** n round rooms (40-gons, r 1.9 m) on a 4.25 m grid: 0.25 m between the grown walls, so the closing joins them. */
function circleGrid(n: number, levels = 1): DollhouseInput {
  const cols = Math.ceil(Math.sqrt(n));
  const spaces: DollhouseSpace[] = [];
  for (let li = 0; li < levels; li++) {
    for (let k = 0; k < n; k++) {
      spaces.push(space(`c${li}-${k}`, { levelId: `L${li}`, x: (k % cols) * 4.25, z: Math.floor(k / cols) * 4.25, room: { floorPolygon: circle(1.9) } }));
    }
  }
  return home(spaces, levels);
}

describe('many short edges (round rooms)', () => {
  it.each([16, 60])('finishes the shell of %i round rooms quickly with finite meshes', (n) => {
    const input = circleGrid(n, 2);
    const t0 = performance.now();
    const shell = homeShellMeshes(input);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(perfBudget(3000));
    expect(shell.levels).toHaveLength(2);
    expect(shell.ground).not.toBeNull();
    expect(Number.isFinite(shell.triangles)).toBe(true);
    expect(shell.triangles).toBeGreaterThan(0);
    for (const [name, m] of shellMeshes(shell)) checkMesh(m, name);
    for (const l of shell.levels) expect(l.approximate).toBe(false);
    // The plate reaches 3 m past the rooms.
    const g = shell.ground!;
    let minX = Infinity, maxX = -Infinity;
    for (let i = 0; i < g.positions.length; i += 3) {
      minX = Math.min(minX, g.positions[i]!);
      maxX = Math.max(maxX, g.positions[i]!);
    }
    expect(minX).toBeLessThanOrEqual(-1.9 - 0.1 - 3 + 1e-6);
    const cols = Math.ceil(Math.sqrt(n));
    expect(maxX).toBeGreaterThanOrEqual((cols - 1) * 4.25 + 2 + 3 - 0.2);
  });

  it('keeps the ground plate when the level outline is a single 400-gon', () => {
    const input = home([space('big', { room: { floorPolygon: circle(6, 400) } })], 1);
    const t0 = performance.now();
    const shell = homeShellMeshes(input);
    expect(performance.now() - t0).toBeLessThan(perfBudget(3000));
    expect(upFacingArea(shell.ground!)).toBeGreaterThan(Math.PI * 9 * 9 * 0.95);
    expect(shell.levels[0]!.approximate).toBe(false);
  });
});

describe('terrace rule', () => {
  const split = (upperElevation: number, lowerHeight = 2.6): DollhouseInput => ({
    levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: upperElevation }],
    spaces: [
      space('a', { room: { floorPolygon: rect(4, 3), ceilingHeight: lowerHeight } }),
      space('b', { levelId: 'L1', x: 1, z: 0.5, room: { floorPolygon: rect(2, 2), ceilingHeight: 2.6 } }),
    ],
    connections: [],
  });

  it('keeps a flat roof over the whole outline on a split level (next floor at 1.5 m, 2.6 m ceilings)', () => {
    const l0 = level(homeShellMeshes(split(1.5)), 'L0');
    expect(l0.capTopY).toBeCloseTo(2.6, 9);
    expect(multiArea(l0.capRegion)).toBeCloseTo(4.2 * 3.2, 6);
    expect(multiArea(l0.capRegion)).toBeCloseTo(multiArea(l0.closed), 6);
    // Nothing of the cap lies inside the room under its own ceiling.
    const [lo] = yRange(l0.cap);
    expect(lo).toBeGreaterThanOrEqual(2.4 - 1e-9);
  });

  it('keeps a flat roof when the ceilings (2.9 m) reach past the next floor (2.8 m spacing)', () => {
    const shell = homeShellMeshes(split(2.8, 2.9));
    const l0 = level(shell, 'L0');
    expect(l0.capTopY).toBeCloseTo(2.9, 9);
    expect(multiArea(l0.capRegion)).toBeCloseTo(multiArea(l0.closed), 6);
    for (const [name, m] of shellMeshes(shell)) checkMesh(m, name);
  });

  it('still makes a terrace when the bulk of the level stays below the next floor (one tall room)', () => {
    // Covered by the double-height test; here the tall room is the smaller part of the level.
    const input = home([
      space('a', { room: { floorPolygon: rect(8, 3) } }),
      space('b', { x: 8, room: { floorPolygon: rect(2, 3), ceilingHeight: 5.4 } }),
      space('up', { levelId: 'L1', room: { floorPolygon: rect(2, 2) } }),
    ]);
    const l0 = level(homeShellMeshes(input), 'L0');
    expect(l0.capTopY).toBeCloseTo(2.7, 9);
    expect(multiArea(l0.capRegion)).toBeLessThan(multiArea(l0.closed) - 6 + 1e-6);
  });

  it('orders levels by elevation, not by sortOrder', () => {
    const input = split(2.8);
    const reversed: DollhouseInput = { ...input, levels: [{ id: 'L0', sortOrder: 5, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }] };
    const shell = homeShellMeshes(reversed);
    expect(shell.levels.map((l) => l.levelId)).toEqual(['L0', 'L1']);
    expect(level(shell, 'L0').capTopY).toBeCloseTo(2.7, 9); // terrace kept
    expect(level(shell, 'L1').capTopY).toBeCloseTo(2.8 + 2.6, 9);
    expect(multiArea(level(shell, 'L0').capRegion)).toBeLessThan(multiArea(level(shell, 'L0').closed));
  });

  it('gives no terrace to levels at the same elevation', () => {
    const input: DollhouseInput = {
      levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 0 }],
      spaces: [space('a'), space('b', { levelId: 'L1', x: 0.5 })],
      connections: [],
    };
    const shell = homeShellMeshes(input);
    for (const l of shell.levels) {
      expect(l.capTopY).toBeCloseTo(2.6, 9);
      expect(multiArea(l.capRegion)).toBeCloseTo(multiArea(l.closed), 6);
    }
  });

  it('subtracts a stairwell only on the levels the stair passes, by elevation rank', () => {
    const input = home([space('a', { room: { floorPolygon: rect(8, 6) } }), space('b', { levelId: 'L1', x: 4, room: { floorPolygon: rect(4, 6) } })]);
    const reversed: DollhouseInput = { ...input, levels: [{ id: 'L0', sortOrder: 9, elevation: 0 }, { id: 'L1', sortOrder: 2, elevation: 2.8 }] };
    const well: Vec2[] = [[3, 1], [5, 1], [5, 3], [3, 3]];
    const stair = { layout: {}, params: {}, lowerLevelId: 'L0', upperLevelId: 'L1', stairwell: [well] } as unknown as HomeStair;
    const a = level(homeShellMeshes(reversed, { stairs: [] }), 'L0');
    const b = level(homeShellMeshes(reversed, { stairs: [stair] }), 'L0');
    expect(multiArea(b.capRegion)).toBeCloseTo(multiArea(a.capRegion) - 0.95 * 2, 4);
  });
});

describe('z-fighting', () => {
  it('lifts cap tops 3 mm over every wall top and slab and pushes cap edges 3 mm out of the wall face', () => {
    const input = home([space('a'), space('b', { x: 4 }), space('up', { levelId: 'L1', room: { floorPolygon: rect(2, 2) } })]);
    const shell = homeShellMeshes(input);
    const baked = bakeHomeLevels(homeDollhouseRooms(input).rooms);
    const upYs = new Set<number>();
    for (const b of baked) {
      for (const m of [b.walls, b.slabs]) {
        for (let i = 0; i < m.indices.length; i += 3) {
          const k = [0, 1, 2].map((j) => m.indices[i + j]! * 3);
          if (k.every((v) => m.normals[v + 1]! > 0.5)) k.forEach((v) => upYs.add(Math.round(m.positions[v + 1]! * 1e5) / 1e5));
        }
      }
    }
    expect(upYs.size).toBeGreaterThan(0);
    for (const l of shell.levels) {
      // Every top face of the cap sits at capTopY + lift and clear of all horizontal faces of the rooms.
      const ys = new Set<number>();
      for (let i = 0; i < l.cap.indices.length; i += 3) {
        const k = [0, 1, 2].map((j) => l.cap.indices[i + j]! * 3);
        if (k.every((v) => l.cap.normals[v + 1]! > 0.5)) k.forEach((v) => ys.add(Math.round(l.cap.positions[v + 1]! * 1e5) / 1e5));
      }
      expect([...ys]).toEqual([expect.closeTo(l.capTopY + SHELL_CAP_LIFT, 5)]);
      for (const y of upYs) expect(Math.abs(y - [...ys][0]!)).toBeGreaterThan(SHELL_CAP_LIFT / 2);
    }
    // L0 outline is x -0.1..8.1, z -0.1..3.1: the cap edge faces are 3 mm outside those planes.
    const l0 = level(shell, 'L0');
    const xs = new Set<number>(), zs = new Set<number>();
    for (let i = 0; i < l0.cap.positions.length; i += 3) {
      xs.add(Math.round(l0.cap.positions[i]! * 1e5) / 1e5);
      zs.add(Math.round(l0.cap.positions[i + 2]! * 1e5) / 1e5);
    }
    for (const v of [-0.1, 3.1]) expect(zs.has(v)).toBe(false);
    for (const v of [-0.1, 8.1]) expect(xs.has(v)).toBe(false);
    expect(Math.min(...zs)).toBeCloseTo(-0.1 - SHELL_CAP_LIFT, 5);
    expect(Math.max(...xs)).toBeCloseTo(8.1 + SHELL_CAP_LIFT, 5);
  });
});

describe('outline of a room with a narrow slot', () => {
  it('cleans the self-intersecting mitre offset: area 13.44, not 13.56, and no crossing edges', () => {
    // 4 x 3 room with a 0.12 m wide, 1 m deep slot cut into its north edge (z = 3).
    const slotted: Vec2[] = [[0, 0], [4, 0], [4, 3], [2.06, 3], [2.06, 2], [1.94, 2], [1.94, 3], [0, 3]];
    const o = levelOutline(home([space('a', { room: { floorPolygon: slotted } })], 1), 'L0');
    expect(o.fallback).toBe(false);
    expect(multiArea(o.outline)).toBeCloseTo(4.2 * 3.2, 6);
    expect(o.outline).toHaveLength(1);
    expect(o.outline[0]).toHaveLength(1);
    const ring = o.outline[0]![0]!;
    const crosses = (p: Vec2, q: Vec2, r: Vec2, s: Vec2) => {
      const d = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      return d(p, q, r) * d(p, q, s) < -1e-12 && d(r, s, p) * d(r, s, q) < -1e-12;
    };
    for (let i = 0; i < ring.length; i++) {
      for (let j = i + 2; j < ring.length; j++) {
        if (i === 0 && j === ring.length - 1) continue;
        expect(crosses(ring[i]!, ring[(i + 1) % ring.length]!, ring[j]!, ring[(j + 1) % ring.length]!)).toBe(false);
      }
    }
  });
});

describe('smaller review fixes', () => {
  it('clamps a window with a negative sill to the floor', () => {
    const l = level(homeShellMeshes(home([space('a', { room: { openings: [opening({ sillHeight: -0.5, height: 1.2 })] } })], 1)), 'L0');
    expect(yRange(l.windows)[0]).toBeCloseTo(0, 6);
    expect(yRange(l.windows)[1]).toBeCloseTo(0.7, 6);
  });

  it('takes the lower median of the floor heights', () => {
    const input = home([
      space('a', { elevation: 0 }),
      space('b', { x: 5, elevation: 0.3 }),
    ], 1);
    expect(level(homeShellMeshes(input), 'L0').floorY).toBeCloseTo(0, 9);
  });

  it('leaves zero-area and collinear rooms out of the shell', () => {
    const flat = space('flat', { x: 10, room: { floorPolygon: [[0, 0], [2, 0], [4, 0]] } });
    const input = home([space('a'), flat], 1);
    const o = levelOutline(input, 'L0');
    expect(multiArea(o.outline)).toBeCloseTo(4.2 * 3.2, 6);
    const shell = homeShellMeshes(home([flat], 1));
    expect(shell.levels).toEqual([]);
    expect(shell.ground).toBeNull();
    const withA = homeShellMeshes(input);
    for (const [name, m] of shellMeshes(withA)) checkMesh(m, name);
  });

  it('keeps the parapet inside the slab edge and closes its ends', () => {
    const bal = space('bal', { kind: 'OUTDOOR', x: 1, z: -6, room: { floorPolygon: rect(2, 1.2) } });
    const m = level(homeShellMeshes(home([space('a'), bal], 1)), 'L0').outdoor;
    let minX = Infinity, maxX = Infinity * -1, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < m.positions.length; i += 3) {
      minX = Math.min(minX, m.positions[i]!);
      maxX = Math.max(maxX, m.positions[i]!);
      minZ = Math.min(minZ, m.positions[i + 2]!);
      maxZ = Math.max(maxZ, m.positions[i + 2]!);
    }
    // Slab polygon x 1..3, z -6..-4.8: nothing, parapet included, goes beyond it (the slab edge faces are on it).
    expect(minX).toBeCloseTo(1, 6);
    expect(maxX).toBeCloseTo(3, 6);
    expect(minZ).toBeCloseTo(-6, 6);
    expect(maxZ).toBeCloseTo(-4.8, 6);
    // Free-standing: a closed parapet ring without end faces: per edge outer + inner + top (6 triangles), the slab edge
    // faces (8) and the slab top (2).
    const ring = level(homeShellMeshes(home([space('a'), bal], 1)), 'L0').outdoor;
    expect(ring.indices.length / 3).toBe(4 * 6 + 8 + 2);
    // Along the building (north side open): the parapet stops at both ends of that side, each closed by an end face (2 triangles).
    const attached = level(homeShellMeshes(home([space('a'), space('bal', { kind: 'OUTDOOR', x: 1, z: -1.2, room: { floorPolygon: rect(2, 1.2) } })], 1)), 'L0').outdoor;
    expect(attached.indices.length / 3).toBe(3 * 6 + 2 * 2 + 8 + 2);
    let endTriangles = 0;
    for (let i = 0; i < attached.indices.length; i += 3) {
      const k = [0, 1, 2].map((j) => attached.indices[i + j]! * 3);
      const facesNorth = k.every((v) => attached.normals[v]! === 0 && attached.normals[v + 1]! === 0 && attached.normals[v + 2]! === 1);
      if (facesNorth && k.every((v) => Math.abs(attached.positions[v + 2]!) < 1e-6) && k.some((v) => attached.positions[v + 1]! > 1)) endTriangles++;
    }
    expect(endTriangles).toBe(4);
  });

  it('bakes floorHoleSides with the wall colour', () => {
    const input = home([space('a')], 1);
    const rooms = homeDollhouseRooms(input).rooms.map((r) => ({
      ...r,
      parts: {
        ...r.parts,
        floorHoleSides: {
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          uvs: new Float32Array(6),
          indices: new Uint32Array([0, 1, 2]),
        },
      },
    }));
    const base = bakeHomeLevels(homeDollhouseRooms(input).rooms)[0]!.slabs;
    const slabs = bakeHomeLevels(rooms)[0]!.slabs;
    expect(slabs.positions.length - base.positions.length).toBe(9);
    const wall = [0xdc, 0xda, 0xd5].map((v) => v / 255);
    const tail = slabs.colors.slice(base.colors.length);
    for (let i = 0; i < tail.length; i += 3) expect([tail[i], tail[i + 1], tail[i + 2]]).toEqual(wall.map((v) => expect.closeTo(v, 5)));
  });
});
