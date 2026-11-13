import { expect, it } from 'vitest';
import { ensureCounterClockwise, multiArea, wallsOf, WALL_THICKNESS, type MeshData, type SharedWallBody } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { bodyCapFor, bodyCapShape, opensAt, wallCapFor, wallCapMesh, wallCapShape, type WallCapDoc } from './wallCap';

const T = WALL_THICKNESS;
const room = (polygon: Vec2[], height = 2.6) => ({ walls: wallsOf(ensureCounterClockwise(polygon)), height });
const rectRoom = room([[0, 0], [4, 0], [4, 3], [0, 3]]);
const lRoom = room([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]]);
const none: WallCapDoc = { openings: [], structures: [], structureOpenings: [] };
const opening = (wallIndex: number, offset: number, width: number, sillHeight: number, height: number) => ({ wallIndex, offset, width, sillHeight, height });
const wall = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0, ...over }) as unknown as WallCapDoc['structures'][number];

function meshArea(m: MeshData): number {
  let area = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const a = m.indices[i]! * 3, b = m.indices[i + 1]! * 3, c = m.indices[i + 2]! * 3;
    const ux = m.positions[b]! - m.positions[a]!, uz = m.positions[b + 2]! - m.positions[a + 2]!;
    const vx = m.positions[c]! - m.positions[a]!, vz = m.positions[c + 2]! - m.positions[a + 2]!;
    area += Math.abs(ux * vz - uz * vx) / 2;
  }
  return area;
}
const area = (r: typeof rectRoom, doc: WallCapDoc, cut = 0.65) => multiArea(wallCapShape(r, doc, cut));

it('a rectangle room: the band is the grown polygon minus the room, perimeter x thickness plus the four corner squares', () => {
  const band = area(rectRoom, none);
  expect(band).toBeCloseTo(14 * T + 4 * T * T, 6); // (4 + 2T)(3 + 2T) - 12
  expect(band).toBeGreaterThan(14 * T * 0.99);
  const mesh = wallCapFor(rectRoom, none, 0.65)!;
  expect(meshArea(mesh)).toBeCloseTo(band, 4); // the triangulated mesh covers exactly the band (the hole stays open)
  // Flat at y = 0 (the scene lifts it to the cut), normals up.
  for (let i = 1; i < mesh.positions.length; i += 3) expect(mesh.positions[i]).toBe(0);
  for (let i = 1; i < mesh.normals.length; i += 3) expect(mesh.normals[i]).toBe(1);
});

it('the band lies outside the room polygon (the wall grows outward from the authored inner face)', () => {
  const mesh = wallCapFor(rectRoom, none, 0.65)!;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]!, z = mesh.positions[i + 2]!;
    expect(x < -1e-6 || x > 4 + 1e-6 || z < -1e-6 || z > 3 + 1e-6 || Math.abs(x) < 1e-6 || Math.abs(x - 4) < 1e-6 || Math.abs(z) < 1e-6 || Math.abs(z - 3) < 1e-6).toBe(true);
    expect(x).toBeGreaterThanOrEqual(-T - 1e-6);
    expect(x).toBeLessThanOrEqual(4 + T + 1e-6);
  }
});

it('a door gap is removed from the band: its width x the wall thickness', () => {
  const full = area(rectRoom, none);
  const door = area(rectRoom, { ...none, openings: [opening(0, 1, 0.9, 0, 2.1)] });
  expect(full - door).toBeCloseTo(0.9 * T, 6);
  // The same on a wall of another direction (wall 1 runs along +z).
  expect(full - area(rectRoom, { ...none, openings: [opening(1, 0.5, 0.8, 0, 2.1)] })).toBeCloseTo(0.8 * T, 6);
  // The gap makes two pieces of band along that wall: the mesh still covers exactly the shape.
  expect(meshArea(wallCapFor(rectRoom, { ...none, openings: [opening(0, 1, 0.9, 0, 2.1)] }, 0.65)!)).toBeCloseTo(door, 4);
});

it('a window with its sill below the cut is a gap; one with the sill above the cut leaves the wall solid', () => {
  const full = area(rectRoom, none);
  expect(full - area(rectRoom, { ...none, openings: [opening(0, 1, 1.2, 0.4, 1.2)] })).toBeCloseTo(1.2 * T, 6); // sill 0.4 < cut 0.65
  expect(area(rectRoom, { ...none, openings: [opening(0, 1, 1.2, 0.9, 1.2)] })).toBeCloseTo(full, 6); // sill 0.9 > cut 0.65
  expect(opensAt({ sillHeight: 0.9, height: 1.2 }, 0.65)).toBe(false);
  expect(opensAt({ sillHeight: 0, height: 0.4 }, 0.65)).toBe(false); // a low slot that ends under the cut
  expect(opensAt({ sillHeight: 0, height: 2.1 }, 0.65)).toBe(true);
});

it('an opening that runs past the wall is clamped to it', () => {
  const full = area(rectRoom, none);
  expect(full - area(rectRoom, { ...none, openings: [opening(0, 3.5, 2, 0, 2.1)] })).toBeCloseTo(0.5 * T, 6);
});

it('an L-shaped room: the band follows the notch (perimeter x thickness, five convex corners, one concave)', () => {
  const band = area(lRoom, none);
  const perimeter = 4 + 2 + 2 + 2 + 2 + 4; // 16
  // Five convex corners add a T x T square each, the concave one removes one.
  expect(band).toBeCloseTo(perimeter * T + (5 - 1) * T * T, 6);
  const mesh = wallCapFor(lRoom, none, 0.65)!;
  expect(meshArea(mesh)).toBeCloseTo(band, 4);
  // No band inside the notch's room: a point of the room's interior is not covered.
  expect(coversPoint(mesh, 1, 1)).toBe(false);
  expect(coversPoint(mesh, 4 + T / 2, 1)).toBe(true);
});

it('an interior wall the cut passes through is capped; a hanging wall above the cut is not; a door in it is a gap', () => {
  const base = area(rectRoom, none);
  const wallDoc: WallCapDoc = { ...none, structures: [wall('w1')] };
  expect(area(rectRoom, wallDoc)).toBeCloseTo(base + 2 * 0.1, 6);
  expect(area(rectRoom, { ...none, structures: [wall('w1', { drop: 0.5 })] })).toBeCloseTo(base, 6); // underside at 2.1 m
  const door = { structureId: 'w1', offset: 0.5, width: 0.8, sillHeight: 0, height: 2.1 };
  expect(area(rectRoom, { ...wallDoc, structureOpenings: [door] })).toBeCloseTo(base + (2 - 0.8) * 0.1, 6);
  // A window of the interior wall above the cut leaves it solid.
  expect(area(rectRoom, { ...wallDoc, structureOpenings: [{ ...door, sillHeight: 0.9, height: 1 }] })).toBeCloseTo(base + 2 * 0.1, 6);
  // A column.
  const column = { id: 'c1', kind: 'COLUMN', shape: 'RECT', x: 2, z: 1.5, width: 0.4, depth: 0.4, rotationY: 0 } as unknown as WallCapDoc['structures'][number];
  expect(area(rectRoom, { ...none, structures: [column] })).toBeCloseTo(base + 0.16, 6);
});

it('nothing to cap: a cut at or above the top, no cut, too few walls', () => {
  expect(wallCapShape(rectRoom, none, 2.6)).toEqual([]);
  expect(wallCapShape(rectRoom, none, 0)).toEqual([]);
  expect(wallCapShape({ walls: [], height: 2.6 }, none, 0.65)).toEqual([]);
  expect(wallCapMesh([])).toBeNull();
});

/** True when a triangle of the mesh covers the point (x, z). */
function coversPoint(m: MeshData, x: number, z: number): boolean {
  const p = (i: number): [number, number] => [m.positions[i * 3]!, m.positions[i * 3 + 2]!];
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [p(m.indices[i]!), p(m.indices[i + 1]!), p(m.indices[i + 2]!)];
    const s = (u: [number, number], v: [number, number]) => (u[0] - x) * (v[1] - z) - (v[0] - x) * (u[1] - z);
    const d = [s(a, b), s(b, c), s(c, a)];
    if (d.every((v) => v >= -1e-9) || d.every((v) => v <= 1e-9)) return true;
  }
  return false;
}

// P3-3f: the cap of a shared wall body (the region between two inner faces, 0.2 m apart, 3 m long, 2.6 m high).
const body = (openings: SharedWallBody['openings'] = []): SharedWallBody => ({
  id: 'a:1|b:3', levelId: 'l0', a: { spaceId: 'a', wallIndex: 1 }, b: { spaceId: 'b', wallIndex: 3 },
  polygon: [[4, 0], [4, 3], [4.2, 3], [4.2, 0]], yMin: 0, yMax: 2.6, thickness: 0.2, u0: 0, u1: 3, bInterval: [0, 3], openings,
  confidence: 'normal', placementFlag: false, loadBearingNote: true, thickHint: false,
});

it('a shared body\'s cap is the whole slot between the inner faces at a cut inside its height range, nothing outside it', () => {
  expect(multiArea(bodyCapShape(body(), 0.65))).toBeCloseTo(3 * 0.2, 6);
  expect(bodyCapShape(body(), 2.7)).toEqual([]);
  expect(bodyCapShape(body(), 0)).toEqual([]);
  const mesh = bodyCapFor(body(), 0.65)!;
  expect(meshArea(mesh)).toBeCloseTo(0.6, 4);
  for (let i = 1; i < mesh.positions.length; i += 3) expect(mesh.positions[i]).toBe(0);
});

it('a shared body\'s cap is open where an opening spans the cut, through the whole thickness, and closed where it does not', () => {
  const door = { u0: 1, u1: 1.9, y0: 0, y1: 2.1 };
  expect(multiArea(bodyCapShape(body([door]), 0.65))).toBeCloseTo(3 * 0.2 - 0.9 * 0.2, 6);
  const window = { u0: 1, u1: 1.9, y0: 0.9, y1: 2.1 };
  expect(multiArea(bodyCapShape(body([window]), 0.65))).toBeCloseTo(0.6, 6); // the sill is above the cut: the wall is solid there
});

it('P3-3f: the band is left out over an interval a shared body replaces at the cut height, only there and only at those heights', () => {
  const whole = area(rectRoom, none);
  const skip = (over: object) => ({ ...none, skips: [{ wallIndex: 1, u0: 0, u1: 3, y0: 0, y1: 2.6, ...over }] });
  // east wall, full length: the 0.1 m x 3 m strip goes (the body's own cap is drawn there instead)
  expect(area(rectRoom, skip({}))).toBeCloseTo(whole - 3 * T, 6);
  // none of it enters the neighbour's side: nothing of the band is left east of x = 4 between the wall's ends
  const mesh = wallCapFor(rectRoom, skip({}), 0.65)!;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]!, z = mesh.positions[i + 2]!;
    if (z > 0 && z < 3) expect(x).toBeLessThanOrEqual(4 + 1e-6);
  }
  // a part of the wall only
  expect(area(rectRoom, skip({ u0: 1, u1: 2 }))).toBeCloseTo(whole - 1 * T, 6);
  // the body ends below the cut (a lower neighbour) or starts above it: the room's own band stays
  expect(area(rectRoom, skip({ y1: 0.5 }))).toBeCloseTo(whole, 6);
  expect(area(rectRoom, skip({ y0: 1 }))).toBeCloseTo(whole, 6);
  // a door in the same wall is no extra gap inside the skipped part
  expect(area(rectRoom, { ...skip({}), openings: [opening(1, 1, 0.9, 0, 2.1)] })).toBeCloseTo(whole - 3 * T, 6);
});

it('E31: a skip with `corners` that reaches a wall end takes the corner square with it; without the flag, or short of the end, the corner stays', () => {
  const whole = area(rectRoom, none);
  const skip = (over: object) => ({ ...none, skips: [{ wallIndex: 1, u0: 0, u1: 3, y0: -Infinity, y1: Infinity, ...over }] });
  // East wall (x = 4), its whole length: the strip and both corner squares go.
  expect(area(rectRoom, skip({ corners: true }))).toBeCloseTo(whole - 3 * T - 2 * T * T, 6);
  expect(area(rectRoom, skip({}))).toBeCloseTo(whole - 3 * T, 6);
  // Reaching one end only: one corner.
  expect(area(rectRoom, skip({ corners: true, u0: 1 }))).toBeCloseTo(whole - 2 * T - T * T, 6);
  expect(area(rectRoom, skip({ corners: true, u0: 1, u1: 2 }))).toBeCloseTo(whole - 1 * T, 6);
  // The neighbouring walls keep their own band: a point of the south wall's band next to the corner is still capped.
  const mesh = wallCapFor(rectRoom, skip({ corners: true }), 0.65)!;
  expect(coversPoint(mesh, 3.9, -T / 2)).toBe(true);
  expect(coversPoint(mesh, 4 + T / 2, -T / 2)).toBe(false);
  // Every wall lifted: nothing is left to cap.
  const all = { ...none, skips: [0, 1, 2, 3].map((wallIndex) => ({ wallIndex, u0: 0, u1: wallIndex % 2 === 0 ? 4 : 3, y0: -Infinity, y1: Infinity, corners: true })) };
  expect(wallCapFor(rectRoom, all, 0.65)).toBeNull();
});
