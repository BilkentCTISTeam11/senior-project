import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { extrudeRoom, type MeshData } from './extrude';
import { applyStairwellCut } from './roomStairwell';
import { homeDollhouse, homeDollhouseRooms, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { homeOf, LEVELS, meshBox, rect, space, stairConn } from './roomStairTestKit';
import evim from './__fixtures__/evimStairHome.json';

/**
 * LV-8c follow-up: the home dollhouse (and the villa walk, which builds rooms through the same `homeDollhouseRooms`) draws
 * raised floors with their wall-side caps; `ceilingDetail` adds dropped ceilings and the frame (off by default).
 */
const TWO = LEVELS.slice(0, 2);
const digest = (v: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(v, (_k, x) => (ArrayBuffer.isView(x) ? Array.from(x as unknown as ArrayLike<number>) : x)))
    .digest('hex')
    .slice(0, 16);

type Over = Parameters<typeof space>[2];
const at = (id: string, levelId: string, w: number, d: number, x: number, z: number, over: Over = {}): DollhouseSpace =>
  space(id, levelId, { x, z, ...over, room: { name: id, floorPolygon: rect(w, d), ...(over.room ?? {}) } });

const L_SHAPE: Vec2[] = [[0, 0], [5, 0], [5, 2], [2, 2], [2, 4], [0, 4]];
const STAIR = { version: 1, type: 'STRAIGHT', origin: [0.5, 1.5], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as const;
const door = { id: 'd1', kind: 'DOOR', wallIndex: 0, offset: 1, width: 0.9, height: 2.1, sillHeight: 0 } as never;
const plainHome = (): DollhouseInput =>
  homeOf(
    [
      at('R', 'L0', 6, 4, 0, 0, { room: { ceilingHeight: 5.6, openings: [door] } }),
      at('U', 'L1', 5, 4, -2.6, 0),
      at('A', 'L0', 2, 3, -2, 0.5),
      at('L', 'L0', 5, 4, 8, 0, { room: { floorPolygon: L_SHAPE } }),
    ],
    [stairConn(STAIR, { id: 'c1', spaceAId: 'A', spaceBId: 'U' })],
    TWO,
  );

const DROP = { id: 'dc', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 };
const FRAME = { width: 0.6, elevation: 0.2, profile: [{ run: 0.3, drop: 0.2 }, { run: 0.3, drop: 0.1 }] };
const SLAB = { id: 'cloud', x: 2.5, z: 1, width: 1.5, depth: 2, elevation: 0.3, thickness: 0.05 };
const midRaised = { id: 'ra', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 };
const wallRaised = { id: 'rw', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 };
const ceilingRoom = (ceilingDetail?: boolean, areas: unknown[] = [DROP], frame: unknown = FRAME) =>
  homeDollhouse(
    homeOf([at('S', 'L0', 5, 4, 0, 0, { room: { raisedAreas: [midRaised], ceilingAreas: areas, ceilingFrame: frame } as never })], [], TWO),
    ceilingDetail === undefined ? {} : { ceilingDetail },
  ).rooms[0]!;
const raisedHome = (areas: unknown[]): DollhouseInput => homeOf([at('S', 'L0', 5, 4, 0, 0, { room: { raisedAreas: areas } as never })], [], TWO);
const median = (f: () => void, n = 15): number => {
  f();
  const t = Array.from({ length: n }, () => { const a = performance.now(); f(); return performance.now() - a; }).sort((x, y) => x - y);
  return t[Math.floor(n / 2)]!;
};

describe('byte identity (hashes captured on the code before the change)', () => {
  it('a home without raised areas or ceilingDetail renders as before (rooms, stair, cuts)', () => {
    expect(digest(homeDollhouse(plainHome()))).toBe('0b071fc3ec3cda41');
    expect(digest(homeDollhouse(plainHome(), { ceilingDetail: false }))).toBe('0b071fc3ec3cda41');
    // ceilingDetail on, but no room has a ceiling area or frame: nothing changes.
    expect(digest(homeDollhouse(plainHome(), { ceilingDetail: true }))).toBe('0b071fc3ec3cda41');
    expect(digest(homeDollhouse(evim as never as DollhouseInput))).toBe('b296b9b7e13e8a8e');
    expect(digest(homeDollhouse(evim as never as DollhouseInput, { ceilingDetail: true }))).toBe('b296b9b7e13e8a8e');
  });

  it('with ceilingDetail absent, ceiling areas and the frame are ignored and a raised area clear of the walls adds no key', () => {
    const home = homeOf([at('S', 'L0', 5, 4, 0, 0, { room: { raisedAreas: [midRaised], ceilingAreas: [DROP], ceilingFrame: FRAME } as never })], [], TWO);
    expect(digest(homeDollhouse(home))).toBe('3ebf589aa9efd8f7');
    expect(Object.keys(homeDollhouse(home).rooms[0]!.parts).sort()).toEqual(
      ['corners', 'floor', 'floorBands', 'floorBottom', 'floorEdge', 'raisedRisers', 'raisedTops', 'structures', 'walls'],
    );
  });
});

describe('raised floors in the home dollhouse (the walk builds rooms through the same builder)', () => {
  it('an area against two walls: top at its elevation, free risers, and wall caps equal to extrudeRoom', () => {
    const r = homeDollhouse(raisedHome([wallRaised])).rooms[0]!;
    const direct = extrudeRoom({ floorPolygon: rect(5, 4), ceilingHeight: 2.6, openings: [], structures: [], structureOpenings: [], raisedAreas: [wallRaised] });
    expect(direct.raisedWallCaps.length).toBeGreaterThan(0);
    expect(r.parts.raisedWallCaps).toEqual(direct.raisedWallCaps);
    expect(r.parts.raisedTops).toEqual(direct.raisedTops);
    expect(r.parts.raisedRisers).toEqual(direct.raisedRisers);
    const top = meshBox(r.parts.raisedTops[0]!);
    expect(top.y0).toBeCloseTo(0.3, 6);
    expect(top.y1).toBeCloseTo(0.3, 6);
    const caps = r.parts.raisedWallCaps!;
    expect(caps.every((m) => m.positions.length > 0 && m.positions.every(Number.isFinite))).toBe(true);
    for (const c of caps) {
      const b = meshBox(c);
      expect(b.y0).toBeCloseTo(0, 6);
      expect(b.y1).toBeCloseTo(0.3, 6);
      // on the wall's inner face: x = 0 or z = 0 (the area meets the left and the front wall)
      expect(b.x0 === b.x1 || b.z0 === b.z1).toBe(true);
    }
    expect(Math.min(...r.parts.floor.positions.filter((_, i) => i % 3 === 1))).toBe(0);
  });

  it('a room on a raised level keeps its elevation logic: the transform carries it, the parts stay in the room frame', () => {
    const home = homeOf([at('U', 'L1', 5, 4, 0, 0, { elevation: 0.15, room: { raisedAreas: [wallRaised] } as never })], [], TWO);
    const r = homeDollhouse(home).rooms[0]!;
    expect(r.transform.y).toBeCloseTo(2.95, 9);
    expect(meshBox(r.parts.raisedTops[0]!).y0).toBeCloseTo(0.3, 6);
    expect(r.parts.raisedWallCaps!.length).toBeGreaterThan(0);
  });

  it('a ring area (hole): the top has the hole, the hole edge gets a riser, the outer wall sides get caps', () => {
    const ring = { id: 'ring', x: 0, z: 0, width: 5, depth: 4, elevation: 0.2, polygon: rect(5, 4), holes: [[[1.5, 1.2], [3.5, 1.2], [3.5, 2.8], [1.5, 2.8]] as Vec2[]] };
    const r = homeDollhouse(raisedHome([ring])).rooms[0]!;
    const direct = extrudeRoom({ floorPolygon: rect(5, 4), ceilingHeight: 2.6, openings: [], structures: [], structureOpenings: [], raisedAreas: [ring as never] });
    expect(r.parts.raisedTops).toEqual(direct.raisedTops);
    expect(r.parts.raisedRisers).toEqual(direct.raisedRisers);
    expect(r.parts.raisedRisers.length).toBeGreaterThan(0);
    expect(r.parts.raisedWallCaps).toEqual(direct.raisedWallCaps);
    expect(r.parts.raisedWallCaps!.length).toBeGreaterThan(0);
  });

  it('a room with no areas has no raised parts and no extra keys', () => {
    const r = homeDollhouse(raisedHome([])).rooms[0]!;
    expect(r.parts.raisedTops).toEqual([]);
    expect(r.parts.raisedRisers).toEqual([]);
    expect('raisedWallCaps' in r.parts).toBe(false);
  });

  it('the floor cut (stairwell or gallery void) clips a cap where its opening reaches the wall', () => {
    const area = { id: 'rc', x: 0, z: 0, width: 3, depth: 4, elevation: 0.2 };
    const geometry = extrudeRoom({ floorPolygon: rect(5, 4), ceilingHeight: 2.6, openings: [], structures: [], structureOpenings: [], raisedAreas: [area] });
    const length = (ms: readonly MeshData[]) => ms.reduce((t, m) => { const b = meshBox(m); return t + Math.max(b.x1 - b.x0, b.z1 - b.z0); }, 0);
    const before = geometry.raisedWallCaps;
    expect(length(before)).toBeGreaterThan(0);
    // The opening (x 0.5..2, z 0..1.5) reaches the front wall inside the platform's cap (x 0..3).
    const cut = applyStairwellCut(geometry, { floorPolygon: rect(5, 4), raisedAreas: [area] }, [[[0.5, 0], [2, 0], [2, 1.5], [0.5, 1.5]]]);
    expect(cut).not.toBe(geometry);
    expect(cut.raisedWallCaps!.every((m) => m.positions.every(Number.isFinite))).toBe(true);
    expect(length(cut.raisedWallCaps!)).toBeLessThan(length(before) - 1e-6);
    expect(before).toBe(geometry.raisedWallCaps); // the input is never mutated
  });

  it('shared walls: a cap is not built where a shared body replaces the wall, and partly clipped at its edge', () => {
    const area = { id: 'rs', x: 0, z: 0, width: 3, depth: 4, elevation: 0.2 };
    const room = { floorPolygon: rect(5, 4), ceilingHeight: 2.6, openings: [], structures: [], structureOpenings: [], raisedAreas: [area] };
    const len = (ms: readonly MeshData[]) => ms.map((m) => { const b = meshBox(m); return [Math.round(b.x0 * 1e3) / 1e3, Math.round(b.x1 * 1e3) / 1e3, Math.round(b.z0 * 1e3) / 1e3, Math.round(b.z1 * 1e3) / 1e3]; });
    const none = extrudeRoom(room).raisedWallCaps;
    expect(len(none)).toContainEqual([0, 3, 0, 0]);
    // wall 0 is the front wall (z = 0, u along +x): the body replaces u 1..2 over the whole height, then everything of it.
    const mid = extrudeRoom(room, undefined, { skipWallIntervals: [{ wallIndex: 0, u0: 1, u1: 2, y0: 0, y1: 2.6 }] }).raisedWallCaps;
    expect(len(mid)).toContainEqual([0, 1, 0, 0]);
    expect(len(mid)).toContainEqual([2, 3, 0, 0]);
    expect(len(mid)).not.toContainEqual([0, 3, 0, 0]);
    const all = extrudeRoom(room, undefined, { skipWallIntervals: [{ wallIndex: 0, u0: 0, u1: 5, y0: 0, y1: 2.6 }] }).raisedWallCaps;
    expect(len(all).some((b) => b[2] === 0 && b[3] === 0)).toBe(false);
    // a skip that does not span the platform's height (a body that starts above it) leaves the cap
    const high = extrudeRoom(room, undefined, { skipWallIntervals: [{ wallIndex: 0, u0: 0, u1: 5, y0: 1, y1: 2.6 }] }).raisedWallCaps;
    expect(len(high)).toEqual(len(none));
  });
});

describe('ceilingDetail (first-person views)', () => {
  it('off (absent or false): no ceiling part at all', () => {
    for (const r of [ceilingRoom(), ceilingRoom(false)]) {
      for (const k of ['droppedCeilingTops', 'droppedCeilingRisers', 'droppedCeilingWallCaps', 'ceilingFrameTops', 'ceilingFrameRisers', 'slabTops']) {
        expect(k in r.parts).toBe(false);
      }
    }
  });

  it('on: a dropped area and a frame profile are built, equal to extrudeRoom, and the raised floor is still there', () => {
    const r = ceilingRoom(true);
    const direct = extrudeRoom({
      floorPolygon: rect(5, 4), ceilingHeight: 2.6, openings: [], structures: [], structureOpenings: [],
      raisedAreas: [midRaised], ceilingAreas: [DROP], ceilingFrame: FRAME,
    } as never);
    expect(direct.droppedCeilingTops.length).toBeGreaterThan(0);
    expect(r.parts.droppedCeilingTops).toEqual(direct.droppedCeilingTops);
    expect(r.parts.droppedCeilingRisers).toEqual(direct.droppedCeilingRisers);
    expect(r.parts.droppedCeilingWallCaps).toEqual(direct.droppedCeilingWallCaps);
    expect(r.parts.ceilingFrameTops!.length).toBeGreaterThan(0);
    expect(r.parts.ceilingFrameTops).toEqual(direct.ceilingFrameTops);
    expect(r.parts.ceilingFrameRisers!.length).toBeGreaterThan(0);
    expect(r.parts.droppedCeilingWallCaps!.length).toBeGreaterThan(0);
    expect(r.parts.raisedTops).toHaveLength(1);
    // the soffit hangs at ceiling height minus the drop
    expect(meshBox(r.parts.droppedCeilingTops![0]!).y0).toBeCloseTo(2.6 - 0.3, 6);
  });

  it('on: thin slab tops are built too; the room keeps drawing when the walls and floor are unchanged', () => {
    const on = ceilingRoom(true, [SLAB], undefined);
    expect(on.parts.slabTops!.length).toBeGreaterThan(0);
    const off = ceilingRoom(false, [SLAB], undefined);
    expect(on.parts.floor).toEqual(off.parts.floor);
    expect(on.parts.walls).toEqual(off.parts.walls);
  });

  it('on with a ceiling that cannot be built: the room is still drawn, without the ceiling parts', () => {
    const bad = { id: 'bad', x: 0, z: 0, width: 2, depth: 2, elevation: Number.NaN };
    const r = ceilingRoom(true, [bad], undefined);
    expect(r.spaceId).toBe('S');
    const off = ceilingRoom(false, [bad], undefined);
    for (const k of ['droppedCeilingTops', 'droppedCeilingRisers', 'droppedCeilingWallCaps', 'ceilingFrameTops', 'ceilingFrameRisers', 'slabTops']) expect(k in r.parts).toBe(false);
    expect(r.parts.walls).toEqual(off.parts.walls);
    expect(r.parts.floor).toEqual(off.parts.floor);
  });

  it('stairs do not depend on the options', () => {
    const base = homeDollhouse(plainHome()).stairs;
    expect(base.length).toBe(1);
    expect(digest(homeDollhouse(plainHome(), { ceilingDetail: true }).stairs)).toBe(digest(base));
  });
});

describe('cost of building a 30-room home', () => {
  const big = (raised: boolean, detail = false): DollhouseInput =>
    homeOf(
      Array.from({ length: 30 }, (_, i) =>
        at(`r${i}`, i % 2 ? 'L1' : 'L0', 5, 4, (i % 6) * 6, Math.floor(i / 6) * 5, {
          room: { openings: [door], ...(raised ? { raisedAreas: [wallRaised] } : {}), ...(detail ? { ceilingAreas: [DROP], ceilingFrame: FRAME } : {}) } as never,
        }),
      ),
      [],
      TWO,
    );
  it('stays within a small margin of the plain home (measured on the code before: 2.9 ms plain, 3.0 ms with 30 raised areas)', () => {
    const plain = median(() => homeDollhouseRooms(big(false)));
    const raised = median(() => homeDollhouseRooms(big(true)));
    const detail = median(() => homeDollhouseRooms(big(true, true), { ceilingDetail: true }));
    console.log(`30 rooms: plain ${plain.toFixed(1)} ms, raised ${raised.toFixed(1)} ms, raised + ceilingDetail ${detail.toFixed(1)} ms`);
    expect(raised).toBeLessThan(plain * 2 + 5);
    expect(detail).toBeLessThan(plain * 6 + 20);
  });
});
