import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import i18n from '../i18n';
import { missingPhotoSlots } from '@keyif/scene-schema';
import type { GuideAnswer, RecogniseAnswer } from '../objectCapture/captureAi';
import { poseFromPosition } from '../objectCapture/coverage';
import {
  gatesOf, HOLD_MS, lookDifference, LOOK_NEW, LOOK_STILL, NO_PROBLEM, parseSignals, problemOf, PROBLEM_CLEAR_MS, PROBLEM_MIN_SHOWN_MS, PROBLEM_SHOW_MS, settleProblem,
  sharpnessFloor, shutter, SHUTTER_START, STORED_PAUSE_MS, type CaptureSignals, type ProblemKey, type ProblemState, type SignalBox, type TurnMode,
} from '../objectCapture/guidance';
import {
  BLURRED_LINE_MS, GuidedController, MAX_AUTO_FAILURES, MAX_AUTO_PER_VIEW, MAX_AUTO_STILLS, MAX_BLURRED_TRIES, MAX_GUIDE_CALLS, MAX_STILLS, PRODUCT_SETTLE_MS, STILL_FAILED_LINE_MS, turnedBox, UNKNOWN_TURN_GAP_MS,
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
type Scene = {
  camera?: [number, number, number]; yaw?: number; mode?: TurnMode | null; lost?: boolean; ambiguous?: boolean; patch?: Partial<CaptureSignals>;
  /** The host's lock (another tap turns its front to the phone); the host has no reference yet; the still could not be measured. */
  lock?: SignalBox; reference?: boolean; unmeasured?: boolean;
};
/** What the phone sends for a scene: the product turned by `yaw` (degrees) in front of the camera. */
function signals({ camera = cameraAt(0), yaw = 0, mode = 'both', lost = false, ambiguous = false, patch = {}, lock = LOCK, reference = true }: Scene): CaptureSignals {
  const box = turnedBox(lock, { yaw: rad(yaw), shiftX: 0, shiftZ: 0 });
  return { tracking: 'normal', trackingReason: null, angularRate: 4, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.02, exposureOffsetEV: 0,
    floorFound: true, productPicked: true, capturing: false, frameCount: 0, box, camera, pose: poseFromPosition(camera, box), aim: { pitch: 3, yaw: 3 }, maskCoverage: 0.3,
    maskMargin: 0.08, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, measure: 'confirmed', measuredSize: null, timestamp: 0, segment: 0, turnMode: mode,
    turn: mode && mode !== 'walk' ? { yaw: rad(yaw), shiftX: 0, shiftZ: 0, lost, reference, ...(ambiguous ? { ambiguous: true } : {}) } : null, ...patch };
}
const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); };
const STEP = 250;

function setup(start: Partial<GuidedStart> = {}, extra: Partial<GuidedControllerDeps> = {}) {
  let now = 10_000, index = start.stills?.length ?? 0;
  let scene: Scene = {};
  let sharpness = 400, fail: string | null = null;
  const requests: { target: string; role: string; auto: boolean }[] = [];
  const lines: { line: string; progress: string; choices: string[]; notShot: boolean; spoken?: string }[] = [];
  const recorded: { event: string; fields: Record<string, unknown> }[] = [];
  const deps: GuidedControllerDeps = {
    t: (key, options) => i18n.t(key, options), hints: {}, now: () => now,
    setLine: (line, progress, notShot, choices, _dial, spoken) => { lines.push({ line, progress, choices: choices.map((c) => c.id), notShot, spoken }); },
    capture: async (request) => {
      requests.push(request);
      if (fail) throw Object.assign(new Error('x'), { code: fail });
      const at = scene.camera ?? cameraAt(0);
      return { index: index++, sharpness, mask: true, maskMargin: 0.08, depth: true, measuredSize: null, target: request.target, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...at, 1],
        turn: (scene.mode ?? 'both') === 'walk' || scene.unmeasured ? null : { yaw: rad(scene.yaw ?? 0), shiftX: 0, shiftZ: 0, rms: 0.008, inliers: 0.9, iterations: 9, accepted: !scene.lost, ...(scene.ambiguous ? { ambiguous: true } : {}) } };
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
    await t.hold({ camera: cameraAt(-60, 72) }, ONE);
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
    // No photo comes by itself here: the line says what works.
    expect(t.last().line).toBe("Ürün kadraja sığmıyor. Biraz uzaklaş ya da Deklanşör'e bas.");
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
    // The same look again: nothing new.
    await t.hold({ lost: true, ambiguous: true, patch: { look: look(3) } }, 10_000);
    expect(t.requests).toHaveLength(4);
  });
  it('asks for the side without holding the shutter; the answer labels that photo, silence leaves it for the grid', async () => {
    const t = setup();
    await t.hold({ patch: { look: look(0) } }, ONE);
    await t.hold({ lost: true, patch: { look: look(1) } }, ONE);
    expect(t.last().line).toBe('Son fotoğraf hangi taraf? Sol: ürüne önden bakınca solda kalan taraf. Seçmeden de çekebilirsin.');
    expect(t.last().choices).toHaveLength(10);
    expect(t.last().choices[0]).toBe('view:1:front');
    t.controller.onAction('choice', { id: 'view:1:back_diagonal_left' });
    expect(t.views()).toEqual(['FRONT', 'BACK_DIAGONAL_LEFT']);
    expect(t.last().line).toBe('');
    await t.hold({ lost: true, patch: { look: look(2) } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.requests).toHaveLength(3);
    await t.hold({ lost: true, patch: { look: look(2) } }, VIEW_QUESTION_MS);
    // The question is over; the same look for so long: only a press takes the next one.
    expect(t.last().line).toBe("Telefon şu an kendisi çekmiyor. Çekmek için Deklanşör'e bas.");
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

/** The host's lock after another tap: the front of the box's four sides that faces the phone (`quarters` on from LOCK's). */
const tapped = (quarters: number): SignalBox => ({ ...LOCK, yaw: rad(quarters * 90), size: quarters % 2 ? { ...LOCK.size, width: LOCK.size.depth, depth: LOCK.size.width } : LOCK.size });
const ONLY_PRESS = "Telefon şu an kendisi çekmiyor. Çekmek için Deklanşör'e bas.";

describe('independent review: a side only from evidence, and never a silent stop', () => {
  const look = (seed: number) => Array.from({ length: 64 }, (_u, i) => 120 + 80 * Math.sin(i * (1 + seed) * 0.7));

  it('1. a turn nobody can measure, 0/90/180/270: four photos, none called "Ön"', async () => {
    // The host has no reference: its yaw stays 0 whatever the vendor does.
    const t = setup();
    for (const seed of [0, 1, 2, 3]) await t.hold({ reference: false, unmeasured: true, patch: { look: look(seed) } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.views()).toEqual([null, null, null, null]);
    expect(t.requests.every((r) => r.auto)).toBe(true);
    expect(t.last().choices).toContain('view:3:back');
    // It had one, and then too few points: the host says lost.
    const lost = setup();
    await lost.hold({ patch: { look: look(0) } }, ONE);
    for (const seed of [1, 2, 3]) await lost.hold({ lost: true, unmeasured: true, patch: { look: look(seed) } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(lost.views()).toEqual(['FRONT', null, null, null]);
    // A live turn that looks known does not name a still that was not measured itself.
    const stale = setup();
    await stale.hold({ patch: { look: look(0) } }, ONE);
    await stale.hold({ camera: cameraAt(90), unmeasured: true, patch: { look: look(1) } }, ONE);
    expect(stale.views()).toEqual(['FRONT', null]);
  });
  it('1. the reference only starts at a later photo: what the product did before it is not known', async () => {
    const t = setup();
    await t.hold({ reference: false, unmeasured: true, patch: { look: look(0) } }, ONE);
    await t.hold({ patch: { look: look(1) } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(t.views()).toEqual([null, null]);
    // The answer about the measured one names the lock's front; the other stays unknown.
    t.controller.onAction('choice', { id: 'view:1:back' });
    await t.hold({ camera: cameraAt(90), patch: { look: look(2) } }, ONE);
    expect(t.views()).toEqual([null, 'BACK', 'SIDE_LEFT']);
  });
  it('1. a product that looks the same from every side: no photo by itself, and the line says what works', async () => {
    const t = setup();
    await t.hold({ patch: { look: look(0) } }, ONE);
    await t.hold({ lost: true, patch: { look: look(5) } }, STEP); // hands
    await t.hold({ lost: true, patch: { look: look(0) } }, 8000);
    expect(t.requests).toHaveLength(1);
    expect(t.last().line).toBe(ONLY_PRESS);
    t.controller.onAction('shutter');
    await flush();
    expect(t.views()).toEqual(['FRONT', null]);
  });

  it('2. another tap after two photos: no side until one answer, which then names all of them', async () => {
    const t = setup();
    for (const azimuth of [0, 90]) await t.hold({ camera: cameraAt(azimuth) }, ONE);
    expect(t.views()).toEqual(['FRONT', 'SIDE_RIGHT']);
    t.controller.onAction('productPicked');
    await t.hold({ camera: cameraAt(90), reference: false, patch: { box: null, pose: null, turnGeneration: 1 } }, STEP);
    const scene = { lock: tapped(1), patch: { turnGeneration: 1 } };
    await t.hold({ ...scene, camera: cameraAt(180), patch: { ...scene.patch, maskCoverage: 0.2 } }, ONE);
    await t.hold({ ...scene, camera: cameraAt(-135), patch: { ...scene.patch, maskCoverage: 0.2 } }, ONE);
    // Before: "Sağ yan" and "Sağ arka çapraz", in the new lock's front.
    expect(t.views().slice(2)).toEqual([null, null]);
    t.controller.onAction('choice', { id: 'view:2:back' });
    expect(t.views()).toEqual(['FRONT', 'SIDE_RIGHT', 'BACK', 'BACK_DIAGONAL_LEFT']);
    expect(t.last().line).toBe('');
    expect(t.deps.setFrameLabel).toHaveBeenCalledWith(2, 'back', null);
    await t.hold({ ...scene, camera: cameraAt(-90) }, ONE);
    expect(t.views().at(-1)).toBe('SIDE_LEFT');
  });
  it('2. an answer that fits no side of the box labels its own photo only', async () => {
    const t = setup();
    await t.hold({}, ONE);
    t.controller.onAction('productPicked');
    await t.hold({ camera: cameraAt(45), lock: tapped(1), patch: { turnGeneration: 1, maskCoverage: 0.2 } }, ONE);
    t.advance(VIEW_ANSWER_MIN_MS);
    t.controller.onAction('choice', { id: 'view:1:front' });
    await t.hold({ camera: cameraAt(90), lock: tapped(1), patch: { turnGeneration: 1 } }, ONE);
    expect(t.views()).toEqual(['FRONT', 'FRONT', null]);
  });
  it('2. "Tekrar dene" (a new world) is a new lock too', async () => {
    const t = setup();
    await t.hold({}, ONE);
    await t.hold({ camera: cameraAt(90), lock: tapped(1), patch: { segment: 1, turnGeneration: 1, maskCoverage: 0.2 } }, ONE);
    expect(t.views()).toEqual(['FRONT', null]);
  });

  it('3. "Ürün yerinden oynamaz" after a turn keeps the turn; back in the hands the front is asked', async () => {
    const t = setup();
    for (const yaw of [0, -90]) await t.hold({ yaw }, ONE);
    expect(t.views()).toEqual(['FRONT', 'SIDE_RIGHT']);
    t.controller.onAction('choice', { id: 'mode:walk' });
    await t.hold({ yaw: -90, camera: cameraAt(-45) }, STEP); // the host still sends the old mode once
    // The host starts again about the box as it was first locked, not turned.
    await t.hold({ mode: 'walk', camera: cameraAt(-45), patch: { turnGeneration: 1 } }, ONE);
    await t.hold({ mode: 'walk', camera: cameraAt(180), patch: { turnGeneration: 1 } }, ONE);
    expect(t.views().slice(2)).toEqual(['DIAGONAL_RIGHT', 'SIDE_LEFT']);
    t.controller.onAction('choice', { id: 'mode:both' });
    await t.hold({ camera: cameraAt(90), patch: { turnGeneration: 2, maskCoverage: 0.2 } }, ONE);
    expect(t.views().at(-1)).toBeNull();
    t.advance(VIEW_ANSWER_MIN_MS);
    t.controller.onAction('choice', { id: 'view:4:back' });
    await t.hold({ camera: cameraAt(0), patch: { turnGeneration: 2, maskCoverage: 0.4 } }, ONE);
    expect(t.views().slice(4)).toEqual(['BACK', 'SIDE_RIGHT']);
  });
  it('3. ... and with the turn lost at that moment the front is not known', async () => {
    const t = setup();
    await t.hold({}, ONE);
    await t.hold({ lost: true }, STEP);
    t.controller.onAction('choice', { id: 'mode:walk' });
    await t.hold({ mode: 'walk', camera: cameraAt(40), patch: { turnGeneration: 1, maskCoverage: 0.2 } }, ONE);
    expect(t.views()).toEqual(['FRONT', null]);
  });

  it('4. a press near the end of a wide product is a detail; one with the product cut off further away has no side', async () => {
    const sofa: SignalBox = { ...LOCK, size: { width: 2.4, depth: 0.9, height: 0.8 } };
    const t = setup();
    // 0.4 m from the arm, 1.6 m from the middle.
    await t.hold({ lock: sofa, camera: [LOCK.centre[0] + 1.6, 0.6, LOCK.centre[2]], patch: { maskMargin: 0 } }, STEP);
    t.controller.onAction('shutter');
    await flush();
    expect(t.requests[0]).toMatchObject({ role: 'closeup', target: 'closeup_detail' });
    await t.hold({ lock: sofa, camera: cameraAt(0, 10, 1.8), patch: { maskMargin: 0 } }, 1000);
    t.controller.onAction('shutter');
    await flush();
    expect(t.requests[1]).toMatchObject({ role: 'view', target: 'manual' });
    expect(t.views()).toEqual(['CLOSEUP', null]);
    expect(t.deps.setFrameLabel).toHaveBeenLastCalledWith(1, 'unknown', null);
  });

  it('5. a low armchair is not all "Üst", a tall wardrobe not "Alt"; between a side and the top the vendor is asked', async () => {
    const at = (lock: SignalBox, azimuth: number, height: number, flat: number): [number, number, number] =>
      [lock.centre[0] + flat * Math.sin(rad(azimuth)), height, lock.centre[2] + flat * Math.cos(rad(azimuth))];
    const low: SignalBox = { ...LOCK, centre: [0.2, 0.35, -1.3], size: { width: 0.8, depth: 0.8, height: 0.7 } };
    const t = setup();
    for (const azimuth of [0, 90, 180, -90]) await t.hold({ lock: low, camera: at(low, azimuth, 1.5, 0.95) }, ONE);
    expect(t.views()).toEqual(['FRONT', 'SIDE_RIGHT', 'BACK', 'SIDE_LEFT']);
    const above = setup();
    await above.hold({ lock: low, camera: at(low, 0, 1.75, 0.8) }, ONE);
    expect(above.views()).toEqual([null]);
    expect(above.last().choices).toEqual(['view:0:top', 'view:0:front']);
    const tall: SignalBox = { ...LOCK, centre: [0.2, 1.15, -1.3], size: { width: 1.2, depth: 0.6, height: 2.3 } };
    const w = setup();
    await w.hold({ lock: tall, camera: at(tall, 0, 0.5, 1.5) }, ONE);
    expect(w.views()).toEqual(['FRONT']);
  });

  it('7. a slow turn is left alone until the product rests, however long; with the turn unknown too', async () => {
    const t = setup();
    // 8 degrees a second for 8 s: every signal differs little from the last one.
    for (let i = 0; i < 32; i += 1) await t.hold({ yaw: i * 2 }, STEP);
    expect(t.requests).toHaveLength(0);
    expect(t.last().line).toBe("Ürün durunca çekilir. İstersen Deklanşör'e bas.");
    await t.hold({ yaw: 62 }, ONE);
    expect(t.requests).toHaveLength(1);
    const drift = (step: number) => Array.from({ length: 64 }, (_u, i) => 120 + 80 * Math.sin(i * 0.7 + step * 0.07));
    expect(lookDifference(drift(0), drift(1))!).toBeLessThan(LOOK_STILL);
    const unknown = setup();
    // The turn began while the measure lines were up.
    for (let i = -6; i < 0; i += 1) await unknown.hold({ lost: true, patch: { look: drift(i), measure: 'measuring' } }, STEP);
    for (let i = 0; i < 20; i += 1) await unknown.hold({ lost: true, patch: { look: drift(i) } }, STEP);
    expect(unknown.requests).toHaveLength(0);
  });

  it('8. blurred photos: three tries of a view, then the line; they do not use up the automatic ones', async () => {
    const t = setup();
    t.setSharpness(3);
    await t.hold({}, 40_000);
    expect(t.requests).toHaveLength(MAX_BLURRED_TRIES);
    expect(t.last().line).toBe(ONLY_PRESS);
    t.setSharpness(400);
    await t.hold({ camera: cameraAt(90) }, ONE);
    expect(t.views().at(-1)).toBe('SIDE_RIGHT');
    // A resumed draft: its blurred ones do not count, a full one says so.
    const stills = (n: number, sharpness: (i: number) => number) => Array.from({ length: n }, (_u, i) => ({ index: i, role: 'view' as const, sharpness: sharpness(i), mask: true, transform: null, view: null }));
    const resumed = setup({ stills: stills(MAX_AUTO_STILLS + 4, (i) => (i < 12 ? 2 : 300)) });
    await resumed.hold({}, ONE);
    expect(resumed.requests).toHaveLength(1);
    const bound = setup({ stills: stills(MAX_AUTO_STILLS, () => 300) });
    await bound.hold({}, 3000);
    expect(bound.last().line).toBe(ONLY_PRESS);
    const full = setup({ stills: stills(MAX_STILLS, () => 300) });
    await full.hold({}, 3000);
    expect(full.last().line).toBe("Bu çekim doldu (40 fotoğraf). Bitir'e bas.");
  });

  it('9. the app killed: every photo and answer was kept, and the resume starts from them', async () => {
    let kept: [number, unknown][] = [];
    const t = setup({}, { keep: (views) => { kept = [...views]; } });
    await t.hold({ patch: { look: look(0) } }, ONE);
    await t.hold({ lost: true, patch: { look: look(1) } }, ONE + UNKNOWN_TURN_GAP_MS);
    expect(kept).toEqual([[0, 'FRONT'], [1, null]]);
    t.controller.onAction('choice', { id: 'view:1:back_diagonal_right' });
    expect(kept).toEqual([[0, 'FRONT'], [1, 'BACK_DIAGONAL_RIGHT']]);
    const again = setup({ stills: kept.map(([index, view]) => ({ index, role: 'view' as const, sharpness: 300, mask: true, transform: null, turnEpoch: 1, face: 'right' as const, view: view as 'FRONT' })) });
    await again.hold({}, STEP);
    expect(again.views()).toEqual(['FRONT', 'BACK_DIAGONAL_RIGHT']);
  });

  it('A. a product that never fits a tight room: the question about the pressed photo comes before "Biraz uzaklaş"', async () => {
    const t = setup();
    const tight = { camera: cameraAt(0, 10, 1.4), patch: { maskMargin: 0 } };
    await t.hold(tight, 3000);
    expect(t.last().line).toContain('Biraz uzaklaş');
    t.controller.onAction('shutter');
    await flush();
    await t.hold(tight, 2000);
    expect(t.last().line).toContain('hangi taraf');
    t.controller.onAction('choice', { id: 'view:0:front' });
    expect(t.views()).toEqual(['FRONT']);
    expect(t.last().line).toContain('Biraz uzaklaş');
    // Unanswered, the line comes back.
    t.controller.onAction('shutter');
    await flush();
    await t.hold({ camera: cameraAt(0, 10, 1.4), patch: { maskAgeS: 9, maskMargin: null } }, VIEW_QUESTION_MS - 1000);
    expect(t.last().line).toContain('hangi taraf');
    await t.hold(tight, 3000);
    expect(t.last().line).toContain('Biraz uzaklaş');
  });

  it('B. a left/right mix-up after another tap stays with its own photo; "Ön" or "Arka" names the rest', async () => {
    const t = setup();
    await t.hold({}, ONE);
    t.controller.onAction('productPicked');
    const scene = (azimuth: number, maskCoverage: number) => ({ lock: tapped(1), camera: cameraAt(azimuth), patch: { turnGeneration: 1, maskCoverage } });
    await t.hold(scene(90, 0.2), ONE);
    t.advance(VIEW_ANSWER_MIN_MS);
    t.controller.onAction('choice', { id: 'view:1:side_left' }); // it is the right
    await t.hold(scene(180, 0.2), ONE);
    expect(t.views()).toEqual(['FRONT', 'SIDE_LEFT', null]);
    t.advance(VIEW_ANSWER_MIN_MS);
    t.controller.onAction('choice', { id: 'view:2:back' });
    await t.hold(scene(-90, 0.2), ONE);
    expect(t.views()).toEqual(['FRONT', 'SIDE_LEFT', 'BACK', 'SIDE_LEFT']);
  });

  it('C. a yaw that jitters at rest is no turn: at most the 6 s limit; a photo comes', async () => {
    const t = setup();
    // The host measures about twice a second: each value is sent more than once.
    const jitter = [3, 3, -3, -3, 2, 2, -3, 3, 3, -2, -3, -3];
    for (let i = 0; i < 34; i += 1) await t.hold({ yaw: jitter[i % jitter.length]! }, STEP);
    expect(t.requests).toHaveLength(1);
    expect(t.lines.some((l) => l.line.includes('Ürün durunca'))).toBe(false);
  });

  it('E. a very dark product looks the same all round: after about 8 s the line says that Deklanşör works', async () => {
    const t = setup();
    const dark = Array.from({ length: 64 }, (_u, i) => 8 + (i % 2));
    await t.hold({ patch: { look: dark } }, ONE);
    await t.hold({ lost: true, patch: { look: dark } }, 7000);
    expect(t.last().line).toBe('');
    await t.hold({ lost: true, patch: { look: dark } }, 5000);
    expect(t.last().line).toBe(ONLY_PRESS);
    // With the turn known the same place is simply taken: nothing is said.
    const known = setup();
    await known.hold({ patch: { look: dark } }, 20_000);
    expect(known.last().line).toBe('');
  });

  it('F. a product turned after "Doğru" and before the first photo is asked, not called "Ön"', async () => {
    const t = setup();
    await t.hold({ reference: false, patch: { look: look(0) } }, 2 * STEP);
    await t.hold({ reference: false, patch: { look: look(4) } }, STEP); // hands
    await t.hold({ reference: false, patch: { look: look(1) } }, 2 * ONE);
    expect(t.views()).toEqual([null]);
    expect(t.last().line).toContain('hangi taraf');
    t.controller.onAction('choice', { id: 'view:0:back' });
    await t.hold({ camera: cameraAt(90), patch: { look: look(2) } }, ONE);
    expect(t.views()).toEqual(['BACK', 'SIDE_LEFT']);
    // What moved before "Doğru" does not count, nor does the phone.
    const still = setup();
    await still.hold({ reference: false, patch: { look: look(4), box: null, pose: null } }, 2 * STEP);
    await still.hold({ reference: false, patch: { look: look(0) } }, ONE + PRODUCT_SETTLE_MS);
    expect(still.views()).toEqual(['FRONT']);
  });

  it('12. the checklist in words for a screen reader', async () => {
    const t = setup();
    await t.hold({}, ONE);
    expect(t.last().spoken).toMatch(/^Son çekilen: Ön\nÇekildi: Ön\. Eksik: Sol ön çapraz, .*Yakın detay\.\nİstersen sıradaki/);
    expect(t.last().spoken).not.toMatch(/[✓○]/);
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
  it('ordinary light (1/30 s), a normal walk and a start are none; a product too near is one', () => {
    for (const patch of [{ exposureDurationS: 1 / 30 }, { angularRate: 35 }, { tracking: 'limited' as const, trackingReason: 'initializing' }, { maskAgeS: 2, maskMargin: null }]) {
      expect(problemOf(signals({ patch }), { speed: 0.5, floor: 100 })).toBeNull();
    }
    expect(problemOf(signals({ camera: cameraAt(0, 10, 0.75), patch: { maskMargin: 0 } }), facts)).toBe('back');
  });
  it('a passing problem is never shown; a shown one stays readable and goes when it is over', () => {
    let state: ProblemState = NO_PROBLEM;
    const step = (raw: ProblemKey | null, now: number) => { state = settleProblem(state, raw, now); return state.shown; };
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
    // This session's lock faces the phone, not the product's front: one answer names it.
    expect([...t.controller.views].at(-1)).toEqual([2, null]);
    t.advance(VIEW_ANSWER_MIN_MS);
    t.controller.onAction('choice', { id: 'view:2:back' });
    await t.hold({ camera: cameraAt(180) }, ONE);
    expect([...t.controller.views].slice(-2)).toEqual([[2, 'BACK'], [3, 'SIDE_LEFT']]);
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
    // The bound is the capture's, not the session's.
    guideAi.mockClear();
    const recognise = jest.fn(async () => ({ answer: recognised, usd: 0, ms: 1 }));
    const again = setup({ aiCalls: t.controller.aiCalls, templateConfirmed: false }, { aiImage: async (i) => ({ uri: `s:${i}` }), guideAi, recognise });
    for (let i = 0; i < 4; i += 1) await again.hold({ lost: true, camera: cameraAt(i * 40) }, ONE + UNKNOWN_TURN_GAP_MS);
    expect([guideAi.mock.calls.length, recognise.mock.calls.length]).toEqual([0, 0]);
    expect(again.controller.aiCalls).toBe(t.controller.aiCalls);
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
