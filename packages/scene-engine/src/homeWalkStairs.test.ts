import { describe, expect, it } from 'vitest';
import { radialDerived, type StairParams, type Vec2 } from '@keyif/scene-schema';
import { box, makeSpace, movedHome, straightAt, uStairAt, LEVELS4 } from './__fixtures__/homeCorpus';
import type { DollhouseInput } from './homeDollhouse';
import { buildHomeWalk, homeWalkLiftsFrom, homeWalkProbe, HOME_WALK_CEILING_GAP, HOME_WALK_RADIUS } from './homeWalk';
import { homeStairs } from './homeStairs';
import { spaceVoids } from './homeVoids';
import { stairConn } from './roomStairTestKit';
import { pointInPolygon } from './polygon';
import { designOf, FRAMES, home, mv, walkPath, walkTo } from './homeWalkTestKit';

/** P3-7 S11c: stairs as ramps, level change by height continuity, eye height on a stair, holes, LIFT / RAMP rules. */

const LV2 = LEVELS4.slice(0, 2);
const halls = (over: { upperHeight?: number } = {}) => [
  makeSpace({ id: 'h0', level: 'L0', kind: 'STAIR_HALL', poly: box(0, 0, 8, 3.4), rot: 0.05 }),
  makeSpace({ id: 'h1', level: 'L1', kind: 'STAIR_HALL', poly: box(0, 0, 8, 3.4), rot: -0.07, ...(over.upperHeight ? { height: over.upperHeight } : {}) }),
];
const stairHome = (params: unknown, over: { upperHeight?: number; kind?: string } = {}): DollhouseInput =>
  home(halls(over), [stairConn(params, { id: 's', spaceAId: 'h0', spaceBId: 'h1', ...(over.kind ? { kind: over.kind } : {}) })], LV2);
const STRAIGHT_AT = straightAt([0.8, 1.7], 0);
const U_AT = uStairAt([1.4, 1.8], 0);

const flips = (levels: (string | null)[]): number => levels.reduce((n, l, i) => (i > 0 && l !== levels[i - 1] ? n + 1 : n), 0);
const maxStep = (ys: number[]): number => ys.reduce((mx, y, i) => (i > 0 ? Math.max(mx, Math.abs(y - ys[i - 1]!)) : mx), 0);

describe.each(FRAMES)('home walk stairs (S11c) in the $name frame', ({ m }) => {
  const walkOf = (input: DollhouseInput) => buildHomeWalk(movedHome(input, m));
  const at = (p: Vec2) => mv(m, p);
  const stand = (w: ReturnType<typeof walkOf>, p: Vec2, y: number) => {
    const pose = homeWalkProbe(w, at(p), y);
    if (!pose) throw new Error(`no valid pose at ${p} y=${y}`);
    return pose;
  };

  it('climbs a straight stair to the upper level with continuous height and one level change', () => {
    const w = walkOf(stairHome(STRAIGHT_AT));
    expect(w.stairs).toHaveLength(1);
    const r = walkPath(w, stand(w, [0.4, 1.7], 0), [at([5.5, 1.7])]);
    expect(r.stuck).toBe(false);
    expect(r.pose.y).toBeCloseTo(2.8, 2);
    expect(r.pose.levelId).toBe('L1');
    expect(r.pose.spaceId).toBe('h1');
    expect(r.pose.stairId).toBeNull();
    expect(flips(r.trail.map((p) => p.levelId))).toBe(1);
    expect(maxStep(r.trail.map((p) => p.y))).toBeLessThan(0.15);
    expect(r.trail.some((p) => p.stairId === 's')).toBe(true);
  });

  it('descends it again to the lower floor', () => {
    const w = walkOf(stairHome(STRAIGHT_AT));
    const r = walkPath(w, stand(w, [5.5, 1.7], 2.8), [at([0.4, 1.7])]);
    expect(r.stuck).toBe(false);
    expect(r.pose.y).toBeCloseTo(0, 2);
    expect(r.pose.levelId).toBe('L0');
    expect(flips(r.trail.map((p) => p.levelId))).toBe(1);
    expect(maxStep(r.trail.map((p) => p.y))).toBeLessThan(0.15);
  });

  it('climbs a turning (U) stair along its walking line and steps off at the top', () => {
    const input = stairHome(U_AT);
    const moved = movedHome(input, m);
    const arrow = homeStairs(moved)[0]!.layout!.arrow;
    const w = buildHomeWalk(moved);
    const last = arrow[arrow.length - 1]!;
    const prev = arrow[arrow.length - 2]!;
    const d = [last[0] - prev[0], last[1] - prev[1]];
    const dl = Math.hypot(d[0], d[1]);
    const before: Vec2 = [arrow[0]![0] + (arrow[0]![0] - arrow[1]![0]) * (0.5 / Math.hypot(arrow[1]![0] - arrow[0]![0], arrow[1]![1] - arrow[0]![1])), arrow[0]![1] + (arrow[0]![1] - arrow[1]![1]) * (0.5 / Math.hypot(arrow[1]![0] - arrow[0]![0], arrow[1]![1] - arrow[0]![1]))];
    const beyond: Vec2 = [last[0] + (d[0] / dl) * 0.8, last[1] + (d[1] / dl) * 0.8];
    const start = homeWalkProbe(w, before, 0);
    expect(start).not.toBeNull();
    const r = walkPath(w, start!, [...arrow.map((p): Vec2 => [p[0], p[1]]), beyond]);
    expect(r.stuck).toBe(false);
    expect(r.pose.y).toBeCloseTo(2.8, 2);
    expect(r.pose.levelId).toBe('L1');
    expect(r.pose.stairId).toBeNull();
    expect(flips(r.trail.map((p) => p.levelId))).toBe(1);
    expect(maxStep(r.trail.map((p) => p.y))).toBeLessThan(0.25);
    // And back down along the same line.
    const down = walkPath(w, r.pose, [...[...arrow].reverse().map((p): Vec2 => [p[0], p[1]]), before]);
    expect(down.stuck).toBe(false);
    expect(down.pose.y).toBeCloseTo(0, 2);
    expect(down.pose.levelId).toBe('L0');
    expect(flips(down.trail.map((p) => p.levelId))).toBe(1);
  });

  it('climbs a spiral stair to the upper floor', () => {
    const spiral = (): StairParams => {
      const radial = { outerRadius: 0.8, innerRadius: 0.06, totalAngle: 360, rotation: 'CCW' as const };
      const d = radialDerived(radial, 13);
      return { version: 3, type: 'SPIRAL', origin: [2, 3], direction: 0.5, width: d.width, riserCount: 13, treadDepth: d.treadDepth, radial } as StairParams;
    };
    const big = [makeSpace({ id: 'h0', level: 'L0', kind: 'STAIR_HALL', poly: box(0, 0, 6, 6), rot: 0 }), makeSpace({ id: 'h1', level: 'L1', kind: 'STAIR_HALL', poly: box(0, 0, 6, 6), rot: 0 })];
    const moved = movedHome(home(big, [stairConn(spiral(), { id: 's', spaceAId: 'h0', spaceBId: 'h1' })], [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.6 }]), m);
    const hs = homeStairs(moved)[0]!;
    if (!hs.layout?.radial) throw new Error('fixture: the spiral has no layout');
    const w = buildHomeWalk(moved);
    const { centre, startAngle, walkR } = hs.layout.radial;
    const onRing = (t: number): Vec2 => [centre[0] + walkR * Math.cos(startAngle + t), centre[1] - walkR * Math.sin(startAngle + t)];
    const pts: Vec2[] = [];
    for (let t = -0.4; t <= 2 * Math.PI + 0.05; t += 0.04) pts.push(onRing(t));
    const start = homeWalkProbe(w, pts[0]!, 0);
    expect(start).not.toBeNull();
    const r = walkPath(w, start!, pts, 0.04);
    expect(r.stuck).toBe(false);
    expect(r.pose.y).toBeCloseTo(2.6, 2);
    expect(r.pose.levelId).toBe('L1');
    expect(flips(r.trail.map((p) => p.levelId))).toBe(1);
  });

  it('stepping off the bottom two treads drops to the floor (intended); higher up the side is blocked', () => {
    const w = walkOf(stairHome(STRAIGHT_AT));
    // Tread 2 (u 0.25..0.5 -> x 1.05..1.3): 0.4 m up, within STEP_UP of the floor beside the stair.
    const low = walkPath(w, stand(w, [0.4, 1.7], 0), [at([1.2, 1.7])]);
    expect(low.pose.stairId).toBe('s');
    expect(low.pose.y).toBeGreaterThan(0.2);
    const off = walkTo(w, low.pose, at([1.2, 2.8]));
    expect(off.stuck).toBe(false);
    expect(off.pose.stairId).toBeNull();
    expect(off.pose.y).toBe(0);
    expect(off.pose.spaceId).toBe('h0');
    // Tread 6 is 1.2 m up: a step sideways has no floor within STEP_UP and no stair beyond the flight.
    const high = walkPath(w, stand(w, [0.4, 1.7], 0), [at([2.3, 1.7])]);
    expect(high.pose.y).toBeGreaterThan(1.0);
    const side = walkTo(w, high.pose, at([2.3, 2.8]));
    expect(side.pose.stairId).toBe('s');
    expect(side.pose.y).toBeGreaterThan(1.0);
  });

  it('cannot walk through the stair from below except by its entry edge', () => {
    const w = walkOf(stairHome(STRAIGHT_AT));
    const side = walkTo(w, stand(w, [2.0, 2.8], 0), at([2.0, 1.7]));
    const d = designOf(m, side.pose);
    expect(d[1]).toBeGreaterThanOrEqual(2.2 + HOME_WALK_RADIUS - 1e-6);
    expect(side.pose.stairId).toBeNull();
    expect(side.pose.y).toBe(0);
    const entry = walkTo(w, stand(w, [0.4, 1.7], 0), at([1.8, 1.7]));
    expect(entry.pose.stairId).toBe('s');
    expect(entry.pose.y).toBeGreaterThan(0.5);
  });

  it('cannot walk into the stairwell from above', () => {
    const w = walkOf(stairHome(STRAIGHT_AT));
    const r = walkTo(w, stand(w, [2.5, 2.9], 2.8), at([2.5, 1.7]));
    const d = designOf(m, r.pose);
    expect(d[1]).toBeGreaterThanOrEqual(2.2 + 0.1 - 1e-6);
    expect(r.pose.y).toBe(2.8);
    expect(r.pose.stairId).toBeNull();
    // ... and a point inside the well is no valid place for the floor above.
    expect(homeWalkProbe(w, at([2.5, 1.7]), 2.8)).toBeNull();
  });

  it('cannot walk into a double-height void from above', () => {
    const tall = makeSpace({ id: 'R', level: 'L0', roomType: 'LIVING', poly: box(0, 0, 6, 4), height: 5.6, rot: 0 });
    const upper = makeSpace({ id: 'U', level: 'L1', roomType: 'BEDROOM', poly: box(-2.6, 0, 5, 4), rot: 0 });
    const input = home([tall, upper], [], LV2);
    const moved = movedHome(input, m);
    const voids = spaceVoids(moved).voids;
    expect(voids.length).toBeGreaterThan(0);
    const w = buildHomeWalk(moved);
    const ring = voids[0]!.cuts.find((c) => c.spaceId === 'U')!.rings[0]!;
    const r = walkTo(w, stand(w, [-2.0, 2.0], 2.8), at([1.2, 2.0]));
    expect(pointInPolygon([r.pose.x, r.pose.z], ring) && !ring.some((p) => Math.hypot(p[0] - r.pose.x, p[1] - r.pose.z) < 1e-9)).toBe(false);
    expect(designOf(m, r.pose)[0]).toBeLessThan(0.0);
    expect(r.pose.y).toBe(2.8);
    expect(homeWalkProbe(w, at([1.2, 2.0]), 2.8)).toBeNull();
    // The tall room's own floor is a different level: no way down.
    expect(homeWalkProbe(w, at([1.2, 2.0]), 0)).not.toBeNull();
  });

  it('keeps the eye under the upper ceiling minus 0.3 on the stair', () => {
    const w = walkOf(stairHome(STRAIGHT_AT, { upperHeight: 1.8 }));
    const r = walkPath(w, stand(w, [0.4, 1.7], 0), [at([5.5, 1.7])]);
    const cap = 2.8 + 1.8 - HOME_WALK_CEILING_GAP;
    for (const p of r.trail) {
      expect(p.eye).toBeLessThanOrEqual(cap + 1e-9);
      expect(p.eye).toBeLessThanOrEqual(p.y + 1.6 + 1e-9);
    }
    expect(Math.max(...r.trail.map((p) => p.eye))).toBeCloseTo(cap, 6); // the cap binds at the top
    expect(r.trail[0]!.eye).toBeCloseTo(1.6, 6);
  });

  it('a stair with no layout gives no level change, with a diagnostic', () => {
    const w = walkOf(stairHome('not stair params'));
    expect(w.stairs).toHaveLength(0);
    expect(w.diagnostics.map((d) => d.code)).toContain('STAIR_NO_LAYOUT');
    const r = walkPath(w, stand(w, [0.4, 1.7], 0), [at([5.5, 1.7])]);
    expect(r.pose.levelId).toBe('L0');
    expect(r.pose.y).toBe(0);
  });

  it('walks a RAMP connection like a stair, and reports a RAMP without stair geometry', () => {
    // (`movedHome` only moves STAIR params, so the connection becomes a RAMP after the motion.)
    const moved = movedHome(stairHome(STRAIGHT_AT), m);
    const w = buildHomeWalk({ ...moved, connections: moved.connections.map((c) => ({ ...c, kind: 'RAMP' })) });
    expect(w.stairs.map((s) => s.kind)).toEqual(['RAMP']);
    const r = walkPath(w, stand(w, [0.4, 1.7], 0), [at([5.5, 1.7])]);
    expect(r.pose.levelId).toBe('L1');
    const none = walkOf(stairHome(null, { kind: 'RAMP' }));
    expect(none.stairs).toHaveLength(0);
    expect(none.diagnostics.map((d) => d.code)).toEqual(['RAMP_NO_GEOMETRY']);
  });

  it('a LIFT is data (a "go to level" button), not a portal', () => {
    const input = home(halls(), [{ id: 'lift', kind: 'LIFT', spaceAId: 'h0', spaceBId: 'h1', openingAId: null, openingBId: null, stale: false }], LV2);
    const w = walkOf(input);
    expect(w.portals).toHaveLength(0);
    expect(w.lifts).toEqual([{ connectionId: 'lift', lowerSpaceId: 'h0', upperSpaceId: 'h1', lowerLevelId: 'L0', upperLevelId: 'L1' }]);
    expect(homeWalkLiftsFrom(w, 'h0')).toEqual([{ connectionId: 'lift', toSpaceId: 'h1', toLevelId: 'L1' }]);
    expect(homeWalkLiftsFrom(w, 'h1')).toEqual([{ connectionId: 'lift', toSpaceId: 'h0', toLevelId: 'L0' }]);
  });
});
