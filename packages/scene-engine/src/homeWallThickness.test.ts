import { describe, expect, it } from 'vitest';
import { SceneDocumentSchema, emptyScene, spaceToHome, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { designLayerIssues } from './designZones';
import { designOf, effectiveRoom } from './effectiveRoom';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { sharedWalls } from './sharedWalls';
import { nicheMax } from './designZones';
import { hasSharedWall, profileRoom, shellThicknessesOf, wallProfileSignature, wallThicknessProfile, type WallThicknessProfile } from './homeWallThickness';
import { wallShellFallsBack, wallThicknessOf } from './wallThickness';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const clockwise = (p: Vec2[]): Vec2[] => [...p].reverse();

type Over = Partial<Omit<DollhouseSpace, 'room'>> & { room?: Partial<DollhouseSpace['room']> };
function space(id: string, over: Over = {}): DollhouseSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false, ...room },
    ...rest,
  };
}
const home = (spaces: DollhouseSpace[]): DollhouseInput => ({
  levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }],
  spaces,
  connections: [],
});
/** The room document of `a` as the editor holds it: ids `w0..`, typed thicknesses by stored index. */
const roomOf = (polygon: Vec2[], typed: Record<number, number> = {}) => ({
  floorPolygon: polygon,
  walls: polygon.map((_, i) => ({ id: `w${i}`, ...(typed[i] !== undefined ? { thickness: typed[i] } : {}) })),
});
const profileOf = (h: DollhouseInput, id = 'a', typed: Record<number, number> = {}, polygon?: Vec2[]) => {
  const sp = h.spaces.find((s) => s.id === id)!;
  return wallThicknessProfile({ spaceId: id, room: roomOf(polygon ?? [...sp.room.floorPolygon], typed), home: h, shared: sharedWalls(h) });
};
/** `a` (4 x 3) and `b` whose left inner face is `d` to the right of a's right inner face (stored wall 1 of `a`, CCW). */
const pair = (d: number, bOver: Over = {}) => home([space('a'), space('b', { x: 4 + d, ...bOver })]);
const T = { 1: 0.4 };

describe('wallThicknessProfile: free and shared walls (strict rule)', () => {
  it('a room alone: every wall is free; a typed value is active', () => {
    const p = profileOf(home([space('a')]), 'a', T)!;
    expect(p.walls).toHaveLength(4);
    expect(p.walls.map((w) => w.shared)).toEqual([false, false, false, false]);
    expect(p.walls[1]).toMatchObject({ wallId: 'w1', storedIndex: 1, ccwIndex: 1, typed: 0.4, effective: 0.4, source: 'TYPED', inactiveTyped: false, notes: [] });
    expect(p.walls[0]).toMatchObject({ effective: 0.1, source: 'DEFAULT', inactiveTyped: false });
    expect(p.walls[0]!.typed).toBeUndefined();
    expect(hasSharedWall(p)).toBe(false);
  });

  it('d = 0.29 with T = 0.40: merged body, the wall is shared, the typed value is stored but inactive', () => {
    const p = profileOf(pair(0.29), 'a', T)!;
    expect(p.walls[1]).toMatchObject({ shared: true, source: 'SHARED', typed: 0.4, inactiveTyped: true, notes: [] });
    expect(p.walls[1]!.derived).toBeCloseTo(0.29, 6);
    expect(p.walls[1]!.effective).toBeCloseTo(0.29, 6);
    expect(p.walls.filter((w) => w.shared)).toHaveLength(1);
    expect(hasSharedWall(p)).toBe(true);
  });

  it('d = 0.30 is the last merged distance, 0.31 is not: free, the typed value active, and it reaches into the room (INTRUDES)', () => {
    expect(profileOf(pair(0.3), 'a', T)!.walls[1]!.shared).toBe(true);
    const p = profileOf(pair(0.31), 'a', T)!;
    expect(p.walls[1]).toMatchObject({ shared: false, source: 'TYPED', effective: 0.4, inactiveTyped: false });
    expect(p.walls[1]!.derived).toBeUndefined();
    expect(p.walls[1]!.notes).toHaveLength(1);
    expect(p.walls[1]!.notes[0]).toMatchObject({ kind: 'INTRUDES', otherSpaceId: 'b' });
    expect(p.walls[1]!.notes[0]!.gap).toBeCloseTo(0.31, 6);
    // the neighbour's own wall reports it the same way
    const pb = profileOf(pair(0.31), 'b', { 3: 0.4 })!;
    expect(pb.walls[3]!.notes[0]).toMatchObject({ kind: 'INTRUDES', otherSpaceId: 'a' });
  });

  it('d = 0.45 with T = 0.40: free, active, no intrusion; an untyped wall never reports one', () => {
    const p = profileOf(pair(0.45), 'a', T)!;
    expect(p.walls[1]).toMatchObject({ shared: false, source: 'TYPED', effective: 0.4, notes: [] });
    expect(profileOf(pair(0.31), 'a')!.walls[1]!.notes).toEqual([]);
  });

  it('T equal to the gap (coplanar faces) is not an intrusion', () => {
    expect(profileOf(pair(0.4), 'a', T)!.walls[1]!.notes).toEqual([]);
  });

  it('inner faces that cross (CROSSING note): not a neighbour, a typed body is reported', () => {
    const p = profileOf(pair(0.02), 'a', T)!;
    expect(p.walls[1]).toMatchObject({ shared: false, source: 'TYPED' });
    expect(p.walls[1]!.notes[0]).toMatchObject({ kind: 'INTRUDES', otherSpaceId: 'b' });
  });

  it('a partly shared wall is shared as a whole (strict)', () => {
    const h = home([space('a'), space('b', { x: 4.12, room: { floorPolygon: rect(2, 1.5) } })]);
    const p = profileOf(h, 'a', T)!;
    expect(p.walls[1]).toMatchObject({ shared: true, inactiveTyped: true });
    expect(p.walls[1]!.derived).toBeCloseTo(0.12, 6);
  });

  it('a wall shared with two neighbours: one deterministic derived value (longest interval, ties by body id), whatever the input order', () => {
    const spaces = () => [
      space('a'),
      space('b', { x: 4.12, z: 0, room: { floorPolygon: rect(2, 1.5) } }),
      space('c', { x: 4.2, z: 1.5, room: { floorPolygon: rect(2, 1.5) } }),
    ];
    const p = profileOf(home(spaces()), 'a', T)!;
    expect(p.walls[1]).toMatchObject({ shared: true });
    expect(p.walls[1]!.derived).toBeCloseTo(0.12, 6);
    const reversed = profileOf(home(spaces().reverse()), 'a', T)!;
    expect(reversed).toEqual(p);
    // the longer interval wins
    const longer = home([space('a'), space('b', { x: 4.12, z: 0, room: { floorPolygon: rect(2, 1) } }), space('c', { x: 4.2, z: 1, room: { floorPolygon: rect(2, 2) } })]);
    expect(profileOf(longer, 'a')!.walls[1]!.derived).toBeCloseTo(0.2, 6);
  });

  it('the neighbour leaves: the typed value is active again (nothing was rewritten)', () => {
    const room = roomOf(rect(4, 3), T);
    const near = pair(0.2);
    const away = pair(2);
    const at = (h: DollhouseInput) => wallThicknessProfile({ spaceId: 'a', room, home: h, shared: sharedWalls(h) })!;
    expect(at(near).walls[1]).toMatchObject({ source: 'SHARED', inactiveTyped: true, typed: 0.4 });
    expect(at(away).walls[1]).toMatchObject({ source: 'TYPED', inactiveTyped: false, effective: 0.4 });
    expect(room.walls[1]!.thickness).toBe(0.4);
  });

  it('a neighbour on another level (no shared height) is not a neighbour; sharing by height works for split levels', () => {
    const upper = home([space('a'), space('b', { levelId: 'L1', x: 4.12 })]);
    expect(profileOf(upper, 'a', T)!.walls[1]!.shared).toBe(false);
    // b's floor 2.0 m above a's: the 0.6 m shared height is enough (>= 0.30), 2.4 m is not
    expect(profileOf(home([space('a'), space('b', { x: 4.12, elevation: 2.0 })]), 'a', T)!.walls[1]!.shared).toBe(true);
    expect(profileOf(home([space('a'), space('b', { x: 4.12, elevation: 2.4 })]), 'a', T)!.walls[1]!.shared).toBe(false);
  });

  it('an OUTDOOR or unplaced neighbour is not a neighbour', () => {
    expect(profileOf(pair(0.12, { kind: 'OUTDOOR' }), 'a', T)!.walls[1]).toMatchObject({ shared: false, source: 'TYPED' });
    expect(profileOf(pair(0.12, { placed: false }), 'a', T)!.walls[1]!.shared).toBe(false);
  });

  it('interior structure walls are not neighbours', () => {
    const wall = { id: 's1', kind: 'WALL', shape: 'RECT', x: 3.95, z: 1.5, width: 2, depth: 0.1, rotationY: Math.PI / 2 } as never;
    const h = home([space('a', { room: { structures: [wall] } })]);
    expect(profileOf(h, 'a', T)!.walls.map((w) => w.shared)).toEqual([false, false, false, false]);
  });
});

describe('wallThicknessProfile: frames', () => {
  it('a clockwise ring maps the counter-clockwise wall back to the stored edge', () => {
    const cw = clockwise(rect(4, 3)); // stored edges: 0 top, 1 right? (see below)
    const h = home([space('a', { room: { floorPolygon: cw } }), space('b', { x: 4.12 })]);
    const p = profileOf(h, 'a', { 1: 0.4 }, cw)!;
    // the right wall (x = 4) of the clockwise ring (0,3)->(4,3)->(4,0)->(0,0) is its stored edge 1: (4,3)->(4,0)
    expect(p.walls.map((w) => w.shared)).toEqual([false, true, false, false]);
    expect(p.walls[1]).toMatchObject({ storedIndex: 1, ccwIndex: 1, wallId: 'w1', typed: 0.4, inactiveTyped: true });
    // a neighbour below shares the bottom wall: CCW edge 0, stored edge n - 2 - 0 = 2
    const below = home([space('a', { room: { floorPolygon: cw } }), space('b', { z: -3.12 })]);
    const q = profileOf(below, 'a', { 2: 0.4 }, cw)!;
    expect(q.walls.map((w) => w.shared)).toEqual([false, false, true, false]);
    expect(q.walls[2]).toMatchObject({ storedIndex: 2, ccwIndex: 0, wallId: 'w2', inactiveTyped: true });
    // and the same neighbour against the counter-clockwise ring is its stored edge 0
    const ccw = home([space('a'), space('b', { z: -3.12 })]);
    expect(profileOf(ccw, 'a')!.walls.map((w) => w.shared)).toEqual([true, false, false, false]);
  });

  it('a rotated clockwise room gives the same stored edge as the unrotated one', () => {
    const cw = clockwise(rect(4, 3));
    const theta = Math.PI / 2;
    const a = space('a', { x: 1, z: 2, rotationY: theta, room: { floorPolygon: cw } });
    const at = spaceToHome(a, 0, [4.12, 0]);
    const b = space('b', { x: at.x, z: at.z, rotationY: theta });
    const p = profileOf(home([a, b]), 'a', { 1: 0.4 }, cw)!;
    expect(p.walls.map((w) => w.shared)).toEqual([false, true, false, false]);
  });
});

describe('wallThicknessProfile: untrusted input and garbage', () => {
  it('no profile when the space is not in the home, the home holds another polygon, or the ring is degenerate', () => {
    const h = pair(0.12);
    const shared = sharedWalls(h);
    expect(wallThicknessProfile({ spaceId: 'zzz', room: roomOf(rect(4, 3)), home: h, shared })).toBeNull();
    expect(wallThicknessProfile({ spaceId: 'a', room: roomOf(rect(4, 3.5)), home: h, shared })).toBeNull();
    expect(wallThicknessProfile({ spaceId: 'a', room: roomOf([[0, 0], [1, 1]]), home: h, shared })).toBeNull();
    expect(wallThicknessProfile({ spaceId: 'a', room: roomOf([[0, 0], [Number.NaN, 0], [1, 1]]), home: h, shared })).toBeNull();
  });

  it('a failed shared-walls computation means every wall is free (still a profile); stale `walls` of another length give no ids and no typed value', () => {
    const h = pair(0.12);
    const p = wallThicknessProfile({ spaceId: 'a', room: roomOf(rect(4, 3), T), home: h, shared: undefined })!;
    expect(p.walls.every((w) => !w.shared)).toBe(true);
    const stale = wallThicknessProfile({ spaceId: 'a', room: { floorPolygon: rect(4, 3), walls: [{ id: 'x', thickness: 0.4 }] }, home: h, shared: sharedWalls(h) })!;
    expect(stale.walls[1]).toMatchObject({ shared: true, inactiveTyped: false });
    expect(stale.walls[1]!.wallId).toBeUndefined();
    expect(stale.walls.every((w) => w.typed === undefined)).toBe(true);
  });

  it('out-of-range and 0.10 typed values read as no typed value; never throws on garbage', () => {
    const p = profileOf(pair(0.45), 'a', { 0: 0.1, 1: 0.9, 2: 0.4 })!;
    expect(p.walls.map((w) => w.typed)).toEqual([undefined, undefined, 0.4, undefined]);
    expect(() => wallThicknessProfile({ spaceId: 'a', room: null as never, home: pair(0.1), shared: undefined })).not.toThrow();
    expect(wallThicknessProfile({ spaceId: 'a', room: null as never, home: pair(0.1), shared: undefined })).toBeNull();
    expect(() => wallThicknessProfile({ spaceId: 'a', room: roomOf(rect(4, 3)), home: { spaces: null } as never, shared: undefined })).not.toThrow();
  });

  it('is pure: the input is not changed, the output is order independent and the signature follows the content', () => {
    const h = pair(0.2);
    const before = JSON.stringify(h);
    const room = roomOf(rect(4, 3), T);
    const shared = sharedWalls(h);
    const a = wallThicknessProfile({ spaceId: 'a', room, home: h, shared })!;
    const b = wallThicknessProfile({ spaceId: 'a', room, home: h, shared })!;
    expect(JSON.stringify(h)).toBe(before);
    expect(a).toEqual(b);
    expect(wallProfileSignature(a)).toBe(wallProfileSignature(b));
    expect(wallProfileSignature(a)).not.toBe(wallProfileSignature(profileOf(pair(0.25), 'a', T)));
    expect(wallProfileSignature(null)).toBe('');
  });
});

describe('profileRoom, shell thicknesses and nicheMax with a profile', () => {
  const shared = (typed: Record<number, number>): { room: ReturnType<typeof roomOf>; profile: WallThicknessProfile } => {
    const room = roomOf(rect(4, 3), typed);
    const h = pair(0.2);
    return { room, profile: wallThicknessProfile({ spaceId: 'a', room, home: h, shared: sharedWalls(h) })! };
  };

  it('returns the SAME room without a profile, without a shared wall that stores a value, or for a profile of another length', () => {
    const { room, profile } = shared({ 0: 0.3 });
    expect(profileRoom(room, null)).toBe(room);
    expect(profileRoom(room, undefined)).toBe(room);
    expect(profileRoom(room, profile)).toBe(room); // wall 1 is shared but stores nothing
    const other = roomOf(rect(4, 3).concat([[0, 1]]), {});
    expect(profileRoom(other, profile)).toBe(other);
    expect(profileRoom({ floorPolygon: rect(4, 3) }, profile).floorPolygon).toHaveLength(4);
  });

  it('removes the typed value of shared walls only, keeps ids, is memoised and never mutates the room', () => {
    const { room, profile } = shared({ 0: 0.3, 1: 0.4 });
    const next = profileRoom(room, profile);
    expect(next).not.toBe(room);
    expect(next.walls.map((w) => ('thickness' in w ? w.thickness : undefined))).toEqual([0.3, undefined, undefined, undefined]);
    expect(next.walls.map((w) => w.id)).toEqual(['w0', 'w1', 'w2', 'w3']);
    expect(room.walls[1]!.thickness).toBe(0.4);
    expect(profileRoom(room, profile)).toBe(next);
    expect(wallThicknessOf(next, 1)).toBe(0.1);
    expect(wallThicknessOf(next, 0)).toBe(0.3);
  });

  it('the shell array: a shared wall keeps the default body, a free wall its typed value', () => {
    const { profile } = shared({ 0: 0.3, 1: 0.4 });
    expect(shellThicknessesOf(profile)).toEqual([0.3, 0.1, 0.1, 0.1]);
  });

  it('nicheMax: without a profile it is the 8k-1 value; with one a shared wall is 0.08 and a free wall keeps its typed cap', () => {
    const { room, profile } = shared({ 0: 0.2, 1: 0.4 });
    expect(nicheMax(room, 1)).toBe(0.25); // 8k-1: min(0.40 - 0.02, 0.25)
    expect(nicheMax(room, 0)).toBe(0.18);
    expect(nicheMax(room, 1, profile)).toBe(0.08);
    expect(nicheMax(room, 0, profile)).toBe(0.18);
    expect(nicheMax(room, 2, profile)).toBe(0.08);
    expect(nicheMax(room, 1, null)).toBe(0.25);
  });

  it('a stored typed value on a shared wall cannot make the free walls fall back to the uniform shell', () => {
    // L room: the 0.5 body of the short stored wall 3 (3.6,2)->(3.6,3) eats its neighbours, so the raw room cannot draw its thicknesses
    const l: Vec2[] = [[0, 0], [4, 0], [4, 2], [3.6, 2], [3.6, 3], [0, 3]];
    const room = roomOf(l, { 3: 0.5, 0: 0.2 });
    const h = home([space('a', { room: { floorPolygon: l } }), space('b', { x: 3.6 + 0.2, z: 2, room: { floorPolygon: rect(2, 1) } })]);
    const profile = wallThicknessProfile({ spaceId: 'a', room, home: h, shared: sharedWalls(h) })!;
    expect(profile.walls[3]).toMatchObject({ shared: true, inactiveTyped: true });
    expect(profile.walls[0]).toMatchObject({ shared: false, source: 'TYPED' });
    expect(wallShellFallsBack(room)).toBe(true);
    expect(nicheMax(room, 0)).toBe(0.08); // 8k-1: the fallback caps free walls too
    const seen = profileRoom(room, profile);
    expect(wallShellFallsBack(seen)).toBe(false);
    expect(nicheMax(room, 0, profile)).toBe(0.18);
  });
});

describe('a stored niche on a wall that became shared (stored-content rule)', () => {
  const room = (typed: Record<number, number>): RoomDocument =>
    ({ schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...roomOf(rect(4, 3), typed) }) as unknown as RoomDocument;
  const layer = (wallId: string, niche: number) => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: [{ id: 'n', kind: 'WALL_ZONE', wallId, from: 0.5, to: 1.5, niche }] }).designZones!;
  const profileFor = (r: RoomDocument, d: number) => wallThicknessProfile({ spaceId: 'a', room: r, home: pair(d), shared: sharedWalls(pair(d)) })!;

  it('a 20 cm niche on a 40 cm wall is fine while the wall is free; once shared it is drawn at 8 cm and reports WARNING (stored) or BLOCK (new)', () => {
    const r = room({ 1: 0.4 });
    const zones = layer('w1', 0.2);
    const free = designOf(effectiveRoom(profileRoom(r, profileFor(r, 0.45)), { designZones: zones }));
    expect(free.wallZones[0]).toMatchObject({ niche: 0.2, nicheDepth: 0.2 });
    expect(free.conflicts).toEqual([]);
    const profile = profileFor(r, 0.2);
    const eff = designOf(effectiveRoom(profileRoom(r, profile), { designZones: zones }));
    expect(eff.wallZones[0]).toMatchObject({ niche: 0.2, nicheDepth: 0.08 });
    expect(eff.conflicts).toEqual([{ code: 'WALL_ZONE_NICHE_TOO_DEEP', zoneId: 'n', details: { niche: 0.2, max: 0.08 } }]);
    expect(designLayerIssues(zones, eff, zones).map((i) => i.severity)).toEqual(['WARNING']);
    expect(designLayerIssues(zones, eff, []).map((i) => i.severity)).toEqual(['BLOCK']);
    // the zone itself is never touched
    expect(zones[0]).toMatchObject({ niche: 0.2 });
  });

  it('without a profile (public share, standalone room, stale client) the cap is the typed cap, as in 8k-1', () => {
    const r = room({ 1: 0.4 });
    const eff = designOf(effectiveRoom(profileRoom(r, null), { designZones: layer('w1', 0.2) }));
    expect(eff.wallZones[0]).toMatchObject({ niche: 0.2, nicheDepth: 0.2 });
    expect(eff.conflicts).toEqual([]);
  });
});
