import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type { HomePlanConnection, HomePlanSpace } from './homePlan';
import { homePlan } from './homePlan';
import { applyPlacementDraft, placementPivot, placementToHome, type PlacementPose } from './placementDraft';
import { PLACEMENT_DOOR_MATCH, placementDoorSegments, placementSnap, placementSnapRadius, type PlacementSnapInput } from './placementSnap';
import { sharedWalls } from './sharedWalls';
import type { DollhouseSpace } from './homeDollhouse';

const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const R = 0.1;

type Over = Partial<Omit<HomePlanSpace, 'room'>> & { room?: Partial<HomePlanSpace['room']> };
function space(id: string, over: Over = {}): HomePlanSpace {
  const { room, ...rest } = over;
  return {
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect(4, 3), openings: [], structureOpenings: [], structures: [], invalid: false, ...room },
    ...rest,
  };
}
const door = (id: string, wallIndex: number, offset: number, width = 0.9) =>
  ({ id, wallIndex, type: 'DOOR', width, height: 2.1, sillHeight: 0, offset, swing: 'NONE' }) as HomePlanSpace['room']['openings'][number];
const doorLink = (id: string, a: string, oa: string, b: string, ob: string): HomePlanConnection => ({ id, kind: 'DOOR', spaceAId: a, openingAId: oa, spaceBId: b, openingBId: ob, stale: false });

const pose = (x: number, z: number, rotationY = 0): PlacementPose => ({ x, z, rotationY });
/** Snap the dragged space `b` (a 4 x 3 room) against `a` (at the origin). */
function snap(b: HomePlanSpace, start: PlacementPose, raw: PlacementPose, over: Partial<PlacementSnapInput> = {}, options: Parameters<typeof placementSnap>[1] = { radius: R }, a = space('a')) {
  return placementSnap({ space: b, start, pose: raw, others: [a], connections: [], ...over }, options);
}
/** Inner-face gap between a (right wall at x = 4) and a b whose pose is `p` (b is 4 wide, left face at p.x for rotation 0). */
const gapOf = (p: PlacementPose) => p.x - 4;

describe('placementSnapRadius', () => {
  it('is 0.10 m, and 24 screen pixels when the plan is zoomed in further than 240 px per metre', () => {
    expect(placementSnapRadius(100)).toBe(0.1);
    expect(placementSnapRadius(240)).toBeCloseTo(0.1, 12);
    expect(placementSnapRadius(400)).toBeCloseTo(0.06, 12);
    expect(placementSnapRadius(500)).toBeCloseTo(0.048, 12);
    expect(placementSnapRadius(0)).toBe(0.1);
    expect(placementSnapRadius(Number.NaN)).toBe(0.1);
  });
});

describe('parallel', () => {
  it('turns a wall 2 degrees off parallel to the neighbour, about the room centroid', () => {
    const b = space('b');
    const raw = pose(4.3, 0.4, deg(2));
    const r = snap(b, pose(4.3, 0.4, deg(2)), raw);
    expect(r.pose.rotationY).toBeCloseTo(0, 9);
    expect(r.snaps[0]!.kind).toBe('parallel');
    // the centroid stays where it was
    const c = (p: PlacementPose) => placementToHome(p, placementPivot(b.room.floorPolygon));
    expect(c(r.pose)[0]).toBeCloseTo(c(raw)[0], 9);
    expect(c(r.pose)[1]).toBeCloseTo(c(raw)[1], 9);
  });

  it('does not turn a wall more than 3 degrees off, nor when snapping is off', () => {
    const b = space('b');
    expect(snap(b, pose(4.3, 0, deg(3.5)), pose(4.3, 0, deg(3.5))).pose.rotationY).toBeCloseTo(deg(3.5), 12);
    const off = snap(b, pose(4.3, 0, deg(2)), pose(4.3, 0, deg(2)), {}, { radius: R, enabled: false });
    expect(off.pose.rotationY).toBeCloseTo(deg(2), 12);
    expect(off.snaps).toEqual([]);
    expect(off.snapped).toBe(false);
  });

  it('keeps a 4 degree rotation while engaged (hysteresis) but not when starting fresh', () => {
    const b = space('b');
    const first = snap(b, pose(4.12, 0, deg(2)), pose(4.12, 0, deg(2)));
    expect(first.state.pairKey).not.toBeNull();
    const held = snap(b, pose(4.12, 0, deg(2)), pose(4.12, 0, deg(4)), {}, { radius: R, previous: first.state });
    expect(held.pose.rotationY).toBeCloseTo(0, 9);
    const fresh = snap(b, pose(4.12, 0, deg(2)), pose(4.12, 0, deg(4)));
    expect(fresh.pose.rotationY).toBeCloseTo(deg(4), 12);
  });

  it('ignores unplaced neighbours and rooms on the other side of the plan', () => {
    const b = space('b');
    const r = snap(b, pose(4.3, 0, deg(2)), pose(4.3, 0, deg(2)), {}, { radius: R }, space('a', { placed: false }));
    expect(r.pose.rotationY).toBeCloseTo(deg(2), 12);
    const far = snap(b, pose(14.3, 0, deg(2)), pose(14.3, 0, deg(2)));
    expect(far.pose.rotationY).toBeCloseTo(deg(2), 12);
  });
});

describe('distance: hold and the band edge', () => {
  it('holds a gap of 0.20 m while the room is dragged along the wall (and across by a few cm)', () => {
    const b = space('b');
    const start = pose(4.2, 0);
    for (const raw of [pose(4.23, 0.6), pose(4.16, -0.4), pose(4.2, 1.0)]) {
      const r = snap(b, start, raw);
      expect(r.pose.x).toBeCloseTo(4.2, 9);
      expect(r.pose.z).toBeCloseTo(raw.z, 9);
      expect(r.snaps[0]).toMatchObject({ kind: 'hold', spaceId: 'a' });
      expect(r.snaps[0]!.distance).toBeCloseTo(0.2, 9);
    }
  });

  it('releases the hold beyond the radius and does not invent a thickness in the free zone', () => {
    const b = space('b');
    const start = pose(4.2, 0);
    // 0.17 away from the held gap: not held, a gap of 0.37 (above the band) is left as it is
    const r = snap(b, start, pose(4.37, 0.2));
    expect(r.pose.x).toBeCloseTo(4.37, 12);
    expect(r.snaps[0]!.kind).toBe('parallel');
    // a pair that started in the free zone (gap 0.37, above the band) holds nothing
    const free = snap(b, pose(4.37, 0), pose(4.35, 0.2));
    expect(free.pose.x).toBeCloseTo(4.35, 12);
    // a pair 0.45 apart is not a candidate at all
    expect(snap(b, start, pose(4.45, 0.2)).snaps).toEqual([]);
  });

  it('hold hysteresis: kept to 1.5 radii once engaged', () => {
    const b = space('b');
    const start = pose(4.2, 0);
    const a1 = snap(b, start, pose(4.25, 0));
    expect(a1.pose.x).toBeCloseTo(4.2, 9);
    const keep = snap(b, start, pose(4.34, 0), {}, { radius: R, previous: a1.state });
    expect(keep.pose.x).toBeCloseTo(4.2, 9);
    const fresh = snap(b, start, pose(4.34, 0));
    expect(fresh.pose.x).toBeCloseTo(4.34, 12);
  });

  it('below 0.10 m the gap goes to 0.10 (also from touching), never to a made-up thickness above it', () => {
    const b = space('b');
    for (const x of [4.0, 4.03, 4.09]) {
      const r = snap(b, pose(9, 9), pose(x, 0.3));
      expect(gapOf(r.pose)).toBeCloseTo(0.1, 9);
      expect(r.snaps[0]).toMatchObject({ kind: 'gap' });
    }
    // 0.12 coming from far away is in the band: left alone
    expect(gapOf(snap(b, pose(9, 9), pose(4.12, 0.3)).pose)).toBeCloseTo(0.12, 12);
    // well inside the other room (gap -0.3) is not pulled out by a snap
    expect(snap(b, pose(9, 9), pose(3.7, 0.3)).pose.x).toBeCloseTo(3.7, 12);
  });

  it('the rotated room is held the same way (distance measured from the neighbour wall normal)', () => {
    const b = space('b');
    const r = snap(b, pose(4.2, 0), pose(4.23, 0.5, deg(1.5)));
    expect(r.pose.rotationY).toBeCloseTo(0, 9);
    expect(r.pose.x).toBeCloseTo(4.2, 9);
  });
});

describe('doors', () => {
  // a: door on its right wall (wall 1: (4,0) -> (4,3)) at offset 0.5; b: door on its left wall (wall 3: (0,3) -> (0,0)) at offset 1.4,
  // so with b at z = zb the centres sit at z = 0.95 and zb + 3 - 1.85 = zb + 1.15: they line up at zb = -0.2.
  const a = space('a', { room: { openings: [door('da', 1, 0.5)] } });
  const b = space('b', { room: { openings: [door('db', 3, 1.4)] } });
  const links = [doorLink('c1', 'a', 'da', 'b', 'db')];

  it('lines the door centres up along the wall within the radius, leaving the across-wall axis to the gap rule', () => {
    const r = placementSnap({ space: b, start: pose(4.2, -0.2), pose: pose(4.21, -0.14), others: [a], connections: links }, { radius: R });
    expect(r.pose.z).toBeCloseTo(-0.2, 9);
    expect(r.pose.x).toBeCloseTo(4.2, 9); // held
    expect(r.snaps.map((s) => s.kind)).toEqual(['hold', 'door']);
    expect(r.doors[0]).toMatchObject({ connectionId: 'c1', otherSpaceId: 'a', eligible: true, matched: true, offsetMm: 0 });
    expect(r.state.doorKey).toBe('c1');
    // the centres really coincide along the wall
    const segs = placementDoorSegments(b.room);
    const mine = placementToHome(r.pose, segs.get('db')!.centre);
    expect(mine[1]).toBeCloseTo(placementToHome(pose(0, 0), placementDoorSegments(a.room).get('da')!.centre)[1], 9);
  });

  it('does not snap a door that is further than the radius, but reports the offset in millimetres', () => {
    const r = placementSnap({ space: b, start: pose(4.2, 0.5), pose: pose(4.2, 0.5), others: [a], connections: links }, { radius: R });
    expect(r.pose.z).toBeCloseTo(0.5, 12);
    expect(r.doors[0]).toMatchObject({ matched: false, eligible: true });
    expect(r.doors[0]!.offsetMm).toBe(700);
    expect(Math.abs(r.doors[0]!.along)).toBeGreaterThan(PLACEMENT_DOOR_MATCH);
  });

  it('with snapping off the status is still live', () => {
    const r = placementSnap({ space: b, start: pose(4.2, 0), pose: pose(4.2, -0.12), others: [a], connections: links }, { radius: R, enabled: false });
    expect(r.pose).toEqual(pose(4.2, -0.12));
    expect(r.doors[0]!.offsetMm).toBe(80);
    expect(r.doors[0]!.matched).toBe(false);
  });

  it('several doors between two rooms: the nearest aligns, the others report their offset', () => {
    const a2 = space('a', { room: { openings: [door('da', 1, 0.5), door('da2', 1, 1.8)] } });
    const b2 = space('b', { room: { openings: [door('db', 3, 1.4), door('db2', 3, 0.3)] } });
    const two = [doorLink('c1', 'a', 'da', 'b', 'db'), doorLink('c2', 'a', 'da2', 'b', 'db2')];
    const r = placementSnap({ space: b2, start: pose(4.2, -0.2), pose: pose(4.2, -0.15), others: [a2], connections: two }, { radius: R });
    expect(r.state.doorKey).toBe('c1');
    const byId = new Map(r.doors.map((d) => [d.connectionId, d]));
    expect(byId.get('c1')!.matched).toBe(true);
    expect(byId.get('c2')!.matched).toBe(false);
    expect(byId.get('c2')!.offsetMm).toBeGreaterThan(0);
  });

  it('stale, STAIR and one-sided connections are ignored; non-parallel or distant walls are not eligible', () => {
    const bad: HomePlanConnection[] = [{ ...links[0]!, stale: true }, { ...links[0]!, id: 's', kind: 'STAIR' }, { ...links[0]!, id: 'x', openingBId: null }];
    expect(placementSnap({ space: b, start: pose(4.2, 0), pose: pose(4.2, -0.15), others: [a], connections: bad }, { radius: R }).doors).toEqual([]);
    const far = placementSnap({ space: b, start: pose(9, 0), pose: pose(9, -0.15), others: [a], connections: links }, { radius: R });
    expect(far.doors[0]!.eligible).toBe(false);
    expect(far.pose.z).toBeCloseTo(-0.15, 12);
  });

  it('placementDoorSegments agrees with homePlan (outer and interior openings)', () => {
    const wall = { id: 'w1', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2.4, depth: 0.1, rotationY: 0.3 } as HomePlanSpace['room']['structures'][number];
    const inner = { id: 'io', structureId: 'w1', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 0.6, swing: 'NONE' } as HomePlanSpace['room']['structureOpenings'][number];
    const s = space('s', { x: 1.3, z: -0.4, rotationY: deg(17), room: { openings: [door('o1', 2, 1.1)], structures: [wall], structureOpenings: [inner] } });
    const plan = homePlan({ levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }], spaces: [s], connections: [] }, 'L0');
    const segs = placementDoorSegments(s.room);
    expect(plan.doors).toHaveLength(2);
    for (const d of plan.doors) {
      const seg = segs.get(d.openingId)!;
      const p = pose(s.x, s.z, s.rotationY);
      for (const [h, l] of [[d.a, seg.a], [d.b, seg.b], [d.centre, seg.centre]] as [Vec2, Vec2][]) {
        expect(placementToHome(p, l)[0]).toBeCloseTo(h[0], 9);
        expect(placementToHome(p, l)[1]).toBeCloseTo(h[1], 9);
      }
    }
  });
});

describe('door snap does not break the held gap', () => {
  // a: 4 x 3 at the origin, a door on its top wall (wall 0) with its centre at x = 3.0.
  // b: an L wrapped over a's top-right corner. Its bar (x 0..3 local, z -1..3) faces a's right wall with a gap of 0.20 m (held);
  // its arm (x -2..0, z -1..-0.2) lies over a's top wall, and the door of b sits on the arm's bottom wall (edge 4), perpendicular
  // to the held pair, with its centre at x = 3.06 when b is at (4.2, 0): the doors are 60 mm apart ALONG x, i.e. across the gap.
  const L: Vec2[] = [[-2, -1], [3, -1], [3, 3], [0, 3], [0, -0.2], [-2, -0.2]];
  const a = space('a', { room: { openings: [door('da', 0, 2.55)] } });
  const b = space('b', { room: { floorPolygon: L, openings: [door('db', 4, 0.69)] } });
  const links = [doorLink('c1', 'a', 'da', 'b', 'db')];
  const gap = (p: PlacementPose) => p.x - 4;

  it('a door on a wall perpendicular to the held pair is not aligned across the gap: the gap, the pair and the offset stay', () => {
    const r = placementSnap({ space: b, start: pose(4.2, 0), pose: pose(4.2, 0), others: [a], connections: links }, { radius: R });
    expect(r.state.pairKey).toMatch(/^a:/);
    expect(r.state.distance).toBe('hold');
    expect(r.snaps.map((x) => x.kind)).toEqual(['hold']);
    expect(r.snaps[0]!.distance).toBeCloseTo(0.2, 9);
    expect(gap(r.pose)).toBeCloseTo(0.2, 9);
    expect(r.pose.z).toBeCloseTo(0, 9);
    expect(r.state.doorKey).toBeNull();
    expect(r.doors[0]).toMatchObject({ connectionId: 'c1', eligible: true, matched: false, offsetMm: 60 });
  });

  it('the gap also holds while dragging along the wall with the door offset in reach', () => {
    for (const raw of [pose(4.22, 0.3), pose(4.18, -0.2)]) {
      const r = placementSnap({ space: b, start: pose(4.2, 0), pose: raw, others: [a], connections: links }, { radius: R });
      expect(gap(r.pose)).toBeCloseTo(0.2, 9);
      expect(r.pose.z).toBeCloseTo(raw.z, 9);
      expect(r.state.doorKey).toBeNull();
    }
  });
});

describe('pair choice keeps the engaged pair', () => {
  // b (4 x 6) at (4.2, 0): its left wall faces both a (z 0..3) and c (z 3.3..): overlaps 3.0 and c's.
  const bTall = space('b', { room: { floorPolygon: rect(4, 6) } });
  const a = space('a');
  const cOf = (height: number) => space('c', { z: 3.3, room: { floorPolygon: rect(4, height) } });
  const run = (c: HomePlanSpace, previous: Parameters<typeof placementSnap>[1]['previous']) =>
    placementSnap({ space: bTall, start: pose(4.2, 0), pose: pose(4.2, 0), others: [a, c], connections: [] }, { radius: R, previous });

  it('without history the larger overlap wins', () => {
    expect(run(cOf(2.7), null).state.pairKey).toMatch(/^a:/);
    expect(run(cOf(2.7), null).snaps[0]!.spaceId).toBe('a');
  });

  it('stays on the engaged pair unless another overlaps at least 20 % more', () => {
    // c overlaps 2.7 m, a 3.0 m (11 % more): an engaged c is kept
    const c = cOf(2.7);
    const onC = placementSnap({ space: bTall, start: pose(4.2, 0), pose: pose(4.2, 0), others: [c], connections: [] }, { radius: R }).state;
    expect(onC.pairKey).toMatch(/^c:/);
    expect(run(c, onC).state.pairKey).toBe(onC.pairKey);
    // c overlaps 2.4 m: a overlaps 25 % more and takes over
    const small = cOf(2.4);
    const onSmall = placementSnap({ space: bTall, start: pose(4.2, 0), pose: pose(4.2, 0), others: [small], connections: [] }, { radius: R }).state;
    expect(run(small, onSmall).state.pairKey).toMatch(/^a:/);
  });
});

describe('round trip with sharedWalls (P3-3f)', () => {
  const input = (spaces: HomePlanSpace[]) => ({
    levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }], connections: [] as HomePlanConnection[],
    spaces: spaces.map((s) => ({ ...s, room: { ...s.room, ceilingHeight: 2.6, raisedAreas: [] } })) as DollhouseSpace[],
  });

  it('a snapped pair is one merged body, never a crossing, and a crossing pair is brought out of it', () => {
    const a = space('a');
    const b = space('b');
    // b dragged to overlap a by 2 cm and 1.5 degrees off: raw is a crossing, snapped is a 0.10 m body
    const raw = pose(3.98, 0.4, deg(1.5));
    expect(sharedWalls(input([a, { ...b, ...raw }])).notes.map((n) => n.kind)).toContain('CROSSING');
    const r = snap(b, pose(9, 9), raw);
    const snapped = sharedWalls(input([a, { ...b, ...r.pose }]));
    expect(snapped.notes).toEqual([]);
    expect(snapped.bodies).toHaveLength(1);
    expect(snapped.bodies[0]!.thickness).toBeCloseTo(0.1, 9);
  });

  it('a held 0.22 m gap stays 0.22 m (a body with the load-bearing note) while sliding along', () => {
    const a = space('a');
    const b = space('b');
    const r = snap(b, pose(4.22, 0), pose(4.25, 0.7, deg(-2)));
    const s = sharedWalls(input([a, { ...b, ...r.pose }]));
    expect(s.bodies).toHaveLength(1);
    expect(s.bodies[0]!.thickness).toBeCloseTo(0.22, 9);
    expect(s.bodies[0]!.loadBearingNote).toBe(true);
  });

  it('applyPlacementDraft of the snapped pose gives the same pose on the plan', () => {
    const a = space('a');
    const b = space('b');
    const r = snap(b, pose(9, 9), pose(4.04, 0.2, deg(1)));
    const home = applyPlacementDraft({ spaces: [a, b], connections: [] as HomePlanConnection[] }, { b: r.pose });
    expect(home.spaces[1]).toMatchObject({ ...r.pose, placed: true });
  });
});
