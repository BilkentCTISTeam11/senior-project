import { describe, expect, it } from 'vitest';
import { homeToSpace, radialDerived, spaceToHome, StairParamsSchema, type StairParams, type Vec2 } from '@keyif/scene-schema';
import {
  applyPlacementDraft,
  createPlacementHistory,
  PLACEMENT_HISTORY_CAP,
  placementCanUndo,
  placementCommit,
  placementDraftEquals,
  placementPoseChanged,
  placementMoved,
  placementPivot,
  placementShift,
  placementStairRewrites,
  placementToHome,
  placementUndo,
  rebaseStairParams,
  rotateAbout,
  type PlacementConnectionLike,
  type PlacementPose,
  type PlacementSpaceLike,
} from './placementDraft';
import { stairLayout } from './stairs';

const deg = (d: number) => (d * Math.PI) / 180;
const near = (a: readonly number[], b: readonly number[], eps = 1e-9) => {
  expect(a).toHaveLength(b.length);
  a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(eps));
};

const straight: StairParams = { version: 1, type: 'STRAIGHT', origin: [3.2, 1.4], direction: 0.3, width: 0.9, riserCount: 14, treadDepth: 0.25 };
const lstair: StairParams = { version: 1, type: 'L', origin: [-2, 4], direction: -1.2, width: 1, riserCount: 16, treadDepth: 0.26, turn: 'LEFT', flightSplit: 8 };
const ustair: StairParams = { version: 1, type: 'U', origin: [5, -3], direction: 2.2, width: 0.9, riserCount: 18, treadDepth: 0.25, turn: 'RIGHT', flightSplit: 9, flightGap: 0.1 };
const radial = { outerRadius: 1, innerRadius: 0.1, totalAngle: 270, rotation: 'CW' as const };
const d12 = radialDerived(radial, 12);
const spiral: StairParams = { version: 3, type: 'SPIRAL', origin: [1, 2], direction: 0.7, width: d12.width, riserCount: 12, treadDepth: d12.treadDepth, radial };

const OLD: PlacementPose = { x: 1.5, z: -0.8, rotationY: deg(10) };
const NEW: PlacementPose = { x: 2.1, z: 0.35, rotationY: deg(-4.5) };

describe('rebaseStairParams: the stair keeps its place in the room', () => {
  for (const [name, params] of Object.entries({ straight, lstair, ustair, spiral })) {
    it(`${name}: homeToSpace(old, origin) = homeToSpace(new, origin') and the footprint moves rigidly with the hall`, () => {
      expect(StairParamsSchema.safeParse(params).success).toBe(true);
      const next = rebaseStairParams(params, OLD, NEW);
      near(homeToSpace(OLD, params.origin), homeToSpace(NEW, next.origin));
      // direction' = direction + phi; the stair is the same rigid body: every footprint point is the transform of the old one.
      expect(next.direction).toBeCloseTo(params.direction + (NEW.rotationY - OLD.rotationY), 12);
      const before = stairLayout(params, 0, 2.8).footprint;
      const after = stairLayout(next, 0, 2.8).footprint;
      expect(after).toHaveLength(before.length);
      before.forEach((p, i) => {
        const local = homeToSpace(OLD, p);
        near(placementToHome(NEW, local), after[i]!, 1e-9);
      });
      // Every other key is kept as stored.
      expect({ ...next, origin: params.origin, direction: params.direction }).toEqual(params);
    });
  }

  it('spaceToHome(new, l) = R(phi)(spaceToHome(old, l) - p0) + p1 for a room-local point', () => {
    for (const l of [[0, 0], [2, 3], [-1.7, 4.2]] as Vec2[]) {
      const oldH = spaceToHome({ ...OLD, elevation: 0 }, 0, l);
      const newH = spaceToHome({ ...NEW, elevation: 0 }, 0, l);
      const moved = rotateAbout({ x: 0, z: 0, rotationY: 0 }, [0, 0], NEW.rotationY - OLD.rotationY);
      // transform(h) = R(phi)(h - p0) + p1: a rotation about p0 followed by the shift (p1 - p0)
      const turned = rotateAbout({ x: oldH.x, z: oldH.z, rotationY: 0 }, [OLD.x, OLD.z], NEW.rotationY - OLD.rotationY);
      near([turned.x + (NEW.x - OLD.x), turned.z + (NEW.z - OLD.z)], [newH.x, newH.z]);
      expect(moved.rotationY).toBeCloseTo(NEW.rotationY - OLD.rotationY, 12);
    }
  });

  it('a pure translation moves origin by the shift and keeps the direction', () => {
    const next = rebaseStairParams(straight, { x: 0, z: 0, rotationY: 0 }, { x: 0.4, z: -0.2, rotationY: 0 });
    near(next.origin, [3.6, 1.2]);
    expect(next.direction).toBe(straight.direction);
  });
});

describe('rotateAbout and placementPivot', () => {
  it('turns every home point of the room about the pivot and adds the angle', () => {
    const polygon: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
    const pose: PlacementPose = { x: 2, z: 1, rotationY: deg(5) };
    const pivot = placementToHome(pose, placementPivot(polygon));
    const next = rotateAbout(pose, pivot, deg(30));
    near(placementToHome(next, placementPivot(polygon)), pivot);
    expect(next.rotationY).toBeCloseTo(deg(35), 12);
    // a corner turns by R(30deg) about the pivot (rotateY sense)
    const c0 = placementToHome(pose, [0, 0]);
    const c1 = placementToHome(next, [0, 0]);
    const a = deg(30);
    const dx = c0[0] - pivot[0], dz = c0[1] - pivot[1];
    near(c1, [pivot[0] + dx * Math.cos(a) + dz * Math.sin(a), pivot[1] - dx * Math.sin(a) + dz * Math.cos(a)]);
  });

  it('positive rotationY is counter-clockwise on the plan (x right, z down)', () => {
    const h = placementToHome({ x: 0, z: 0, rotationY: Math.PI / 2 }, [1, 0]);
    near(h, [0, -1]); // the +x axis ends up pointing up the screen
  });

  it('centroid of an L-shaped polygon and of a degenerate one', () => {
    near(placementPivot([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]]), [5 / 6, 5 / 6]);
    near(placementPivot([[0, 0], [1, 1], [2, 2]]), [1, 1]);
  });

  it('placementShift reads a move at the centroid', () => {
    const s = placementShift({ x: 0, z: 0, rotationY: 0 }, { x: 0.08, z: 0.03, rotationY: deg(0.4) }, [0, 0]);
    expect(s.dx).toBeCloseTo(0.08, 12);
    expect(s.dz).toBeCloseTo(0.03, 12);
    expect(s.rotationDeg).toBeCloseTo(0.4, 9);
  });
});

const space = (id: string, over: Partial<PlacementSpaceLike> = {}): PlacementSpaceLike => ({ id, x: 0, z: 0, rotationY: 0, placed: true, ...over });
const stairRow = (id: string, over: Partial<PlacementConnectionLike> = {}): PlacementConnectionLike => ({ id, kind: 'STAIR', spaceAId: 'hall', spaceBId: 'up', params: straight, ...over });

describe('placementMoved', () => {
  it('drops no-ops within 1e-6, keeps real moves, ignores unknown ids', () => {
    const base = [space('a', { x: 1 }), space('b'), space('c')];
    const moved = placementMoved(base, { a: { x: 1 + 5e-7, z: 0, rotationY: 0 }, b: { x: 0.01, z: 0, rotationY: 0 }, nope: { x: 9, z: 9, rotationY: 0 } });
    expect(moved.map((m) => m.spaceId)).toEqual(['b']);
    expect(moved[0]).toMatchObject({ wasPlaced: true, from: { x: 0 }, to: { x: 0.01 } });
  });

  it('an unplaced space at its stored coordinates is still a move (it becomes placed)', () => {
    const moved = placementMoved([space('a', { placed: false })], { a: { x: 0, z: 0, rotationY: 0 } });
    expect(moved).toEqual([{ spaceId: 'a', from: { x: 0, z: 0, rotationY: 0 }, to: { x: 0, z: 0, rotationY: 0 }, wasPlaced: false }]);
  });
});

describe('rotation equality', () => {
  it('poses a full turn apart (or pi against -pi) are no move, in moved, draft equality and the commit', () => {
    const a = { x: 1, z: 2, rotationY: Math.PI };
    expect(placementPoseChanged(a, { ...a, rotationY: -Math.PI })).toBe(false);
    expect(placementPoseChanged(a, { ...a, rotationY: -Math.PI + 5e-7 })).toBe(false);
    expect(placementPoseChanged(a, { ...a, rotationY: Math.PI + 2 * Math.PI })).toBe(false);
    expect(placementPoseChanged({ ...a, rotationY: 0.1 }, { ...a, rotationY: 0.1 + 2 * Math.PI })).toBe(false);
    expect(placementPoseChanged(a, { ...a, rotationY: Math.PI - 1e-3 })).toBe(true);
    expect(placementMoved([space('a', a)], { a: { ...a, rotationY: -Math.PI } })).toEqual([]);
    expect(placementDraftEquals({ a }, { a: { ...a, rotationY: -Math.PI } })).toBe(true);
    expect(placementCommit(createPlacementHistory({ a }), { a: { ...a, rotationY: a.rotationY - 2 * Math.PI } }, { at: 0 }).past).toHaveLength(0);
  });
});

describe('placementStairRewrites / applyPlacementDraft', () => {
  const spaces = [space('hall', { x: 1.5, z: -0.8, rotationY: deg(10) }), space('up'), space('other')];
  const input = { levels: [], spaces, connections: [stairRow('s1')] };
  const draft = { hall: NEW };

  it('rewrites a stair whose lower space moved, with the shared formula, keeping every other key', () => {
    const { rewrites, invalid } = placementStairRewrites(spaces, draft, input.connections);
    expect(invalid).toEqual([]);
    expect(rewrites).toHaveLength(1);
    expect(rewrites[0]!.params).toEqual(rebaseStairParams(straight, { x: 1.5, z: -0.8, rotationY: deg(10) }, NEW));
  });

  it('a moved UPPER space does not move the stair; a no-op does not rewrite', () => {
    expect(placementStairRewrites(spaces, { up: { x: 1, z: 1, rotationY: 0 } }, input.connections).rewrites).toEqual([]);
    expect(placementStairRewrites(spaces, { hall: { x: 1.5, z: -0.8, rotationY: deg(10) } }, input.connections).rewrites).toEqual([]);
    // 2 pi and -pi against pi are no move either
    expect(placementStairRewrites(spaces, { hall: { x: 1.5, z: -0.8, rotationY: deg(10) + 2 * Math.PI } }, input.connections).rewrites).toEqual([]);
  });

  it('an unplaced lower space re-bases its stair from the stored pose (the stair was authored against it, (0, 0, 0) for a capture room)', () => {
    const unplaced = [space('hall', { placed: false }), space('up')];
    const { rewrites } = placementStairRewrites(unplaced, draft, input.connections);
    expect(rewrites).toHaveLength(1);
    expect(rewrites[0]!.params).toEqual(rebaseStairParams(straight, { x: 0, z: 0, rotationY: 0 }, NEW));
    expect((applyPlacementDraft({ ...input, spaces: unplaced }, draft).connections[0]!.params as StairParams).origin).toEqual(rebaseStairParams(straight, { x: 0, z: 0, rotationY: 0 }, NEW).origin);
    // dropped exactly at its stored coordinates: placed, but the stair has nothing to follow
    const same = { hall: { x: 0, z: 0, rotationY: 0 } };
    expect(placementStairRewrites(unplaced, same, input.connections).rewrites).toEqual([]);
    expect(applyPlacementDraft({ ...input, spaces: unplaced }, same).spaces[0]).toMatchObject({ placed: true });
  });

  it('leaves stairs without params, with unreadable params, or of another kind untouched', () => {
    const rows = [stairRow('a', { params: null }), stairRow('b', { params: { junk: 1 } }), stairRow('c', { spaceBId: null }), stairRow('d', { kind: 'DOOR' }), stairRow('e', { spaceAId: 'other' })];
    // the one whose params do not parse is listed (the server logs it), none of them blocks or rewrites
    expect(placementStairRewrites(spaces, draft, rows)).toEqual({ rewrites: [], invalid: [], unreadable: ['b'] });
    expect(placementStairRewrites(spaces, { up: { x: 1, z: 1, rotationY: 0 } }, rows)).toEqual({ rewrites: [], invalid: [], unreadable: [] });
  });

  it('reports a stair whose re-based origin leaves the valid range, and applyPlacementDraft keeps it as it was', () => {
    const far: StairParams = { ...straight, origin: [9999.9, 0] };
    const rows = [stairRow('far', { params: far })];
    const result = placementStairRewrites(spaces, { hall: { x: 1.5 + 10, z: -0.8, rotationY: deg(10) } }, rows);
    expect(result).toEqual({ rewrites: [], invalid: ['far'], unreadable: [] });
    const applied = applyPlacementDraft({ ...input, connections: rows }, { hall: { x: 11.5, z: -0.8, rotationY: deg(10) } });
    expect(applied.connections[0]!.params).toBe(far);
  });

  it('applyPlacementDraft: moved spaces take the pose and placed: true, the stair rides along, the rest keeps identity', () => {
    const applied = applyPlacementDraft(input, draft);
    expect(applied.spaces[0]).toMatchObject({ id: 'hall', ...NEW, placed: true });
    expect(applied.spaces[1]).toBe(spaces[1]);
    expect(applied.spaces[2]).toBe(spaces[2]);
    near((applied.connections[0]!.params as StairParams).origin, rebaseStairParams(straight, spaces[0]!, NEW).origin);
    expect(applyPlacementDraft(input, {})).toBe(input);
    expect(applyPlacementDraft(input, { hall: spaces[0]! })).toBe(input);
  });

  it('the rebased stair of the applied draft has the footprint of the old one carried with the hall', () => {
    const applied = applyPlacementDraft(input, draft);
    const before = stairLayout(straight, 0, 2.8).footprint;
    const after = stairLayout(applied.connections[0]!.params as StairParams, 0, 2.8).footprint;
    before.forEach((p, i) => near(placementToHome(NEW, homeToSpace({ ...spaces[0]!, elevation: 0 }, p)), after[i]!, 1e-9));
  });
});

describe('placement history', () => {
  const d = (x: number) => ({ a: { x, z: 0, rotationY: 0 } });

  it('one step per commit, an unchanged draft is not a step, undo walks back', () => {
    let h = createPlacementHistory();
    expect(placementCanUndo(h)).toBe(false);
    h = placementCommit(h, d(1), { at: 0 });
    h = placementCommit(h, d(1), { at: 10 });
    h = placementCommit(h, d(2), { at: 20 });
    expect(h.past).toHaveLength(2);
    h = placementUndo(h);
    expect(placementDraftEquals(h.present, d(1))).toBe(true);
    h = placementUndo(placementUndo(h));
    expect(h.present).toEqual({});
    expect(placementCanUndo(h)).toBe(false);
  });

  it('nudges within 500 ms coalesce into one step; a pause or another commit starts a new one', () => {
    let h = createPlacementHistory();
    h = placementCommit(h, d(0.01), { at: 1000, nudge: true });
    h = placementCommit(h, d(0.02), { at: 1300, nudge: true });
    h = placementCommit(h, d(0.03), { at: 1700, nudge: true }); // 400 ms after the previous nudge: still one step
    expect(h.past).toHaveLength(1);
    h = placementCommit(h, d(0.04), { at: 2300, nudge: true }); // 600 ms later: a new step
    expect(h.past).toHaveLength(2);
    h = placementCommit(h, d(1), { at: 2350 }); // a drag ends: its own step
    h = placementCommit(h, d(1.01), { at: 2400, nudge: true }); // first nudge after a non-nudge: its own step
    expect(h.past).toHaveLength(4);
    expect(placementDraftEquals(placementUndo(placementUndo(h)).present, d(0.04))).toBe(true);
  });

  it('keeps at most 100 steps', () => {
    let h = createPlacementHistory();
    for (let i = 1; i <= PLACEMENT_HISTORY_CAP + 20; i++) h = placementCommit(h, d(i), { at: i * 1000 });
    expect(h.past).toHaveLength(PLACEMENT_HISTORY_CAP);
    expect(h.past[0]).toEqual(d(21 - 1));
  });

  it('a coalesced nudge that returns to the step before drops that step, and the next nudge starts a fresh one', () => {
    let h = createPlacementHistory();
    h = placementCommit(h, d(1), { at: 0 });
    h = placementCommit(h, d(1.01), { at: 1000, nudge: true });
    h = placementCommit(h, d(1.02), { at: 1100, nudge: true });
    expect(h.past).toHaveLength(2);
    h = placementCommit(h, d(1), { at: 1200, nudge: true }); // back to where the gesture began
    expect(h.past).toHaveLength(1);
    expect(placementDraftEquals(h.present, d(1))).toBe(true);
    expect(h.nudgedAt).toBeNull();
    h = placementCommit(h, d(1.01), { at: 1300, nudge: true }); // not coalesced into the older step
    expect(h.past).toHaveLength(2);
    expect(placementDraftEquals(placementUndo(h).present, d(1))).toBe(true);
  });

  describe('with the stored spaces as base', () => {
    const base = [space('a', { x: 1 }), space('b', { placed: false })];
    const same = { a: { x: 1, z: 0, rotationY: 0 } };

    it('an entry equal to the stored pose of a placed space is the same as no entry', () => {
      expect(placementDraftEquals({}, same, 1e-6, base)).toBe(true);
      expect(placementDraftEquals(same, {}, 1e-6, base)).toBe(true);
      expect(placementDraftEquals({}, same)).toBe(false);
      expect(placementDraftEquals({}, { a: { x: 1.01, z: 0, rotationY: 0 } }, 1e-6, base)).toBe(false);
      expect(placementDraftEquals(same, { a: { x: 1 + 5e-7, z: 0, rotationY: 2 * Math.PI } }, 1e-6, base)).toBe(true);
    });

    it('an unplaced space always counts (giving it its stored pose places it); unknown ids count too', () => {
      expect(placementDraftEquals({}, { b: { x: 0, z: 0, rotationY: 0 } }, 1e-6, base)).toBe(false);
      expect(placementDraftEquals({}, { nope: { x: 0, z: 0, rotationY: 0 } }, 1e-6, base)).toBe(false);
    });

    it('a commit of no-op entries is no undo step; moving away and back is two steps, and the history keeps its base', () => {
      let h = createPlacementHistory({}, base);
      h = placementCommit(h, same, { at: 0 });
      expect(placementCanUndo(h)).toBe(false);
      h = placementCommit(h, { a: { x: 1.2, z: 0, rotationY: 0 } }, { at: 10 });
      h = placementCommit(h, same, { at: 20 });
      expect(h.past).toHaveLength(2);
      expect(h.base).toBe(base);
      expect(placementUndo(h).base).toBe(base);
      expect(createPlacementHistory().base).toBeUndefined();
    });

    it('a nudge back onto the stored pose drops the coalesced step', () => {
      let h = createPlacementHistory({}, base);
      h = placementCommit(h, { a: { x: 1.01, z: 0, rotationY: 0 } }, { at: 0, nudge: true });
      expect(h.past).toHaveLength(1);
      h = placementCommit(h, same, { at: 100, nudge: true });
      expect(placementDraftEquals(h.present, {}, 1e-6, base)).toBe(true);
      expect(h.past).toHaveLength(0);
    });
  });
});
