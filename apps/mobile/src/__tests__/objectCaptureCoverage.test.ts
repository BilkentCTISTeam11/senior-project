import {
  coverage, MAX_STILLS, MIN_VIEW_STILLS, nextRequest, notShotTargetsOf, poseFromTransform, requestStep, requestTarget, requiredSides, sidesOfStill,
  sizeConsistent, stillCounts, stillLabel, type CoverageOptions, type CoverageStill,
} from '../objectCapture/coverage';
import { MIN_SHARPNESS } from '../objectCapture/guidance';
import { stepDistance, templateRoles } from '../objectCapture/shotPlan';

/** OC-12 §20.2: the coverage, consistency and stop rules on synthetic poses (degrees, metres; the product frame). */
const SIZE = { width: 0.8, depth: 0.85, height: 1.0 };
let next = 0;
const still = (azimuth: number, elevation: number, patch: Partial<CoverageStill> = {}): CoverageStill => ({
  index: next++, role: 'view', sharpness: 300, maskInside: true, pose: { azimuth, elevation, distance: 1.4 }, measuredSize: SIZE, ...patch,
});
const ARMCHAIR: CoverageOptions = { againstWall: false, bottomVisible: false, sizeConfirmed: false, templateId: 'armchair', parts: templateRoles('armchair') };
/** Front, right, back, left and the top, each from its own view. */
const AROUND = () => [still(0, 15), still(90, 10), still(180, 15), still(-90, 10), still(0, 55)];

describe('a side counts as seen', () => {
  it('within 50° of its outward normal, 0.5-2.5 m away, sharp and wholly in frame', () => {
    expect(sidesOfStill(still(0, 15), false)).toEqual(['front']);
    // The opening three-quarter view sees the front and the left (48° from each).
    expect(sidesOfStill(still(-45, 20), false)).toEqual(['front', 'left']);
    expect(sidesOfStill(still(0, 55), false)).toEqual(['top']);
    // §23 P1.1: the top from TOP_FACE_ELEVATION_DEG (50°) only, for the credit and the shutter alike.
    expect(sidesOfStill(still(0, 45), false)).toEqual(['front']);
    expect(sidesOfStill(still(0, 50), false)).toEqual(['front', 'top']);
    expect(sidesOfStill(still(60, 0), false)).toEqual(['right']);
    expect(sidesOfStill(still(180, 10), false)).toEqual(['back']);
  });
  it.each<[string, Partial<CoverageStill>]>([
    ['blurred', { sharpness: MIN_SHARPNESS - 1 }], ['judged blurred by the AI', { ai: { blurred: true, partsSeen: ['seat'] } }],
    ['with the mask cut by the frame', { maskInside: false }], ['without a pose', { pose: null }],
    ['too near', { pose: { azimuth: 0, elevation: 15, distance: 0.45 } }], ['too far', { pose: { azimuth: 0, elevation: 15, distance: 2.6 } }],
  ])('never %s', (_name, patch) => {
    expect(sidesOfStill(still(0, 15, patch), true)).toEqual([]);
  });
  it('a blurred still is kept but counts for nothing', () => {
    expect(stillCounts(still(0, 15, { sharpness: 10 }))).toBe(false);
    const cov = coverage([still(0, 15, { sharpness: 10 })], ARMCHAIR);
    expect([cov.stills, cov.viewStills, cov.sidesSeen]).toEqual([1, 0, []]);
  });
  it('the bottom only when it is visible, from 15° below the box centre', () => {
    expect(sidesOfStill(still(0, -15), true)).toEqual(['front', 'bottom']);
    expect(sidesOfStill(still(0, -14), true)).toEqual(['front']);
    expect(sidesOfStill(still(0, -25), false)).toEqual(['front']);
  });
});

describe('the sides required', () => {
  it('front, right, back, left and top; the back not against a wall; the bottom only when visible; minus skipped ones', () => {
    expect(requiredSides({ againstWall: false, bottomVisible: false })).toEqual(['front', 'right', 'back', 'left', 'top']);
    expect(requiredSides({ againstWall: true, bottomVisible: true })).toEqual(['front', 'right', 'left', 'top', 'bottom']);
    expect(requiredSides({ againstWall: false, bottomVisible: false, skippedSides: ['top'] })).toEqual(['front', 'right', 'back', 'left']);
  });
});

describe('size consistency', () => {
  it('the last 3 depth boxes within 3 % per axis (max - min of the mean)', () => {
    const at = (w: number) => still(0, 15, { measuredSize: { ...SIZE, width: w } });
    expect(sizeConsistent([at(0.8), at(0.81), at(0.82)])).toBe(true);
    expect(sizeConsistent([at(0.8), at(0.83), at(0.81)])).toBe(false);
    // Only the last three count; fewer is not consistent; a blurred still's box is left out.
    expect(sizeConsistent([at(1.2), at(0.8), at(0.81), at(0.82)])).toBe(true);
    expect(sizeConsistent([at(0.8), at(0.8)])).toBe(false);
    expect(sizeConsistent([at(0.8), at(0.8), still(0, 15, { sharpness: 1, measuredSize: { ...SIZE, width: 2 } }), at(0.8)])).toBe(true);
  });
  it('with a size confirmed in AR it is only reported', () => {
    const shaky = AROUND().map((s, i) => ({ ...s, measuredSize: { ...SIZE, width: 0.7 + 0.05 * i } }));
    expect(coverage(shaky, ARMCHAIR)).toMatchObject({ sizeConsistent: false, sizeReady: false, done: false });
    expect(coverage(shaky, { ...ARMCHAIR, sizeConfirmed: true })).toMatchObject({ sizeConsistent: false, sizeReady: true, done: true });
  });
});

describe('the stop rule', () => {
  it('stops with every required side, a consistent size, every named part and at least 4 view stills', () => {
    const cov = coverage(AROUND(), ARMCHAIR);
    expect(cov).toMatchObject({ missingSides: [], sizeConsistent: true, missingParts: [], viewStills: 5, done: true, capped: false });
    expect(MIN_VIEW_STILLS).toBe(4);
  });
  it('does not stop with a side missing, or fewer than 4 views that count', () => {
    expect(coverage(AROUND().slice(0, 4), ARMCHAIR)).toMatchObject({ missingSides: ['top'], done: false });
    const blurred = [...AROUND().slice(0, 4), still(0, 55, { sharpness: 1 })];
    expect(coverage(blurred, ARMCHAIR)).toMatchObject({ missingSides: ['top'], done: false });
    // Every side seen (the left and the top from one close-up stood back), but only three views count.
    const few = [still(0, 15), still(90, 10), still(180, 15), still(-90, 50, { role: 'closeup' })];
    expect(coverage(few, ARMCHAIR)).toMatchObject({ missingSides: [], missingParts: [], viewStills: 3, done: false });
  });
  it('against a wall the back is declared unseen: the capture stops without it', () => {
    const noBack = AROUND().filter((s) => s.pose!.azimuth !== 180);
    expect(coverage(noBack, ARMCHAIR).done).toBe(false);
    expect(coverage(noBack, { ...ARMCHAIR, againstWall: true })).toMatchObject({ requiredSides: ['front', 'right', 'left', 'top'], done: true });
  });
  it('with the bottom visible it also needs a view from below', () => {
    const options = { ...ARMCHAIR, bottomVisible: true };
    expect(coverage(AROUND(), options)).toMatchObject({ missingSides: ['bottom'], done: false });
    expect(coverage([...AROUND(), still(0, -25)], options).done).toBe(true);
  });
  it('the AI\'s parts: seen when it says so in a sharp still; offline, when the part\'s required sides are seen', () => {
    const judged = AROUND().map((s) => ({ ...s, ai: { blurred: false, partsSeen: ['seat', 'back'] } }));
    // Every still was judged, so the offline rule has no evidence: the parts the AI never saw stay missing.
    expect(coverage(judged, ARMCHAIR).missingParts).toEqual(['leg', 'cushion', 'arm']);
    judged[0]!.ai = { blurred: false, partsSeen: ['leg', 'cushion', 'arm'] };
    expect(coverage(judged, ARMCHAIR)).toMatchObject({ missingParts: [], done: true });
    // A part the AI saw only in a blurred still is not seen.
    const blurredPart = [...AROUND(), still(0, 15, { sharpness: 1, ai: { blurred: false, partsSeen: ['wheel'] } })];
    expect(coverage(blurredPart, { ...ARMCHAIR, parts: ['seat', 'wheel'] }).missingParts).toEqual(['wheel']);
    // A part the vendor skipped is no longer required.
    expect(coverage(judged.slice(1), { ...ARMCHAIR, skippedParts: ['leg', 'cushion', 'arm'] }).missingParts).toEqual([]);
  });
  it('§20 review: once the AI is off, the sides of stills it judged sharp count as offline evidence too (a blurred one never)', () => {
    const judged = AROUND().map((s) => ({ ...s, ai: { blurred: false, partsSeen: ['seat', 'back'] } }));
    expect(coverage(judged, { ...ARMCHAIR, aiOff: true })).toMatchObject({ missingParts: [], done: true });
    const blurredTop = judged.map((s, i) => (i === 4 ? { ...s, ai: { blurred: true, partsSeen: [] } } : s));
    expect(coverage(blurredTop, { ...ARMCHAIR, aiOff: true }).missingParts).toEqual(['cushion', 'arm']);
  });
  it('§20 review: a still whose guide answer is out is not offline evidence', () => {
    const around = AROUND();
    expect(coverage(around, { ...ARMCHAIR, aiPending: around[4]!.index }).missingParts).toEqual(['seat', 'cushion', 'back', 'arm']);
    expect(coverage(around, ARMCHAIR).missingParts).toEqual([]);
  });
  it('the cap: 24 stills, blurred ones too', () => {
    const many = Array.from({ length: MAX_STILLS }, () => still(0, 15, { sharpness: 1 }));
    expect(coverage(many, ARMCHAIR)).toMatchObject({ capped: true, done: false });
    expect(coverage(many.slice(1), ARMCHAIR).capped).toBe(false);
  });
});

describe('the next request', () => {
  it('the nearest missing horizontal side first, then the top, the bottom, a part; the same view after a blurred still', () => {
    const front = [still(0, 15), still(-45, 20)];
    const cov = coverage(front, ARMCHAIR);
    expect(cov.missingSides).toEqual(['right', 'back', 'top']);
    // Standing at the left-front, the back (via the left) is nearer than the right.
    expect(nextRequest(cov, { azimuth: -100, last: front[1]!, lastRequest: { side: 'front' } })).toEqual({ side: 'back' });
    expect(nextRequest(cov, { azimuth: 30, last: front[1]!, lastRequest: { side: 'front' } })).toEqual({ side: 'right' });
    expect(nextRequest(cov, { azimuth: null, last: null, lastRequest: null })).toEqual({ side: 'right' });
    const blurred = still(90, 10, { sharpness: 1 });
    expect(nextRequest(coverage([...front, blurred], ARMCHAIR), { azimuth: 90, last: blurred, lastRequest: { side: 'right' } })).toEqual({ side: 'right' });
    const sides = AROUND().slice(0, 4);
    expect(nextRequest(coverage(sides, ARMCHAIR), { azimuth: -90, last: sides[3]!, lastRequest: { side: 'left' } })).toEqual({ side: 'top' });
    const judged = AROUND().map((s) => ({ ...s, ai: { blurred: false, partsSeen: ['seat'] } }));
    expect(nextRequest(coverage(judged, { ...ARMCHAIR, parts: ['seat', 'arm'] }), { azimuth: 0, last: judged[4]!, lastRequest: { side: 'top' } }))
      .toEqual({ part: 'arm' });
    expect(nextRequest(coverage(AROUND(), ARMCHAIR), { azimuth: 0, last: null, lastRequest: null })).toBeNull();
  });
  it('a side request aims inside the cone and within 2.5 m, so a view taken there counts', () => {
    for (const side of ['front', 'right', 'back', 'left', 'top', 'bottom'] as const) {
      const step = requestStep({ side });
      const pose = { azimuth: step.azimuth!, elevation: step.elevation!, distance: stepDistance(step, { width: 2.4, depth: 1, height: 1 })! };
      expect(pose.distance).toBeLessThanOrEqual(2.3);
      expect(sidesOfStill({ index: 0, role: 'view', sharpness: 300, maskInside: true, pose, measuredSize: null }, true)).toContain(side);
    }
    expect(requestStep({ part: 'arm' })).toMatchObject({ id: 'closeup_detail:arm', role: 'closeup', target: 'closeup_detail', part: 'arm' });
    expect(requestStep({ opening: 'three_quarter' })).toMatchObject({ id: 'three_quarter', azimuth: -45 });
  });
  // OC-12 §21.2: no view still is `manual`; the back and the bottom (no target of their own) are `side`, their face says which.
  it('labels a still with the shared target vocabulary; the back and the bottom have no not-shot target', () => {
    expect((['front', 'left', 'right', 'top', 'back', 'bottom'] as const).map((side) => requestTarget({ side })))
      .toEqual(['front', 'side', 'side', 'top', 'side', 'side']);
    expect(notShotTargetsOf(['back', 'bottom'])).toEqual([]);
    expect(notShotTargetsOf(['left', 'right', 'back', 'top'])).toEqual(['side', 'top']);
  });
});

describe('poseFromTransform', () => {
  it('is the camera relative to the box, as the native maths (azimuth from the front, elevation, distance)', () => {
    const camera = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
    const box = { centre: [0, 0.5, -1] as [number, number, number], yaw: 0 };
    const front = poseFromTransform(camera(0, 0.5, 0.4), box)!;
    expect([front.azimuth, front.elevation, front.distance]).toEqual([0, 0, 1.4]);
    const right = poseFromTransform(camera(1.4, 0.5, -1), box)!;
    expect(right.azimuth).toBeCloseTo(90, 9);
    // A box turned 90° (its front to world +x): the same camera is now in front.
    expect(poseFromTransform(camera(1.4, 0.5, -1), { ...box, yaw: Math.PI / 2 })!.azimuth).toBeCloseTo(0, 9);
    expect(poseFromTransform(camera(0, 1.9, -1), box)!.elevation).toBeCloseTo(90, 9);
    expect(poseFromTransform([1, 2], box)).toBeNull();
    expect(poseFromTransform(camera(0, 0.5, -1), box)).toBeNull();
  });
});

describe('OC-14 Finding A: aiLeftRight (walk mode ignores the AI\'s left/right)', () => {
  it('ignored: an AI right 0.85 at azimuth -90 counts as the left only, and the phone\'s left is the label', () => {
    const s = still(-90, 10, { aiFace: { face: 'right', confidence: 0.85 } });
    expect(sidesOfStill(s, false, 'ignored')).toEqual(['left']);
    expect(stillLabel(s, 'ignored')).toEqual({ face: 'left', confidence: null, source: 'phone' });
    expect(coverage([s], { ...ARMCHAIR, aiLeftRight: 'ignored' }).sidesSeen).toEqual(['left']);
    // The default (trusted): today's rule, the sure AI side added to the geometry's.
    expect(sidesOfStill(s, false)).toEqual(['right', 'left']);
    expect(stillLabel(s)).toEqual({ face: 'right', confidence: 0.85, source: 'ai' });
    expect(coverage([s], ARMCHAIR).sidesSeen).toEqual(['right', 'left']);
  });

  it('ignored: an AI left 0.85 with no pose counts for no side; the label is the stored face, else unknown', () => {
    const bare = still(0, 0, { pose: null, aiFace: { face: 'left', confidence: 0.85 } });
    expect(sidesOfStill(bare, false, 'ignored')).toEqual([]);
    expect(stillLabel(bare, 'ignored')).toEqual({ face: 'unknown', confidence: null, source: 'unknown' });
    const stored = still(0, 0, { pose: null, aiFace: { face: 'left', confidence: 0.85 }, storedFace: 'front', azimuthKnown: false });
    expect(stillLabel(stored, 'ignored')).toEqual({ face: 'front', confidence: null, source: 'phone' });
    expect(sidesOfStill(stored, false, 'ignored')).toEqual(['front']);
    // Trusted: the AI's left counts alone, as before.
    expect(sidesOfStill(bare, false)).toEqual(['left']);
  });

  it('ignored: an AI back 0.9 still adds the back; the AI\'s front, top and bottom keep their rule', () => {
    expect(sidesOfStill(still(-90, 10, { aiFace: { face: 'back', confidence: 0.9 } }), false, 'ignored')).toEqual(['back', 'left']);
    expect(stillLabel(still(-90, 10, { aiFace: { face: 'back', confidence: 0.9 } }), 'ignored').face).toBe('back');
    expect(sidesOfStill(still(0, 0, { pose: null, aiFace: { face: 'top', confidence: 0.7 } }), false, 'ignored')).toEqual(['top']);
    expect(sidesOfStill(still(0, 0, { pose: null, aiFace: { face: 'bottom', confidence: 0.7 } }), true, 'ignored')).toEqual(['bottom']);
    expect(sidesOfStill(still(90, 10, { aiFace: { face: 'front', confidence: 0.85 } }), false, 'ignored')).toEqual(['front', 'right']);
  });
});
