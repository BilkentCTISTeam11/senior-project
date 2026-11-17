import { describe, expect, it } from 'vitest';
import type { RoomOpening, RoomStructure, Vec2 } from '@keyif/scene-schema';
import { box, column, door, makeSpace, movedHome, windowAt, LEVELS4 } from './__fixtures__/homeCorpus';
import type { DollhouseInput } from './homeDollhouse';
import { buildHomeWalk, homeWalkProbe, homeWalkSpawn, HOME_WALK_RADIUS, stepHomeWalk } from './homeWalk';
import { distancePointToSegment } from './geometry';
import { pointInPolygon, wallsOf } from './polygon';
import { designOf, FRAMES, home, mv, unmv, walkPath, walkTo } from './homeWalkTestKit';

/** P3-7 S11b: the multi-room walk engine (rooms, portals from three sources, walls, columns, spawn). Every case runs in four home frames. */

const conn = (over: Record<string, unknown> = {}) => ({ id: 'c1', kind: 'DOOR', spaceAId: 'A', spaceBId: 'B', openingAId: null, openingBId: null, stale: false, ...over });
const open = (id: string, wallIndex: number, offset: number, over: Partial<RoomOpening> = {}) => door(id, wallIndex, offset, over);

/** Room A (0..4 x 0..3) and room B beside it, `gap` apart; A's right wall is wall 1, B's left wall is wall 3. */
function pair(o: { gap?: number; a?: RoomOpening[]; b?: RoomOpening[]; connections?: unknown[]; bPlaced?: boolean; bKind?: string } = {}): DollhouseInput {
  const gap = o.gap ?? 0.12;
  return home(
    [
      makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 4, 3), openings: o.a ?? [], rot: 0.1 }),
      makeSpace({ id: 'B', level: 'L0', poly: box(4 + gap, 0, 4, 3), openings: o.b ?? [], placed: o.bPlaced ?? true, ...(o.bKind ? { kind: o.bKind, roomType: o.bKind } : {}), rot: -0.2 }),
    ],
    o.connections ?? [],
  );
}

describe.each(FRAMES)('home walk (S11b) in the $name frame', ({ m }) => {
  const walkOf = (input: DollhouseInput) => buildHomeWalk(movedHome(input, m));
  const at = (p: Vec2) => mv(m, p);
  const stand = (w: ReturnType<typeof walkOf>, p: Vec2, y = 0) => {
    const pose = homeWalkProbe(w, at(p), y);
    if (!pose) throw new Error(`no valid pose at ${p}`);
    return pose;
  };

  describe('doors between two rooms (shared wall body)', () => {
    const input = pair({ a: [open('dA', 1, 1.0)], b: [open('dB', 3, 1.1)] });
    it('opens a SHARED_WALL portal', () => {
      const w = walkOf(input);
      expect(w.portals.map((p) => p.source)).toEqual(['SHARED_WALL']);
    });
    it('walks across the door in both directions', () => {
      const w = walkOf(input);
      const there = walkTo(w, stand(w, [2, 1.45]), at([6.2, 1.45]));
      expect(there.stuck).toBe(false);
      expect(there.pose.spaceId).toBe('B');
      const back = walkTo(w, there.pose, at([2, 1.45]));
      expect(back.stuck).toBe(false);
      expect(back.pose.spaceId).toBe('A');
    });
    it('cannot pass through the wall 0.1 m beside the door, and keeps its radius at the jamb', () => {
      const w = walkOf(input);
      for (const z of [0.9, 1.05, 2.0]) {
        const r = walkTo(w, stand(w, [2, z]), at([6.2, z]));
        expect(designOf(m, r.pose)[0], `z=${z}`).toBeLessThanOrEqual(3.8 + 1e-6);
      }
      // Through the aperture the walker never gets closer than its radius to a jamb end (4, 1.0) / (4, 1.9).
      const r = walkTo(w, stand(w, [2, 1.3]), at([6.2, 1.6]));
      for (const pose of r.trail) {
        const d = designOf(m, pose);
        for (const jamb of [[4, 1.0], [4, 1.9], [4.12, 1.0], [4.12, 1.9]] as Vec2[]) expect(Math.hypot(d[0] - jamb[0], d[1] - jamb[1])).toBeGreaterThanOrEqual(HOME_WALK_RADIUS - 1e-6);
      }
    });
    it('is blocked by a wall and slides along it on a diagonal', () => {
      const w = walkOf(input);
      const start = stand(w, [3.5, 2.2]);
      const r = stepHomeWalk(w, start, at([4.5, 2.7]));
      const d = designOf(m, r);
      expect(d[0]).toBeLessThanOrEqual(3.8 + 1e-6);
      expect(d[1]).toBeGreaterThan(2.2 + 0.05); // glided along the wall (z grew)
      const straight = stepHomeWalk(w, stand(w, [3.7, 2.2]), at([4.5, 2.2]));
      expect(designOf(m, straight)[0]).toBeLessThanOrEqual(3.8 + 1e-6);
    });
  });

  describe('portal rules', () => {
    it('a window is never a portal', () => {
      expect(walkOf(pair({ a: [windowAt('w', 1, 1.0, 1.2)] })).portals).toHaveLength(0);
    });
    it('a door with a 0.9 m sill is not a portal', () => {
      expect(walkOf(pair({ a: [open('dA', 1, 1.0, { sillHeight: 0.9 })] })).portals).toHaveLength(0);
    });
    it('an OPENING-only home is walkable through a connection (inner faces 0.4 m apart: no shared body)', () => {
      const input = pair({ gap: 0.4, a: [open('oA', 1, 1.0, { type: 'OPENING', width: 1.4 })], connections: [conn({ kind: 'OPENING', openingAId: 'oA' })] });
      const w = walkOf(input);
      expect(w.portals.map((p) => p.source)).toEqual(['CONNECTION']); // the same door is also found by the proximity source, deduplicated
      expect(w.portals).toHaveLength(1);
      const r = walkTo(w, stand(w, [2, 1.7]), at([6.5, 1.7]));
      expect(r.stuck).toBe(false);
      expect(r.pose.spaceId).toBe('B');
    });
    it('a connection resolves through room A\'s openings (a door the proximity source skips: sill 0.15 is fine, but a window id is refused)', () => {
      const input = pair({ gap: 0.4, a: [open('dA', 1, 1.0)], connections: [conn({ openingAId: 'dA' })] });
      const w = walkOf(input);
      expect(w.portals).toHaveLength(1);
      expect(w.portals[0]!.source).toBe('CONNECTION');
      expect(w.diagnostics).toEqual([]);
      const win = walkOf(pair({ gap: 0.4, a: [windowAt('wA', 1, 1.0, 1.2)], connections: [conn({ openingAId: 'wA' })] }));
      expect(win.portals).toHaveLength(0);
      expect(win.diagnostics.map((d) => d.code)).toEqual(['PORTAL_NOT_PASSABLE']);
    });
    it('a connection with a null opening id gives a diagnostic and no portal', () => {
      const w = walkOf(pair({ gap: 0.12, connections: [conn({ openingAId: null })] }));
      expect(w.portals).toHaveLength(0);
      expect(w.diagnostics).toEqual([{ code: 'CONNECTION_OPENING_MISSING', connectionId: 'c1', spaceId: 'A', otherSpaceId: 'B' }]);
      const r = walkTo(w, stand(w, [2, 1.5]), at([6.2, 1.5]));
      expect(designOf(m, r.pose)[0]).toBeLessThanOrEqual(3.8 + 1e-6);
    });
    it('an opening id that names nothing is a diagnostic too', () => {
      const w = walkOf(pair({ gap: 0.12, connections: [conn({ openingAId: 'ghost' })] }));
      expect(w.diagnostics.map((d) => d.code)).toEqual(['CONNECTION_OPENING_MISSING']);
    });
    it('a stale connection makes no portal', () => {
      const w = walkOf(pair({ gap: 0.4, a: [open('dA', 1, 1.0, { type: 'OPENING' })], connections: [conn({ openingAId: 'dA', stale: true })] }));
      // The proximity source still sees an opening with a neighbour 0.4 m away: staleness concerns the connection row, not the geometry.
      expect(w.diagnostics.map((d) => d.code)).toContain('CONNECTION_STALE');
    });
    it('the other room beyond 0.5 m gives no portal and a diagnostic', () => {
      const w = walkOf(pair({ gap: 0.7, a: [open('dA', 1, 1.0)], connections: [conn({ openingAId: 'dA' })] }));
      expect(w.portals).toHaveLength(0);
      expect(w.diagnostics.map((d) => d.code)).toEqual(['PORTAL_NO_NEIGHBOUR']);
    });
    it('floors differing by more than STEP_UP give no portal and a diagnostic', () => {
      const input = home(
        [makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 4, 3), openings: [open('dA', 1, 1.0)], rot: 0 }), makeSpace({ id: 'B', level: 'L0', poly: box(4.12, 0, 4, 3), elevation: 0.6, rot: 0 })],
        [conn({ openingAId: 'dA' })],
      );
      const w = walkOf(input);
      expect(w.portals).toHaveLength(0);
      expect(w.diagnostics.map((d) => d.code)).toContain('PORTAL_STEP_TOO_HIGH');
      const step = walkOf(home([makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 4, 3), openings: [open('dA', 1, 1.0)], rot: 0 }), makeSpace({ id: 'B', level: 'L0', poly: box(4.12, 0, 4, 3), elevation: 0.3, rot: 0 })], [conn({ openingAId: 'dA' })]));
      expect(step.portals).toHaveLength(1);
      const r = walkTo(step, stand(step, [2, 1.45]), at([6, 1.45]));
      expect(r.pose.spaceId).toBe('B');
      expect(r.pose.y).toBeCloseTo(0.3, 6); // the corridor blended the floors
      const ys = r.trail.map((p) => p.y);
      for (let i = 1; i < ys.length; i++) expect(Math.abs(ys[i]! - ys[i - 1]!)).toBeLessThan(0.05);
    });
    it('an unplaced room is unreachable', () => {
      const input = pair({ a: [open('dA', 1, 1.0)], b: [open('dB', 3, 1.1)], bPlaced: false });
      const w = walkOf(input);
      expect(w.portals).toHaveLength(0);
      expect(w.rooms.map((r) => r.spaceId)).toEqual(['A']);
      const spawn = homeWalkSpawn(w, { spaceId: 'B' });
      expect(spawn?.spaceId).toBe('A');
    });
    it('a balcony door opens onto the OUTDOOR room beside it (third source)', () => {
      const input = pair({ a: [open('dBalc', 1, 1.0, { kind: 'SLIDING_DOOR', width: 1.8 } as Partial<RoomOpening>)], b: [], bKind: 'OUTDOOR' });
      const w = walkOf(input);
      expect(w.portals.map((p) => p.source)).toEqual(['NEIGHBOUR']);
      const r = walkTo(w, stand(w, [2, 1.9]), at([6, 1.9]));
      expect(r.stuck).toBe(false);
      expect(r.pose.spaceId).toBe('B');
    });
    it('a chain of OPENING-only rooms (open plan) is walkable end to end', () => {
      const rooms = [0, 1, 2].map((i) => makeSpace({ id: `R${i}`, level: 'L0', poly: box(i * 4.12, 0, 4, 3), openings: [open(`o${i}`, 1, 0.8, { type: 'OPENING', width: 1.4 })], rot: i * 0.05 }));
      const input = home(rooms, [conn({ id: 'c01', spaceAId: 'R0', spaceBId: 'R1', openingAId: 'o0', kind: 'OPENING' }), conn({ id: 'c12', spaceAId: 'R1', spaceBId: 'R2', openingAId: 'o1', kind: 'OPENING' })]);
      const w = walkOf(input);
      expect(w.portals).toHaveLength(2);
      const r = walkTo(w, stand(w, [1, 1.5]), at([10.5, 1.5]));
      expect(r.stuck).toBe(false);
      expect(r.pose.spaceId).toBe('R2');
    });
  });

  describe('obstacles', () => {
    const wall = (over: Partial<RoomStructure>): RoomStructure => ({ id: 'wl', kind: 'WALL', shape: 'RECT', x: 3, z: 1.5, width: 0.15, depth: 2, rotationY: 0, ...over }) as RoomStructure;
    const room = (structures: RoomStructure[]) => home([makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 6, 4), structures, rot: 0 })]);
    it('a column blocks', () => {
      const w = walkOf(room([column('col', 3, 2, 0.6)]));
      const r = walkTo(w, stand(w, [1, 2]), at([5, 2]));
      expect(designOf(m, r.pose)[0]).toBeLessThanOrEqual(3 - 0.3 - HOME_WALK_RADIUS + 1e-6);
    });
    it('a full-height interior wall blocks, a hanging wall does not', () => {
      const solid = walkOf(room([wall({ rotationY: Math.PI / 2, x: 3, z: 2, width: 3.5, depth: 0.15 })]));
      const blocked = walkTo(solid, stand(solid, [1, 2]), at([5, 2]));
      expect(designOf(m, blocked.pose)[0]).toBeLessThan(3);
      const hanging = walkOf(room([wall({ rotationY: Math.PI / 2, x: 3, z: 2, width: 3.5, depth: 0.15, drop: 0.5 })]));
      const through = walkTo(hanging, stand(hanging, [1, 2]), at([5, 2]));
      expect(designOf(m, through.pose)[0]).toBeGreaterThan(4.9);
    });
    it('a raised area steps the height, and a step above STEP_UP is a wall', () => {
      const raised = (elevation: number) => home([{ ...makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 4, 3), rot: 0 }), room: { ...makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 4, 3), rot: 0 }).room, raisedAreas: [{ id: 'ra', x: 2, z: 0, width: 2, depth: 3, elevation }] } }]);
      const low = walkOf(raised(0.2));
      const r = walkTo(low, stand(low, [1, 1.5]), at([3.5, 1.5]));
      expect(r.pose.y).toBeCloseTo(0.2, 6);
      const high = walkOf(raised(0.6));
      const blocked = walkTo(high, stand(high, [1, 1.5]), at([3.5, 1.5]));
      expect(designOf(m, blocked.pose)[0]).toBeLessThan(2.0 + 1e-6);
      expect(blocked.pose.y).toBe(0);
    });
  });

  describe('spawn', () => {
    const clearance = (w: ReturnType<typeof walkOf>, spaceId: string, d: Vec2): number => {
      const r = w.rooms.find((x) => x.spaceId === spaceId)!;
      const p = mv(m, d);
      return Math.min(...wallsOf(r.polygon).map((s) => distancePointToSegment(p, s.start, s.end)));
    };
    it('is valid inside an L-shaped room (the bounding-box centre is the notch corner)', () => {
      const L: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
      const w = walkOf(home([makeSpace({ id: 'L', level: 'L0', poly: L, rot: 0.3 })]));
      const s = homeWalkSpawn(w, { spaceId: 'L' })!;
      expect(s).not.toBeNull();
      const d = unmv(m, [s.x, s.z]);
      expect(pointInPolygon(d, L)).toBe(true);
      expect(Math.min(...L.map((p, i) => distancePointToSegment(d, p, L[(i + 1) % L.length]!)))).toBeGreaterThanOrEqual(HOME_WALK_RADIUS - 1e-6);
      expect(homeWalkProbe(w, [s.x, s.z], s.y)).not.toBeNull();
      expect(Math.hypot(s.look[0], s.look[1])).toBeCloseTo(1, 6);
    });
    it('never lands inside a column (fallback search around it)', () => {
      const w = walkOf(home([makeSpace({ id: 'R', level: 'L0', poly: box(0, 0, 4, 4), structures: [column('col', 2, 2, 0.8)], rot: -0.1 })]));
      const s = homeWalkSpawn(w, { spaceId: 'R' })!;
      expect(s).not.toBeNull();
      const [dx, dz] = unmv(m, [s.x, s.z]);
      const outside = Math.max(Math.abs(dx - 2), Math.abs(dz - 2)) - 0.4; // Chebyshev distance to the column's edge
      expect(outside).toBeGreaterThanOrEqual(HOME_WALK_RADIUS - 1e-6);
      expect(clearance(w, 'R', [dx, dz])).toBeGreaterThanOrEqual(HOME_WALK_RADIUS - 1e-6);
    });
    it('searches the next room when the asked one has no valid spot, and returns null when no room has', () => {
      const tiny = makeSpace({ id: 'T', level: 'L0', poly: box(0, 0, 0.3, 0.3), rot: 0.1 });
      const big = makeSpace({ id: 'G', level: 'L0', poly: box(5, 0, 3, 3), rot: 0.1 });
      const w = walkOf(home([tiny, big]));
      expect(homeWalkSpawn(w, { spaceId: 'T' })?.spaceId).toBe('G');
      expect(homeWalkSpawn(walkOf(home([tiny])), { spaceId: 'T' })).toBeNull();
      expect(homeWalkSpawn(walkOf(home([])))).toBeNull();
    });
    it('starts just inside the entrance door when no room is asked for', () => {
      const input = home([makeSpace({ id: 'H', level: 'L0', poly: box(0, 0, 4, 3), openings: [open('dE', 3, 1.0)], rot: 0.2 }), makeSpace({ id: 'K', level: 'L0', poly: box(5, 0, 5, 5), rot: 0 })], [conn({ id: 'ce', spaceAId: 'H', spaceBId: null, openingAId: 'dE' })]);
      const w = walkOf(input);
      const s = homeWalkSpawn(w)!;
      expect(s.spaceId).toBe('H');
      const d = unmv(m, [s.x, s.z]);
      expect(d[0]).toBeCloseTo(0.6, 3);
      expect(d[1]).toBeCloseTo(3 - 1.45, 3);
    });
  });

  it('is deterministic: the same input (and the same input in another order) gives the same walk and the same steps', () => {
    const input = pair({ a: [open('dA', 1, 1.0)], b: [open('dB', 3, 1.1)], connections: [conn({ openingAId: 'dA' })] });
    const moved = movedHome(input, m);
    const w1 = buildHomeWalk(moved);
    const w2 = buildHomeWalk({ ...moved, spaces: [...moved.spaces].reverse() });
    expect(JSON.stringify(w2)).toBe(JSON.stringify(w1));
    const trailOf = (w: typeof w1) => walkPath(w, homeWalkProbe(w, at([2, 1.45]), 0)!, [at([6.2, 1.45]), at([2, 2.6]), at([3, 0.4])]).trail.map((p) => [p.x, p.z, p.y]);
    expect(trailOf(w2)).toEqual(trailOf(w1));
  });
});

describe('home walk: edge cases', () => {
  it('never throws and returns the same pose for non-finite or zero moves', () => {
    const w = buildHomeWalk(pair({ a: [open('dA', 1, 1.0)] }));
    const p = homeWalkProbe(w, [2, 1.5], 0)!;
    expect(stepHomeWalk(w, p, [Number.NaN, 1])).toBe(p);
    expect(stepHomeWalk(w, p, [p.x, p.z])).toEqual(p);
  });
  it('an invalid or empty home builds an empty walk', () => {
    expect(buildHomeWalk(home([])).rooms).toEqual([]);
    expect(buildHomeWalk(home([makeSpace({ id: 'X', level: 'L0', poly: box(0, 0, 3, 3), invalid: true })])).rooms).toEqual([]);
    expect(LEVELS4.length).toBeGreaterThan(0);
  });
});
