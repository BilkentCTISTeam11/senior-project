import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { box, door, makeSpace, movedHome, straightAt, LEVELS4 } from './__fixtures__/homeCorpus';
import type { DollhouseInput } from './homeDollhouse';
import { buildHomeWalk, homeWalkProbe, HOME_WALK_HOLE_CLEAR, HOME_WALK_RADIUS, type HomeWalk } from './homeWalk';
import { homeStairs } from './homeStairs';
import { spaceVoids } from './homeVoids';
import { ringEdgeDistance } from './homeWalkMath';
import { pointInPolygon } from './polygon';
import { stairConn } from './roomStairTestKit';
import { designOf, FRAMES, home, mv, walkPath, walkTo } from './homeWalkTestKit';

/**
 * Review fixes of the home walk (commit 728c1fdd): portals obey the hole and stair-footprint rules, overlapping rooms share their floor, the sides of a
 * flight are walls except the top edge, a stair pose reports the room it stands in. Every case runs in four home frames.
 */

const LV2 = LEVELS4.slice(0, 2);

describe.each(FRAMES)('home walk review fixes in the $name frame', ({ m }) => {
  const walkOf = (input: DollhouseInput) => buildHomeWalk(movedHome(input, m));
  const at = (p: Vec2) => mv(m, p);
  const stand = (w: HomeWalk, p: Vec2, y: number) => {
    const pose = homeWalkProbe(w, at(p), y);
    if (!pose) throw new Error(`no valid pose at ${p} y=${y}`);
    return pose;
  };

  describe('1. a door onto a gallery void edge', () => {
    // R is double height; U's right part (x 0..2.4) is the void over it; W beside U is joined by a door in U's right wall (x = 2.4).
    const input = (): DollhouseInput =>
      home(
        [
          makeSpace({ id: 'R', level: 'L0', roomType: 'LIVING', poly: box(0, 0, 6, 4), height: 5.6, rot: 0 }),
          makeSpace({ id: 'U', level: 'L1', roomType: 'BEDROOM', poly: box(-2.6, 0, 5, 4), rot: 0, openings: [door('dU', 1, 1.0)] }),
          makeSpace({ id: 'W', level: 'L1', roomType: 'BEDROOM', poly: box(2.52, 0, 3, 4), rot: 0, openings: [door('dW', 3, 2.1)] }),
        ],
        [],
        LV2,
      );
    it('the corridor over the void is no place to stand', () => {
      const moved = movedHome(input(), m);
      const w = buildHomeWalk(moved);
      expect(w.portals.length).toBeGreaterThan(0);
      const ring = spaceVoids(moved).voids[0]!.cuts.find((c) => c.spaceId === 'U')!.rings[0]!;
      for (const x of [2.15, 2.2, 2.3]) {
        const pose = homeWalkProbe(w, at([x, 1.45]), 2.8);
        expect(pose?.surface, `x=${x}`).not.toBe('PORTAL');
        if (pose) expect(ringEdgeDistance([pose.x, pose.z], ring) >= HOME_WALK_HOLE_CLEAR - 1e-6 && !pointInPolygon([pose.x, pose.z], ring)).toBe(true);
      }
    });
    it('walking through the door towards the void stops at the void edge plus the clearance', () => {
      const moved = movedHome(input(), m);
      const w = buildHomeWalk(moved);
      const ring = spaceVoids(moved).voids[0]!.cuts.find((c) => c.spaceId === 'U')!.rings[0]!;
      const r = walkTo(w, stand(w, [4.5, 1.45], 2.8), at([1.0, 1.45]));
      expect(r.pose.y).toBe(2.8);
      for (const p of r.trail) {
        expect(pointInPolygon([p.x, p.z], ring), 'never over the void').toBe(false);
        expect(ringEdgeDistance([p.x, p.z], ring)).toBeGreaterThanOrEqual(HOME_WALK_HOLE_CLEAR - 1e-6);
      }
      expect(designOf(m, r.pose)[0]).toBeGreaterThan(2.4); // it did walk up to the door
    });
  });

  describe('1. a door in the side wall of a flight', () => {
    const params = straightAt([0.8, 1.7], 0); // x 0.8..4.3, z 1.2..2.2
    const input = (): DollhouseInput =>
      home(
        [
          makeSpace({ id: 'h0', level: 'L0', kind: 'STAIR_HALL', poly: box(0, 0, 8, 2.35), rot: 0, openings: [door('dh', 2, 5.1)] }),
          makeSpace({ id: 'n0', level: 'L0', poly: box(0, 2.47, 8, 3), rot: 0, openings: [door('dn', 0, 2.0)] }),
          makeSpace({ id: 'h1', level: 'L1', kind: 'STAIR_HALL', poly: box(0, 0, 8, 2.35), rot: 0 }),
        ],
        [stairConn(params, { id: 's', spaceAId: 'h0', spaceBId: 'h1' })],
        LV2,
      );
    it('the eye never sits inside the stair on the lower floor', () => {
      const moved = movedHome(input(), m);
      const w = buildHomeWalk(moved);
      expect(w.portals.length).toBeGreaterThan(0);
      const footprint = homeStairs(moved)[0]!.layout!.footprint;
      const r = walkTo(w, stand(w, [2.45, 3.5], 0), at([2.45, 1.7]));
      for (const p of r.trail) if (pointInPolygon([p.x, p.z], footprint)) expect(p.surface, `(${p.x.toFixed(2)}, ${p.z.toFixed(2)}) y ${p.y.toFixed(2)}`).toBe('STAIR');
      expect(designOf(m, r.pose)[1]).toBeGreaterThanOrEqual(2.2 + HOME_WALK_RADIUS - 1e-6);
      expect(r.pose.y).toBe(0);
      expect(homeWalkProbe(w, at([2.45, 2.1]), 0)).toBeNull();
    });
  });

  describe('3. overlapping rooms of one level', () => {
    const pair = (over: { bElevation?: number; b?: Vec2[] } = {}): DollhouseInput =>
      home(
        [
          makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 4, 4), rot: 0 }),
          makeSpace({ id: 'B', level: 'L0', poly: over.b ?? box(2, 0.5, 4, 3), rot: 0.1, ...(over.bElevation ? { elevation: over.bElevation } : {}) }),
        ],
        [],
      );
    it('walks from A across the overlap into B and back, with a diagnostic', () => {
      const w = walkOf(pair());
      expect(w.diagnostics.filter((d) => d.code === 'ROOMS_OVERLAP')).toHaveLength(1);
      expect(w.diagnostics.find((d) => d.code === 'ROOMS_OVERLAP')!.value).toBeCloseTo(2 * 3, 1);
      const there = walkTo(w, stand(w, [1, 2], 0), at([5.2, 2]));
      expect(there.stuck).toBe(false);
      expect(there.pose.spaceId).toBe('B');
      expect(designOf(m, there.pose)[0]).toBeGreaterThan(5.0);
      const back = walkTo(w, there.pose, at([1, 2]));
      expect(back.stuck).toBe(false);
      expect(designOf(m, back.pose)[0]).toBeLessThan(1.1);
    });
    it('the outer walls of both rooms still hold', () => {
      const w = walkOf(pair());
      const east = walkTo(w, stand(w, [1, 2], 0), at([9, 2]));
      expect(designOf(m, east.pose)[0]).toBeLessThanOrEqual(5.8 + 1e-6);
      const north = walkTo(w, stand(w, [3, 2], 0), at([3, -3]));
      expect(designOf(m, north.pose)[1]).toBeGreaterThanOrEqual(0.2 - 1e-6);
    });
    it('a thin overlap at a shared wall opens nothing', () => {
      const w = walkOf(pair({ b: box(3.95, 0, 4, 4) }));
      const r = walkTo(w, stand(w, [2, 2], 0), at([6, 2]));
      expect(designOf(m, r.pose)[0]).toBeLessThanOrEqual(3.8 + 1e-6);
    });
    it('floors more than a step apart are not one floor: the walls hold, the diagnostic stays', () => {
      const w = walkOf(pair({ bElevation: 0.6 }));
      expect(w.diagnostics.map((d) => d.code)).toContain('ROOMS_OVERLAP');
      const r = walkTo(w, stand(w, [1, 2], 0), at([5.2, 2]));
      expect(designOf(m, r.pose)[0]).toBeLessThanOrEqual(1.8 + 1e-6);
    });
    it('a room inside another is one shared floor', () => {
      const nested = home([makeSpace({ id: 'A', level: 'L0', poly: box(0, 0, 6, 5), rot: 0 }), makeSpace({ id: 'B', level: 'L0', poly: box(2, 1, 2, 2), rot: 0 })], []);
      const w = walkOf(nested);
      const r = walkPath(w, stand(w, [1, 2], 0), [at([3, 2]), at([5, 2]), at([3, 4]), at([1, 4])]);
      expect(r.stuck).toBe(false);
    });
  });

  describe('3. a stair whose foot lies outside its lower room', () => {
    const params = straightAt([0.8, 1.7], 0);
    // The stair hall starts at x = 1.0: the foot (x 0.8..1.0) lies in the corridor that contains it.
    const input = (): DollhouseInput =>
      home(
        [
          makeSpace({ id: 'corr', level: 'L0', poly: box(-2, 0, 11, 3.4), rot: 0 }),
          makeSpace({ id: 'h0', level: 'L0', kind: 'STAIR_HALL', poly: box(1.0, 0, 7, 3.4), rot: 0 }),
          makeSpace({ id: 'h1', level: 'L1', kind: 'STAIR_HALL', poly: box(0, 0, 8, 3.4), rot: 0 }),
        ],
        [stairConn(params, { id: 's', spaceAId: 'h0', spaceBId: 'h1' })],
        LV2,
      );
    it('is entered from the corridor, climbed and descended', () => {
      const w = walkOf(input());
      expect(w.stairs).toHaveLength(1);
      const up = walkPath(w, stand(w, [-0.5, 1.7], 0), [at([6, 1.7])]);
      expect(up.stuck).toBe(false);
      expect(up.pose.levelId).toBe('L1');
      expect(up.pose.y).toBeCloseTo(2.8, 2);
      const down = walkPath(w, up.pose, [at([-0.5, 1.7])]);
      expect(down.stuck).toBe(false);
      expect(down.pose.levelId).toBe('L0');
      expect(down.pose.spaceId).toBe('corr');
    });
  });

  describe('4. the sides of a flight are walls except the top edge', () => {
    const params = straightAt([0.8, 1.7], 0);
    const input = (): DollhouseInput =>
      home(
        [
          makeSpace({ id: 'h0', level: 'L0', kind: 'STAIR_HALL', poly: box(0, 0, 9, 3.4), rot: 0 }),
          makeSpace({ id: 'h1', level: 'L1', kind: 'STAIR_HALL', poly: box(0, 0, 9, 3.4), rot: 0 }),
        ],
        [stairConn(params, { id: 's', spaceAId: 'h0', spaceBId: 'h1' })],
        LV2,
      );
    it('stepping sideways off the last 0.5 m stays on the flight; the top edge still exits and the way back boards it', () => {
      const w = walkOf(input());
      // The top edge is at x = 4.05 (13 treads): stand 0.3 m before it, then go sideways (+z) by 1 m.
      const on = walkPath(w, stand(w, [0.4, 1.7], 0), [at([3.75, 1.7])]);
      expect(on.pose.stairId).toBe('s');
      const side = walkTo(w, on.pose, at([3.75, 2.7]));
      expect(side.pose.stairId, 'still on the stair').toBe('s');
      expect(side.pose.y).toBeLessThan(2.8 - 1e-3);
      expect(designOf(m, side.pose)[1]).toBeLessThanOrEqual(2.2 + 1e-6);
      // And the other way round: standing on the upper floor beside the exempt zone, a step sideways into the flight is refused.
      const floor = stand(w, [3.8, 2.6], 2.8);
      expect(floor.surface).toBe('ROOM');
      const into = walkTo(w, floor, at([3.8, 1.7]));
      expect(into.pose.stairId).toBeNull();
      expect(designOf(m, into.pose)[1]).toBeGreaterThanOrEqual(2.2 - 1e-6);
      // The top edge exits and boards.
      const out = walkTo(w, on.pose, at([5.0, 1.7]));
      expect(out.pose.stairId).toBeNull();
      expect(out.pose.y).toBeCloseTo(2.8, 2);
      const back = walkTo(w, out.pose, at([3.0, 1.7]));
      expect(back.pose.stairId).toBe('s');
      expect(back.pose.y).toBeLessThan(2.8 - 0.1);
    });
  });

  describe('5. the room of a pose on a stair', () => {
    const params = straightAt([0.8, 1.7], 0);
    const input = (): DollhouseInput =>
      home(
        [
          makeSpace({ id: 'corr', level: 'L0', poly: box(-2, 0, 11, 3.4), rot: 0 }),
          makeSpace({ id: 'h0', level: 'L0', kind: 'STAIR_HALL', poly: box(1.0, 0, 7, 3.4), rot: 0 }),
          makeSpace({ id: 'p2', level: 'L1', poly: box(0, 0, 4.2, 3.4), rot: 0 }),
          makeSpace({ id: 'h1', level: 'L1', kind: 'STAIR_HALL', poly: box(4, 0, 5, 3.4), rot: 0 }),
        ],
        [stairConn(params, { id: 's', spaceAId: 'h0', spaceBId: 'h1' })],
        LV2,
      );
    it('is the room under the walker on the level it is on, the connection id stays in stairId', () => {
      const w = walkOf(input());
      const r = walkPath(w, stand(w, [-0.5, 1.7], 0), [at([6, 1.7])], 0.05);
      const onStair = r.trail.filter((p) => p.stairId === 's');
      expect(onStair.length).toBeGreaterThan(20);
      for (const p of onStair) {
        const [x] = designOf(m, p);
        const lower = p.y < 1.4;
        // Where two rooms of the level contain the point either is right; the connection's own rooms (h0 / h1) are not the answer elsewhere.
        const allowed = lower ? (x < 1.0 - 1e-6 ? ['corr'] : ['corr', 'h0']) : x < 4.0 - 1e-6 ? ['p2'] : x <= 4.2 + 1e-6 ? ['p2', 'h1'] : ['h1'];
        expect(allowed, `x=${x.toFixed(2)} y=${p.y.toFixed(2)} in ${p.spaceId}`).toContain(p.spaceId);
        expect(p.levelId).toBe(lower ? 'L0' : 'L1');
      }
      expect(onStair.some((p) => p.spaceId === 'corr') && onStair.some((p) => p.spaceId === 'p2')).toBe(true);
    });
  });
});
