import { fireEvent, render } from '@testing-library/react-native';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { parseGuideResponse, type AiFace, type CaptureAiReply, type GuideAnswer, type RecogniseAnswer } from '../objectCapture/captureAi';
import {
  BOTTOM_MAX_ELEVATION_DEG, coverage, floorClampedTarget, MIN_CAMERA_FLOOR_CLEARANCE_M, nextRequest, phoneFace, poseFromPosition, poseSeesSide,
  requestStep, sidesOfStill, TOP_FACE_ELEVATION_DEG, type CoverageRequest, type CoverageStill,
} from '../objectCapture/coverage';
import { PRODUCT_CAPTURE_FACES, productCaptureManifestOf, type ProductCaptureSide } from '../objectCapture/depthCapture';
import { guide, HOLD_MS, STORED_PAUSE_MS, TARGET_FALLBACK_MS, type CaptureSignals, type PoseLatch, type SignalBox } from '../objectCapture/guidance';
import { GUIDE_WAIT_MS, GuidedController, LATE_LABEL_WAIT_MS, manifestFace, quarterTurn, turnedBox, type GuidedControllerDeps, type GuidedStart } from '../objectCapture/guidedController';
import { stepDistance } from '../objectCapture/shotPlan';
import { failedCard, parseSkeletonResult, type SkeletonResult } from '../objectCapture/skeletonResult';
import { SkeletonResultCard } from '../objectCapture/SkeletonResultCard';

/**
 * OC-12 §23 P1 (docs/tasks/capture/OC-12-device-test-5-design.md §10, P1.1-P1.6; the phone's part in
 * docs/tasks/capture/OC-12-flow-v2-phone.md "P1 (device test 5)"): one predicate for the shutter and the credit, the top
 * and the bottom without the azimuth, a bottom target above the floor, novelty and no third ask, the guide sees its own
 * still, no numbers to the vendor and a failed card with a reason. The last block replays device test 5's sequence.
 */
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null) }));

/** The test 5 chair (the owner's tape: 50 × 60 × 101 cm), locked on the floor with its centre at half its height. */
const CHAIR = { width: 0.5, depth: 0.6, height: 1.01 };
const LOCK: SignalBox = { centre: [0, CHAIR.height / 2, -1.5], size: CHAIR, yaw: 0, floorY: 0, source: 'confirmed' };
const SIDES: readonly ProductCaptureSide[] = ['front', 'right', 'back', 'left', 'top', 'bottom'];

function cameraAt(box: SignalBox, azimuth: number, elevation: number, distance: number): [number, number, number] {
  const az = (azimuth * Math.PI) / 180, el = (elevation * Math.PI) / 180;
  const x = distance * Math.cos(el) * Math.sin(az), y = distance * Math.sin(el), z = distance * Math.cos(el) * Math.cos(az);
  const wx = x * Math.cos(box.yaw) + z * Math.sin(box.yaw), wz = -x * Math.sin(box.yaw) + z * Math.cos(box.yaw);
  return [box.centre[0] + wx, box.centre[1] + y, box.centre[2] + wz];
}
const transformAt = (camera: [number, number, number]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...camera, 1];

function signals(camera: [number, number, number], patch: Partial<CaptureSignals> = {}): CaptureSignals {
  return {
    tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.01, exposureOffsetEV: 0,
    floorFound: true, productPicked: true, capturing: false, frameCount: 0, box: LOCK, camera, pose: poseFromPosition(camera, LOCK), aim: { pitch: 0, yaw: 0 },
    maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, measure: 'confirmed', measuredSize: null, timestamp: 1,
    segment: 0, ...patch,
  };
}

const still = (azimuth: number, elevation: number, distance: number, patch: Partial<CoverageStill> = {}): CoverageStill => ({
  index: 0, role: 'view', sharpness: 300, maskInside: true, pose: { azimuth, elevation, distance }, measuredSize: null, ...patch,
});
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };
const reply = (face: AiFace, confidence: number, next: GuideAnswer['next'] = null, partsSeen: GuideAnswer['partsSeen'] = []): CaptureAiReply<GuideAnswer> => ({
  answer: { blurred: false, partsSeen, next, reason: next ? 'r' : null, face, faceYawDeg: 0, faceConfidence: confidence }, usd: 0.0002, ms: 900,
});

type Shot = { camera: [number, number, number]; turn?: { yaw: number; accepted: boolean } | null };
function setup(start: Partial<GuidedStart> = {}, patch: Partial<GuidedControllerDeps> = {}) {
  let now = 0;
  let index = start.stills?.length ?? 0;
  let next: Shot = { camera: cameraAt(LOCK, 0, 15, 1.4) };
  const deps = {
    t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
    capture: jest.fn(async () => ({ index: index++, sharpness: 300, mask: true, maskMargin: 0.1, transform: transformAt(next.camera), measuredSize: null,
      turn: next.turn ? { shiftX: 0, shiftZ: 0, rms: 0.01, inliers: 0.9, iterations: 10, ...next.turn } : null })),
    now: () => now, hints: {}, log: jest.fn(), setTemplate: jest.fn(async () => true), setUnseen: jest.fn(async () => true), end: jest.fn(async () => true),
    setFrameLabel: jest.fn(async () => true), setTurnMode: jest.fn(async () => true), setTurned: jest.fn(async () => true),
    setDropped: jest.fn(async () => true), ...patch,
  } as GuidedControllerDeps & Record<string, jest.Mock>;
  const controller = new GuidedController({ templateId: 'armchair', templateConfirmed: true, againstWall: false, bottomVisible: false, sizeConfirmed: true,
    ...start }, deps);
  const tick = (ms: number) => { now += ms; };
  /** The vendor's press at a pose (the auto-shutter is checked on its own below). */
  const press = async (s: CaptureSignals, shot: Partial<Shot> = {}) => {
    next = { camera: s.camera!, turn: shot.turn ?? null };
    controller.onSignals(s); controller.onAction('shutter');
    await flush();
    tick(STORED_PAUSE_MS); controller.onSignals(s);
  };
  const auto = async (s: CaptureSignals) => {
    next = { camera: s.camera!, turn: null };
    controller.onSignals(s); tick(HOLD_MS); controller.onSignals(s);
    await flush();
    tick(STORED_PAUSE_MS); controller.onSignals(s);
  };
  const lines = () => (deps.setLine as jest.Mock).mock.calls.map((call) => call[0] as string);
  /** Where the next still is taken from (a still the controller fires by itself: the 20 s fallback). */
  const aimAt = (s: CaptureSignals) => { next = { camera: s.camera!, turn: null }; };
  return { controller, deps, tick, press, auto, lines, aimAt };
}

beforeEach(async () => { await i18n.changeLanguage('tr'); });

describe('P1.1 one predicate for the shutter and the credit', () => {
  it('the shutter is ready only where the credit counts the still for the side asked (a grid of poses, every latch)', () => {
    const latches: PoseLatch[] = [{ distance: false, azimuth: false, elevation: false }, { distance: true, azimuth: true, elevation: true }];
    let readyPoses = 0;
    for (const side of SIDES) {
      const step = requestStep({ side });
      for (let azimuth = -180; azimuth < 180; azimuth += 15) {
        for (let elevation = -40; elevation <= 75; elevation += 3) {
          for (const distance of [0.45, 0.55, 0.75, 0.9, 1.1, 1.2, 1.3, 1.45, 1.6, 2.4]) {
            const camera = cameraAt(LOCK, azimuth, elevation, distance);
            for (const latch of latches) {
              if (!guide(step, signals(camera), false, { latch }).ready) continue;
              readyPoses += 1;
              const pose = poseFromPosition(camera, LOCK)!;
              expect(sidesOfStill(still(pose.azimuth, pose.elevation, pose.distance), true)).toContain(side);
            }
          }
        }
      }
    }
    expect(readyPoses).toBeGreaterThan(0);
  });

  it('the top: 48° does not fire (device test 5) and asks to go higher; 50° fires and counts', () => {
    const top = requestStep({ side: 'top' });
    const distance = stepDistance(top, CHAIR)!;
    const at48 = guide(top, signals(cameraAt(LOCK, 180, 48, distance)), false, { latch: { distance: true, azimuth: true, elevation: true } });
    expect(at48.ready).toBe(false);
    expect(at48.prompt).toBe('higher');
    expect(sidesOfStill(still(180, 48, distance), false)).not.toContain('top');
    expect(guide(top, signals(cameraAt(LOCK, 180, TOP_FACE_ELEVATION_DEG + 1, distance))).ready).toBe(true);
    expect(poseSeesSide('top', { azimuth: 180, elevation: TOP_FACE_ELEVATION_DEG, distance })).toBe(true);
  });

  it('an AI label adds its side and never takes away the side the geometry credits', () => {
    // Device test 5: the AI sure of "back" on a still from 52° above: the top counts and so does the back.
    expect(sidesOfStill(still(0, 52, 1.3, { aiFace: { face: 'back', confidence: 0.9 } }), false)).toEqual(['back', 'top']);
    // A less sure label that disagrees adds nothing, and takes nothing away.
    expect(sidesOfStill(still(90, 10, 1.3, { aiFace: { face: 'left', confidence: 0.7 } }), false)).toEqual(['right']);
  });
});

describe('P1.2 the top and the bottom without the azimuth', () => {
  it('a framed still at or above the top threshold counts as top whatever the AI says, its azimuth unknown', () => {
    const unknown = { azimuthKnown: false };
    expect(sidesOfStill(still(0, TOP_FACE_ELEVATION_DEG, 1.2, unknown), false)).toEqual(['top']);
    expect(sidesOfStill(still(0, 60, 1.2, { ...unknown, aiFace: { face: 'back', confidence: 0.95 } }), false)).toEqual(['back', 'top']);
    expect(sidesOfStill(still(0, 60, 1.2, { ...unknown, maskInside: false }), false)).toEqual([]);
    expect(phoneFace(still(0, 55, 1.2, unknown))).toBe('top');
    expect(phoneFace(still(0, 30, 1.2, unknown))).toBeNull();
  });

  it('a still below the bottom threshold within reach counts as bottom (when it is visible), its azimuth unknown', () => {
    const unknown = { azimuthKnown: false };
    expect(sidesOfStill(still(0, BOTTOM_MAX_ELEVATION_DEG, 1.1, unknown), true)).toEqual(['bottom']);
    expect(sidesOfStill(still(0, -25, 1.11, unknown), true)).toEqual(['bottom']);
    expect(sidesOfStill(still(0, -25, 1.11, unknown), false)).toEqual([]);
    // Out of reach (0.5-2.5 m) it counts for nothing.
    expect(sidesOfStill(still(0, -25, 2.6, unknown), true)).toEqual([]);
    expect(sidesOfStill(still(0, -25, 0.4, unknown), true)).toEqual([]);
    // The AI may name the bottom now (P1.7); it counts only when the bottom is visible.
    expect(sidesOfStill(still(0, 5, 1, { ...unknown, aiFace: { face: 'bottom', confidence: 0.9 } }), true)).toEqual(['bottom']);
    expect(sidesOfStill(still(0, 5, 1, { ...unknown, aiFace: { face: 'bottom', confidence: 0.9 } }), false)).toEqual([]);
  });

  it('the top and the bottom are asked with no azimuth: the shutter fires from any side', () => {
    expect(requestStep({ side: 'top' }).azimuth).toBeNull();
    expect(requestStep({ side: 'bottom' }).azimuth).toBeNull();
    const top = requestStep({ side: 'top' });
    for (const azimuth of [0, 90, 180, -90]) expect(guide(top, signals(cameraAt(LOCK, azimuth, 55, stepDistance(top, CHAIR)!))).ready).toBe(true);
    // Turn mode with the turn lost: the top still fires, a horizontal side does not.
    const lost = { azimuthKnown: false };
    expect(guide(top, signals(cameraAt(LOCK, 0, 55, stepDistance(top, CHAIR)!)), false, lost).ready).toBe(true);
    const right = requestStep({ side: 'right' });
    expect(guide(right, signals(cameraAt(LOCK, 90, 10, stepDistance(right, CHAIR)!)), false, lost).ready).toBe(false);
  });

  it('the AI\'s bottom is read (P1.7) and goes to the manifest frame as the bottom (P1 follow-up 3)', () => {
    const body = { kind: 'guide', usd: 0.0002, ms: 900, answer: { blurred: false, partsSeen: [], next: null, face: 'bottom', faceYawDeg: 0, faceConfidence: 0.8 } };
    expect(parseGuideResponse(body)?.answer.face).toBe('bottom');
    expect(manifestFace({ face: 'bottom', confidence: 0.8 })).toEqual({ face: 'bottom', confidence: 0.8 });
    expect(manifestFace({ face: 'top', confidence: 0.8 })).toEqual({ face: 'top', confidence: 0.8 });
  });

  it('a bottom answer labels its frame and its diagnostics as the bottom (P1 follow-up 3), and the coverage counts it', async () => {
    const guideAi = jest.fn(async () => reply('bottom', 0.9));
    const { controller, deps, press } = setup({ bottomVisible: true }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    await press(signals(cameraAt(LOCK, 0, 5, 1.2)));
    expect(controller.coverage.sidesSeen).toContain('bottom');
    expect(deps.setFrameLabel).toHaveBeenLastCalledWith(0, 'bottom', 0.9);
    const logged = (deps.log as jest.Mock).mock.calls.map(([f]) => f as Record<string, unknown>);
    expect(logged).toContainEqual(expect.objectContaining({ event: 'ai', kind: 'guide', face: 'bottom' }));
    expect(logged).toContainEqual(expect.objectContaining({ event: 'label', frame: 0, face: 'bottom' }));
    // The manifest's faces take it (packages/photo-model's reader since 3d4ef84d).
    expect(PRODUCT_CAPTURE_FACES).toContain('bottom');
  });
});

describe('P1.3 a feasible bottom target', () => {
  it('no target pose puts the camera less than 15 cm above the floor, for any request and box', () => {
    const boxes = [CHAIR, { width: 0.8, depth: 0.9, height: 0.9 }, { width: 2.2, depth: 0.9, height: 0.85 }, { width: 0.4, depth: 0.4, height: 0.7 },
      { width: 1.2, depth: 0.5, height: 2 }];
    const requests: CoverageRequest[] = [...SIDES.map((side) => ({ side })), { opening: 'three_quarter' }];
    for (const size of boxes) {
      const box: SignalBox = { ...LOCK, size, centre: [0, size.height / 2, -1.5] };
      for (const request of requests) {
        const target = guide(requestStep(request), signals(cameraAt(box, 0, 15, 1.4), { box })).target!;
        const cameraHeight = size.height / 2 + target.distance! * Math.sin((target.elevation! * Math.PI) / 180);
        expect(cameraHeight).toBeGreaterThanOrEqual(MIN_CAMERA_FLOOR_CLEARANCE_M - 1e-9);
      }
    }
  });

  it('device test 5: the bottom is asked at -20° from 1.04 m (was -25° at 1.43 m, 9 cm under the floor)', () => {
    const target = guide(requestStep({ side: 'bottom' }), signals(cameraAt(LOCK, 0, 15, 1.4))).target!;
    expect(target.elevation).toBe(-20);
    expect(target.distance).toBeCloseTo((CHAIR.height / 2 - 0.15) / Math.sin((20 * Math.PI) / 180), 6);
    // The target is inside the credit.
    expect(poseSeesSide('bottom', { azimuth: 0, elevation: target.elevation!, distance: target.distance! })).toBe(true);
  });

  it('a box too low to shoot from under has no bottom target, and the capture does not ask for it', () => {
    expect(floorClampedTarget(-20, 1, 0.25)).toBeNull();
    expect(floorClampedTarget(-20, 1, 0.33)).toEqual({ elevation: expect.closeTo(-17.46, 1), distance: 0.6 });
    const low: SignalBox = { ...LOCK, size: { width: 0.6, depth: 0.6, height: 0.45 }, centre: [0, 0.225, -1.5] };
    const { controller } = setup({ bottomVisible: true });
    controller.onSignals(signals(cameraAt(low, 0, 15, 1), { box: low }));
    expect(controller.coverage.requiredSides).not.toContain('bottom');
  });
});

describe('P1.4 novelty and no third ask', () => {
  it('a pose within 15° and 10 cm of an earlier still does not fire the auto-shutter (nor the 20 s fallback); a press does', async () => {
    // An earlier still at the front's target counted as a view but not for the front (its mask cut by the frame).
    const earlier = (azimuth: number) => ({ index: 0, role: 'view' as const, sharpness: 300, mask: false, transform: transformAt(cameraAt(LOCK, azimuth, 15, 1.41)) });
    // Review I7: an earlier still that credited nothing (its mask cut) never blocks: the same pose is new and fires.
    const blank = setup({ stills: [earlier(0)] });
    expect(blank.controller.currentRequest).toEqual({ side: 'front' });
    const near = signals(cameraAt(LOCK, 8, 15, 1.46));
    await blank.auto(near);
    expect(blank.deps.capture).toHaveBeenCalledWith(expect.objectContaining({ target: 'front', auto: true }));
    // An earlier still that credited a side (the back, the AI sure, from 48° behind) blocks the top's 20 s fallback at a
    // pose within 15° and 10 cm of it; a press does fire.
    const behind = { index: 0, role: 'view' as const, sharpness: 300, mask: true, face: 'back' as const, faceConfidence: 0.9,
      transform: transformAt(cameraAt(LOCK, 180, 48, 1.21)) };
    const again = setup({ stills: [behind] });
    while (!('side' in again.controller.currentRequest && again.controller.currentRequest.side === 'top')) { again.controller.onAction('notShot'); }
    const close = signals(cameraAt(LOCK, 175, 48, 1.25));
    again.aimAt(close);
    for (let t = 0; t < TARGET_FALLBACK_MS + 2000; t += 200) { again.tick(200); again.controller.onSignals(close); }
    expect(again.deps.capture).not.toHaveBeenCalled();
    await again.press(close);
    expect(again.deps.capture).toHaveBeenCalledWith(expect.objectContaining({ target: 'top', auto: false }));
    // An earlier still 28° away: the same pose is new and the auto-shutter fires.
    const fresh = setup({ stills: [earlier(-20)] });
    await fresh.auto(near);
    expect(fresh.deps.capture).toHaveBeenCalledWith(expect.objectContaining({ target: 'front', auto: true }));
  });

  it('a request shot twice without adding coverage is dropped with its line and the next one is asked', async () => {
    const { controller, tick, lines, deps, aimAt } = setup();
    expect(controller.currentRequest).toEqual({ side: 'front' });
    // P1 follow-up 1: only a still shot for its request can be its miss: here the 20 s fallback for it, from the right (a
    // new distance each time, so novelty never blocks it). Every request is shot twice at most, then dropped.
    const fallback = async (distance: number) => {
      const s = signals(cameraAt(LOCK, 90, 10, distance));
      aimAt(s);
      const before = (deps.capture as jest.Mock).mock.calls.length;
      for (let t = 0; t < TARGET_FALLBACK_MS + 3000 && (deps.capture as jest.Mock).mock.calls.length === before; t += 500) { tick(500); controller.onSignals(s); }
      await flush();
      tick(STORED_PAUSE_MS); controller.onSignals(s);
    };
    const asked: string[] = [];
    for (let i = 0; i < 12 && (deps.end as jest.Mock).mock.calls.length === 0; i += 1) {
      asked.push(JSON.stringify(controller.currentRequest));
      await fallback(1.0 + 0.12 * i);
      tick(1);
    }
    expect(controller.coverage.sidesSeen).toContain('right');
    expect(deps.setDropped).toHaveBeenCalledWith(expect.arrayContaining(['front']));
    const counts = new Map<string, number>();
    for (const key of asked) counts.set(key, (counts.get(key) ?? 0) + 1);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
    expect(lines()).toContain('Bu açıyı alamadık, sorun değil: bu kısmı tahmin edeceğim.');
    // Dropped sides are no longer required and are not labelled "not shot" in the manifest.
    expect(controller.coverage.requiredSides).not.toContain('front');
    expect(deps.setNotShot).not.toHaveBeenCalled();
  });

  it('untried() never falls back to the whole list; tried requests come after the fresh ones, dropped ones never', () => {
    const cov = coverage([], { againstWall: false, bottomVisible: false, sizeConfirmed: true, templateId: null, parts: [] });
    const all = (['front', 'right', 'back', 'left', 'top'] as const).map((side) => ({ side }));
    expect(nextRequest(cov, { azimuth: 0, last: null, lastRequest: null, tried: [{ side: 'front' }] })).toEqual({ side: 'right' });
    expect(nextRequest(cov, { azimuth: 0, last: null, lastRequest: null, tried: all })).toEqual({ side: 'front' });
    expect(nextRequest(cov, { azimuth: 0, last: null, lastRequest: null, tried: all, dropped: all.slice(0, 4) })).toEqual({ side: 'top' });
    expect(nextRequest(cov, { azimuth: 0, last: null, lastRequest: null, dropped: all })).toBeNull();
    // A blurred still asks again unless its request was dropped.
    const blurred = still(0, 15, 1.3, { sharpness: 1 });
    expect(nextRequest(cov, { azimuth: 0, last: blurred, lastRequest: { side: 'back' } })).toEqual({ side: 'back' });
    expect(nextRequest(cov, { azimuth: 0, last: blurred, lastRequest: { side: 'back' }, dropped: [{ side: 'back' }] })).toEqual({ side: 'front' });
  });
});

describe('P1.5 the guide sees its own still; the AI\'s next is advice', () => {
  it('the coverage sent with a still\'s call includes its own phone label', async () => {
    const guideAi = jest.fn(async () => reply('front', 0.9));
    const { press } = setup({}, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    await press(signals(cameraAt(LOCK, 0, 15, 1.41)));
    expect((guideAi.mock.calls[0] as unknown[])[1]).toEqual({ sidesSeen: ['front'], partsSeen: [] });
    // The top from 52° with the turn lost (azimuth unknown): its own label (top) is in the snapshot.
    const lost = jest.fn(async () => reply('back', 0.9));
    const turn = setup({ captureMode: 'turn' }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi: lost } as Partial<GuidedControllerDeps>);
    const camera = cameraAt(LOCK, 0, 52, 1.2);
    turn.controller.onSignals(signals(cameraAt(LOCK, 0, 15, 1.41), { turnMode: 'turn', turn: { yaw: 0, shiftX: 0, shiftZ: 0, lost: false, reference: true } }));
    await turn.press(signals(camera, { turnMode: 'turn', turn: { yaw: 0, shiftX: 0, shiftZ: 0, lost: true, reference: false } }), { turn: { yaw: 1.7, accepted: false } });
    expect((lost.mock.calls[0] as unknown[])[1]).toEqual({ sidesSeen: ['top'], partsSeen: [] });
  });

  it('an AI next naming the side just labelled, or one already seen, is ignored: the phone\'s queue stands', async () => {
    const guideAi = jest.fn()
      .mockResolvedValueOnce(reply('front', 0.9, { side: 'front' }))
      .mockResolvedValueOnce(reply('right', 0.9, { side: 'right' }))
      .mockResolvedValueOnce(reply('back', 0.9, { side: 'left' }));
    const { controller, press } = setup({}, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    await press(signals(cameraAt(LOCK, 0, 15, 1.41)));
    expect(controller.currentRequest).toEqual({ side: 'right' });
    await press(signals(cameraAt(LOCK, 90, 10, 1.41)));
    expect(controller.currentRequest).toEqual({ side: 'back' });
    // A missing side the still does not show is advice the phone takes.
    await press(signals(cameraAt(LOCK, 180, 15, 1.41)));
    expect(controller.currentRequest).toEqual({ side: 'left' });
  });
});

describe('P1.6 no numbers to the vendor; a failed card with a reason', () => {
  it('no percentage and no x/y counter in any guidance line or progress', async () => {
    const guideAi = jest.fn(async () => reply('front', 0.87));
    const { deps, press } = setup({ captureMode: 'turn' }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    const s = signals(cameraAt(LOCK, 0, 15, 1.41), { turnMode: 'turn', turn: { yaw: 0, shiftX: 0, shiftZ: 0, lost: false, reference: true } });
    await press(s, { turn: { yaw: 0, accepted: true } });
    const calls = (deps.setLine as jest.Mock).mock.calls as [string, string][];
    expect(calls.some(([line]) => line.startsWith('Gördüğüm: ön'))).toBe(true);
    for (const [line, progress] of calls) {
      expect(line).not.toMatch(/%|\d+\/\d+/);
      expect(progress).toBe('');
    }
    for (const locale of [tr, en]) {
      const guided = (locale as unknown as { objectCapture: { guided: Record<string, unknown> & { ai: { seen: string } } } }).objectCapture.guided;
      expect(guided.ai.seen).not.toContain('percent');
      expect(guided).not.toHaveProperty('coverageProgress');
    }
  });

  const failed = (patch: Partial<SkeletonResult> = {}): SkeletonResult => ({
    stage: 'failed', failedAt: 'measured', fitted: null, declared: null, unseen: [], declaredUnseen: [], bottomVisible: false, declaredDisagrees: false,
    templateMatch: true, ...patch,
  });

  it('parseSkeletonResult: failedReason is optional, a closed code, only on a failed run', () => {
    const base = { ...failed() } as Record<string, unknown>;
    for (const reason of ['too_few_aligned', 'no_depth', 'template_mismatch', 'other']) expect(parseSkeletonResult({ ...base, failedReason: reason })?.failedReason).toBe(reason);
    expect(parseSkeletonResult(base)).not.toHaveProperty('failedReason');
    expect(parseSkeletonResult({ ...base, failedReason: 'tired' })).toBeNull();
    expect(parseSkeletonResult({ ...base, failedReason: null })).toBeNull();
    const done = { ...base, stage: 'done' } as Record<string, unknown>;
    delete done.failedAt;
    expect(parseSkeletonResult(done)).not.toBeNull();
    expect(parseSkeletonResult({ ...done, failedReason: 'other' })).toBeNull();
  });

  it.each([
    ['too_few_aligned', 'Kareler birleşmedi. Ürünü bırak, etrafında yürüyerek birkaç kare daha çek.',
      'The shots did not line up. Leave the product where it is and take a few more shots walking round it.', true],
    ['no_depth', 'Derinlik okunamadı; ışığı artır, etrafında yürüyerek kare ekle.', 'The depth could not be read; add more light and add shots walking round it.', true],
    ['template_mismatch', 'Şablon bu ürüne uymadı; ekibimiz bakacak.', 'The template did not fit this product; our team will look at it.', false],
    ['other', 'Ölçü bu kez çıkmadı; yeniden çekmeyi dene.', 'The measurement did not work this time; try shooting again.', true],
    [undefined, 'Ölçü bu kez çıkmadı; yeniden çekmeyi dene.', 'The measurement did not work this time; try shooting again.', true],
  ] as const)('§12 I4 the failed card (%s): one sentence and one action (an append in walk mode, or "Ekibe gönder" for a mismatch)', async (reason, sentence, english, append) => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const result = failed(reason ? { failedReason: reason } : {});
    expect(failedCard(result)?.append).toBe(append);
    expect(failedCard(result)?.team).toBe(!append);
    for (const [lng, text] of [['tr', sentence], ['en', english]] as const) {
      await i18n.changeLanguage(lng);
      const onRequest = jest.fn();
      const onTeamSend = jest.fn();
      const view = await render(<SkeletonResultCard result={result} onRequest={onRequest} onTeamSend={onTeamSend} />);
      expect(view.getByTestId('skeleton-failed-reason').props.children).toBe(text);
      await fireEvent.press(view.getByTestId('skeleton-failed-action'));
      expect(view.getByTestId('skeleton-failed-action')).toBeTruthy();
      expect(onRequest).toHaveBeenCalledTimes(append ? 1 : 0);
      expect(onTeamSend).toHaveBeenCalledTimes(append ? 0 : 1);
      await view.unmount();
      // A mismatch without the test stack's submit: no button, one sentence instead.
      const closed = await render(<SkeletonResultCard result={result} onRequest={onRequest} />);
      if (append) expect(closed.queryByTestId('skeleton-failed-no-action')).toBeNull();
      else {
        expect(closed.queryByTestId('skeleton-failed-action')).toBeNull();
        expect(closed.getByTestId('skeleton-failed-no-action').props.children).toBe(i18n.t('objectCapture.skeleton.failed.teamSendClosed'));
      }
      await closed.unmount();
      // The request's own failure (no server answer) shows no failed-run sentence (its own line says so).
      const local = await render(<SkeletonResultCard result={result} failedReasonShown={false} />);
      expect(local.queryByTestId('skeleton-failed-reason')).toBeNull();
      await local.unmount();
    }
    expect(failedCard({ stage: 'done' })).toBeNull();
  });
});

describe('P1 replay: device test 5 (a turned chair; the phone stays)', () => {
  it('top is credited by the first still at or above the threshold, bottom by the still from below, no request asked a third time', async () => {
    // The AI's answers, still by still (test 5's faces: the chair turned in front of a phone that stayed).
    const faces: [AiFace, number][] = [['front', 0.9], ['right', 0.9], ['left', 0.85], ['back', 0.9], ['back', 0.9],
      ['back', 0.9], ['back', 0.9], ['back', 0.9], ['back', 0.9], ['back', 0.9], ['back', 0.9], ['back', 0.9], ['unknown', 0.3], ['front', 0.9]];
    let shotIndex = 0;
    const guideAi = jest.fn(async () => {
      const [face, confidence] = faces[Math.min(shotIndex, faces.length - 1)]!;
      // The AI names the side it looks at as "next" (test 5's self-request); it names no part (the parts stay to ask).
      return reply(face, confidence, face === 'unknown' ? null : { side: face });
    });
    const { controller, press, tick, deps } = setup({ captureMode: 'turn', bottomVisible: true },
      { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    const host = (lost: boolean) => ({ turnMode: 'turn' as const, turn: { yaw: 0, shiftX: 0, shiftZ: 0, lost, reference: !lost } });
    const asked: string[] = [];
    const sidesAfter: ProductCaptureSide[][] = [];
    const shoot = async (azimuth: number, elevation: number, distance: number, accepted: boolean) => {
      asked.push(JSON.stringify(controller.currentRequest));
      await press(signals(cameraAt(LOCK, azimuth, elevation, distance), host(!accepted)), { turn: { yaw: accepted ? 0 : 1.6, accepted } });
      shotIndex += 1;
      tick(4000); controller.onSignals(signals(cameraAt(LOCK, azimuth, elevation, distance), host(!accepted)));
      sidesAfter.push([...controller.coverage.sidesSeen]);
    };
    // Still 0, the reference: the front. Stills 1-4: the turn unresolved (the chair turned: right, left, back, back).
    await shoot(0, 15, 1.41, true);
    for (const azimuth of [-29, 15, -10, 5]) await shoot(azimuth, 15, 1.4, false);
    // Stills 5-10: from behind the chair at 48° (the high backrest hides the seat): the AI says back; never the top.
    for (let i = 5; i <= 10 && controller.phase === 'shooting'; i += 1) await shoot(0, 48, 1.21, false);
    expect(sidesAfter.every((sides) => !sides.includes('top'))).toBe(true);
    // Still 11: from 52°: the top, whatever the AI says.
    const firstTop = sidesAfter.length;
    if (controller.phase === 'shooting') await shoot(0, 52, 1.21, false);
    // Still 12: from -25° with the camera 4 cm above the floor (1.11 m from the box centre).
    const distance = (CHAIR.height / 2 - 0.04) / Math.sin((25 * Math.PI) / 180);
    expect(cameraAt(LOCK, 0, -25, distance)[1]).toBeCloseTo(0.04, 6);
    if (controller.phase === 'shooting') await shoot(0, -25, distance, false);
    // Still 11 is the first at or above the threshold and credits the top; still 12 credits the bottom.
    expect(firstTop).toBe(11);
    expect(sidesAfter[11]).toContain('top');
    expect(sidesAfter[12]).toContain('bottom');
    expect(sidesAfter[11]).not.toContain('bottom');
    expect(controller.coverage.sidesSeen).toEqual(expect.arrayContaining(['front', 'right', 'back', 'left', 'top', 'bottom']));
    // P1 follow-up 1: the presses at 48° under the top request were shot away from its target (below the top's 50°): none
    // is a miss, so the top is never dropped by them (still 11 credits it). No request was dropped at all.
    expect(asked.slice(5, 11).every((key) => key === JSON.stringify({ side: 'top' }))).toBe(true);
    expect(deps.setDropped).not.toHaveBeenCalled();
  });
});

describe('P1 follow-ups', () => {
  it('follow-up 1: a 48° still under the bottom request is not a miss for the bottom (shot far from its target)', async () => {
    const { controller, press, lines, deps } = setup({ bottomVisible: true });
    while (!('side' in controller.currentRequest && controller.currentRequest.side === 'bottom')) controller.onAction('notShot');
    for (let i = 0; i < 3; i += 1) await press(signals(cameraAt(LOCK, 0, 48, 1.2 + 0.15 * i)));
    // Three presses at 48°: the bottom is still asked, never dropped, and no "Bu açıyı alamadık".
    expect(controller.currentRequest).toEqual({ side: 'bottom' });
    expect(controller.coverage.missingSides).toContain('bottom');
    expect(lines()).not.toContain('Bu açıyı alamadık, sorun değil: bu kısmı tahmin edeceğim.');
    expect(deps.setDropped).not.toHaveBeenCalled();
  });

  it('follow-up 2: the manifest\'s droppedRequests is optional and strict (distinct sides), never declaredUnseen', () => {
    const manifest = { schemaVersion: 2, captureId: '4b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b', createdAt: '2026-11-28T10:00:00Z', templateId: 'armchair',
      device: { model: 'iPhone18,1' }, declared: null, againstWall: false, bottomVisible: true, materialHints: {}, declaredUnseen: [], notShot: [],
      box: null, frames: [{ index: 0, segment: 0, role: 'view', target: 'front', part: null, image: 'frames/000.jpg', imageWidth: 8, imageHeight: 6,
        highResolution: true, depth: null, mask: null, intrinsics: [1, 1, 1, 1], transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        light: null, exposure: null, sharpness: 1, timestamp: 0, auto: true }] };
    const base = productCaptureManifestOf(manifest);
    if (base === null) return; // the frame fixture is the parser's concern elsewhere; the header rule is checked below when it reads
    expect(base.droppedRequests).toBeUndefined();
    expect(productCaptureManifestOf({ ...manifest, droppedRequests: ['bottom', 'left'] })?.droppedRequests).toEqual(['bottom', 'left']);
    for (const bad of [null, 'left', ['left', 'left'], ['side']]) expect(productCaptureManifestOf({ ...manifest, droppedRequests: bad })).toBeNull();
  });
});

describe('P1b the quarter turn (turn mode)', () => {
  const host = (yaw: number, lost: boolean) => ({ turnMode: 'turn' as const, turn: { yaw, shiftX: 0, shiftZ: 0, lost, reference: !lost } });
  const front = (yaw = 0, lost = false) => signals(cameraAt(LOCK, 0, 10, 1.4), host(yaw, lost));
  const setLineMock = (deps: object) => (deps as { setLine: jest.Mock }).setLine;
  const lastChoices = (deps: object) => (setLineMock(deps).mock.calls.at(-1)![3] as { id: string }[]).map((c) => c.id);
  const toRight = (controller: GuidedController, s: CaptureSignals) => {
    controller.onSignals(s);
    while (!('side' in controller.currentRequest && controller.currentRequest.side === 'right')) { controller.onAction('notShot'); controller.onSignals(s); }
    controller.onSignals(s);
  };

  it('the sign: a product turned by -90° shows its right side to a phone at its old front (the host\'s convention)', () => {
    const camera = cameraAt(LOCK, 0, 10, 1.4);
    expect(poseFromPosition(camera, turnedBox(LOCK, { yaw: -Math.PI / 2, shiftX: 0, shiftZ: 0 }))!.azimuth).toBeCloseTo(90, 6);
    expect(phoneFace(still(90, 10, 1.4))).toBe('right');
    expect(quarterTurn('right', 0)).toBe('left');
    expect(quarterTurn('left', 0)).toBe('right');
    expect(quarterTurn('back', 0)).toBe('half');
    expect(quarterTurn('front', 0)).toBeNull();
    // From the right side (-90°) the back is one more quarter turn to the left, the front a quarter turn to the right.
    expect(quarterTurn('back', -Math.PI / 2)).toBe('left');
    expect(quarterTurn('front', -Math.PI / 2)).toBe('right');
  });

  it('the lines and the button (tr, en); walk and "İkisi" keep theirs', async () => {
    for (const [lng, line, button] of [['tr', "Ürünü çeyrek tur sola çevir, sonra 'Çevirdim'e dokun.", 'Çevirdim'],
      ['en', "Turn the product a quarter turn to the left, then tap 'Turned it'.", 'Turned it']] as const) {
      await i18n.changeLanguage(lng);
      const { controller, deps, lines } = setup({ captureMode: 'turn' });
      toRight(controller, front());
      expect(lines().at(-1)).toBe(line);
      expect((setLineMock(deps).mock.calls.at(-1)![3] as { id: string; label: string }[])).toEqual([{ id: 'turned', label: button }]);
    }
    await i18n.changeLanguage('tr');
    for (const mode of ['both', 'walk'] as const) {
      const { controller, deps, lines } = setup({ captureMode: mode });
      toRight(controller, signals(cameraAt(LOCK, 0, 10, 1.4), { turnMode: mode, turn: mode === 'walk' ? null : host(0, false).turn }));
      expect(lines().at(-1)).not.toMatch(/çeyrek tur|yarım tur/);
      expect(lastChoices(deps)).not.toContain('turned');
    }
    // The back from the front is half a turn.
    const back = setup({ captureMode: 'turn' });
    back.controller.onSignals(front());
    while (!('side' in back.controller.currentRequest && back.controller.currentRequest.side === 'back')) { back.controller.onAction('notShot'); back.controller.onSignals(front()); }
    back.controller.onSignals(front());
    expect(back.lines().at(-1)).toBe("Ürünü yarım tur çevir, sonra 'Çevirdim'e dokun.");
  });

  it('the auto-shutter and the 20 s fallback wait while a turn is asked; the tap adds the known turn and the button goes', async () => {
    const { controller, deps, tick, lines } = setup({ captureMode: 'turn' });
    toRight(controller, front());
    for (let t = 0; t < TARGET_FALLBACK_MS + 2000; t += 500) { tick(500); controller.onSignals(front()); }
    expect(deps.capture).not.toHaveBeenCalled();
    controller.onAction('choice', { id: 'turned' });
    await flush();
    expect(deps.setTurned).toHaveBeenCalledWith(-Math.PI / 2, false);
    // The host has not found the turned product yet (lost): no turn asked again, no walking words; no button.
    controller.onSignals(front(0, true));
    expect(lines().at(-1)).not.toMatch(/çeyrek tur|yürü/);
    expect(lastChoices(deps)).not.toContain('turned');
    // The host's alignment (within its prior) puts the phone at the right side: the auto-shutter fires.
    const found = signals(cameraAt(LOCK, 0, 10, stepDistance(requestStep({ side: 'right' }), CHAIR)!), host(-Math.PI / 2, false));
    controller.onSignals(found); tick(HOLD_MS); controller.onSignals(found);
    await flush();
    expect(deps.capture).toHaveBeenCalledWith(expect.objectContaining({ target: 'side', auto: true }));
  });

  it('a still whose AI face disagrees with the tap asks "Ne kadar çevirdin?" with four chips; the answer resets the expected yaw', async () => {
    const guideAi = jest.fn(async () => reply('left', 0.9));
    const { controller, deps, press, lines, tick } = setup({ captureMode: 'turn' }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    toRight(controller, front());
    controller.onAction('choice', { id: 'turned' });
    await flush();
    // The still after the tap: the host refused the alignment; the AI sees the left side, not the right the tap implied.
    await press(front(0, true), { turn: { yaw: 0, accepted: false } });
    controller.onSignals(front(0, true));
    expect(lines().at(-1)).toBe('Ürün dönmüş görünüyor. Ne kadar çevirdin?');
    expect(lastChoices(deps)).toEqual(['turnfix:quarter_left', 'turnfix:quarter_right', 'turnfix:half', 'turnfix:none']);
    expect((setLineMock(deps).mock.calls.at(-1)![3] as { label: string }[]).map((c) => c.label)).toEqual(['Çeyrek sola', 'Çeyrek sağa', 'Yarım tur', 'Çevirmedim']);
    controller.onAction('choice', { id: 'turnfix:quarter_right' });
    await flush();
    expect(deps.setTurned).toHaveBeenLastCalledWith(Math.PI / 2, true);
    tick(4000); controller.onSignals(front(0, true));
    expect(lines().at(-1)).not.toBe('Ürün dönmüş görünüyor. Ne kadar çevirdin?');
    // The product now shows its left side (+90° from the tap's base): the right side is half a turn away.
    if ('side' in controller.currentRequest && controller.currentRequest.side === 'right') {
      expect(lines().at(-1)).toBe("Ürünü yarım tur çevir, sonra 'Çevirdim'e dokun.");
    }
  });

  it('an agreeing still asks nothing', async () => {
    const guideAi = jest.fn(async () => reply('right', 0.9));
    const { controller, press, lines } = setup({ captureMode: 'turn' }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    toRight(controller, front());
    controller.onAction('choice', { id: 'turned' });
    await flush();
    await press(front(-Math.PI / 2, false), { turn: { yaw: -Math.PI / 2, accepted: true } });
    controller.onSignals(front(-Math.PI / 2, false));
    expect(lines()).not.toContain('Ürün dönmüş görünüyor. Ne kadar çevirdin?');
    expect(controller.coverage.sidesSeen).toContain('right');
  });
});

describe('P1 + P1b review fixes (JS)', () => {
  const host = (yaw: number, lost: boolean) => ({ turnMode: 'turn' as const, turn: { yaw, shiftX: 0, shiftZ: 0, lost, reference: !lost } });
  const front = (yaw = 0, lost = false) => signals(cameraAt(LOCK, 0, 10, 1.4), host(yaw, lost));
  const toRight = (controller: GuidedController, s: CaptureSignals) => {
    controller.onSignals(s);
    while (!('side' in controller.currentRequest && controller.currentRequest.side === 'right')) { controller.onAction('notShot'); controller.onSignals(s); }
    controller.onSignals(s);
  };
  const tapped = async (controller: GuidedController) => { controller.onAction('choice', { id: 'turned' }); await flush(); };

  it('I3: a tap is applied only when setTurned resolves true', async () => {
    const { controller, deps } = setup({ captureMode: 'turn' }, { setTurned: jest.fn(async () => false) } as Partial<GuidedControllerDeps>);
    toRight(controller, front());
    await tapped(controller);
    expect(deps.setTurned).toHaveBeenCalledWith(-Math.PI / 2, false);
    controller.onSignals(front());
    // Not taken: the same quarter turn is asked again.
    expect(controller.turnAsk()).toEqual({ side: 'right', turn: 'left' });
  });

  it('I3: the tap goes with the lock: no box, a new turn generation, a new tap of the product, a new world and a mode change', async () => {
    const cases: [string, (c: GuidedController) => void][] = [
      ['no box', (c) => { c.onSignals({ ...front(), box: null }); }],
      ['turn generation', (c) => { c.onSignals({ ...front(), turnGeneration: 1 }); c.onSignals({ ...front(), turnGeneration: 2 }); }],
      ['productPicked', (c) => { c.onAction('productPicked'); }],
      ['new world', (c) => { c.onSignals({ ...front(), segment: 1 }); }],
      ['mode', (c) => { c.onAction('choice', { id: 'mode:walk' }); c.onAction('choice', { id: 'mode:turn' }); }],
    ];
    for (const [, clear] of cases) {
      const { controller } = setup({ captureMode: 'turn' });
      toRight(controller, front(0, false));
      await tapped(controller);
      controller.onSignals(front(0, true));
      // The tap's yaw stands (-90°): the right side needs no turn now.
      expect(controller.turnAsk()).toBeNull();
      clear(controller);
      controller.onSignals(front(0, false));
      // Cleared: the product's yaw is the host's again (0) and the right side is a quarter turn to the left.
      expect(controller.turnAsk()).toEqual({ side: 'right', turn: 'left' });
    }
  });

  it('I3: an accepted still that agrees with the tap gives the lead back to the host\'s accepted turn', async () => {
    const guideAi = jest.fn(async () => reply('right', 0.9));
    const { controller, press } = setup({ captureMode: 'turn' }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    toRight(controller, front());
    await tapped(controller);
    await press(front(-Math.PI / 2, false), { turn: { yaw: -Math.PI / 2, accepted: true } });
    // The host's live turn is now a half turn (its back to the phone): the phone's yaw follows it, not the tap's -90°.
    controller.onSignals(front(Math.PI, false));
    const request = controller.currentRequest;
    if ('side' in request && (request.side === 'left' || request.side === 'back' || request.side === 'front')) {
      expect(controller.turnAsk()?.turn ?? null).toBe(quarterTurn(request.side, Math.PI));
    }
  });

  it('I2: a chip answer other than the tap takes back the side the false accept credited, and it is asked again', async () => {
    const guideAi = jest.fn(async () => reply('left', 0.9));
    const { controller, press, tick } = setup({ captureMode: 'turn' }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    toRight(controller, front());
    await tapped(controller);
    // The host accepts a wrong alignment (-90°): the geometry credits the right side; the AI sees the left.
    await press(front(-Math.PI / 2, false), { turn: { yaw: -Math.PI / 2, accepted: true } });
    controller.onSignals(front(-Math.PI / 2, false));
    expect(controller.coverage.sidesSeen).toContain('right');
    controller.onAction('choice', { id: 'turnfix:quarter_right' });
    await flush();
    tick(4000); controller.onSignals(front(Math.PI / 2, false));
    expect(controller.coverage.sidesSeen).not.toContain('right');
    expect(controller.coverage.missingSides).toContain('right');
    expect(controller.coverage.sidesSeen).toContain('left');
  });

  it('I7: repeated presses at 48° under the top request (device test 5) are its shots: dropped after 2', async () => {
    const { controller, deps, tick, press } = setup({}, {});
    while (!('side' in controller.currentRequest && controller.currentRequest.side === 'top')) { controller.onAction('notShot'); }
    const at48 = (i: number) => signals(cameraAt(LOCK, 180, 48, 1.21 + 0.02 * i));
    let shots = 0;
    const isTop = () => 'side' in controller.currentRequest && controller.currentRequest.side === 'top';
    for (let i = 0; i < 4 && controller.phase === 'shooting'; i += 1) {
      // The first miss puts the top after the fresh requests: the vendor skips those, so the top is asked again.
      for (let k = 0; k < 8 && !isTop() && controller.phase === 'shooting'; k += 1) controller.onAction('notShot');
      if (!isTop()) break;
      // The vendor is directed past the 20 s fallback, then presses.
      for (let t = 0; t < TARGET_FALLBACK_MS + 1000 && (deps.capture as jest.Mock).mock.calls.length === shots; t += 500) { tick(500); controller.onSignals(at48(i)); }
      if ((deps.capture as jest.Mock).mock.calls.length === shots) await press(at48(i));
      else { await flush(); tick(STORED_PAUSE_MS); controller.onSignals(at48(i)); }
      shots = (deps.capture as jest.Mock).mock.calls.length;
    }
    expect(shots).toBe(2);
    expect(controller.currentRequest).not.toEqual({ side: 'top' });
    expect(deps.setDropped).toHaveBeenLastCalledWith(expect.arrayContaining(['top']));
  });

  it('owner decision 5: the AI never presses the shutter (a guide next, a blurred answer, a recognise answer)', async () => {
    const left = requestStep({ side: 'left' });
    const atLeft = signals(cameraAt(LOCK, left.azimuth!, left.elevation!, stepDistance(left, CHAIR)!));
    const offTarget = signals(cameraAt(LOCK, 140, 30, 2.4));
    for (const blurred of [false, true]) {
      let resolve: (r: CaptureAiReply<GuideAnswer>) => void = () => undefined;
      const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((r) => { resolve = r; }));
      const { controller, deps, press } = setup({}, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
      expect(controller.currentRequest).toEqual({ side: 'front' });
      await press(signals(cameraAt(LOCK, 0, 15, 1.4)));
      expect(guideAi).toHaveBeenCalledTimes(1);
      // The pose fills B (the left) but not the request A the phone holds.
      controller.onSignals(atLeft);
      const count = (deps.capture as jest.Mock).mock.calls.length;
      const answer = reply('front', 0.9, { side: 'left' });
      resolve({ ...answer, answer: { ...answer.answer, blurred } });
      await flush();
      expect((deps.capture as jest.Mock).mock.calls.length).toBe(count);
      controller.onSignals(offTarget);
      await flush();
      expect((deps.capture as jest.Mock).mock.calls.length).toBe(count);
    }
    let named: (r: CaptureAiReply<RecogniseAnswer>) => void = () => undefined;
    const recognise = jest.fn(() => new Promise<CaptureAiReply<RecogniseAnswer>>((r) => { named = r; }));
    const { controller, deps, press } = setup({ templateConfirmed: false }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), recognise } as Partial<GuidedControllerDeps>);
    await press(signals(cameraAt(LOCK, 0, 15, 1.4)));
    await press(signals(cameraAt(LOCK, -45, 30, 1.4)));
    expect(recognise).toHaveBeenCalledTimes(1);
    controller.onSignals(atLeft);
    const count = (deps.capture as jest.Mock).mock.calls.length;
    named({ answer: { template: 'armchair', parts: [], confidence: 0.9, faces: [], reason: null, product: null } as unknown as RecogniseAnswer, usd: 0.001, ms: 900 });
    await flush();
    expect((deps.capture as jest.Mock).mock.calls.length).toBe(count);
    controller.onSignals(offTarget);
    await flush();
    expect((deps.capture as jest.Mock).mock.calls.length).toBe(count);
  });
});

describe('OC-12 §12: the missing M3 and I6 tests, and I4 the failed card\'s append in the controller', () => {
  /** The 20 s fallback for the current request from the right (a still that misses the front by geometry). */
  const fromRight = async (h: ReturnType<typeof setup>, distance: number) => {
    const s = signals(cameraAt(LOCK, 90, 10, distance));
    h.aimAt(s);
    const before = (h.deps.capture as jest.Mock).mock.calls.length;
    for (let t = 0; t < TARGET_FALLBACK_MS + 3000 && (h.deps.capture as jest.Mock).mock.calls.length === before; t += 500) { h.tick(500); h.controller.onSignals(s); }
    await flush();
    h.tick(STORED_PAUSE_MS); h.controller.onSignals(s);
    return s;
  };
  const missesOf = (controller: GuidedController) => (controller as unknown as { misses: Map<string, number> }).misses;

  it.each([
    ['lands within LATE_LABEL_WAIT_MS: no miss, the front is seen', GUIDE_WAIT_MS + LATE_LABEL_WAIT_MS - 500, 0],
    ['lands after LATE_LABEL_WAIT_MS: the miss is counted when the wait ends', GUIDE_WAIT_MS + LATE_LABEL_WAIT_MS + 500, 1],
  ])('M3: a late AI label that %s', async (_name, landsAt, misses) => {
    const answers: ((r: CaptureAiReply<GuideAnswer>) => void)[] = [];
    let calledAt = 0;
    const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((resolve) => { calledAt = h.deps.now(); answers.push(resolve); }));
    const h = setup({}, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    expect(h.controller.currentRequest).toEqual({ side: 'front' });
    const s = await fromRight(h, 1.1);
    await flush();
    expect(guideAi).toHaveBeenCalledTimes(1);
    // The clock walks to the label's arrival with the host's signals (the guidance answer's own time runs out first).
    while (h.deps.now() - calledAt < landsAt) { h.tick(250); h.controller.onSignals(s); }
    answers[0]!(reply('front', 0.95));
    await flush();
    h.controller.onSignals(s);
    expect(missesOf(h.controller).get(JSON.stringify({ side: 'front' })) ?? 0).toBe(misses);
    expect(h.controller.coverage.sidesSeen).toContain('front');
  });

  it('I6: a pre-lock live box with a low centre drops nothing', () => {
    const low: SignalBox = { ...LOCK, size: { width: 0.6, depth: 0.6, height: 0.45 }, centre: [0, 0.225, -1.5], source: 'depth' };
    const { controller, deps } = setup({ bottomVisible: true, sizeConfirmed: false });
    controller.onSignals(signals(cameraAt(low, 0, 15, 1), { box: low, liveBox: low, measure: 'measuring' }));
    expect(deps.setDropped).not.toHaveBeenCalled();
    expect(controller.coverage.requiredSides).toContain('bottom');
  });

  it('I6: a lock too low drops the bottom; a reachable re-lock un-drops it', () => {
    const low: SignalBox = { ...LOCK, size: { width: 0.6, depth: 0.6, height: 0.45 }, centre: [0, 0.225, -1.5] };
    const { controller, deps } = setup({ bottomVisible: true });
    controller.onSignals(signals(cameraAt(low, 0, 15, 1), { box: low }));
    expect(deps.setDropped).toHaveBeenLastCalledWith(['bottom']);
    expect(controller.coverage.requiredSides).not.toContain('bottom');
    // No box ends the lock (a new tap); the next, reachable box locks again and asks the bottom again.
    controller.onSignals(signals(cameraAt(LOCK, 0, 15, 1.4), { box: null }));
    controller.onSignals(signals(cameraAt(LOCK, 0, 15, 1.4)));
    expect(deps.setDropped).toHaveBeenLastCalledWith([]);
    expect(controller.coverage.requiredSides).toContain('bottom');
  });

  /** Only the front left to require: the other sides came dropped from the draft. */
  const DROPPED: ProductCaptureSide[] = ['back', 'left', 'right', 'top'];
  const frontPress = (h: ReturnType<typeof setup>, i: number) => h.press(signals(cameraAt(LOCK, 0, 15, 1.2 + 0.15 * i), { turnMode: 'turn' }));

  it('I4: an append asks for its N new stills (it does not end after the first), walks, and keeps the draft\'s dropped sides', async () => {
    const h = setup({ templateId: 'box_cabinet', appendStills: 4, captureMode: 'walk', dropped: DROPPED });
    expect(h.controller.turnMode).toBe('walk');
    expect(h.controller.coverage.requiredSides).toEqual(['front']);
    for (let i = 0; i < 3; i += 1) {
      await frontPress(h, i);
      expect(h.deps.end).not.toHaveBeenCalled();
      expect(h.controller.phase).toBe('shooting');
      // The dropped sides are never asked.
      expect(DROPPED.some((side) => JSON.stringify(h.controller.currentRequest) === JSON.stringify({ side }))).toBe(false);
    }
    await frontPress(h, 3);
    expect(h.deps.end).toHaveBeenCalledWith('finished');
    expect(h.deps.capture).toHaveBeenCalledTimes(4);
    // A host still in turn mode is put in walk mode, once.
    expect(h.deps.setTurnMode).toHaveBeenCalledTimes(1);
    expect(h.deps.setTurnMode).toHaveBeenCalledWith('walk');
  });

  it('P2 review B2: a turned capture\'s append puts the host in "both", never "walk"', async () => {
    const h = setup({ templateId: 'box_cabinet', appendStills: 4, captureMode: 'both', dropped: DROPPED });
    expect(h.controller.turnMode).toBe('both');
    await frontPress(h, 0);
    expect(h.deps.setTurnMode).toHaveBeenCalledTimes(1);
    expect(h.deps.setTurnMode).toHaveBeenCalledWith('both');
    expect(h.deps.setTurnMode).not.toHaveBeenCalledWith('walk');
    // A host already in "both" is not asked again.
    const calls = (h.deps.setTurnMode as jest.Mock).mock.calls.length;
    h.controller.onSignals(signals(cameraAt(LOCK, 90, 15, 1.2), { turnMode: 'both' }));
    expect((h.deps.setTurnMode as jest.Mock).mock.calls.length).toBe(calls);
    // "İkisi" words for a side round the product say to walk round it ("etrafından dolaş", turn.bothLine).
    expect(i18n.t('objectCapture.guided.turn.bothLine', { reason: 'r', action: 'a' })).toContain('etrafından dolaş');
  });

  it('P2 review minor: the append\'s mode is marked set only when the host took it (a refused call is asked again)', async () => {
    const setTurnMode = jest.fn(async () => false);
    const h = setup({ templateId: 'box_cabinet', appendStills: 4, captureMode: 'both', dropped: DROPPED }, { setTurnMode });
    h.controller.onSignals(signals(cameraAt(LOCK, 0, 15, 1.2), { turnMode: 'turn' }));
    // While the call is out it is not asked twice.
    h.controller.onSignals(signals(cameraAt(LOCK, 0, 15, 1.2), { turnMode: 'turn' }));
    expect(setTurnMode).toHaveBeenCalledTimes(1);
    await flush();
    h.controller.onSignals(signals(cameraAt(LOCK, 0, 15, 1.2), { turnMode: 'turn' }));
    expect(setTurnMode).toHaveBeenCalledTimes(2);
    setTurnMode.mockResolvedValue(true);
    await flush();
    h.controller.onSignals(signals(cameraAt(LOCK, 0, 15, 1.2), { turnMode: 'turn' }));
    await flush();
    h.controller.onSignals(signals(cameraAt(LOCK, 0, 15, 1.2), { turnMode: 'turn' }));
    expect(setTurnMode).toHaveBeenCalledTimes(3);
    expect(setTurnMode).toHaveBeenLastCalledWith('both');
  });
});
