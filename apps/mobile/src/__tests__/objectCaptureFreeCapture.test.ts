import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import i18n from '../i18n';
import { missingPhotoSlots } from '@keyif/scene-schema';
import type { GuideAnswer, RecogniseAnswer } from '../objectCapture/captureAi';
import { poseFromPosition } from '../objectCapture/coverage';
import {
  gatesOf, HOLD_MS, lookDifference, LOOK_NEW, LOOK_STILL, NO_PROBLEM, parseSignals, problemOf, PROBLEM_CLEAR_MS, PROBLEM_MIN_SHOWN_MS, PROBLEM_SHOW_MS, settleProblem,
  sharpnessFloor, shutter, SHUTTER_START, STORED_PAUSE_MS, type CaptureSignals, type ProblemState, type SignalBox, type TurnMode,
} from '../objectCapture/guidance';
import {
  BLURRED_LINE_MS, GuidedController, MAX_AUTO_FAILURES, MAX_AUTO_PER_VIEW, MAX_AUTO_STILLS, MAX_GUIDE_CALLS, PRODUCT_SETTLE_MS, STILL_FAILED_LINE_MS, turnedBox, UNKNOWN_TURN_GAP_MS,
  VIEW_ANSWER_MIN_MS, VIEW_QUESTION_MS, type GuidedControllerDeps, type GuidedStart,
} from '../objectCapture/guidedController';

/**
 * OC-40 (docs/tasks/capture/OC-40-free-capture.md §2-4): the capture that follows the vendor. Photos in any order, a turn
 * nobody can follow, no line without a real problem, and an end whenever the vendor likes.
 */
const LOCK: SignalBox = { centre: [0.2, 0.48, -1.3], size: { width: 0.74, depth: 0.78, height: 0.96 }, yaw: 0, floorY: 0, source: 'confirmed' };
const rad = (d: number) => (d * Math.PI) / 180;
/** Where the camera is, seen from a box: its azimuth, elevation (degrees) and distance (m). */
function cameraAt(azimuth: number, elevation = 12, distance = 1.4, box = LOCK): [number, number, number] {
  const flat = distance * Math.cos(rad(elevation)), at = rad(azimuth) + box.yaw;
  return [box.centre[0] + flat * Math.sin(at), box.centre[1] + distance * Math.sin(rad(elevation)), box.centre[2] + flat * Math.cos(at)];
}
type Scene = { camera?: [number, number, number]; yaw?: number; mode?: TurnMode | null; lost?: boolean; ambiguous?: boolean; patch?: Partial<CaptureSignals> };
/** What the phone sends for a scene: the product turned by `yaw` (degrees) in front of the camera. */
function signals({ camera = cameraAt(0), yaw = 0, mode = 'both', lost = false, ambiguous = false, patch = {} }: Scene): CaptureSignals {
  const box = turnedBox(LOCK, { yaw: rad(yaw), shiftX: 0, shiftZ: 0 });
  return { tracking: 'normal', trackingReason: null, angularRate: 4, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.02, exposureOffsetEV: 0,
    floorFound: true, productPicked: true, capturing: false, frameCount: 0, box, camera, pose: poseFromPosition(camera, box), aim: { pitch: 3, yaw: 3 }, maskCoverage: 0.3,
    maskMargin: 0.08, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, measure: 'confirmed', measuredSize: null, timestamp: 0, segment: 0, turnMode: mode,
    turn: mode && mode !== 'walk' ? { yaw: rad(yaw), shiftX: 0, shiftZ: 0, lost, reference: true, ...(ambiguous ? { ambiguous: true } : {}) } : null, ...patch };
}
const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); };
const STEP = 250;

function setup(start: Partial<GuidedStart> = {}, extra: Partial<GuidedControllerDeps> = {}) {
  let now = 10_000, index = start.stills?.length ?? 0;
  let scene: Scene = {};
  let sharpness = 400, fail: string | null = null;
  const requests: { target: string; role: string; auto: boolean }[] = [];
  const lines: { line: string; progress: string; choices: string[]; notShot: boolean }[] = [];
  const recorded: { event: string; fields: Record<string, unknown> }[] = [];
  const deps: GuidedControllerDeps = {
    t: (key, options) => i18n.t(key, options), hints: {}, now: () => now,
    setLine: (line, progress, notShot, choices) => { lines.push({ line, progress, choices: choices.map((c) => c.id), notShot }); },
    capture: async (request) => {
      requests.push(request);
      if (fail) throw Object.assign(new Error('x'), { code: fail });
      const at = scene.camera ?? cameraAt(0);
      return { index: index++, sharpness, mask: true, maskMargin: 0.08, depth: true, measuredSize: null, target: request.target, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...at, 1],
        turn: (scene.mode ?? 'both') === 'walk' ? null : { yaw: rad(scene.yaw ?? 0), shiftX: 0, shiftZ: 0, rms: 0.008, inliers: 0.9, iterations: 9, accepted: !scene.lost, ...(scene.ambiguous ? { ambiguous: true } : {}) } };
    },
    record: (event, fields) => { recorded.push({ event, fields }); },
    setTemplate: async () => true, setNoTemplate: async () => true, setTurnMode: jest.fn(async () => true), setFrameLabel: jest.fn(async () => true), ...extra,
  };
  const controller = new GuidedController({ templateId: 'armchair', templateConfirmed: true, againstWall: false, bottomVisible: false, sizeConfirmed: true, ...start }, deps);
  /** The scene held for `ms`, with the phone's signals coming as they do. */
  const hold = async (next: Scene, ms: number) => {
    scene = next;
    for (let gone = 0; gone < ms; gone += STEP) {
      now += STEP;
      controller.onSignals({ ...signals(next), timestamp: now / 1000 });
      await flush();
    }
  };
  const views = () => [...controller.views.values()];
  return { controller, deps, requests, lines, recorded, hold, views, last: () => lines.at(-1)!, setSharpness: (v: number) => { sharpness = v; }, setFail: (code: string | null) => { fail = code; },
    advance: (ms: number) => { now += ms; } };
}
/** Enough for the product to rest, the hold, the photo and the pause after it. */
const ONE = PRODUCT_SETTLE_MS + HOLD_MS + STORED_PAUSE_MS + 3 * STEP;

beforeEach(async () => { await i18n.changeLanguage('tr'); });

describe('free order', () => {
  it('photographs in an order no plan expects: the back first, then a side, the top, the front', async () => {
    const t = setup();
    await t.hold({ camera: cameraAt(180) }, ONE);
    await t.hold({ camera: cameraAt(-90) }, ONE);
    await t.hold({ camera: cameraAt(-60, 60) }, ONE);
    await t.hold({ camera: cameraAt(0) }, ONE);
    await t.hold({ camera: cameraAt(135) }, ONE);
    expect(t.views()).toEqual(['BACK', 'SIDE_LEFT', 'TOP', 'FRONT', 'BACK_DIAGONAL_RIGHT']);
    expect(t.requests.every((r) => r.auto)).toBe(true);
    expect(t.lines.every((l) => l.line === '' && !l.notShot)).toBe(true);
  });

  it('a product turned in front of a phone that stays gives the same, by what faces the phone', async () => {
    const t = setup();
    for (const yaw of [0, -90, 180, 45]) await t.hold({ yaw }, ONE);
    expect(t.views()).toEqual(['FRONT', 'SIDE_RIGHT', 'BACK', 'DIAGONAL_LEFT']);
  });

  it('takes no pile of near-duplicates: the same place gives one photo, and one view at most two', async () => {
    const t = setup();
    await t.hold({ camera: cameraAt(0) }, 20_000);
    expect(t.requests).toHaveLength(1);
    await t.hold({ camera: cameraAt(8) }, 5000);
    expect(t.requests).toHaveLength(1);
    for (const distance of [2, 2.9, 4.1]) await t.hold({ camera: cameraAt(0, 12, distance) }, ONE);
    expect(t.requests).toHaveLength(MAX_AUTO_PER_VIEW);
  });

  it('"Deklanşör" always takes one: the same view again, a bad frame, before the product is found', async () => {
    const t = setup();
    await t.hold({}, ONE);
    await t.hold({ patch: { sharpness: 5, angularRate: 50, maskMargin: 0 } }, STEP);
    t.controller.onAction('shutter');
    await flush();
    expect(t.requests.map((r) => r.auto)).toEqual([true, false]);
    const early = setup({ sizeConfirmed: false });
    await early.hold({ patch: { box: null, pose: null, productPicked: false, measure: 'none' } }, STEP);
    early.controller.onAction('shutter');
    await flush();
    expect(early.requests).toEqual([{ target: 'manual', role: 'view', part: null, auto: false }]);
    // The AR measure lines wait for "Doğru" (as the host does).
    const measuring = setup({ sizeConfirmed: false });
    await measuring.hold({ patch: { measure: 'measuring' } }, 3000);
    measuring.controller.onAction('shutter');
    await flush();
    expect(measuring.requests).toEqual([]);
  });

  it('a press near the product, which then fills the frame, is a close detail; nothing else is one', async () => {
    const t = setup();
    await t.hold({ camera: cameraAt(30, 10, 0.75), patch: { maskMargin: 0 } }, 3000);
    expect(t.requests).toEqual([]);
    expect(t.last().line).toBe('');
    t.controller.onAction('shutter');
    await flush();
    expect(t.requests[0]).toMatchObject({ target: 'closeup_detail', role: 'closeup' });
    expect(t.views()).toEqual(['CLOSEUP']);
  });

  it('a plain, matt product (never at the absolute sharpness) is photographed all the same', async () => {
    const t = setup();
    t.setSharpness(38);
    await t.hold({ patch: { sharpness: 40 } }, ONE);
    expect(t.requests).toHaveLength(1);
    expect(t.controller.taken.has('FRONT')).toBe(true);
    expect(t.last().line).toBe('');
  });

  it('waits while hands turn the product, but a restless picture never holds it for good', async () => {
    const t = setup();
    for (let i = 0; i < 8; i += 1) await t.hold({ yaw: i * 10 }, STEP);
    expect(t.requests).toHaveLength(0);
    const restless = setup();
    for (let i = 0; i < 32; i += 1) await restless.hold({ patch: { maskCoverage: i % 2 ? 0.2 : 0.3 } }, STEP);
    expect(restless.requests).toHaveLength(1);
  });

  it('stops by itself at its bound; blurred photos do not pile up', async () => {
    const t = setup({ stills: Array.from({ length: MAX_AUTO_STILLS }, (_u, i) => ({ index: i, role: 'view' as const, sharpness: 300, mask: true, transform: null, view: 'FRONT' as const })) });
    await t.hold({ camera: cameraAt(90) }, 5000);
    expect(t.requests).toHaveLength(0);
    const blurred = setup();
    blurred.setSharpness(3);
    await blurred.hold({}, 12_000);
    expect(blurred.requests.length).toBeLessThanOrEqual(Math.ceil(12_000 / BLURRED_LINE_MS));
    expect(blurred.lines.some((l) => l.line === 'Son fotoğraf bulanık çıktı. İstersen yeniden çek.')).toBe(true);
    expect(blurred.controller.taken.size).toBe(0);
  });
});

describe('a turn that is never detected', () => {
  const look = (seed: number) => Array.from({ length: 64 }, (_u, i) => 120 + 80 * Math.sin(i * (1 + seed) * 0.7));
  it('goes on: every time the product looks different a photo is taken, and none gets a guessed side', async () => {
    const t = setup();
    await t.hold({ patch: { look: look(0) } }, ONE);
    for (const seed of [1, 2, 3]) await t.hold({ lost: true, ambiguous: true, patch: { look: look(seed) } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.requests).toHaveLength(4);
    expect(t.views()).toEqual(['FRONT', null, null, null]);
    expect(t.last().progress).toContain('Son çekilen: tarafı belli değil');
    // The same look again: nothing new, and nothing said.
    await t.hold({ lost: true, ambiguous: true, patch: { look: look(3) } }, 10_000);
    expect(t.requests).toHaveLength(4);
  });
  it('asks for the side without holding the shutter; the answer labels that photo, silence leaves it for the grid', async () => {
    const t = setup();
    await t.hold({ patch: { look: look(0) } }, ONE);
    await t.hold({ lost: true, patch: { look: look(1) } }, ONE);
    expect(t.last().line).toBe('Son fotoğraf ürünün hangi tarafı? İstersen seç, istersen çekmeye devam et.');
    expect(t.last().choices).toHaveLength(8);
    expect(t.last().choices[0]).toBe('view:1:front');
    t.controller.onAction('choice', { id: 'view:1:back_diagonal_left' });
    expect(t.views()).toEqual(['FRONT', 'BACK_DIAGONAL_LEFT']);
    expect(t.last().line).toBe('');
    await t.hold({ lost: true, patch: { look: look(2) } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.requests).toHaveLength(3);
    await t.hold({ lost: true, patch: { look: look(2) } }, VIEW_QUESTION_MS);
    expect(t.last().line).toBe('');
    expect(t.views()).toEqual(['FRONT', 'BACK_DIAGONAL_LEFT', null]);
  });
  it('an answer labels the photo it was given for, and a tap just as the question changed is not taken for the new one', async () => {
    const t = setup();
    await t.hold({ patch: { look: look(0) } }, ONE);
    for (const seed of [1, 2]) await t.hold({ lost: true, patch: { look: look(seed) } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.last().choices[0]).toBe('view:2:front');
    t.controller.onAction('choice', { id: 'view:1:back' });
    expect(t.views()).toEqual(['FRONT', 'BACK', null]);
    // The question about the last photo stands.
    expect(t.last().choices[0]).toBe('view:2:front');
    t.controller.onAction('shutter');
    await flush();
    t.controller.onAction('choice', { id: 'view:3:side_left' });
    expect(t.views()[3]).toBeNull();
    t.advance(VIEW_ANSWER_MIN_MS);
    t.controller.onAction('choice', { id: 'view:3:side_left' });
    expect(t.views()[3]).toBe('SIDE_LEFT');
  });
  it('an older host without the look: the camera elsewhere, or the product larger or smaller in the frame', async () => {
    const t = setup();
    await t.hold({}, ONE);
    await t.hold({ lost: true, patch: { maskCoverage: 0.2 } }, ONE + UNKNOWN_TURN_GAP_MS);
    await t.hold({ lost: true, camera: cameraAt(30), patch: { maskCoverage: 0.2 } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.requests).toHaveLength(3);
  });
  it('a product that stays put is posed by the phone alone and never asked for its back', async () => {
    const t = setup();
    await t.hold({}, STEP);
    expect(t.last().choices).toEqual(['mode:walk']);
    t.controller.onAction('choice', { id: 'mode:walk' });
    expect(t.deps.setTurnMode).toHaveBeenCalledWith('walk');
    for (const azimuth of [40, -40, 0]) await t.hold({ mode: 'walk', camera: cameraAt(azimuth) }, ONE);
    expect(t.views()).toEqual(['DIAGONAL_RIGHT', 'DIAGONAL_LEFT', 'FRONT']);
    expect(t.last().progress).not.toMatch(/arka/i);
    expect(t.last().choices).toEqual(['mode:both']);
  });
});

describe('no message without a real problem', () => {
  const facts = { speed: null, floor: 100 };
  it('an ordinary capture says nothing, however the phone wanders', async () => {
    const t = setup();
    for (let i = 0; i < 40; i += 1) await t.hold({ camera: cameraAt(i * 9, 5 + (i % 7) * 5, 1.1 + (i % 5) * 0.2), patch: { angularRate: 30, aim: { pitch: 20, yaw: -25 } } }, 2 * STEP);
    expect(new Set(t.lines.map((l) => l.line))).toEqual(new Set(['']));
  });
  it.each<[string, Partial<CaptureSignals>, string]>([
    ['tracking lost', { tracking: 'limited', trackingReason: 'insufficient_features' }, 'tracking'],
    ['too fast for the tracking', { tracking: 'limited', trackingReason: 'excessive_motion' }, 'slow_down'],
    ['turning fast', { angularRate: 90 }, 'slow_down'], ['dark', { ambientIntensity: 100 }, 'more_light'], ['a very long exposure', { exposureDurationS: 0.08 }, 'more_light'],
    ['the product at the edge', { maskMargin: 0 }, 'back'], ['the product gone', { maskAgeS: 9, maskMargin: null }, 'reframe'], ['a blurred picture', { sharpness: 20 }, 'steady'],
  ])('%s is named', (_name, patch, key) => {
    const s = signals({ patch });
    expect(problemOf(s, facts)).toBe(key);
    expect(tr.objectCapture.guided.prompts).toHaveProperty(key);
    expect(en.objectCapture.guided.prompts).toHaveProperty(key);
  });
  it('ordinary light (1/30 s), a normal walk, a start and a near detail are none', () => {
    for (const patch of [{ exposureDurationS: 1 / 30 }, { angularRate: 35 }, { tracking: 'limited' as const, trackingReason: 'initializing' }, { maskAgeS: 2, maskMargin: null }]) {
      expect(problemOf(signals({ patch }), { speed: 0.5, floor: 100 })).toBeNull();
    }
    expect(problemOf(signals({ camera: cameraAt(0, 10, 0.75), patch: { maskMargin: 0 } }), facts)).toBeNull();
  });
  it('a passing problem is never shown; a shown one stays readable and goes when it is over', () => {
    let state: ProblemState = NO_PROBLEM;
    const step = (raw: Parameters<typeof settleProblem>[1], now: number) => { state = settleProblem(state, raw, now); return state.shown; };
    expect(step('back', 0)).toBeNull();
    expect(step(null, 500)).toBeNull();
    expect(step('back', 700)).toBeNull();
    expect(step('back', 700 + PROBLEM_SHOW_MS.back - 1)).toBeNull();
    const shown = 700 + PROBLEM_SHOW_MS.back;
    expect(step('back', shown)).toBe('back');
    expect(step(null, shown + 100)).toBe('back');
    expect(step('back', shown + 200)).toBe('back');
    expect(step(null, shown + PROBLEM_MIN_SHOWN_MS)).toBeNull();
    expect(PROBLEM_CLEAR_MS).toBeLessThan(PROBLEM_MIN_SHOWN_MS);
  });
  it('a problem that flips at every signal makes no flickering line', async () => {
    const t = setup();
    for (let i = 0; i < 40; i += 1) await t.hold({ patch: { maskMargin: i % 2 ? 0 : 0.05 } }, STEP);
    expect(new Set(t.lines.map((l) => l.line))).toEqual(new Set(['']));
  });
  it('a failed photo says so with its code, tries again, and after three waits for a press', async () => {
    const t = setup();
    t.setFail('CAPTURE_FAILED');
    await t.hold({}, ONE);
    expect(t.last().line).toBe("Fotoğraf kaydedilemedi (CAPTURE_FAILED). Deklanşör'e basıp tekrar dene.");
    await t.hold({}, 6 * STILL_FAILED_LINE_MS);
    expect(t.requests).toHaveLength(MAX_AUTO_FAILURES);
    // It stopped trying: the line that asks for the press stays.
    expect(t.last().line).toContain("Deklanşör'e basıp tekrar dene");
    t.setFail(null);
    t.controller.onAction('shutter');
    await flush();
    expect(t.views()).toEqual(['FRONT']);
  });
});

describe('the checklist and the end', () => {
  it('ticks what is there, suggests one thing, and says when the vendor may finish; nothing is demanded', async () => {
    const t = setup();
    await t.hold({}, STEP);
    expect(t.last().progress).toContain('○\u00a0Ön');
    for (const azimuth of [-45, 90, 0]) await t.hold({ camera: cameraAt(azimuth) }, ONE);
    const text = t.last().progress;
    expect(text).toContain('Son çekilen: Ön');
    expect(text).toContain('✓\u00a0Sol\u00a0ön\u00a0çapraz');
    expect(text).toContain('✓\u00a0Sağ\u00a0yan');
    expect(text).toContain('○\u00a0Arka');
    expect(text).toContain("Gerekli fotoğraflar tamam. İstediğin zaman Bitir'e basabilirsin.");
    expect(text).toMatch(/İstersen sıradaki: \S+/);
    // Three photos with the server's groups: the grid may upload them.
    expect(missingPhotoSlots([...t.controller.taken])).toEqual([]);
  });
  it('finishing early loses nothing: the views so far are there, a missing one is only named', async () => {
    const t = setup();
    await t.hold({ camera: cameraAt(180) }, ONE);
    await t.controller.settled(1000);
    expect(t.views()).toEqual(['BACK']);
    expect(t.last().progress).not.toContain('Gerekli fotoğraflar tamam');
    expect(t.last().progress).toContain('İstersen sıradaki: Ön');
  });
  it('a resumed capture keeps its photos and views; the card\'s side is suggested first', async () => {
    const t = setup({ appendSide: 'back', stills: [
      { index: 0, role: 'view', sharpness: 300, mask: true, transform: null, view: 'FRONT' }, { index: 1, role: 'view', sharpness: 300, mask: true, transform: null, view: null }] });
    await t.hold({ camera: cameraAt(90) }, STEP);
    expect(t.last().progress).toContain('İstersen sıradaki: Arka');
    expect([...t.controller.views]).toEqual([[0, 'FRONT'], [1, null]]);
    await t.hold({ camera: cameraAt(90) }, ONE);
    expect([...t.controller.views].at(-1)).toEqual([2, 'SIDE_RIGHT']);
  });
  it('no sentence asks to walk round the product, to move or clear anything', () => {
    const texts = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(texts) : []);
    expect(texts(tr.objectCapture).filter((s) => /etrafında(?!ki)|çevresinde.*(dolaş|yürü)|boşalt|tam tur/i.test(s))).toEqual([]);
    expect(texts(en.objectCapture).filter((s) => /walk(ing)? (round|around)|round the product|(?<!surfaces )around the (object|product)|clear the/i.test(s))).toEqual([]);
  });
});

describe('the AI (the test build only)', () => {
  const guide = (face: GuideAnswer['face'], faceConfidence = 0.9): GuideAnswer => ({ face, faceYawDeg: 0, faceConfidence, blurred: false, partsSeen: [], reason: '' }) as unknown as GuideAnswer;
  const recognised = { template: 'none', product: 'Berjer', parts: [], confidence: 0.9, faces: [{ face: 'front', faceConfidence: 0.9 }], reason: '' } as unknown as RecogniseAnswer;
  it('names the back when the turn is unknown, and is asked only about new or unknown views', async () => {
    const guideAi = jest.fn(async (image: { uri: string }) => ({ answer: guide(image.uri === 's:1' ? 'back' : 'front'), usd: 0, ms: 1 }));
    const t = setup({}, { aiImage: async (i) => ({ uri: `s:${i}` }), guideAi, recognise: jest.fn(async () => ({ answer: recognised, usd: 0, ms: 1 })) });
    await t.hold({}, ONE);
    await t.hold({ lost: true, patch: { maskCoverage: 0.2 } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.views().at(-1)).toBe('BACK');
    const calls = guideAi.mock.calls.length;
    await t.hold({ camera: cameraAt(0, 12, 2.2) }, ONE); // a second front: no call
    expect(t.requests).toHaveLength(3);
    expect(guideAi.mock.calls).toHaveLength(calls);
  });
  it('is bounded a capture', async () => {
    const guideAi = jest.fn(async () => ({ answer: guide('unknown', 0), usd: 0, ms: 1 }));
    const t = setup({}, { aiImage: async (i) => ({ uri: `s:${i}` }), guideAi, recognise: jest.fn(async () => ({ answer: recognised, usd: 0, ms: 1 })) });
    for (let i = 0; i < 16; i += 1) await t.hold({ lost: true, camera: cameraAt(i * 20), patch: { maskCoverage: 0.3 } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.requests.length).toBeGreaterThan(MAX_GUIDE_CALLS);
    expect(guideAi.mock.calls.length).toBeLessThanOrEqual(MAX_GUIDE_CALLS);
  });
});

describe('the pure parts', () => {
  it('the sharpness floor follows the scene and never rises over the absolute one', () => {
    expect(sharpnessFloor([])).toBe(100);
    expect(sharpnessFloor([400, 500, 600])).toBe(100);
    expect(sharpnessFloor([40, 40, 44])).toBe(20);
  });
  it('the gates each close alone', () => {
    const open = { speed: 0.1, floor: 100 };
    expect(Object.values(gatesOf(signals({}), open)).every(Boolean)).toBe(true);
    for (const [patch, gate] of [[{ tracking: 'limited' }, 'tracking'], [{ angularRate: 25 }, 'motion'], [{ ambientIntensity: 10 }, 'light'], [{ measure: 'measuring' }, 'box'],
      [{ maskMargin: 0 }, 'framing'], [{ sharpness: 50 }, 'sharpness']] as const) {
      const gates = gatesOf(signals({ patch: patch as Partial<CaptureSignals> }), open);
      expect(Object.entries(gates).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([gate]);
    }
    expect(gatesOf(signals({}), { speed: 0.6, floor: 100 }).motion).toBe(false);
  });
  it('the look: light does not count, another picture does; a wrong one is dropped', () => {
    const a = Array.from({ length: 64 }, (_u, i) => (i % 8 < 4 ? 60 : 180)), b = a.map((v) => v * 0.7 + 10), c = Array.from({ length: 64 }, (_u, i) => (i < 32 ? 60 : 180));
    expect(lookDifference(a, b)!).toBeLessThan(LOOK_STILL);
    expect(lookDifference(a, c)!).toBeGreaterThan(LOOK_NEW);
    expect(lookDifference(a, null)).toBeNull();
    expect(parseSignals({ ...signals({}), look: a })!.look).toHaveLength(64);
    expect(parseSignals({ ...signals({}), look: [1, 2] })!.look).toBeUndefined();
    expect(parseSignals({ tracking: 'odd' })).toBeNull();
  });
  it('the shutter never starts a second photo while one is being written', () => {
    const pressed = shutter(SHUTTER_START, { type: 'manual', now: 0 });
    expect(pressed.fire).toEqual({ auto: false });
    expect(shutter(pressed.state, { type: 'manual', now: 1 }).fire).toBeNull();
    expect(shutter(pressed.state, { type: 'signals', ready: true, now: 9999 }).fire).toBeNull();
  });
});
