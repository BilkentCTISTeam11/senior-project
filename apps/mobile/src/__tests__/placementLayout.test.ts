import { ALIGN_BIG_MOVE_M, ALIGN_BIG_TURN_DEG, homePlan, placementToHome, proposeAlignment, sharedWalls, type DollhouseInput, type PlacementAlignResidualReason, type PlacementDraft } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { applyPlacementDraft } from '@keyif/scene-engine';
import { projectPlanPoint, type PlanProjection } from '../rooms/canvasTransform';
import {
  ALIGN_RESIDUAL_KEY, bigMoves, bodyHit, isBigAlignMove, clampPose, crossingWarnings, currentPose, ghostLevelOf, hitMarginPt, homeToView, layoutFeedback, layoutHit, layoutWalls, moveWords, normalizeAngle, nudgedPose, placementPayload,
  placementAlignInput, poseMatrix, reconcileDraft, roomSizePt, rotatedPose, shiftWords, stripPoseOf, thicknessMove, viewToHome,
} from '../rooms/placementLayout';
import { placementHome, planInputOf, space } from '../test-utils/placementHome';

const home = placementHome();
const sharedOf = (h = home) => sharedWalls(h as unknown as DollhouseInput);
const projectionAt = (angle: number): PlanProjection => ({ origin: [20, 30], pixelsPerMetre: 50, angle });
const spaceA = home.spaces.find((s) => s.id === 's-a')!;
const spaceB = home.spaces.find((s) => s.id === 's-b')!;

describe('frames', () => {
  it.each([0, 0.4, -1.1, Math.PI / 2])('a screen step maps back and forth through the view angle %s', (angle) => {
    const [dx, dz] = viewToHome(0.03, -0.02, angle);
    const [right, down] = homeToView(dx, dz, angle);
    expect(right).toBeCloseTo(0.03, 12);
    expect(down).toBeCloseTo(-0.02, 12);
  });
  it('a nudge to the right moves the drawing to the right on screen whatever the view angle', () => {
    for (const angle of [0, 0.35, -0.9]) {
      const projection = projectionAt(angle);
      const pose = { x: 1, z: 2, rotationY: 0 };
      const moved = nudgedPose(pose, 0.05, 0, angle);
      const before = projectPlanPoint([pose.x, pose.z], projection), after = projectPlanPoint([moved.x, moved.z], projection);
      expect(after[0] - before[0]).toBeCloseTo(0.05 * 50, 9);
      expect(after[1] - before[1]).toBeCloseTo(0, 9);
      const down = nudgedPose(pose, 0, 0.05, angle);
      const d = projectPlanPoint([down.x, down.z], projection);
      expect(d[0] - before[0]).toBeCloseTo(0, 9);
      expect(d[1] - before[1]).toBeCloseTo(0.05 * 50, 9);
    }
  });
  it('shiftWords reads the shift as right / up on screen, with a view angle', () => {
    for (const angle of [0, 0.5]) {
      const to = nudgedPose({ x: 0, z: 0, rotationY: 0 }, 0.08, -0.03, angle);
      const words = shiftWords({ x: 0, z: 0, rotationY: 0 }, to, spaceA, angle);
      expect(words.rightCm).toBe(8);
      expect(words.upCm).toBe(3);
      expect(words.deg).toBe(0);
    }
  });
});

describe('poseMatrix', () => {
  it.each([0, 0.3, -0.7])('carries a drawing from pose 0 to pose 1 exactly (view angle %s)', (angle) => {
    const projection = projectionAt(angle);
    const p0 = { x: 1, z: 0.5, rotationY: 0.2 }, p1 = { x: 1.3, z: 0.4, rotationY: 0.2 + 0.1 };
    const m = poseMatrix([1, p0.x, p0.z, p0.rotationY, p1.x, p1.z, p1.rotationY], projection);
    for (const local of [[0, 0], [4, 0], [4, 3], [1.2, 2.2]] as Vec2[]) {
      const [sx, sy] = projectPlanPoint(placementToHome(p0, local), projection);
      const [ex, ey] = projectPlanPoint(placementToHome(p1, local), projection);
      expect(m[0] * sx + m[2] * sy + m[4]).toBeCloseTo(ex, 9);
      expect(m[1] * sx + m[3] * sy + m[5]).toBeCloseTo(ey, 9);
    }
  });
  it('is the identity while idle', () => {
    expect(poseMatrix([0, 1, 2, 3, 4, 5, 6], projectionAt(0.3))).toEqual([1, 0, 0, 1, 0, 0]);
  });
});

describe('rotation', () => {
  it('turns about the centroid and positive is counter-clockwise on screen', () => {
    const pose = { x: 4.25, z: 0.08, rotationY: 0 };
    const centroid = placementToHome(pose, [1.5, 1.5]);
    const turned = rotatedPose(spaceB, pose, Math.PI / 180);
    const after = placementToHome(turned, [1.5, 1.5]);
    expect(after[0]).toBeCloseTo(centroid[0], 9);
    expect(after[1]).toBeCloseTo(centroid[1], 9);
    expect(turned.rotationY).toBeCloseTo(Math.PI / 180, 12);
    // The room's local +x axis: on screen (y down) a counter-clockwise turn lifts it (smaller y).
    const origin = placementToHome(turned, [0, 0]), tip = placementToHome(turned, [1, 0]);
    expect(tip[1] - origin[1]).toBeLessThan(0);
    for (const angle of [0, 0.6]) {
      const projection = projectionAt(angle);
      const a = projectPlanPoint(origin, projection), b = projectPlanPoint(tip, projection);
      const flat = projectPlanPoint(placementToHome(pose, [0, 0]), projection), flatTip = projectPlanPoint(placementToHome(pose, [1, 0]), projection);
      const before = Math.atan2(flatTip[1] - flat[1], flatTip[0] - flat[0]), now = Math.atan2(b[1] - a[1], b[0] - a[0]);
      expect(now - before).toBeLessThan(0); // screen y is down: a negative angle is counter-clockwise
    }
  });
  it('clampPose keeps a pose inside the API range', () => {
    expect(clampPose({ x: 99999, z: -99999, rotationY: Number.NaN })).toEqual({ x: 10000, z: -10000, rotationY: 0 });
  });
});

describe('poses and strip', () => {
  it('an unplaced room gets the pose of its strip place; draft and stored poses win otherwise', () => {
    const plan = homePlan(planInputOf(home), 'l1');
    const depo = home.spaces.find((s) => s.id === 's-c')!;
    const pose = stripPoseOf(depo, plan)!;
    const strip = plan.rooms.find((r) => r.spaceId === 's-c')!;
    const corner = placementToHome(pose, [0, 0]);
    expect(corner[0]).toBeCloseTo(strip.polygon[0]![0], 9);
    expect(corner[1]).toBeCloseTo(strip.polygon[0]![1], 9);
    expect(currentPose(depo, {}, plan)).toEqual(pose);
    expect(currentPose(spaceB, {}, null)).toEqual({ x: 4.25, z: 0.08, rotationY: 0 });
    expect(currentPose(spaceB, { 's-b': { x: 1, z: 1, rotationY: 0 } }, null)).toEqual({ x: 1, z: 1, rotationY: 0 });
  });
});

describe('hit tests', () => {
  const plan = homePlan(planInputOf(home), 'l1');
  it('selected room first, else the smallest, with a margin for small rooms', () => {
    expect(layoutHit(plan, [2, 1.5], null, 0)).toBe('s-a');
    expect(layoutHit(plan, [4.1, 1.5], null, 0)).toBeNull();
    expect(layoutHit(plan, [4.1, 1.5], null, 0.12)).toBe('s-a');
    const overlapping = { rooms: [
      { ...plan.rooms[0]!, spaceId: 'big', polygon: [[0, 0], [10, 0], [10, 10], [0, 10]] as Vec2[], area: 100 },
      { ...plan.rooms[0]!, spaceId: 'small', polygon: [[1, 1], [2, 1], [2, 2], [1, 2]] as Vec2[], area: 1 },
    ] };
    expect(layoutHit(overlapping, [1.5, 1.5], null, 0)).toBe('small');
    expect(layoutHit(overlapping, [1.5, 1.5], 'big', 0)).toBe('big');
    expect(layoutHit(overlapping, [20, 20], null, 0.5)).toBeNull();
  });
  it('has no hit margin around a room that is at least 44 pt on screen, and pads a smaller one out to 44 pt (zoom included)', () => {
    expect(hitMarginPt(100, 1)).toBe(0);
    expect(hitMarginPt(44, 1)).toBe(0);
    expect(hitMarginPt(20, 1)).toBeCloseTo(12, 9);
    expect(hitMarginPt(10, 1)).toBeCloseTo(17, 9);
    expect(hitMarginPt(10, 0.5)).toBeCloseTo(19.5, 9);
    expect(hitMarginPt(10, 5)).toBe(0);
  });
  it('measures the on-screen size of a room in the view frame, not on the home-frame bounding box', () => {
    const slab: Vec2[] = [[0, 0], [2, 0], [2, 0.1], [0, 0.1]];
    expect(roomSizePt(slab, { origin: [0, 0], pixelsPerMetre: 100 })).toBeCloseTo(10, 9);
    // Turned by 45 degrees the same slab is about 148 pt each way in its bounding box on screen.
    expect(roomSizePt(slab, { origin: [0, 0], pixelsPerMetre: 100, angle: Math.PI / 4 })).toBeCloseTo((2.1 / Math.SQRT2) * 100, 6);
    expect(roomSizePt([[0, 0], [1, 0]], { origin: [0, 0], pixelsPerMetre: 100 })).toBe(0);
  });
  it('finds a shared wall of the selected room only', () => {
    const shared = sharedOf();
    expect(shared.bodies).toHaveLength(1);
    const body = shared.bodies[0]!;
    expect(bodyHit(shared, 'l1', 's-a', [4.125, 1.5], 0.01)).toBe(body.id);
    expect(bodyHit(shared, 'l1', 's-u', [4.125, 1.5], 0.01)).toBeNull();
    expect(bodyHit(shared, 'l1', 's-a', [2, 1.5], 0.01)).toBeNull();
  });
});

describe('shared wall feedback and thickness', () => {
  it('lists the wall of the selected room with its estimated thickness', () => {
    const walls = layoutWalls(sharedOf(), 's-a', 'l1');
    expect(walls).toEqual([expect.objectContaining({ otherId: 's-b', thicknessCm: 25, loadBearing: true })]);
    expect(layoutWalls(sharedOf(), 's-u', 'l1')).toEqual([]);
  });
  it.each([10, 15, 20, 25, 30])('moves the selected room so the gap becomes %s cm, from either side', (cm) => {
    for (const selected of ['s-a', 's-b']) {
      const body = sharedOf().bodies[0]!;
      const step = thicknessMove(body, selected, cm);
      const draft: Record<string, { x: number; z: number; rotationY: number }> = {};
      const space0 = home.spaces.find((s) => s.id === selected)!;
      if (step) draft[selected] = { x: space0.x + step[0], z: space0.z + step[1], rotationY: space0.rotationY };
      const next = sharedOf(applyPlacementDraft(home, draft));
      expect(next.bodies[0]!.thickness * 100).toBeCloseTo(cm, 6);
    }
  });
  it('is null for a room that is not on the wall', () => {
    expect(thicknessMove(sharedOf().bodies[0]!, 's-u', 10)).toBeNull();
  });
  it('reports crossings with their overlap, and counts the pairs a moved room causes', () => {
    const crossed = applyPlacementDraft(home, { 's-a': { x: 0.3, z: 0, rotationY: 0 } });
    const shared = sharedOf(crossed);
    const feedback = layoutFeedback(shared, 's-a');
    expect(feedback.crossings).toEqual([{ otherId: 's-b', overlapCm: 5 }]);
    expect(layoutFeedback(shared, 's-u').crossings).toEqual([]);
    expect(crossingWarnings(shared, new Set(['s-a']))).toBe(1);
    expect(crossingWarnings(shared, new Set(['s-u']))).toBe(0);
    // A failed shared-wall pass is "could not check", never "no warnings".
    expect(crossingWarnings(null, new Set(['s-a']))).toBeNull();
  });
  it('reports a gap wider than a partition', () => {
    const far = applyPlacementDraft(home, { 's-a': { x: -0.2, z: 0, rotationY: 0 } });
    expect(layoutFeedback(sharedOf(far), 's-a').gaps).toEqual([{ otherId: 's-b', cm: 45 }]);
  });
});

describe('save payload', () => {
  it('sends only the spaces the draft really moves, and none for a no-op', () => {
    const draft: PlacementDraft = { 's-a': { x: 0, z: 0, rotationY: 0 }, 's-b': { x: 4.3, z: 0.08, rotationY: 0 } };
    const { body, moved } = placementPayload(home, draft);
    expect(body.spaces).toEqual([{ id: 's-b', x: 4.3, z: 0.08, rotationY: 0 }]);
    expect(moved.map((m) => m.spaceId)).toEqual(['s-b']);
    expect(placementPayload(home, { 's-a': { x: 0, z: 0, rotationY: 0 } }).body.spaces).toEqual([]);
  });
  it('sends rotationY in (-PI, PI]', () => {
    const sent = placementPayload(home, { 's-a': { x: 0.1, z: 0, rotationY: 2 * Math.PI + 0.1 }, 's-b': { x: 4.25, z: 0.08, rotationY: -5 } }).body.spaces;
    expect(sent[0]!.rotationY).toBeCloseTo(0.1, 9);
    expect(sent[1]!.rotationY).toBeCloseTo(2 * Math.PI - 5, 9);
    expect(normalizeAngle(0.5)).toBe(0.5);
    expect(normalizeAngle(Math.PI)).toBe(Math.PI);
    expect(normalizeAngle(-Math.PI)).toBe(Math.PI);
    expect(normalizeAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 9);
    expect(normalizeAngle(-7)).toBeCloseTo(-7 + 2 * Math.PI, 9);
    expect(normalizeAngle(Number.NaN)).toBe(0);
  });
  it('an unplaced room always counts, even at its stored pose', () => {
    expect(placementPayload(home, { 's-c': { x: 0, z: 0, rotationY: 0 } }).body.spaces).toHaveLength(1);
  });
  it('names moves over a metre, placed rooms only', () => {
    const moved = placementPayload(home, { 's-a': { x: 1.5, z: 0, rotationY: 0 }, 's-b': { x: 4.3, z: 0.08, rotationY: 0 }, 's-c': { x: 9, z: 9, rotationY: 0 } }).moved;
    expect(bigMoves(home, moved).map((b) => [b.name, Math.round(b.metres * 10) / 10])).toEqual([['Salon', 1.5]]);
  });
});

describe('reconcileDraft (409 HOME_CHANGED)', () => {
  const draft: PlacementDraft = { 's-a': { x: 0.1, z: 0, rotationY: 0 }, 's-b': { x: 4.3, z: 0.08, rotationY: 0 } };
  it('keeps the rooms whose stored pose is unchanged and drops the changed ones', () => {
    const fresh = placementHome({}, home.spaces.map((s) => (s.id === 's-b' ? { ...s, x: 9 } : s)));
    const result = reconcileDraft(home, fresh, draft);
    expect(Object.keys(result.draft)).toEqual(['s-a']);
    expect(result.dropped).toEqual(['s-b']);
  });
  it('keeps an entry the fresh home already holds, and drops a room that is gone', () => {
    const fresh = placementHome({}, home.spaces.filter((s) => s.id !== 's-a').map((s) => (s.id === 's-b' ? { ...s, x: 4.3 } : s)));
    const result = reconcileDraft(home, fresh, draft);
    expect(Object.keys(result.draft)).toEqual(['s-b']);
    expect(result.dropped).toEqual(['s-a']);
  });
});

describe('levels', () => {
  it('ghosts the level below, else the one above', () => {
    const levels = home.levels;
    expect(ghostLevelOf(levels, 'l2')).toBe('l1');
    expect(ghostLevelOf(levels, 'l1')).toBe('l2');
    expect(ghostLevelOf([levels[0]!], 'l1')).toBeNull();
    expect(ghostLevelOf(levels, 'nope')).toBeNull();
    expect(space('x', 'l1', 'X', 1, 1)).toBeTruthy();
  });
});

describe('Kaymaları düzelt moves', () => {
  it('words a proposed move through the view angle: centimetres right / up on screen and degrees counter-clockwise', () => {
    expect(moveWords({ dx: 0.06, dz: -0.09, dRotationDeg: 0.14 }, 0)).toEqual({ rightCm: 6, upCm: 9, deg: 0.1 });
    // A quarter turn of the view: the home's +x runs down the screen.
    const turned = moveWords({ dx: 0.2, dz: 0, dRotationDeg: -0.26 }, Math.PI / 2);
    expect(turned.rightCm === 0 || Object.is(turned.rightCm, -0)).toBe(true);
    expect(turned.upCm).toBe(-20);
    expect(turned.deg).toBe(-0.3);
  });
  it('marks a move over 15 cm at the centroid or over 1 degree, and only those', () => {
    expect(isBigAlignMove({ dx: 0.15, dz: 0, dRotationDeg: 0 })).toBe(false);
    expect(isBigAlignMove({ dx: 0.09, dz: 0.13, dRotationDeg: 0 })).toBe(true); // 15.8 cm
    expect(isBigAlignMove({ dx: 0.1, dz: 0.1, dRotationDeg: 0 })).toBe(false); // 14.1 cm
    expect(isBigAlignMove({ dx: 0.16, dz: 0, dRotationDeg: 0 })).toBe(true);
    expect(isBigAlignMove({ dx: 0, dz: -0.2, dRotationDeg: 0 })).toBe(true);
    expect(isBigAlignMove({ dx: 0, dz: 0, dRotationDeg: 1 })).toBe(false);
    expect(isBigAlignMove({ dx: 0, dz: 0, dRotationDeg: -1.2 })).toBe(true);
  });
  it('uses the engine thresholds, the same numbers the web uses', () => {
    expect(isBigAlignMove({ dx: ALIGN_BIG_MOVE_M, dz: 0, dRotationDeg: 0 })).toBe(false);
    expect(isBigAlignMove({ dx: ALIGN_BIG_MOVE_M + 0.001, dz: 0, dRotationDeg: 0 })).toBe(true);
    expect(isBigAlignMove({ dx: 0, dz: 0, dRotationDeg: ALIGN_BIG_TURN_DEG })).toBe(false);
    expect(isBigAlignMove({ dx: 0, dz: 0, dRotationDeg: ALIGN_BIG_TURN_DEG + 0.01 })).toBe(true);
  });
  it('has its own text key for every residual reason', () => {
    const reasons: PlacementAlignResidualReason[] = ['NESTED', 'THICK', 'UNSOLVABLE', 'BOTH_FIXED', 'LIMIT', 'DOOR_OFFSET'];
    expect(Object.keys(ALIGN_RESIDUAL_KEY).sort()).toEqual([...reasons].sort());
    expect(new Set(Object.values(ALIGN_RESIDUAL_KEY)).size).toBe(reasons.length);
  });
});

describe('placementAlignInput', () => {
  it('carries captureManaged per space, polygons as point pairs and the levels and connections of the home', () => {
    const hand = placementHome({}, [space('s-a', 'l1', 'Salon', 4, 3), space('s-b', 'l1', 'Mutfak', 3, 3, { x: 4.03, captureManaged: false })]);
    const input = placementAlignInput(hand);
    expect(input.spaces.map((s) => [s.id, s.captureManaged])).toEqual([['s-a', true], ['s-b', false]]);
    expect(input.spaces[0]!.room.floorPolygon).toEqual([[0, 0], [4, 0], [4, 3], [0, 3]]);
    expect(input.levels).toBe(hand.levels);
    expect(input.connections).toBe(hand.connections);
    // The engine takes it as it is: a hand-placed room (heavy) is not the anchor but the larger room is, and the gap is closed.
    const result = proposeAlignment(input);
    expect(result.fixedSpaceIds).toEqual(['s-a']);
    expect(result.moves.map((m) => m.spaceId)).toEqual(['s-b']);
  });
});
