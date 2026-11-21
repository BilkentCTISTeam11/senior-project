import { describe, expect, it } from 'vitest';
import { corpusHomes } from './__fixtures__/homeCorpus';
import type { MeshData } from './extrude';
import { homeDollhouseRooms, type DollhouseInput, type DollhouseRoomGeometry } from './homeDollhouse';
import { bakeHomeLevels, HOME_BAKE_COLORS } from './homeShell';
import { homeOf, LEVELS, rect, space } from './roomStairTestKit';

/**
 * LV-8c adoption in the overview's baked levels: the platform's wall-side caps join the level's WALL mesh (wall colour: they lie on the
 * wall's inner face, so they fade and clip with the walls and leave no floor-tone strip behind a faded wall); the baked slabs are as before.
 * The overview draws no ceiling, so dropped ceilings, the frame and thin slabs (`ceilingDetail`) never reach the bake.
 */
const TWO = LEVELS.slice(0, 2);
const WALL_RAISED = { id: 'rw', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 };
const MID_RAISED = { id: 'ra', x: 1.5, z: 1, width: 1, depth: 1, elevation: 0.2 };
const DROP = { id: 'dc', x: 3, z: 0, width: 2, depth: 4, elevation: 0.3 };
const FRAME = { width: 0.6, elevation: 0.2 };

const homeWith = (over: Record<string, unknown>): DollhouseInput =>
  homeOf([space('S', 'L0', { x: 0, z: 0, room: { name: 'S', floorPolygon: rect(5, 4), ...over } as never })], [], TWO);

const tri = (m: MeshData, t: number) => {
  const [a, b, c] = [m.indices[t * 3]!, m.indices[t * 3 + 1]!, m.indices[t * 3 + 2]!];
  const y = [m.positions[a * 3 + 1]!, m.positions[b * 3 + 1]!, m.positions[c * 3 + 1]!];
  const ny = [m.normals[a * 3 + 1]!, m.normals[b * 3 + 1]!, m.normals[c * 3 + 1]!];
  return { y, ny, a, b, c };
};
/** Triangles whose normals are horizontal and that reach `h` above the floor but not above `h + eps`: the platform's side at elevation `h`. */
const sideFacesAt = (m: MeshData, h: number): number => {
  let n = 0;
  for (let t = 0; t < m.indices.length / 3; t++) {
    const { y, ny } = tri(m, t);
    if (ny.every((v) => Math.abs(v) < 1e-6) && Math.abs(Math.max(...y) - h) < 1e-5 && Math.min(...y) < 1e-5) n++;
  }
  return n;
};
const triCount = (m: MeshData) => m.indices.length / 3;
const stripCaps = (rooms: DollhouseRoomGeometry[]): DollhouseRoomGeometry[] =>
  rooms.map((r) => {
    const { raisedWallCaps: _caps, ...parts } = r.parts;
    return { ...r, parts };
  });
const bake = (rooms: DollhouseRoomGeometry[]) => bakeHomeLevels(rooms)[0]!;

describe('bakeHomeLevels: the raised wall caps', () => {
  const rooms = homeDollhouseRooms(homeWith({ raisedAreas: [WALL_RAISED] })).rooms;
  const capTriangles = rooms[0]!.parts.raisedWallCaps!.reduce((t, m) => t + triCount(m), 0);

  it('the room has caps against two walls (the fixture is meaningful)', () => {
    expect(rooms[0]!.parts.raisedWallCaps!.length).toBeGreaterThan(0);
    expect(capTriangles).toBeGreaterThan(0);
  });

  it('adds exactly the caps to the level walls, in wall colour, and nothing to the slabs', () => {
    const withCaps = bake(rooms);
    const without = bake(stripCaps(rooms));
    expect(triCount(withCaps.walls) - triCount(without.walls)).toBe(capTriangles);
    expect(withCaps.slabs).toEqual(without.slabs);
    // every vertex of the added triangles is wall-coloured: the cap triangles are the last ones merged of the room's wall list or anywhere,
    // so check by geometry: the cap faces (side faces from the floor up to the platform) exist in the walls and carry the wall colour
    const w = HOME_BAKE_COLORS.wall;
    const rgb = [parseInt(w.slice(1, 3), 16) / 255, parseInt(w.slice(3, 5), 16) / 255, parseInt(w.slice(5, 7), 16) / 255];
    for (let t = 0; t < triCount(withCaps.walls); t++) {
      const { y, ny, a } = tri(withCaps.walls, t);
      if (ny.every((v) => Math.abs(v) < 1e-6) && Math.abs(Math.max(...y) - 0.3) < 1e-5 && Math.min(...y) < 1e-5) {
        expect(Array.from(withCaps.walls.colors.slice(a * 3, a * 3 + 3))).toEqual(rgb.map((c) => Math.fround(c)));
      }
    }
    expect(sideFacesAt(withCaps.walls, 0.3)).toBeGreaterThan(sideFacesAt(without.walls, 0.3));
  });

  it('leaves no floor-tone side strip in the slabs (nothing stays behind when the walls fade)', () => {
    expect(sideFacesAt(bake(rooms).slabs, 0.3)).toBe(0);
  });

  it('a home without raised areas bakes byte for byte as before', () => {
    const plain = homeDollhouseRooms(homeWith({})).rooms;
    expect('raisedWallCaps' in plain[0]!.parts).toBe(false);
    expect(bake(plain)).toEqual(bake(stripCaps(plain)));
  });

  it('a platform clear of the walls adds no cap and changes nothing', () => {
    const mid = homeDollhouseRooms(homeWith({ raisedAreas: [MID_RAISED] })).rooms;
    expect('raisedWallCaps' in mid[0]!.parts).toBe(false);
    expect(sideFacesAt(bake(mid).walls, 0.2)).toBeGreaterThan(0); // its free risers are in the walls, as before
  });
});

describe('bakeHomeLevels: ceilingDetail never reaches the bake', () => {
  it('a dropped ceiling, a ceiling frame and a raised area bake byte for byte the same with ceilingDetail on and off', () => {
    const input = homeWith({ raisedAreas: [WALL_RAISED], ceilingAreas: [DROP], ceilingFrame: FRAME });
    const off = homeDollhouseRooms(input).rooms;
    const on = homeDollhouseRooms(input, { ceilingDetail: true }).rooms;
    expect(Object.keys(on[0]!.parts)).toContain('droppedCeilingTops');
    expect(Object.keys(off[0]!.parts)).not.toContain('droppedCeilingTops');
    expect(bake(on)).toEqual(bake(off));
  });
});

describe('ceilingDetail leaves every other part of the room as it was (the overview reads its rooms with it on)', () => {
  it('walls, corners, floor parts, structures, raised parts and bounds are equal with detail on and off, for a dropped area plus a frame plus a platform', () => {
    const input = homeWith({ raisedAreas: [WALL_RAISED], ceilingAreas: [DROP], ceilingFrame: FRAME });
    const off = homeDollhouseRooms(input);
    const on = homeDollhouseRooms(input, { ceilingDetail: true });
    const keep = ({ droppedCeilingTops: _a, droppedCeilingRisers: _b, droppedCeilingWallCaps: _c, ceilingFrameTops: _d, ceilingFrameRisers: _e, slabTops: _f, ...rest }: DollhouseRoomGeometry['parts'] & Record<string, unknown>) => rest;
    expect(keep(on.rooms[0]!.parts)).toEqual(keep(off.rooms[0]!.parts));
    expect({ ...on.rooms[0]!, parts: 0 }).toEqual({ ...off.rooms[0]!, parts: 0 });
    expect(on.bounds).toEqual(off.bounds);
  });
});

describe('the S0 corpus', () => {
  it('has no raised or ceiling areas, so its bakes cannot change (a corpus home with areas would make this change intended)', () => {
    const homes = corpusHomes();
    expect(homes.length).toBeGreaterThan(10);
    for (const h of homes) {
      for (const s of h.input.spaces) {
        expect(s.room.raisedAreas ?? [], `${h.id}/${s.id} raisedAreas`).toEqual([]);
        expect(s.room.ceilingAreas ?? [], `${h.id}/${s.id} ceilingAreas`).toEqual([]);
        expect(s.room.ceilingFrame, `${h.id}/${s.id} ceilingFrame`).toBeUndefined();
      }
    }
  });
});
