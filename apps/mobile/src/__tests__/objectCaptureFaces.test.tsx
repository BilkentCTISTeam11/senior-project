import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import i18n from '../i18n';
import type { AiFace, CaptureAiReply, GuideAnswer, RecogniseAnswer } from '../objectCapture/captureAi';
import {
  AI_FACE_MIN_CONFIDENCE, AI_FACE_SURE_CONFIDENCE, phoneFace, poseFromPosition, requestStep, sidesOfStill, stillLabel, type CoverageStill,
} from '../objectCapture/coverage';
import { manifestWithLabels, parseProductCaptureDraft, productCaptureManifestOf } from '../objectCapture/depthCapture';
import { HOLD_MS, STORED_PAUSE_MS, type CaptureSignals, type SignalBox, type TurnMode } from '../objectCapture/guidance';
import {
  AI_SEEN_LINE_MS, GUIDE_WAIT_MS, GuidedController, turnAction, turnedBox, type GuidedControllerDeps, type GuidedStart, type ResumedStill,
} from '../objectCapture/guidedController';
import { captureGuidedStill, setGuidedFrameLabel, setGuidedLine, setGuidedTurnMode, type DialState } from '../objectCapture/guidedCapture';
import { stepDistance } from '../objectCapture/shotPlan';
import { parseSkeletonResult, previewState, sideLabels, singleRequest, type SkeletonResult } from '../objectCapture/skeletonResult';
import { diagnosticsDetail } from '../objectCapture/xhrPost';
import { SkeletonResultCard } from '../objectCapture/SkeletonResultCard';

/**
 * OC-12 §21 (capture flow v3, docs/tasks/capture/OC-12-measured-skeleton.md §21.2, 21.3, 21.5; the phone's part in
 * docs/tasks/capture/OC-12-flow-v2-phone.md "Flow v3"): the faces label the stills, the vendor may turn the product, the
 * dial, and the card that says what was made.
 */
const CONFIRMED = { width: 0.74, depth: 0.78, height: 0.96 };
/** The box as locked at "Doğru" (yaw 0: its front towards world +z, where the phone stays). */
const LOCK: SignalBox = { centre: [0.2, 0.48, -1.3], size: CONFIRMED, yaw: 0, floorY: 0, source: 'confirmed' };

/** The camera at a product-frame azimuth, elevation and distance from a box (the inverse of poseFromPosition). */
function cameraAt(box: SignalBox, azimuth: number, elevation: number, distance: number): [number, number, number] {
  const az = (azimuth * Math.PI) / 180, el = (elevation * Math.PI) / 180;
  const x = distance * Math.cos(el) * Math.sin(az), y = distance * Math.sin(el), z = distance * Math.cos(el) * Math.cos(az);
  const wx = x * Math.cos(box.yaw) + z * Math.sin(box.yaw), wz = -x * Math.sin(box.yaw) + z * Math.cos(box.yaw);
  return [box.centre[0] + wx, box.centre[1] + y, box.centre[2] + wz];
}
const transformAt = (camera: [number, number, number]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...camera, 1];
const rad = (deg: number) => (deg * Math.PI) / 180;

/** A v3 host's signals: the box it sends is the lock turned by the product's tracked turn (`yaw`, radians). */
function hostSignals(yaw: number, camera: [number, number, number], mode: TurnMode | null = 'both', patch: Partial<CaptureSignals> = {}): CaptureSignals {
  const box = turnedBox(LOCK, { yaw, shiftX: 0, shiftZ: 0 });
  return {
    tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.01, exposureOffsetEV: 0,
    floorFound: true, productPicked: true, capturing: false, frameCount: 0, box, camera, pose: poseFromPosition(camera, box), aim: { pitch: 0, yaw: 0 },
    maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, measure: 'confirmed', measuredSize: null, timestamp: 1,
    segment: 0, turnMode: mode, turn: mode && mode !== 'walk' ? { yaw, shiftX: 0, shiftZ: 0, lost: false, reference: true } : null, ...patch,
  };
}
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };

function setup(start: Partial<GuidedStart> = {}, patch: Partial<GuidedControllerDeps> = {}) {
  let now = 0;
  /** The next still's own turn (the host's alignment): its yaw (radians) and whether it was accepted; null: none. */
  let nextTurn: { yaw: number; accepted: boolean; shiftX?: number; shiftZ?: number; ambiguous?: boolean } | null = { yaw: 0, accepted: true };
  let lastCamera: [number, number, number] = cameraAt(LOCK, 0, 15, 1.3);
  let index = start.stills?.length ?? 0;
  const base = {
    t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
    capture: jest.fn(async () => ({ index: index++, sharpness: 300, mask: true, maskMargin: 0.1, transform: transformAt(lastCamera), measuredSize: null,
      turn: nextTurn ? { shiftX: 0, shiftZ: 0, rms: 0.008, inliers: 0.95, iterations: 12, ...nextTurn } : null })),
    now: () => now, hints: {}, log: jest.fn(), setTemplate: jest.fn(async () => true), setUnseen: jest.fn(async () => true), end: jest.fn(async () => true),
    setFrameLabel: jest.fn(async () => true), setTurnMode: jest.fn(async () => true),
  };
  // A patched function is a jest.fn too.
  const deps = { ...base, ...patch } as typeof base;
  const controller = new GuidedController({ templateId: 'armchair', templateConfirmed: true, againstWall: false, bottomVisible: false, sizeConfirmed: true,
    ...start }, deps as GuidedControllerDeps);
  const tick = (ms: number) => { now += ms; };
  /** Holds a v3 host's pose until the auto-shutter fires, lets the still store, then waits out the stored pause. */
  const shoot = async (s: CaptureSignals) => {
    lastCamera = s.camera!;
    controller.onSignals(s); tick(HOLD_MS); controller.onSignals(s);
    await flush();
    tick(STORED_PAUSE_MS); controller.onSignals(s);
  };
  const lines = () => deps.setLine.mock.calls.map((call) => call[0] as string);
  const lastCall = () => deps.setLine.mock.calls.at(-1) as [string, string, boolean, { id: string; label: string }[], DialState];
  return { controller, deps, tick, shoot, lines, lastCall, setTurn: (t: typeof nextTurn) => { nextTurn = t; },
    setCamera: (c: [number, number, number]) => { lastCamera = c; } };
}

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null) }));

beforeEach(async () => { await i18n.changeLanguage('tr'); });

const SIDE_VIEW: Record<string, { azimuth: number; elevation: number }> = {
  front: { azimuth: 0, elevation: 15 }, right: { azimuth: 90, elevation: 10 }, back: { azimuth: 180, elevation: 15 }, left: { azimuth: -90, elevation: 10 },
  top: { azimuth: 0, elevation: 55 },
};

describe('§21.3 turn mode: a product turned in front of a phone that stays', () => {
  it('every side is labelled from the product-frame azimuth and the stop rule ends the capture', async () => {
    const { controller, deps, shoot, setTurn } = setup();
    controller.onSignals(hostSignals(0, cameraAt(LOCK, 0, 15, 1.3), 'turn'));
    controller.onAction('choice', { id: 'mode:turn' });
    expect(deps.setTurnMode).toHaveBeenCalledWith('turn');
    for (let i = 0; i < 10 && deps.end.mock.calls.length === 0; i += 1) {
      const request = controller.currentRequest;
      const side = 'side' in request ? request.side : 'front';
      const view = SIDE_VIEW[side]!;
      // The vendor turns the product until the requested side faces the phone (for the top, its front again, and the
      // phone goes up).
      const yaw = rad(-view.azimuth);
      setTurn({ yaw, accepted: true });
      const turned = turnedBox(LOCK, { yaw, shiftX: 0, shiftZ: 0 });
      const step = requestStep(request);
      const camera = cameraAt(turned, view.azimuth, view.elevation, stepDistance(step, CONFIRMED)!);
      // The phone's horizontal direction never changes: world +z of the box as locked (azimuth 0).
      expect(Math.abs(poseFromPosition(camera, LOCK)!.azimuth)).toBeLessThan(1e-6);
      await shoot(hostSignals(yaw, camera, 'turn'));
    }
    expect(deps.end).toHaveBeenCalledWith('finished');
    expect(controller.coverage.done).toBe(true);
    expect(controller.coverage.sidesSeen).toEqual(['front', 'right', 'back', 'left', 'top']);
    // Each still's label is the phone's, from the product-frame azimuth; it went to its manifest frame.
    const faces = controller.labels.map((l) => l.label.face);
    expect(new Set(faces)).toEqual(new Set(['front', 'right', 'back', 'left', 'top']));
    expect(controller.labels.every((l) => l.label.source === 'phone')).toBe(true);
    for (const { index, label } of controller.labels) expect(deps.setFrameLabel).toHaveBeenCalledWith(index, label.face, null);
    // No still is `manual`; the back's target is `side` (the vocabulary has no back).
    expect((deps.capture.mock.calls as unknown as [{ target: string }][]).map(([r]) => r.target)).not.toContain('manual');
  });

  it('a host that does not track the turn: the same stills from a fixed phone see only the front (what device test 3 did)', async () => {
    const { controller, shoot, setTurn } = setup();
    setTurn(null);
    for (const azimuth of [90, 180, -90]) {
      // The product turned, but the host sends neither the turn nor the mode: the box stays as locked.
      const camera = cameraAt(LOCK, 0, 12, 1.3);
      await shoot(hostSignals(rad(-azimuth), camera, null, { box: LOCK, pose: poseFromPosition(camera, LOCK), turn: null }));
    }
    expect(controller.coverage.sidesSeen).toEqual(['front']);
    expect(controller.labels.every((l) => l.label.face === 'front')).toBe(true);
  });

  it('a still whose alignment was refused is unknown until the AI names its face; a sure AI face counts without the geometry', async () => {
    let answer: (reply: CaptureAiReply<GuideAnswer>) => void = () => undefined;
    const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((r) => { answer = r; }));
    const { controller, deps, shoot, setTurn } = setup({}, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    controller.onAction('choice', { id: 'mode:turn' });
    setTurn({ yaw: rad(-90), accepted: false });
    const camera = cameraAt(LOCK, 0, 15, 1.3);
    await shoot(hostSignals(0, camera, 'turn'));
    expect(controller.labels[0]!.label).toEqual({ face: 'unknown', confidence: null, source: 'unknown' });
    expect(deps.setFrameLabel).toHaveBeenLastCalledWith(0, 'unknown', null);
    expect(controller.coverage.sidesSeen).toEqual([]);
    answer({ answer: { blurred: false, partsSeen: [], next: null, reason: null, face: 'right', faceYawDeg: 88, faceConfidence: 0.7 }, usd: 0.0002, ms: 900 });
    await flush();
    expect(controller.labels[0]!.label).toEqual({ face: 'right', confidence: 0.7, source: 'ai' });
    expect(deps.setFrameLabel).toHaveBeenLastCalledWith(0, 'right', 0.7);
    expect(controller.coverage.sidesSeen).toEqual(['right']);
    // The label line in the diagnostics: the frame, the face, where it came from, the AI's confidence.
    expect(deps.log).toHaveBeenCalledWith({ event: 'label', frame: 0, face: 'right', labelSource: 'ai', faceConfidence: 0.7 });
  });
});

describe('§21.2 the first still counts', () => {
  const RECOGNISED: CaptureAiReply<RecogniseAnswer> = { answer: { product: 'Berjer', parts: ['leg', 'seat', 'cushion', 'back', 'arm'], template: 'armchair',
    confidence: 0.82, reason: 'Upholstered bergère with padded arms.', faces: [{ face: 'front', faceYawDeg: 2, faceConfidence: 0.92 },
      { face: 'left', faceYawDeg: -47, faceConfidence: 0.7 }] }, usd: 0.0003, ms: 1200 };

  it('the front still is labelled and counted at once (the turn reference, yaw 0), and the name call\'s faces label both opening stills', async () => {
    const recognise = jest.fn(async () => RECOGNISED);
    const guideAi = jest.fn();
    const { controller, deps, shoot } = setup({ templateConfirmed: false }, { aiImage: async (i: number) => ({ uri: `file:///${i}.jpg` }), recognise, guideAi } as never);
    const front = cameraAt(LOCK, 0, 15, stepDistance(requestStep({ side: 'front' }), CONFIRMED)!);
    await shoot(hostSignals(0, front, 'both'));
    // Device test 3: the front still is counted by the phone at once (the turn's reference still is yaw 0, accepted).
    expect(deps.capture).toHaveBeenCalledWith({ target: 'front', role: 'view', part: null, auto: true });
    expect(controller.coverage.sidesSeen).toContain('front');
    expect(controller.labels[0]!.label).toEqual({ face: 'front', confidence: null, source: 'phone' });
    expect(deps.setFrameLabel).toHaveBeenCalledWith(0, 'front', null);
    await shoot(hostSignals(0, cameraAt(LOCK, -45, 20, stepDistance(requestStep({ opening: 'three_quarter' }), CONFIRMED)!), 'both'));
    await flush();
    expect(recognise).toHaveBeenCalledTimes(1);
    // The opening's stills never get a guide call: their faces come from the name call, one per image in order.
    expect(guideAi).not.toHaveBeenCalled();
    expect(controller.labels.map((l) => l.label)).toEqual([{ face: 'front', confidence: 0.92, source: 'ai' }, { face: 'left', confidence: 0.7, source: 'ai' }]);
    expect(deps.setFrameLabel).toHaveBeenCalledWith(0, 'front', 0.92);
    expect(deps.setFrameLabel).toHaveBeenCalledWith(1, 'left', 0.7);
    expect(controller.coverage.sidesSeen).toEqual(['front', 'left']);
    // §21.6: the recognise line carries the template, parts, confidence, faces and the reason (model text).
    expect(deps.log).toHaveBeenCalledWith({ event: 'ai', kind: 'recognise', ok: true, ms: 0, usd: 0.0003, template: 'armchair', parts: 'leg,seat,cushion,back,arm',
      confidence: 0.82, faces: 'front,left', faceConfidences: '0.92,0.7', aiReason: 'Upholstered bergère with padded arms.' });
  });
});

describe('§21.2 labels: the AI\'s face, else the phone\'s estimate, else unknown; the geometry as a second signal', () => {
  const still = (azimuth: number, ai: { face: AiFace; confidence: number } | null, patch: Partial<CoverageStill> = {}): CoverageStill => ({
    index: 0, role: 'view', sharpness: 300, maskInside: true, pose: { azimuth, elevation: 15, distance: 1.3 }, measuredSize: null, aiFace: ai, ...patch,
  });

  it('chooses the label', () => {
    expect(stillLabel(still(0, { face: 'right', confidence: AI_FACE_MIN_CONFIDENCE }))).toEqual({ face: 'right', confidence: 0.6, source: 'ai' });
    expect(stillLabel(still(0, { face: 'right', confidence: 0.59 }))).toEqual({ face: 'front', confidence: null, source: 'phone' });
    expect(stillLabel(still(100, { face: 'unknown', confidence: 0.95 }))).toEqual({ face: 'right', confidence: null, source: 'phone' });
    expect(stillLabel(still(0, null, { azimuthKnown: false }))).toEqual({ face: 'unknown', confidence: null, source: 'unknown' });
    expect(stillLabel(still(0, null, { pose: null }))).toEqual({ face: 'unknown', confidence: null, source: 'unknown' });
    expect([0, 44, 46, 134, 136, -100, -180].map((a) => phoneFace(still(a, null)))).toEqual(['front', 'front', 'right', 'right', 'back', 'left', 'back']);
    expect(phoneFace(still(0, null, { pose: { azimuth: 0, elevation: 55, distance: 1.2 } }))).toBe('top');
  });

  it('counts sides by the label; §23 P1.1: an AI label adds its side, never takes the geometry\'s away', () => {
    // Agreeing: the cone's sides (a three-quarter still shows two).
    expect(sidesOfStill(still(-45, { face: 'left', confidence: 0.7 }), false)).toEqual(['front', 'left']);
    // Disagreeing under 0.8: the geometry's side stands and the label adds nothing; from 0.8 the label adds its side.
    expect(sidesOfStill(still(0, { face: 'back', confidence: 0.79 }), false)).toEqual(['front']);
    expect(sidesOfStill(still(0, { face: 'back', confidence: AI_FACE_SURE_CONFIDENCE }), false)).toEqual(['front', 'back']);
    // The azimuth unknown (a refused alignment): no geometry to disagree; the AI's face counts, nothing without one.
    expect(sidesOfStill(still(0, { face: 'back', confidence: 0.65 }, { azimuthKnown: false }), false)).toEqual(['back']);
    expect(sidesOfStill(still(0, null, { azimuthKnown: false }), false)).toEqual([]);
    // The phone's own label: the cone's sides. A blurred or cut-off still never counts.
    expect(sidesOfStill(still(90, null), false)).toEqual(['right']);
    expect(sidesOfStill(still(0, { face: 'front', confidence: 0.9 }, { sharpness: 20 }), false)).toEqual([]);
    expect(sidesOfStill(still(0, { face: 'front', confidence: 0.9 }, { maskInside: false }), false)).toEqual([]);
  });
});

describe('§21.3 the start choice and the prompts per mode', () => {
  const rightStep = requestStep({ side: 'right' });
  const camera = cameraAt(LOCK, 0, 10, stepDistance(rightStep, CONFIRMED)!);

  it('after "Doğru" a v3 host offers "İkisi" (the default), "Etrafında dolaşacağım" and "Ürünü çevireceğim"; a tap sets the host\'s mode', () => {
    const { controller, deps, lastCall } = setup({ templateConfirmed: false, sizeConfirmed: false });
    controller.onSignals(hostSignals(0, camera, 'both', { measure: 'measuring', box: { ...LOCK, source: 'depth' } }));
    expect(lastCall()[3]).toEqual([]);
    controller.onAction('sizeConfirmed', { size: CONFIRMED });
    controller.onSignals(hostSignals(0, camera, 'both'));
    expect(lastCall()[3]).toEqual([{ id: 'mode:both', label: 'İkisi' }, { id: 'mode:walk', label: 'Etrafında dolaşacağım' },
      { id: 'mode:turn', label: 'Ürünü çevireceğim' }]);
    controller.onAction('choice', { id: 'mode:walk' });
    controller.onSignals(hostSignals(0, camera, 'walk'));
    expect(deps.setTurnMode).toHaveBeenCalledWith('walk');
    expect(controller.turnMode).toBe('walk');
    expect(lastCall()[3]).toEqual([]);
  });

  it('OC-37: after the opening a product that cannot be turned keeps its choice while a side round it is asked for', async () => {
    const { controller, deps } = setup();
    controller.onSignals(hostSignals(0, camera, 'both'));
    controller.onAction('notShot');
    controller.onSignals(hostSignals(0, camera, 'both'));
    expect(controller.currentRequest).toEqual({ side: 'right' });
    const choices = () => (jest.mocked(deps.setLine).mock.calls.at(-1)![3] as { id: string }[]).map((c) => c.id);
    expect(choices()).toEqual(['mode:walk']);
    controller.onAction('choice', { id: 'mode:walk' });
    controller.onSignals(hostSignals(0, camera, 'walk'));
    expect(choices()).toEqual([]);
  });

  it('OC-37: "İkisi" with an ambiguous turn (a round or square footprint, whose turn the phone cannot see) keeps both ways', async () => {
    await i18n.changeLanguage('tr');
    const { controller, lines } = setup();
    controller.onAction('choice', { id: 'mode:both' });
    const seen = { ...hostSignals(0, camera, 'both'), turn: { yaw: 0, shiftX: 0, shiftZ: 0, lost: true, reference: true, ambiguous: true } };
    controller.onSignals(seen);
    controller.onAction('notShot');
    controller.onSignals(seen);
    expect(lines().at(-1)).toBe('Sağ yanı henüz yok; etrafından dolaş ya da ürünü çevir: önü senin soluna baksın');
  });

  it.each<[TurnMode, string, string]>([
    // OC-12 §22.5 W2.2: the words say where the front should point (whose left: the vendor's, behind the phone).
    // OC-12 §23 P1b: turn mode asks a quarter turn and "Çevirdim" (the right side from the front: a quarter turn to the left).
    ['turn', "Ürünü çeyrek tur sola çevir, sonra 'Çevirdim'e dokun.", "Turn the product a quarter turn to the left, then tap 'Turned it'."],
    ['both', 'Ürünü çevir: önü senin soluna baksın (sağ yanı henüz yok)', 'Turn the product: front to your left (its right side is not in yet)'],
    ['walk', 'Sağ yan henüz yok: sağa doğru yürü', 'No right side yet: walk to the right'],
  ])('%s: the right side asked from the front', async (mode, line, english) => {
    for (const [language, expected] of [['tr', line], ['en', english]] as const) {
      await i18n.changeLanguage(language);
      const { controller, lines } = setup();
      controller.onAction('choice', { id: `mode:${mode}` });
      // "Çekilmedi" for the front: the right side is asked next, from where the phone stands (the front).
      controller.onSignals(hostSignals(0, camera, mode));
      controller.onAction('notShot');
      controller.onSignals(hostSignals(0, camera, mode));
      expect(controller.currentRequest).toEqual({ side: 'right' });
      expect(lines().at(-1)).toBe(expected);
    }
  });

  it('turn mode: the back by what faces the phone; a camera past the right side turns the product the other way', () => {
    const { controller, lines } = setup({ againstWall: false });
    controller.onAction('choice', { id: 'mode:turn' });
    for (const side of ['front', 'right', 'left'] as const) {
      controller.onSignals(hostSignals(0, camera, 'turn'));
      if ('side' in controller.currentRequest && controller.currentRequest.side === side) controller.onAction('notShot');
    }
    // The left side was skipped last? Walk the request to the back by skipping what comes before it.
    while (!('side' in controller.currentRequest && controller.currentRequest.side === 'back')) { controller.onAction('notShot'); controller.onSignals(hostSignals(0, camera, 'turn')); }
    controller.onSignals(hostSignals(0, cameraAt(LOCK, 0, 15, 1.3), 'turn'));
    // P1b: the back from the front is half a turn.
    expect(lines().at(-1)).toBe("Ürünü yarım tur çevir, sonra 'Çevirdim'e dokun.");
  });

  it('every new sentence is in both languages', () => {
    const keys = (o: object, prefix = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${prefix}${k}.`) : [`${prefix}${k}`]));
    type Guided = { objectCapture: { guided: { turn: object; dial: object } } };
    for (const part of ['turn', 'dial'] as const) {
      expect(keys((tr as unknown as Guided).objectCapture.guided[part]).sort()).toEqual(keys((en as unknown as Guided).objectCapture.guided[part]).sort());
    }
  });
});

describe('§21.3 the dial of the five sides', () => {
  it('goes with every line: a seen side filled, a missing one outlined, one not required off', async () => {
    const { deps, shoot, lastCall } = setup({ againstWall: true });
    await shoot(hostSignals(0, cameraAt(LOCK, 0, 15, stepDistance(requestStep({ side: 'front' }), CONFIRMED)!), 'both'));
    expect(lastCall()[4]).toEqual({ front: 'seen', right: 'missing', back: 'off', left: 'missing', top: 'missing',
      label: 'Görülen yanlar: ön. Eksik: sağ, sol, üst.' });
    // Before any still: all missing (the back off against a wall).
    expect((deps.setLine.mock.calls[0]![4] as DialState).front).toBe('missing');
  });
});

describe('§21.5 the card says what was made', () => {
  const flag = process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
  afterEach(() => { process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flag; });
  const done: SkeletonResult = { stage: 'done', fitted: null, declared: CONFIRMED, unseen: ['right'], declaredUnseen: [], bottomVisible: false,
    declaredDisagrees: false, templateMatch: false, alignedFrames: 8, droppedFrames: 1, estimatedSides: ['front'] };

  it('the title, the template and still count, the line on what was made, "tahmini" sides and the disabled preview with its reason', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const onPreview = jest.fn();
    const screen = await render(<SkeletonResultCard result={done} templateId="armchair" frameCount={9} hasModel={false} onPreview={onPreview} />);
    expect(screen.getByTestId('skeleton-title').props.children).toBe('Ölçülerinden şablon modeli kuruldu');
    expect(screen.getByTestId('skeleton-subtitle').props.children).toBe('Koltuk / berjer şablonu, 9 kare');
    expect(screen.getByTestId('skeleton-what').props.children).toBe(
      'Ürünü yapay zekâ adlandırdı ve çekimi yönlendirdi. Şekil, ölçülen boyuta uydurulan şablondur; üretilmiş bir 3D model değildir.');
    expect(screen.getByTestId('skeleton-label-front').props.children).toBe('Önü görüldü, geometrisi tahmini');
    expect(screen.getByTestId('skeleton-label-right').props.children).toBe('Sağ yanı çekilmedi');
    const button = screen.getByTestId('skeleton-preview');
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('skeleton-preview-why').props.children).toBe('Şablon bu ölçülere uymadı: ekibimiz bakacak');
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/Modelin hazır/);
  });

  it('the preview state: enabled with a model; else the mismatch, too few aligned stills, or a neutral reason; none before done', () => {
    expect(previewState({ stage: 'done', templateMatch: true }, true)).toEqual({ enabled: true });
    expect(previewState({ stage: 'done', templateMatch: false }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.mismatch' });
    // Flow v3 review (finding 8): "yeterli kare hizalanamadı" only with fewer than 3 aligned stills; else a neutral reason.
    expect(previewState({ stage: 'done', templateMatch: true, alignedFrames: 2 }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notAligned' });
    expect(previewState({ stage: 'done', templateMatch: true, alignedFrames: 3 }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notReady' });
    expect(previewState({ stage: 'done', templateMatch: true }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notReady' });
    expect(previewState({ stage: 'failed', templateMatch: true }, false)).toBeNull();
    // OC-12 §22.3 W1.4: too few aligned stills is the cause, said before the mismatch; a mismatch never opens a model.
    expect(previewState({ stage: 'done', templateMatch: false, alignedFrames: 2 }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notAligned' });
    expect(previewState({ stage: 'done', templateMatch: false, alignedFrames: 3 }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.mismatch' });
    expect(previewState({ stage: 'done', templateMatch: false, alignedFrames: 6 }, true)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.mismatch' });
    expect(i18n.t('objectCapture.skeleton.previewWhy.notAligned')).toBe('Önizleme için yeterli kare hizalanamadı');
    expect(i18n.t('objectCapture.skeleton.previewWhy.notReady')).toBe('Önizleme şu an hazırlanamadı');
    expect(i18n.t('objectCapture.skeleton.previewWhy.notReady', { lng: 'en' })).toBe('The preview could not be prepared right now');
    // An estimated side is no photo request.
    expect(sideLabels(done).map((l) => [l.side, l.kind])).toEqual([['front', 'estimated'], ['right', 'notShot']]);
    expect(singleRequest({ ...done, unseen: [] })).toEqual({ kind: 'teamReview' });
  });
});

describe('§21.2-21.4 parser parity with the shared fixtures (packages/photo-model/src/fit/__fixtures__)', () => {
  const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
  const read = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES, name), 'utf8')) as Record<string, unknown>;

  it('a manifest frame keeps its face, its confidence and its turn-mode yaw', () => {
    const manifest = productCaptureManifestOf(read('capture-manifest-v2.json'))!;
    const labelled = manifest.frames.filter((f) => f.face !== undefined);
    expect(labelled.length).toBeGreaterThan(0);
    for (const frame of labelled) {
      expect(['front', 'back', 'left', 'right', 'top', 'unknown']).toContain(frame.face);
      if (frame.faceConfidence !== undefined) expect(frame.faceConfidence).toBeGreaterThanOrEqual(0);
    }
    expect(manifest.frames.some((f) => typeof f.productYaw === 'number')).toBe(true);
  });

  it('the result\'s alignedFrames, droppedFrames and estimatedSides', () => {
    // The shared fixture carries them (the reader's invalid list is objectCaptureSkeletonResult.test.tsx's); without them it
    // is an older server's answer.
    const fixture = read('skeleton-result.json');
    expect(parseSkeletonResult(fixture)).toMatchObject({ alignedFrames: 6, droppedFrames: 1, estimatedSides: ['top'] });
    const { alignedFrames: _a, droppedFrames: _d, estimatedSides: _e, ...base } = fixture;
    const v3 = { ...base, alignedFrames: 7, droppedFrames: 2, estimatedSides: ['top'] };
    expect(parseSkeletonResult(v3)).toMatchObject({ alignedFrames: 7, droppedFrames: 2, estimatedSides: ['top'] });
    expect(parseSkeletonResult(base)).not.toHaveProperty('estimatedSides');
    for (const bad of [{ alignedFrames: -1 }, { droppedFrames: 1.5 }, { alignedFrames: null }, { estimatedSides: ['bottom'] },
      { estimatedSides: [...(base.unseen as string[]).slice(0, 1)] }, { estimatedSides: ['top', 'top'] }, { estimatedSides: 'top' }]) {
      if ('estimatedSides' in bad && Array.isArray(bad.estimatedSides) && bad.estimatedSides.length === 0) continue;
      expect(parseSkeletonResult({ ...base, ...bad })).toBeNull();
    }
    // The server's own output for its synthetic turned capture, once it is pinned (an empty placeholder is skipped).
    const turned = read('skeleton-result.synthetic-turned.json');
    if ('stage' in turned) expect(parseSkeletonResult(turned)).toEqual(turned);
  });
});

describe('§21 the bridge: the dial, the label, the mode and a still\'s turn reach the host', () => {
  const host = () => ({
    isProductDepthCaptureSupported: jest.fn(() => true), startProductDepthCapture: jest.fn(), setProductCaptureGuidance: jest.fn(async () => undefined),
    setProductCaptureNotShot: jest.fn(async () => undefined), addListener: jest.fn(),
    captureProductStill: jest.fn(async () => ({ index: 2, target: 'side', role: 'view', highResolution: true, depth: true, mask: true, sharpness: 300, frameCount: 3,
      turn: { yaw: -1.5708, shiftX: 0.01, shiftZ: 0, rms: 0.008, inliers: 0.93, iterations: 14, accepted: true } })),
    setProductCaptureFrameLabel: jest.fn(async () => true), setProductCaptureTurnMode: jest.fn(async () => true),
  });
  beforeEach(() => { jest.replaceProperty(Platform, 'OS', 'ios'); });

  it('passes them through, and degrades without the functions', async () => {
    const native = host();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const dial: DialState = { front: 'seen', right: 'missing', back: 'off', left: 'missing', top: 'missing', label: 'Görülen yanlar: ön.' };
    await setGuidedLine('x', 'y', true, [], dial);
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith({ line: 'x', progress: 'y', notShotEnabled: true, choices: [], dial });
    await setGuidedLine('x', 'y', true);
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith({ line: 'x', progress: 'y', notShotEnabled: true, choices: [] });
    await expect(setGuidedFrameLabel(0, 'front', null)).resolves.toBe(true);
    expect(native.setProductCaptureFrameLabel).toHaveBeenLastCalledWith(0, 'front', null);
    await setGuidedFrameLabel(1, 'left', 0.7);
    expect(native.setProductCaptureFrameLabel).toHaveBeenLastCalledWith(1, 'left', 0.7);
    await expect(setGuidedTurnMode('turn')).resolves.toBe(true);
    expect(native.setProductCaptureTurnMode).toHaveBeenCalledWith('turn');
    const still = await captureGuidedStill({ target: 'side', role: 'view', part: null, auto: true });
    expect(still.turn).toEqual({ yaw: -1.5708, shiftX: 0.01, shiftZ: 0, rms: 0.008, inliers: 0.93, iterations: 14, accepted: true });
    // An older client: no label, no mode, a still without a turn.
    const { setProductCaptureFrameLabel: _l, setProductCaptureTurnMode: _m, ...rest } = native;
    const older = { ...rest, captureProductStill: jest.fn(async () => ({ index: 0, target: 'front', role: 'view', highResolution: true, depth: true, mask: true,
      sharpness: 300, frameCount: 1 })) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(older);
    await expect(setGuidedFrameLabel(0, 'front', null)).resolves.toBe(false);
    await expect(setGuidedTurnMode('walk')).resolves.toBe(false);
    expect((await captureGuidedStill({ target: 'front', role: 'view', part: null, auto: true })).turn).toBeNull();
  });
});

describe('flow v3 review fixes (docs/tasks/capture/OC-12-flow-v2-phone.md "Flow v3 review fixes")', () => {
  const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
  const MANIFEST = JSON.parse(readFileSync(resolve(FIXTURES, 'capture-manifest-v2.json'), 'utf8')) as Record<string, unknown> & { frames: Record<string, unknown>[] };
  const guideReply = (face: AiFace, confidence: number): CaptureAiReply<GuideAnswer> => ({ answer: { blurred: false, partsSeen: [], next: null, reason: null, face,
    faceYawDeg: 0, faceConfidence: confidence }, usd: 0.0002, ms: 900 });

  it('2: the parser keeps captureMode, turnEpoch and productShift (they go with the request) and refuses them malformed', () => {
    const frames = MANIFEST.frames.map((f, i) => (i === 2 ? { ...f, turnEpoch: 1, productShift: [0.012, -0.004] } : f));
    const parsed = productCaptureManifestOf({ ...MANIFEST, captureMode: 'turn', frames });
    expect(parsed?.captureMode).toBe('turn');
    expect(parsed?.frames[2]).toMatchObject({ productYaw: 0.42, turnEpoch: 1, productShift: [0.012, -0.004] });
    // What the skeleton request posts is JSON.stringify of the parsed manifest: the fields survive it.
    expect(JSON.parse(JSON.stringify(parsed))).toMatchObject({ captureMode: 'turn', frames: [{}, {}, { turnEpoch: 1, productShift: [0.012, -0.004] }] });
    // Absent stays absent (an older manifest).
    const { captureMode: _mode, ...older } = MANIFEST;
    const plain = productCaptureManifestOf({ ...older, frames: MANIFEST.frames.map(({ turnEpoch: _e, productShift: _s, ...f }) => f) })!;
    expect('captureMode' in plain || 'turnEpoch' in plain.frames[2]! || 'productShift' in plain.frames[2]!).toBe(false);
    for (const mode of ['spin', null, 1, '']) expect(productCaptureManifestOf({ ...MANIFEST, captureMode: mode })).toBeNull();
    for (const bad of [{ turnEpoch: -1 }, { turnEpoch: 1.5 }, { turnEpoch: '1' }, { turnEpoch: null }, { productShift: [0.1] }, { productShift: [0.1, null] },
      { productShift: [0.1, 0.2, 0.3] }, { productShift: '0.1,0.2' }, { productShift: null }]) {
      expect(productCaptureManifestOf({ ...MANIFEST, frames: MANIFEST.frames.map((f, i) => (i === 2 ? { ...f, ...bad } : f)) })).toBeNull();
    }
    // The draft keeps them too (a resume reads the epoch and the choice).
    const draft = parseProductCaptureDraft(JSON.stringify({ ...MANIFEST, captureMode: 'walk', frames, status: 'draft', segments: 1 }));
    expect(draft?.captureMode).toBe('walk');
    expect(draft?.frames[2]?.turnEpoch).toBe(1);
  });

  it('round 2, 5/7: the parser keeps turnPivot and turnUnresolved (they go with the request and the labels) and refuses them malformed', () => {
    const frames = MANIFEST.frames.map((f, i) => {
      if (i === 0) { const { productYaw: _y, ...rest } = f as typeof f & { productYaw?: number }; return { ...rest, turnEpoch: 1, turnPivot: [0.42, -1.3], turnUnresolved: true }; }
      return i === 2 ? { ...f, turnEpoch: 1, productShift: [0.012, -0.004], turnPivot: [0.42, -1.3] } : f;
    });
    const parsed = productCaptureManifestOf({ ...MANIFEST, captureMode: 'both', frames });
    expect(parsed?.frames[0]).toMatchObject({ turnEpoch: 1, turnPivot: [0.42, -1.3], turnUnresolved: true });
    expect(parsed?.frames[2]).toMatchObject({ turnEpoch: 1, turnPivot: [0.42, -1.3] });
    expect('turnUnresolved' in parsed!.frames[2]!).toBe(false);
    // The request posts JSON.stringify of the parsed manifest, with the labels merged in: both keys survive.
    const labelled = manifestWithLabels(parsed!, [{ index: 0, face: 'right', faceConfidence: 0.9 }, { index: 2, face: 'front', faceConfidence: null }]);
    expect(JSON.parse(JSON.stringify(labelled))).toMatchObject({ frames: [{ face: 'right', turnPivot: [0.42, -1.3], turnUnresolved: true }, {},
      { face: 'front', turnPivot: [0.42, -1.3], productShift: [0.012, -0.004] }] });
    // The shared fixture (the server agent's): frame 0 unresolved, frame 2 with its pivot.
    const shared = productCaptureManifestOf(MANIFEST)!;
    expect(shared.frames[0]).toMatchObject({ turnUnresolved: true });
    expect(shared.frames[2]).toMatchObject({ turnPivot: (MANIFEST.frames[2] as { turnPivot: unknown }).turnPivot });
    // Absent stays absent.
    const plain = productCaptureManifestOf({ ...MANIFEST, frames: MANIFEST.frames.map(({ turnPivot: _p, turnUnresolved: _u, ...f }) => f) })!;
    expect(plain.frames.some((f) => 'turnPivot' in f || 'turnUnresolved' in f)).toBe(false);
    const missingCoordinate = Array<number>(2);
    missingCoordinate[0] = 0.2;
    for (const bad of [{ turnUnresolved: false }, { turnUnresolved: null }, { turnUnresolved: 1 }, { turnUnresolved: 'true' }, { turnUnresolved: true }, { turnPivot: [0.1] },
      { turnPivot: missingCoordinate },
      { turnPivot: [0.1, null] }, { turnPivot: [0.1, Number.NaN] }, { turnPivot: [0.1, 0.2, 0.3] }, { turnPivot: '0.1,0.2' }, { turnPivot: null }]) {
      expect(productCaptureManifestOf({ ...MANIFEST, frames: MANIFEST.frames.map((f, i) => (i === 2 ? { ...f, ...bad } : f)) })).toBeNull();
    }
    // The draft keeps them too.
    const draft = parseProductCaptureDraft(JSON.stringify({ ...MANIFEST, frames, status: 'draft', segments: 1 }));
    expect(draft?.frames[0]).toMatchObject({ turnUnresolved: true, turnPivot: [0.42, -1.3] });
  });

  it('round 2 M1: the diagnostics detail keeps file names, dotted code names and versions, and still scrubs hosts', () => {
    for (const kept of ['manifest.json invalid', 'e.response.status is 0', 'version 1.2.3.4', 'v1.2.3.4', 'at xhrPost.ts:34', 'frame 0003.jpg missing',
      'read 002.depth failed', 'Cannot read property e.response.data', 'build 1.2.3', '1.2.3.4.5', 'e.g. a timeout', 'objectCapture.test.tsx']) {
      expect(diagnosticsDetail(kept)).toBe(kept);
    }
    for (const [text, scrubbed] of [
      ['Could not connect to api.renoda.app', 'Could not connect to <host>'],
      ['connect to API.Renoda.App:443/vendor/product-captures failed', 'connect to <host> failed'],
      ['10.0.0.12:3100 refused', '<host> refused'], ['host 192.168.1.20 unreachable', 'host <host> unreachable'],
      ['connect localhost:3100', 'connect <host>'], ['localhost refused', '<host> refused'],
      ['resolve api.internal.corp:8080 failed', 'resolve <host> failed'], ['GET cdn.example.net/x/y.glb', 'GET <host>'],
      ['connect private-host:8080 failed', 'connect <host> failed'], ['GET api.internal.corp/v1/path', 'GET <host>'], ['connect api.zone1:8443', 'connect <host>'],
      ['ai.renoda.com.tr down.', '<host> down.'], ['https://api.renoda.app/x?y=1 down', '<url> down'],
    ] as const) {
      expect(diagnosticsDetail(text)).toBe(scrubbed);
    }
  });

  it('3/7: a capture resumed mid-turn keeps its earlier epoch\'s labels and coverage, and the start choice', () => {
    // The phone stayed at world +z; the product was turned -90° for the second still (its right to the phone).
    const phone = cameraAt(LOCK, 0, 15, 1.3);
    const stills: ResumedStill[] = [
      { index: 0, role: 'view', sharpness: 300, mask: true, transform: transformAt(phone), face: 'front', faceConfidence: null, productYaw: 0, turnEpoch: 0 },
      { index: 1, role: 'view', sharpness: 300, mask: true, transform: transformAt(phone), face: 'right', faceConfidence: null, productYaw: rad(-90), turnEpoch: 0 },
    ];
    const { controller, deps } = setup({ stills, captureMode: 'turn' });
    expect(controller.turnMode).toBe('turn');
    // The resumed session locks the product as it stands now (still turned -90°): a new epoch, its reference not yet set.
    const newLock = turnedBox(LOCK, { yaw: rad(-90), shiftX: 0, shiftZ: 0 });
    controller.onSignals(hostSignals(0, phone, 'turn', { box: newLock, pose: poseFromPosition(phone, newLock), turn: { yaw: 0, shiftX: 0, shiftZ: 0, lost: false, reference: false } }));
    expect(controller.labels.map((l) => l.label)).toEqual([{ face: 'front', confidence: null, source: 'phone' }, { face: 'right', confidence: null, source: 'phone' }]);
    expect(deps.setFrameLabel).not.toHaveBeenCalled();
    expect(controller.coverage.sidesSeen).toEqual(['front', 'right']);
    // The choice is not offered again.
    expect(JSON.stringify(deps.setLine.mock.calls)).not.toMatch(/mode:/);
  });

  it('round 2, 7: a new turn reference replaces the provisional centre used for still labels', async () => {
    const { controller, shoot } = setup({ captureMode: 'turn' });
    const provisional: SignalBox = { ...LOCK, centre: [-1.3, LOCK.centre[1], LOCK.centre[2]] };
    controller.onSignals(hostSignals(0, cameraAt(provisional, 0, 15, 1.3), 'turn', { box: provisional, turnGeneration: 1 }));
    await shoot(hostSignals(0, cameraAt(LOCK, 0, 15, 1.3), 'turn', { turnGeneration: 2 }));
    expect(controller.labels[0]?.label.face).toBe('front');
  });

  it('5: a still whose alignment was refused is posed against the last accepted turn, not the refused one', async () => {
    const guideAi = jest.fn(async () => guideReply('front', 0.7));
    const { controller, shoot, setTurn } = setup({}, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    controller.onAction('choice', { id: 'mode:turn' });
    // The refused alignment's shift puts the product 0.37 m from the phone (under the 0.5 m a side needs); the last
    // accepted turn (none: the lock as it stands) keeps it 1.3 m away.
    setTurn({ yaw: 1.2, accepted: false, shiftX: 0, shiftZ: 1.1 });
    await shoot(hostSignals(0, cameraAt(LOCK, 0, 15, 1.3), 'turn'));
    await flush();
    // Azimuth unknown: the AI's face (0.7) counts alone, at a distance that counts.
    expect(controller.labels[0]!.label).toEqual({ face: 'front', confidence: 0.7, source: 'ai' });
    expect(controller.coverage.sidesSeen).toEqual(['front']);
  });

  it('4: an ambiguous alignment (half a turn away fits as well) leaves the azimuth unknown: the AI\'s face decides', async () => {
    let answer: (reply: CaptureAiReply<GuideAnswer>) => void = () => undefined;
    const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((r) => { answer = r; }));
    const { controller, shoot, setTurn } = setup({}, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    controller.onAction('choice', { id: 'mode:turn' });
    // The host reports it accepted but ambiguous (an older reading would have trusted it): never a known azimuth.
    setTurn({ yaw: rad(-30), accepted: true, ambiguous: true });
    await shoot(hostSignals(0, cameraAt(LOCK, 0, 15, 1.3), 'turn'));
    expect(controller.labels[0]!.label.source).toBe('unknown');
    answer(guideReply('back', 0.75));
    await flush();
    expect(controller.coverage.sidesSeen).toEqual(['back']);
  });

  it('9: a face that comes after the host ended is kept for the request, the screen can wait for it, and a late face moves the coverage on', async () => {
    let answer: (reply: CaptureAiReply<GuideAnswer>) => void = () => undefined;
    const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((r) => { answer = r; }));
    const onProgress = jest.fn();
    const { controller, deps, shoot, tick, setTurn } = setup({}, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi, onProgress } as Partial<GuidedControllerDeps>);
    controller.onAction('choice', { id: 'mode:turn' });
    setTurn({ yaw: rad(-90), accepted: false });
    await shoot(hostSignals(0, cameraAt(LOCK, 0, 15, 1.3), 'turn'));
    expect(controller.labels[0]!.label.face).toBe('unknown');
    // The answer's 4 s run out: the rules decide. Then the host ends ("Bitir"): it takes no label any more.
    tick(GUIDE_WAIT_MS + 1);
    controller.onSignals(hostSignals(0, cameraAt(LOCK, 0, 15, 1.3), 'turn'));
    deps.setFrameLabel.mockImplementation(async () => false);
    let settled = false;
    void controller.settled(10_000).then(() => { settled = true; });
    await flush();
    expect(settled).toBe(false);
    onProgress.mockClear();
    answer(guideReply('right', 0.9));
    await flush();
    expect(settled).toBe(true);
    // The late face changed what is seen: the progress hears of it.
    expect(onProgress).toHaveBeenCalled();
    expect(controller.coverage.sidesSeen).toEqual(['right']);
    // The request carries it.
    expect(controller.frameLabels).toEqual([{ index: 0, face: 'right', faceConfidence: 0.9 }]);
    const manifest = productCaptureManifestOf(MANIFEST)!;
    const labelled = manifestWithLabels(manifest, [{ index: 0, face: 'right', faceConfidence: 0.9 }, { index: 2, face: 'top', faceConfidence: null }, { index: 7, face: 'back', faceConfidence: 0.8 }]);
    expect(labelled.frames[0]).toMatchObject({ face: 'right', faceConfidence: 0.9 });
    // A phone label drops the old confidence; a frame not in the manifest is left out.
    expect(labelled.frames[2]!.face).toBe('top');
    expect('faceConfidence' in labelled.frames[2]!).toBe(false);
    expect(labelled.frames).toHaveLength(manifest.frames.length);
    // Without an AI call out, settled resolves at once.
    await expect(controller.settled(10_000)).resolves.toBeUndefined();
  });

  it('9: a late face that completes the coverage while shooting ends the capture', async () => {
    let answer: (reply: CaptureAiReply<GuideAnswer>) => void = () => undefined;
    const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((r) => { answer = r; }));
    const resumed: ResumedStill[] = (['front', 'right', 'left', 'top'] as const).map((face, index) => (
      { index, role: 'view', sharpness: 300, mask: true, transform: null, face, faceConfidence: 0.9 }));
    const { controller, deps, shoot, tick, setTurn } = setup({ stills: resumed }, { aiImage: async () => ({ uri: 'file:///a.jpg' }), guideAi } as Partial<GuidedControllerDeps>);
    // The back is asked; the vendor turns the product half round (the live turn follows), but the still's own alignment is
    // refused: its azimuth is unknown until the AI names its face.
    expect(controller.currentRequest).toEqual({ side: 'back' });
    setTurn({ yaw: rad(178), accepted: false });
    const phone = cameraAt(turnedBox(LOCK, { yaw: Math.PI, shiftX: 0, shiftZ: 0 }), 180, 15, stepDistance(requestStep({ side: 'back' }), CONFIRMED)!);
    await shoot(hostSignals(Math.PI, phone, 'turn'));
    expect(deps.capture).toHaveBeenCalledTimes(1);
    expect(controller.coverage.missingSides).toEqual(['back']);
    tick(GUIDE_WAIT_MS + 1);
    controller.onSignals(hostSignals(Math.PI, phone, 'turn'));
    expect(deps.end).not.toHaveBeenCalled();
    answer(guideReply('back', 0.9));
    await flush();
    expect(controller.coverage.missingSides).toEqual([]);
    expect(deps.end).toHaveBeenCalledWith('finished');
  });

  /** A static, 180°-symmetric cabinet: after the reference still every alignment (live and the still's) is ambiguous. */
  const AMBIGUOUS_LIVE = { yaw: 0, shiftX: 0, shiftZ: 0, lost: true, reference: true, ambiguous: true };
  const walkRound = async (mode: TurnMode, maxStills: number) => {
    const { controller, deps, shoot, setTurn } = setup();
    if (mode !== 'both') controller.onAction('choice', { id: `mode:${mode}` });
    for (let i = 0; i < maxStills && deps.end.mock.calls.length === 0; i += 1) {
      // The first still is the epoch's reference (yaw 0, accepted); every later one is ambiguous.
      setTurn(i === 0 ? { yaw: 0, accepted: true } : { yaw: Math.PI, accepted: false, ambiguous: true });
      const request = controller.currentRequest;
      const side = 'side' in request ? request.side : 'front';
      const view = SIDE_VIEW[side]!;
      // The vendor walks: the camera stands at the requested side of the box as locked (world azimuth).
      const camera = cameraAt(LOCK, view.azimuth, view.elevation, stepDistance(requestStep(request), CONFIRMED)!);
      await shoot(hostSignals(0, camera, mode, i === 0 ? {} : { turn: AMBIGUOUS_LIVE }));
    }
    return { controller, deps };
  };

  it('follow-up: a static symmetric cabinet walked under "İkisi" gets every side from the world azimuth offline and stops normally', async () => {
    const { controller, deps } = await walkRound('both', 24);
    expect(deps.end).toHaveBeenCalledWith('finished');
    expect(controller.coverage.sidesSeen).toEqual(['front', 'right', 'back', 'left', 'top']);
    expect(controller.coverage.capped).toBe(false);
    expect(controller.coverage.stills).toBeLessThan(12);
    expect(controller.labels.every((l) => l.label.source === 'phone')).toBe(true);
  });

  it('follow-up: the same cabinet in "turn" mode stays unknown after the reference still (the AI\'s face would decide)', async () => {
    const { controller, deps } = await walkRound('turn', 6);
    expect(deps.end).not.toHaveBeenCalledWith('finished');
    expect(controller.coverage.sidesSeen).toEqual(['front']);
    expect(controller.labels.slice(1).every((l) => l.label.source === 'unknown')).toBe(true);
  });

  it('10: the diagnostics detail scrubs bare host names, addresses and localhost, and keeps the plain reasons', () => {
    expect(diagnosticsDetail('Could not connect to api.renoda.app')).toBe('Could not connect to <host>');
    expect(diagnosticsDetail('connect to API.Renoda.App:443/vendor/product-captures failed')).toBe('connect to <host> failed');
    expect(diagnosticsDetail('10.0.0.12:3100 refused')).toBe('<host> refused');
    expect(diagnosticsDetail('connect localhost:3100')).toBe('connect <host>');
    expect(diagnosticsDetail('https://api.renoda.app/x?y=1 down')).toBe('<url> down');
    for (const kept of ['status 0', 'deadline 60000 ms', 'xhr error', 'HTTP 502', 'The network connection was lost.', 'NSURLErrorDomain -1004']) {
      expect(diagnosticsDetail(kept)).toBe(kept);
    }
  });
});

describe('OC-12 §22.5 wave 2 (phone): whose left, a mind at work, this face is done', () => {
  const reply = (face: AiFace, confidence: number, reason: string | null = null): CaptureAiReply<GuideAnswer> => ({ answer: { blurred: false, partsSeen: [], next: null,
    reason, face, faceYawDeg: 0, faceConfidence: confidence }, usd: 0.0002, ms: 900 });
  const AI_IMAGE = async () => ({ uri: 'file:///a.jpg' });
  /** The vendor turned the product until the product-frame azimuth `azimuth` faces the phone (turn and both), or walked there. */
  const sideSignals = (azimuth: number, mode: TurnMode, setTurn: (t: { yaw: number; accepted: boolean } | null) => void) => {
    const step = requestStep({ side: 'front' });
    if (mode === 'walk') {
      setTurn(null);
      return hostSignals(0, cameraAt(LOCK, azimuth, 12, stepDistance(step, CONFIRMED)!), 'walk');
    }
    const yaw = rad(-azimuth);
    setTurn({ yaw, accepted: true });
    return hostSignals(yaw, cameraAt(turnedBox(LOCK, { yaw, shiftX: 0, shiftZ: 0 }), azimuth, 12, stepDistance(step, CONFIRMED)!), mode);
  };
  /** The vendor presses the shutter where the phone stands (the pose need not be the request's), then the stored pause. */
  const press = async (ctx: ReturnType<typeof setup>, s: CaptureSignals) => {
    ctx.controller.onSignals(s); ctx.controller.onAction('shutter');
    await flush();
    ctx.tick(STORED_PAUSE_MS); ctx.controller.onSignals(s);
  };
  const prompts = (log: jest.Mock) => log.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((f) => f.event === 'prompt').map((f) => f.prompt);

  describe('W2.2 whose left', () => {
    it('the turn words in tr and en, and the lines they make', () => {
      for (const [lng, words] of [['tr', ['Ürünü çevir: önü senin soluna baksın', 'Ürünü çevir: önü senin sağına baksın', 'ürünü çevir: önü senin soluna baksın',
        'ürünü çevir: önü senin sağına baksın']], ['en', ['Turn the product: front to your left', 'Turn the product: front to your right',
        'turn the product: front to your left', 'turn the product: front to your right']]] as const) {
        expect([i18n.t('objectCapture.guided.turn.actions.turn_left', { lng }), i18n.t('objectCapture.guided.turn.actions.turn_right', { lng }),
          i18n.t('objectCapture.guided.turn.lower.turn_left', { lng }), i18n.t('objectCapture.guided.turn.lower.turn_right', { lng })]).toEqual(words);
      }
    });

    it('pins the mapping: the prompt "right" (the camera should go right round the product) gives turn_left', () => {
      // The contract names a side as a person in front of the product facing it does. With its front to the vendor's left
      // (turn_left, "önü senin soluna baksın") the product shows its RIGHT side to the camera; a camera that goes right round
      // the product from the front sees that same right side. So both say the same thing from the front half.
      expect(turnAction(null, 'right')).toBe('turn_left');
      expect(turnAction(null, 'left')).toBe('turn_right');
      expect(turnAction('right', 'right')).toBe('turn_left');
      expect(turnAction('left', 'left')).toBe('turn_right');
      expect(turnAction('back', 'right')).toBe('show_back');
      expect(turnAction('front', 'left')).toBe('show_front');
    });

    it.each<[string, number, 'left' | 'right', string, string]>([
      // From the front the guidance says "right" for the right side: turn_left.
      // OC-12 §23 P1b: the quarter turn from the product's yaw (the host's last accepted turn): from the front a quarter turn
      // to the left; with the back to the phone (180°) a quarter turn to the right brings the right side.
      ['the right side from the front', 0, 'right', "Ürünü çeyrek tur sola çevir, sonra 'Çevirdim'e dokun.", "Turn the product a quarter turn to the left, then tap 'Turned it'."],
      // Deviation from "the mapping stays" (reported): just after the back still the camera is at 180°, the guidance's
      // shortest way to the right side is "left", which the old mapping turned into "önü senin sağına baksın": that end
      // state shows the LEFT side. The side asked chooses the words.
      ['the right side from the back', 180, 'left', "Ürünü çeyrek tur sağa çevir, sonra 'Çevirdim'e dokun.", "Turn the product a quarter turn to the right, then tap 'Turned it'."],
    ])('turn mode: %s', async (_name, yawDeg, prompt, line, english) => {
      for (const [lng, expected] of [['tr', line], ['en', english]] as const) {
        await i18n.changeLanguage(lng);
        const { controller, deps, lines } = setup();
        controller.onAction('choice', { id: 'mode:turn' });
        const camera = cameraAt(LOCK, 0, 10, stepDistance(requestStep({ side: 'right' }), CONFIRMED)!);
        const signals = hostSignals(rad(yawDeg), camera, 'turn');
        controller.onSignals(signals);
        while (!('side' in controller.currentRequest && controller.currentRequest.side === 'right')) { controller.onAction('notShot'); controller.onSignals(signals); }
        controller.onSignals(signals);
        expect(prompts(deps.log).at(-1)).toBe(prompt);
        expect(lines().at(-1)).toBe(expected);
      }
    });

    it('§23 P1.2: the top is asked from any side (no turn): only the phone\'s height', async () => {
      // All four sides skipped: the top is next. The product stands with its left side to the phone (azimuth -90): the
      // top needs no azimuth, so nothing asks to turn it; the phone goes up.
      for (const [mode, expected] of [['turn', 'Üst görünmedi: telefonu yükselt'], ['both', 'Üst görünmedi: telefonu yükselt']] as const) {
        const { controller, deps, lines } = setup();
        controller.onAction('choice', { id: `mode:${mode}` });
        const camera = cameraAt(LOCK, 0, 10, stepDistance(requestStep({ side: 'top' }), CONFIRMED)!);
        const signals = hostSignals(rad(90), camera, mode);
        controller.onSignals(signals);
        while (!('side' in controller.currentRequest && controller.currentRequest.side === 'top')) { controller.onAction('notShot'); controller.onSignals(signals); }
        controller.onSignals(signals);
        expect(turnAction('top', 'right')).toBe('show_front');
        expect(prompts(deps.log).at(-1)).toBe('higher');
        expect(lines().at(-1)).toBe(expected);
      }
    });

    it('for the owner: the opening\'s three-quarter (-45°) under "İkisi" still goes by the prompt and names a 90° end state', async () => {
      const { controller, shoot, lines, setTurn } = setup({ templateConfirmed: false });
      await shoot(sideSignals(0, 'both', setTurn));
      expect(controller.currentRequest).toEqual({ opening: 'three_quarter' });
      controller.onSignals(sideSignals(0, 'both', setTurn));
      expect(lines().at(-1)).toBe('Sol ön çapraz henüz yok; ürünü çevir: önü senin sağına baksın');
    });

    it('the left side from the front, a retake and "İkisi" read well', async () => {
      const { controller, lines } = setup();
      controller.onAction('choice', { id: 'mode:turn' });
      const camera = cameraAt(LOCK, 0, 10, stepDistance(requestStep({ side: 'left' }), CONFIRMED)!);
      controller.onSignals(hostSignals(0, camera, 'turn'));
      while (!('side' in controller.currentRequest && controller.currentRequest.side === 'left')) { controller.onAction('notShot'); controller.onSignals(hostSignals(0, camera, 'turn')); }
      controller.onSignals(hostSignals(0, camera, 'turn'));
      expect(lines().at(-1)).toBe("Ürünü çeyrek tur sağa çevir, sonra 'Çevirdim'e dokun.");
      const both = setup();
      both.controller.onAction('choice', { id: 'mode:both' });
      both.controller.onSignals(hostSignals(0, camera, 'both'));
      while (!('side' in both.controller.currentRequest && both.controller.currentRequest.side === 'left')) { both.controller.onAction('notShot'); both.controller.onSignals(hostSignals(0, camera, 'both')); }
      both.controller.onSignals(hostSignals(0, camera, 'both'));
      expect(both.lines().at(-1)).toBe('Ürünü çevir: önü senin sağına baksın (sol yanı henüz yok)');
      // A side not missing (one more view): the reason first, then the words, one colon only.
      expect(i18n.t('objectCapture.guided.turn.reasonLine', { reason: i18n.t('objectCapture.guided.why.more'), action: i18n.t('objectCapture.guided.turn.lower.turn_left') }))
        .toBe('Ölçü için bir görünüm daha; ürünü çevir: önü senin soluna baksın');
    });
  });

  describe('W2.3 a mind at work', () => {
    it('while the guide call is out the line says the AI is looking (tr, en); the 4 s wait is unchanged', async () => {
      expect(GUIDE_WAIT_MS).toBe(4000);
      for (const [lng, looking] of [['tr', 'Yapay zekâ bakıyor…'], ['en', 'The AI is looking…']] as const) {
        await i18n.changeLanguage(lng);
        const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>(() => undefined));
        const { controller, deps, shoot, tick, lines, setTurn } = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
        controller.onAction('choice', { id: 'mode:turn' });
        const front = sideSignals(0, 'turn', setTurn);
        await shoot(front);
        expect(guideAi).toHaveBeenCalledTimes(1);
        expect(lines().at(-1)).toBe(looking);
        tick(1000); controller.onSignals(front);
        expect(lines().at(-1)).toBe(looking);
        // The shutter waits meanwhile.
        const captures = deps.capture.mock.calls.length;
        tick(HOLD_MS); controller.onSignals(front); tick(HOLD_MS); controller.onSignals(front);
        expect(deps.capture).toHaveBeenCalledTimes(captures);
        // Its time runs out: nothing new, the guidance speaks again.
        tick(GUIDE_WAIT_MS); controller.onSignals(front);
        expect(lines().at(-1)).not.toBe(looking);
        expect(lines().at(-1)).not.toMatch(/Gördüğüm|I see/);
      }
    });

    it('a failed call shows nothing new (the offline rules stand); a late answer neither', async () => {
      let fail: (error: unknown) => void = () => undefined;
      const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((_, reject) => { fail = reject; }));
      const { controller, shoot, tick, lines, setTurn } = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      controller.onAction('choice', { id: 'mode:turn' });
      const front = sideSignals(0, 'turn', setTurn);
      await shoot(front);
      expect(lines().at(-1)).toBe('Yapay zekâ bakıyor…');
      fail(Object.assign(new Error('timeout'), { code: 'TIMEOUT' }));
      await flush();
      tick(100); controller.onSignals(front);
      expect(lines().at(-1)).not.toMatch(/Yapay zekâ|Gördüğüm|zaten var/);

      let late: (r: CaptureAiReply<GuideAnswer>) => void = () => undefined;
      const slow = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((r) => { late = r; }));
      const second = setup({}, { aiImage: AI_IMAGE, guideAi: slow } as Partial<GuidedControllerDeps>);
      second.controller.onAction('choice', { id: 'mode:turn' });
      const s = sideSignals(0, 'turn', second.setTurn);
      await second.shoot(s);
      second.tick(GUIDE_WAIT_MS + 1); second.controller.onSignals(s);
      late(reply('front', 0.9));
      await flush();
      second.controller.onSignals(s);
      expect(second.lines().some((l) => /Gördüğüm|zaten var/.test(l))).toBe(false);
      // The late face still labels the still (flow v3 review 9).
      expect(second.controller.labels[0]!.label).toEqual({ face: 'front', confidence: 0.9, source: 'ai' });
    });

    it('after an answer in time: the face, its confidence and the next side in closed words, never the model\'s reason; then the guidance', async () => {
      for (const [lng, expected] of [['tr', 'Gördüğüm: sol yan · Sırada: ön'], ['en', 'I see: the left side · Next: the front']] as const) {
        await i18n.changeLanguage(lng);
        const guideAi = jest.fn(async () => reply('left', 0.85, 'The left armrest is clearly visible from this angle.'));
        const ctx = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
        const { controller, tick, lines, setTurn } = ctx;
        controller.onAction('choice', { id: 'mode:turn' });
        const left = sideSignals(-90, 'turn', setTurn);
        await press(ctx, left);
        // P1 follow-up 1: the left shot while the front was asked, far from the front's target, is no miss: the front stays.
        expect(controller.currentRequest).toEqual({ side: 'front' });
        expect(lines().at(-1)).toBe(expected);
        expect(lines().some((l) => l.includes('armrest'))).toBe(false);
        // It stays AI_SEEN_LINE_MS from the answer, then the turn line for the front.
        tick(AI_SEEN_LINE_MS); controller.onSignals(left);
        expect(lines().at(-1)).not.toBe(expected);
        // P1b: the product shows its left side (the host's turn, +90°): a quarter turn to the left brings the front back.
        expect(lines().at(-1)).toBe(lng === 'tr' ? "Ürünü çeyrek tur sola çevir, sonra 'Çevirdim'e dokun." : "Turn the product a quarter turn to the left, then tap 'Turned it'.");
      }
    });

    it('an unknown face (or one under 0.6) says "emin değilim"', async () => {
      for (const [face, confidence] of [['unknown', 0], ['right', 0.5]] as const) {
        const guideAi = jest.fn(async () => reply(face, confidence));
        const { controller, shoot, lines, setTurn } = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
        controller.onAction('choice', { id: 'mode:turn' });
        await shoot(sideSignals(0, 'turn', setTurn));
        const next = 'side' in controller.currentRequest ? controller.currentRequest.side : null;
        expect(next).toBe('right');
        expect(lines().at(-1)).toBe('Gördüğüm: emin değilim · Sırada: sağ yan');
      }
      await i18n.changeLanguage('en');
      expect(i18n.t('objectCapture.guided.ai.unsure', { next: i18n.t('objectCapture.guided.ai.next.right') })).toBe('I see: not sure · Next: the right side');
      expect(i18n.t('objectCapture.guided.ai.next.part', { part: i18n.t('objectCapture.guided.roles.seat') })).toBe('a close-up of the seat');
      await i18n.changeLanguage('tr');
      expect(i18n.t('objectCapture.guided.ai.next.part', { part: i18n.t('objectCapture.guided.roles.seat') })).toBe('oturak yakın planı');
    });

    it('a blurred answer keeps "biraz daha sabit tut", not the AI line', async () => {
      const guideAi = jest.fn(async () => ({ ...reply('front', 0.9), answer: { ...reply('front', 0.9).answer, blurred: true } }));
      const { controller, shoot, lines, setTurn } = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      controller.onAction('choice', { id: 'mode:turn' });
      await shoot(sideSignals(0, 'turn', setTurn));
      expect(lines().at(-1)).toBe('Bulanık çıktı; biraz daha sabit tut');
    });
  });

  describe('W2.4 this face is done', () => {
    /** Shoots the product-frame azimuths in order, the AI naming each face (0.9). */
    const run = async (mode: TurnMode, shots: [number, AiFace][], start: Partial<GuidedStart> = {}) => {
      const answers = shots.map(([, face]) => reply(face, 0.9));
      const guideAi = jest.fn(async () => answers.shift()!);
      const ctx = setup(start, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      ctx.controller.onAction('choice', { id: `mode:${mode}` });
      for (const [azimuth] of shots) { await press(ctx, sideSignals(azimuth, mode, ctx.setTurn)); ctx.tick(AI_SEEN_LINE_MS); }
      return ctx;
    };

    it('turn mode: the face again, then the turn (W2.2 words) that brings the next missing side', async () => {
      // Front, left, then the left again (against a wall: no back): the right side is next.
      const { controller, lines } = await run('turn', [[0, 'front'], [-90, 'left'], [-90, 'left']], { againstWall: true });
      // P1 follow-up 1: the left shot while the right was asked (far from its target) is no miss: the right stays asked.
      expect(controller.currentRequest).toEqual({ side: 'right' });
      // The repeat line still comes when the next request is a missing horizontal side (the front again, the right next).
      const again = await run('turn', [[0, 'front'], [0, 'front']], { againstWall: true });
      expect(again.lines()).toContain('Önü zaten var; ürünü çevir: önü senin soluna baksın');
      // The first answers said what they saw.
      expect(lines()).toContain('Gördüğüm: ön · Sırada: sağ yan');
      expect(lines()).toContain('Gördüğüm: sol yan · Sırada: sağ yan');
      await i18n.changeLanguage('en');
      const english = await run('turn', [[0, 'front'], [0, 'front']], { againstWall: true });
      expect(english.lines()).toContain('Front already in; turn the product: front to your left');
    });

    it('turn mode: the front again with the right side next; the back next by what faces the phone', async () => {
      // P1 follow-up 1: the front shot while the right was asked (far from its target) is no miss: the right stays asked,
      // and the front again says the face is done and the turn that brings the right side.
      const { lines } = await run('turn', [[0, 'front'], [0, 'front']]);
      expect(lines()).toContain('Önü zaten var; ürünü çevir: önü senin soluna baksın');
      const back = await run('turn', [[0, 'front'], [0, 'front'], [0, 'front']]);
      expect(back.controller.currentRequest).toEqual({ side: 'right' });
      expect(back.lines()).toContain("Ürünü çeyrek tur sola çevir, sonra 'Çevirdim'e dokun.");
    });

    it('wave 2 review (I3): nothing horizontal missing (the top next): the "Gördüğüm" line, never a bare "zaten var"', async () => {
      const { controller, lines } = await run('turn', [[0, 'front'], [90, 'right'], [-90, 'left']], { againstWall: true });
      expect(controller.currentRequest).toEqual({ side: 'top' });
      expect(lines().at(-1)).toBe('Gördüğüm: sol yan · Sırada: üst');
      expect(lines().some((l) => l.includes('zaten var'))).toBe(false);
    });

    it('wave 2 review (I3): the top again is never "Üstü zaten var"', async () => {
      // The front, then the top twice (the AI sure each time); the right side is still missing.
      const { controller, lines } = await run('turn', [[0, 'front'], [0, 'top'], [0, 'top']]);
      expect(controller.coverage.sidesSeen).toContain('top');
      expect(controller.coverage.missingSides).toContain('right');
      expect(lines().some((l) => l.includes('zaten var'))).toBe(false);
      // P1 follow-up 1: the top shot while the right was asked is no miss for the right: the right stays next.
      expect(lines()).toContain('Gördüğüm: üst · Sırada: sağ yan');
    });

    it('"İkisi": the turn only (OC-37)', async () => {
      const { lines } = await run('both', [[0, 'front'], [0, 'front']]);
      // P1 follow-up 1: the right stays asked (the front shot for it was far from its target).
      expect(lines()).toContain('Önü zaten var; ürünü çevir: önü senin soluna baksın');
    });

    it('wave 2 review (I3): walk mode has no repeat line (nor any AI line), in tr and en', async () => {
      for (const lng of ['tr', 'en'] as const) {
        await i18n.changeLanguage(lng);
        const { controller, lines } = await run('walk', [[0, 'front'], [0, 'front']]);
        // P1 follow-up 1: the front shot while the right was asked is no miss: the right stays asked.
        expect(controller.currentRequest).toEqual({ side: 'right' });
        expect(lines().some((l) => /zaten var|already in|Gördüğüm|I see|Yapay zekâ|The AI is/.test(l))).toBe(false);
      }
    });

    it('the new sentences are in both languages', () => {
      const keys = (o: object, prefix = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${prefix}${k}.`) : [`${prefix}${k}`]));
      type Guided = { objectCapture: { guided: { ai: object } } };
      expect(keys((tr as unknown as Guided).objectCapture.guided.ai).sort()).toEqual(keys((en as unknown as Guided).objectCapture.guided.ai).sort());
    });
  });

  describe('wave 2 review fixes (§22.5: I2, I3, M2)', () => {
    /** A deferred guide call per still: `answer(face)` answers the oldest one still out (0.9). */
    const deferred = () => {
      const out: ((r: CaptureAiReply<GuideAnswer>) => void)[] = [];
      const guideAi = jest.fn(() => new Promise<CaptureAiReply<GuideAnswer>>((r) => { out.push(r); }));
      return { guideAi, answer: (face: AiFace) => out.shift()!(reply(face, 0.9)), pending: () => out.length };
    };
    const AI_WORDS = /Yapay zekâ|Gördüğüm|zaten var|The AI is|I see|already in/;

    it('I2: walk mode gives exactly the lines and prompt keys it gave before wave 2 (a call out, answers in time, repeated faces)', async () => {
      // Pinned from the controller at 1b83592f^ (before wave 2) running this same sequence.
      const { guideAi, answer } = deferred();
      const ctx = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      const { controller, deps, tick, lines, setTurn, setCamera } = ctx;
      setTurn(null);
      controller.onAction('choice', { id: 'mode:walk' });
      const at = (azimuth: number) => { const camera = cameraAt(LOCK, azimuth, 12, 1.3); setCamera(camera); return hostSignals(0, camera, 'walk'); };
      for (const [azimuth, face] of [[0, 'front'], [0, 'front'], [-90, 'left'], [-90, 'left'], [90, 'right']] as [number, AiFace][]) {
        const s = at(azimuth);
        controller.onSignals(s); controller.onAction('shutter');
        await flush();
        tick(100); controller.onSignals(s);
        tick(STORED_PAUSE_MS); controller.onSignals(s);
        tick(1000); controller.onSignals(s);
        answer(face);
        await flush();
        controller.onSignals(s);
        tick(1000); controller.onSignals(s);
        tick(3000); controller.onSignals(at(azimuth + 30));
      }
      expect(guideAi).toHaveBeenCalledTimes(5);
      // §23 P1.4 changed the sequence on purpose (pinned again from this controller): the right side, shot once without
      // adding coverage (the front again), goes after the fresh left; the left again after the back's request makes the
      // fresh top next. Still no AI line in walk mode.
      // P1 follow-up 1 changed it again: a still shot away from the request's target is no miss, so the requests are not
      // reordered by those presses.
      expect(lines()).toEqual([
        'Ön henüz yok: kıpırdama', 'Kaydedildi', 'Sağ yan henüz yok: sağa doğru yürü', 'Kaydedildi', 'Sağ yan henüz yok: sağa doğru yürü',
        'Kaydedildi', 'Arka görünmedi: sola doğru yürü', 'Kaydedildi', 'Arka görünmedi: sola doğru yürü', 'Arka görünmedi: sağa doğru yürü',
        'Kaydedildi', 'Arka görünmedi: sağa doğru yürü',
      ]);
      expect(prompts(deps.log)).toEqual(['hold', 'stored', 'right', 'stored', 'right', 'stored', 'left', 'stored', 'left', 'right', 'stored', 'right']);
    });

    it('I2: "Kaydedildi" first, then "Yapay zekâ bakıyor…" (turn mode)', async () => {
      const { guideAi } = deferred();
      const { controller, tick, lines, setTurn } = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      controller.onAction('choice', { id: 'mode:turn' });
      const front = sideSignals(0, 'turn', setTurn);
      controller.onSignals(front); controller.onAction('shutter');
      await flush();
      expect(guideAi).toHaveBeenCalledTimes(1);
      expect(lines().at(-1)).not.toBe('Yapay zekâ bakıyor…');
      tick(100); controller.onSignals(front);
      expect(lines().at(-1)).toBe('Kaydedildi');
      tick(STORED_PAUSE_MS); controller.onSignals(front);
      expect(lines().at(-1)).toBe('Yapay zekâ bakıyor…');
    });

    it('I2: an answer during the stored pause waits for "Kaydedildi" to end, then says what it saw', async () => {
      const { guideAi, answer } = deferred();
      const { controller, tick, lines, setTurn } = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      controller.onAction('choice', { id: 'mode:turn' });
      const front = sideSignals(0, 'turn', setTurn);
      controller.onSignals(front); controller.onAction('shutter');
      await flush();
      tick(100); controller.onSignals(front);
      expect(lines().at(-1)).toBe('Kaydedildi');
      answer('front');
      await flush();
      tick(100); controller.onSignals(front);
      expect(lines().at(-1)).toBe('Kaydedildi');
      tick(STORED_PAUSE_MS); controller.onSignals(front);
      expect(lines().at(-1)).toBe('Gördüğüm: ön · Sırada: sağ yan');
    });

    it('I2: never over a tracking or light prompt; the answer\'s line comes back while its time lasts', async () => {
      const { guideAi, answer } = deferred();
      const { controller, tick, lines, setTurn } = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      controller.onAction('choice', { id: 'mode:turn' });
      const front = sideSignals(0, 'turn', setTurn);
      controller.onSignals(front); controller.onAction('shutter');
      await flush();
      tick(STORED_PAUSE_MS); controller.onSignals(front);
      expect(lines().at(-1)).toBe('Yapay zekâ bakıyor…');
      tick(200); controller.onSignals({ ...front, tracking: 'limited', trackingReason: 'insufficient_features' });
      expect(lines().at(-1)).toBe('Sağ yan henüz yok: telefonu yavaşça gezdir');
      answer('front');
      await flush();
      expect(lines().at(-1)).toBe('Sağ yan henüz yok: telefonu yavaşça gezdir');
      tick(200); controller.onSignals({ ...front, ambientIntensity: 50 });
      expect(lines().at(-1)).toMatch(/ışık yetersiz$/);
      tick(200); controller.onSignals(front);
      expect(lines().at(-1)).toBe('Gördüğüm: ön · Sırada: sağ yan');
    });

    it('I2: a host that does not track the turn walks under "İkisi" and "turn": no AI line', async () => {
      for (const mode of ['both', 'turn'] as const) {
        const { guideAi, answer } = deferred();
        const ctx = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
        ctx.controller.onAction('choice', { id: `mode:${mode}` });
        ctx.setTurn(null);
        const s = hostSignals(0, cameraAt(LOCK, 0, 12, stepDistance(requestStep({ side: 'front' }), CONFIRMED)!), null);
        await press(ctx, s);
        ctx.tick(1000); ctx.controller.onSignals(s);
        answer('front');
        await flush();
        ctx.controller.onSignals(s);
        // The front again (I3: before the fix, "Önü zaten var; sağa doğru yürü" from the face's nominal azimuth).
        ctx.tick(AI_SEEN_LINE_MS);
        await press(ctx, s);
        answer('front');
        await flush();
        ctx.controller.onSignals(s);
        expect(guideAi).toHaveBeenCalledTimes(2);
        expect(ctx.lines().some((l) => AI_WORDS.test(l))).toBe(false);
      }
    });

    it('M2: a manual press while the call is out: the earlier still\'s answer shows no line (nor "zaten var" for the still just taken)', async () => {
      const { guideAi, answer, pending } = deferred();
      const ctx = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      const { controller, tick, lines, setTurn } = ctx;
      controller.onAction('choice', { id: 'mode:turn' });
      await press(ctx, sideSignals(0, 'turn', setTurn));
      answer('front');
      await flush();
      tick(AI_SEEN_LINE_MS);
      // A: asked for the right side, shot with the left side to the phone; its call is out.
      expect(controller.currentRequest).toEqual({ side: 'right' });
      const left = sideSignals(-90, 'turn', setTurn);
      await press(ctx, left);
      expect(pending()).toBe(1);
      // B: the vendor presses again at once, at the same pose (no call: A's is out).
      await press(ctx, left);
      expect(guideAi).toHaveBeenCalledTimes(2);
      const before = lines().length;
      // A's answer comes within its 4 s: the left side, which B (labelled by its pose) shows too.
      answer('left');
      await flush();
      tick(100); controller.onSignals(left);
      tick(100); controller.onSignals(left);
      const after = lines().slice(before);
      expect(after.length).toBeGreaterThan(0);
      expect(after.some((l) => /Gördüğüm|zaten var/.test(l))).toBe(false);
      expect(controller.labels[1]!.label).toEqual({ face: 'left', confidence: 0.9, source: 'ai' });
    });

    it('I3: "İkisi" names no walk direction: the turn only, from any pose (OC-37)', async () => {
      // The front twice under "İkisi" (the AI sure), the second press from the front-right corner (live pose 45).
      const { guideAi, answer } = deferred();
      const ctx = setup({}, { aiImage: AI_IMAGE, guideAi } as Partial<GuidedControllerDeps>);
      ctx.controller.onAction('choice', { id: 'mode:both' });
      await press(ctx, sideSignals(0, 'both', ctx.setTurn));
      answer('front'); await flush(); ctx.tick(AI_SEEN_LINE_MS);
      const s = sideSignals(45, 'both', ctx.setTurn);
      await press(ctx, s);
      answer('front'); await flush();
      ctx.controller.onSignals(s);
      expect(ctx.controller.currentRequest).toEqual({ side: 'back' });
      expect(ctx.lines().at(-1)).toBe('Önü zaten var; ürünü bize arkasını dönecek kadar çevir');
      expect(ctx.lines().some((l) => /yürü/.test(l) && /zaten var/.test(l))).toBe(false);
    });
  });
});
