import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { convexPolygonsOverlap } from '../geometry';
import { BLIND_PART_W, FRONT_GAP, FRONT_T, HANDLE_OVERHANG_MAX } from '../carcass/constants';
import { validateScene } from '../validation';
import { BLIND_PULL_MIN } from './constants';
import { layoutRuns } from './layout';
import { sweepClear, sweepInterval } from './sweep';
import { cornerRoom, dims, faced, member, rectRoom, rng, roomOf, run, sceneOf as rawScene, templates } from './runs.testkit';

const T = templates();
let room0 = rectRoom();
/** Scenes are built for `room0` (set per case) as a stored, normalised scene would be: members face their walls. */
const sceneOf = (...args: Parameters<typeof rawScene>) => faced(room0, rawScene(...args));
const codesOf = (room: ReturnType<typeof cornerRoom>, scene: ReturnType<typeof sceneOf>) =>
  validateScene(room, scene, dims, { skipWalkway: true, templates: T })
    .issues.filter((i) => /^(CORNER_|BLIND_|RUN_|ITEM_OVERLAP)/.test(i.code))
    .map((i) => `${i.code}:${i.severity}`)
    .sort();

describe('CV3-03 sweepClear', () => {
  const box = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

  it('is 0 without an overlap, the contact distance with one, and +Infinity when it never clears', () => {
    expect(sweepClear(box(0, 0, 1, 1), box(2, 0, 3, 1), [1, 0])).toBe(0);
    expect(sweepClear(box(0, 0, 1, 1), box(0.5, 0, 1.5, 1), [1, 0])).toBeCloseTo(0.5, 12);
    // A sweep that never moves the overlap away never clears it.
    expect(sweepClear(box(0, 0, 1, 1), box(0.2, 0.2, 0.8, 0.8), [0, 0])).toBe(Number.POSITIVE_INFINITY);
    // A segment (2-point polygon) is swept exactly too.
    expect(sweepClear(box(0, 0, 1, 1), [[0.2, 0.5], [0.4, 0.5]], [1, 0])).toBeCloseTo(0.8, 12);
  });

  it('property: no overlap at t; overlap at t − 1e-3 when the ending axis is not grazing (|dir·axis| > 0.1)', () => {
    const r = rng(7);
    let checked = 0;
    for (let k = 0; k < 400; k++) {
      const rect = (cx: number, cz: number, w: number, d: number, a: number): Vec2[] =>
        ([[-w, -d], [w, -d], [w, d], [-w, d]] as Vec2[]).map(([x, z]) => [cx + x * Math.cos(a) - z * Math.sin(a), cz + x * Math.sin(a) + z * Math.cos(a)]);
      const fixed = rect(0, 0, 0.2 + r(), 0.2 + r(), r() * Math.PI);
      const moving = rect(r() - 0.5, r() - 0.5, 0.1 + r() / 2, 0.1 + r() / 2, r() * Math.PI);
      const a = r() * 2 * Math.PI;
      const dir: Vec2 = [Math.cos(a), Math.sin(a)];
      const t = sweepClear(fixed, moving, dir);
      expect(Number.isFinite(t)).toBe(true);
      const at = (s: number) => moving.map(([x, z]) => [x + dir[0] * s, z + dir[1] * s] as Vec2);
      expect(convexPolygonsOverlap(fixed, at(t))).toBe(false);
      const interval = sweepInterval(fixed, moving, dir);
      if (t > 1e-3 && interval && interval.exitSlope > 0.1) {
        expect(convexPolygonsOverlap(fixed, at(t - 1e-3))).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });
});

describe('CV3-03 corners (§5.3)', () => {
  it('BLIND_PULL_MIN is the handle tips plus the opened blind leaf: 0.055 m', () => {
    expect(BLIND_PULL_MIN).toBeCloseTo(HANDLE_OVERHANG_MAX + FRONT_T + FRONT_GAP, 12);
    expect(BLIND_PULL_MIN).toBeCloseTo(0.055, 12);
  });

  /** P (wall 0, START-fixed, free end at the vertex) and Q (wall 1, START-fixed at the vertex), linked. */
  /** P is END-fixed at the vertex: `pDistance` is its member's distance from the vertex. */
  const linked = (deg: number, qProduct: string, pDistance: number, qOffset = 0, qOptions?: Record<string, string>) => {
    const room = (room0 = cornerRoom(deg));
    const s = sceneOf(
      [member('p1', 'P', pDistance), member('q1', 'Q', qOffset, qProduct, qOptions ? { options: qOptions } : {})],
      [run('P', 'w0', { fixedEnd: 'END', corners: { end: 'Q' } }), run('Q', 'w1', { corners: { start: 'P' } })],
    );
    return { room, s, corner: layoutRuns(room, s, dims, T).corners[0]! };
  };
  const oracle = (deg: number) => {
    const t = (deg * Math.PI) / 180;
    return { sin: Math.sin(t), cos: Math.cos(t), cot: Math.cos(t) / Math.sin(t) };
  };

  it.each([[85, 0.655], [90, 0.6], [95, 0.602]])('NONE at %i°: owner Q at 0 and the closed-form joiner reserve %f', (deg, pinned) => {
    const { corner } = linked(deg, 'base', 1);
    const { sin, cos, cot } = oracle(deg);
    expect(corner).toMatchObject({ status: 'ok', type: 'NONE', owner: 'Q', joiner: 'P', linked: true, checked: true });
    expect(corner.ownerOffsetMin).toBeCloseTo(0.6 * Math.max(0, cot), 9);
    expect(corner.joinerReserve).toBeCloseTo((0.6 + 0.6 * Math.max(0, cos)) / sin, 9);
    expect(corner.joinerReserve).toBeCloseTo(pinned, 3);
  });

  it('L: owner offset D_L·cot⁺θ (0.079 at 85°), joiner reserve D_L at 90°', () => {
    const at85 = linked(85, 'cornerL', 1).corner;
    expect(at85).toMatchObject({ type: 'L', owner: 'Q' });
    expect(at85.ownerOffsetMin).toBeCloseTo(0.9 * oracle(85).cot, 9);
    expect(at85.ownerOffsetMin).toBeCloseTo(0.079, 3);
    const at90 = linked(90, 'cornerL', 1).corner;
    expect(at90.ownerOffsetMin).toBeCloseTo(0, 9);
    expect(at90.joinerReserve).toBeCloseTo(0.9, 9);
    // Other angles are only checked by the sweep's own properties: the joiner box at its reserve clears the L.
    expect(linked(95, 'cornerL', 1).corner.joinerReserve).toBeGreaterThan(0.9);
  });

  it('BLIND: the pull rule (0.055 at 90°, 0.0048 at 95°), and the joiner reserve of a plain corner', () => {
    for (const [deg, pinned] of [[90, 0.055], [95, 0.0048]] as const) {
      const { corner } = linked(deg, 'blind', 1, 0, { blindSide: 'L' });
      const { sin, cos, cot } = oracle(deg);
      expect(corner).toMatchObject({ type: 'BLIND', owner: 'Q' });
      expect(corner.ownerOffsetMin).toBeCloseTo(Math.max(0.6 * Math.max(0, cot), (0.6 + 0.6 * cos) / sin + BLIND_PULL_MIN - BLIND_PART_W), 9);
      expect(corner.ownerOffsetMin).toBeCloseTo(pinned, 4);
      expect(corner.joinerReserve).toBeCloseTo((0.6 + 0.6 * Math.max(0, cos)) / sin, 9);
    }
  });

  it('a P-side blind (blindSide R) owns the corner', () => {
    const room = (room0 = cornerRoom(90));
    const s = sceneOf(
      [member('p1', 'P', 0.055, 'blind', { options: { blindSide: 'R' } }), member('q1', 'Q', 0.6)],
      [run('P', 'w0', { fixedEnd: 'END', corners: { end: 'Q' } }), run('Q', 'w1', { corners: { start: 'P' } })],
    );
    const [corner] = layoutRuns(room, s, dims, T).corners;
    expect(corner).toMatchObject({ type: 'BLIND', owner: 'P', joiner: 'Q' });
    expect(corner!.ownerOffsetMin).toBeCloseTo(0.055, 9);
    expect(corner!.ownerOffset).toBeCloseTo(0.055, 9);
    expect(codesOf(room, s)).toEqual([]);
  });

  it('checks: a tight NONE corner is dead (O3), a collision blocks, a pulled blind clears, a short pull is BLIND_CORNER_CLEARANCE', () => {
    // Tight plain corner: the owner's front behind the joiner's side is dead space (a WARNING only).
    const dead = linked(90, 'base', 0.6);
    expect(codesOf(dead.room, dead.s)).toEqual(['CORNER_DEAD:WARNING']);
    // The joiner reaching into the owner's band: collision.
    const tight = linked(90, 'base', 0.5);
    expect(codesOf(tight.room, tight.s)).toEqual(['CORNER_COLLISION:BLOCK', 'CORNER_DEAD:WARNING']);
    // A linked corner with slack: a gap warning.
    const slack = linked(90, 'base', 0.7);
    expect(codesOf(slack.room, slack.s)).toEqual(['CORNER_GAP:WARNING']);
    const blind = (offset: number) => linked(90, 'blind', 0.6, offset, { blindSide: 'L' });
    expect(codesOf(blind(0.055).room, blind(0.055).s)).toEqual([]);
    expect(codesOf(blind(0.02).room, blind(0.02).s)).toEqual(['BLIND_CORNER_CLEARANCE:BLOCK']);
    // An L at 90° with the joiner at its reserve: no issue, and the corner pair is exempt from ITEM_OVERLAP.
    const l = linked(90, 'cornerL', 0.9);
    expect(codesOf(l.room, l.s)).toEqual([]);
  });

  it('an 80° corner: a plain butt joint with clearance is fine, a corner module there is CORNER_MISMATCH', () => {
    const butt = linked(80, 'base', 1);
    expect(butt.corner).toMatchObject({ status: 'angle', type: 'NONE', checked: true });
    const ok = linked(80, 'base', butt.corner.joinerReserve, butt.corner.ownerOffsetMin);
    expect(codesOf(ok.room, ok.s).filter((c) => c.includes('BLOCK'))).toEqual([]);
    const withModule = linked(80, 'cornerL', 1);
    expect(withModule.corner).toMatchObject({ status: 'angle', cornerModuleIds: ['q1'], checked: false });
    // The L's leg B reaches into the joiner's modules: an unresolved corner keeps ITEM_OVERLAP.
    expect(codesOf(withModule.room, withModule.s)).toEqual(['CORNER_MISMATCH:BLOCK', 'ITEM_OVERLAP:WARNING']);
  });

  it('a reflex vertex adds nothing beyond the per-item checks; a corner module there is CORNER_MISMATCH', () => {
    // L-shaped room; vertex 3 is reflex (the notch).
    const room = (room0 = roomOf([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]]));
    const s = sceneOf([member('p1', 'P', 0), member('q1', 'Q', 0)], [run('P', 'w2', { fixedEnd: 'END' }), run('Q', 'w3')]);
    const layout = layoutRuns(room, s, dims, T);
    expect(layout.corners).toEqual([expect.objectContaining({ vertex: 3, status: 'reflex', linked: false, checked: false })]);
    expect(codesOf(room, s)).toEqual([]);
    const withModule = sceneOf([member('p1', 'P', 0), member('q1', 'Q', 0, 'cornerL')], [run('P', 'w2', { fixedEnd: 'END' }), run('Q', 'w3')]);
    expect(codesOf(room, withModule)).toContain('CORNER_MISMATCH:BLOCK');
  });

  it('implicit corners: unlinked runs that both reach a vertex collide like a plain corner', () => {
    const room = (room0 = rectRoom(4, 3));
    // r0 on wall 0 runs into vertex 1; r1 on wall 1 starts there: the overlap in the corner square is a collision.
    const s = sceneOf([member('a', 'r0', 3.4), member('b', 'r1', 0)], [run('r0', 'w0'), run('r1', 'w1')]);
    const [corner] = layoutRuns(room, s, dims, T).corners;
    expect(corner).toMatchObject({ vertex: 1, linked: false, type: 'NONE', owner: 'r1', checked: true });
    expect(codesOf(room, s)).toEqual(['CORNER_COLLISION:BLOCK', 'CORNER_DEAD:WARNING', 'RUN_GAP:WARNING']);
    // Clear of each other: no gap warning for an implicit corner, and members too far away form no corner.
    const clear = sceneOf([member('a', 'r0', 2.8), member('b', 'r1', 0)], [run('r0', 'w0'), run('r1', 'w1')]);
    expect(codesOf(room, clear)).toEqual(['CORNER_DEAD:WARNING', 'RUN_GAP:WARNING']);
    const far = sceneOf([member('a', 'r0', 1), member('b', 'r1', 2)], [run('r0', 'w0'), run('r1', 'w1')]);
    expect(layoutRuns(room, far, dims, T).corners).toEqual([]);
  });
});
