import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import i18n from '../i18n';
import { poseFromPosition, requestStep } from '../objectCapture/coverage';
import {
  AZIMUTH_LEAVE_DEG, guide, HOLD_MS, NO_PROMPT, PROMPT_MIN_HOLD_MS, steadyPrompt, TARGET_FALLBACK_MS, type CaptureSignals, type SignalBox,
} from '../objectCapture/guidance';
import { GuidedController } from '../objectCapture/guidedController';
import type { ProductCaptureSize } from '../objectCapture/depthCapture';

/**
 * OC-12 device test 2 (2026-11-26; docs/tasks/capture/OC-12-flow-v2-phone.md "Device test 2"). After "Doğru" the live box
 * kept changing (diagnostics file: 0.38×0.51 → 0.10×0.34 → 0.44×0.23 → 0.33×0.09 → 0.81×0.30 m wide×deep, height ~0.96,
 * centre moving ~0.15 m) and the prompts flipped with it (right 28, back 24, closer 20, left 19 of 125). These replay those
 * sizes; the centres follow the logged ~0.15 m and the turns (yaw) are an *assumption*: the file does not log the box's yaw.
 */
const CONFIRMED: ProductCaptureSize = { width: 0.5, depth: 0.6, height: 1.01 };
const FLOOR = 0;
type Live = { width: number; depth: number; cx: number; cz: number; yaw: number };
const LIVE: Live[] = [
  { width: 0.38, depth: 0.51, cx: -0.02, cz: -1.46, yaw: 0 },
  { width: 0.10, depth: 0.34, cx: 0.08, cz: -1.40, yaw: 0.6 },
  { width: 0.44, depth: 0.23, cx: -0.10, cz: -1.55, yaw: -0.5 },
  { width: 0.33, depth: 0.09, cx: 0.13, cz: -1.36, yaw: 1.1 },
  { width: 0.81, depth: 0.30, cx: -0.05, cz: -1.60, yaw: -0.9 },
];
const liveBox = (l: Live): SignalBox => ({ centre: [l.cx, FLOOR + 0.48, l.cz], size: { width: l.width, depth: l.depth, height: 0.96 }, yaw: l.yaw,
  floorY: FLOOR, source: 'depth' });
/** What a host before the fix sent as `box` after "Doğru": the live box re-sized to the confirmed size about its own centre and turn. */
const oldHostBox = (l: Live): SignalBox => ({ centre: [l.cx, FLOOR + CONFIRMED.height / 2, l.cz], size: CONFIRMED, yaw: l.yaw, floorY: FLOOR, source: 'confirmed' });
const LOCKED = oldHostBox(LIVE[0]!);

/** A camera position at an azimuth, elevation and distance from a box (product frame, as ProductCaptureMath.swift). */
function cameraAt(box: SignalBox, azimuth: number, elevation: number, distance: number): [number, number, number] {
  const az = (azimuth * Math.PI) / 180, el = (elevation * Math.PI) / 180;
  const x = distance * Math.cos(el) * Math.sin(az), y = distance * Math.sin(el), z = distance * Math.cos(el) * Math.cos(az);
  // Product (x, z) to world: the inverse of poseFromPosition's turn.
  const wx = x * Math.cos(box.yaw) + z * Math.sin(box.yaw), wz = -x * Math.sin(box.yaw) + z * Math.cos(box.yaw);
  return [box.centre[0] + wx, box.centre[1] + y, box.centre[2] + wz];
}

const signal = (box: SignalBox | null, camera: [number, number, number] | null, patch: Partial<CaptureSignals> = {}): CaptureSignals => ({
  tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.01, exposureOffsetEV: 0,
  floorFound: true, productPicked: true, capturing: false, frameCount: 0, box, camera,
  // The host's own pose: against the box it sends (the old host's moved with the live box).
  pose: box && camera ? poseFromPosition(camera, box) : null, aim: { pitch: 0, yaw: 0 }, maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2,
  sharpness: 400, declaredDifference: null, measure: 'confirmed', measuredSize: null, timestamp: 1, segment: 0, ...patch,
});

function setup(capture?: jest.Mock) {
  let now = 0;
  const deps = {
    t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
    capture: capture ?? jest.fn(async () => ({ index: 0, sharpness: 300, mask: true, maskMargin: 0.1, transform: null, measuredSize: null })),
    now: () => now, hints: {}, log: jest.fn(), setTemplate: jest.fn(async () => true), setUnseen: jest.fn(async () => true), end: jest.fn(async () => true),
  };
  // The template is confirmed already (a resumed draft): the loop asks for the missing sides at once, the front first.
  const controller = new GuidedController({ templateId: 'armchair', templateConfirmed: true, againstWall: false, bottomVisible: false, sizeConfirmed: true }, deps);
  const lines = () => deps.setLine.mock.calls.map((call) => call[0] as string);
  const prompts = () => deps.log.mock.calls.map(([fields]) => fields as Record<string, unknown>).filter((f) => f.event === 'prompt');
  return { controller, deps, tick: (ms: number) => { now += ms; }, lines, prompts };
}

beforeEach(async () => { await i18n.changeLanguage('tr'); });

describe('device test 2: the box is locked at "Doğru"', () => {
  const front = requestStep({ side: 'front' });
  // 12° off the front, at its height and distance: one clear direction against the locked box.
  const target = 1.4 * CONFIRMED.height;
  const camera = cameraAt(LOCKED, 12, 15, target);

  it('the replayed live boxes really jump: guiding by each of them flips the direction (what the phone did)', () => {
    const directions = LIVE.map((l) => guide(front, signal(oldHostBox(l), camera)).prompt);
    expect(new Set(directions).size).toBeGreaterThan(1);
  });

  it('an older host whose `box` jumps: JS locks the first confirmed box and guides by it (one prompt, no flip-flop)', () => {
    const { controller, tick, lines, prompts } = setup();
    for (let i = 0; i < 25; i += 1) { controller.onSignals(signal(oldHostBox(LIVE[i % LIVE.length]!), camera)); tick(200); }
    expect(new Set(lines())).toEqual(new Set(['Ön henüz yok: sola doğru yürü']));
    // One prompt line, with the pose to the locked box and the target (the diagnostics' new fields).
    expect(prompts()).toEqual([{ event: 'prompt', prompt: 'left', shutter: 'ready', step: 'front', azimuth: 12, elevation: 15, distance: 1.41,
      targetAzimuth: 0, targetElevation: 15, targetDistance: 1.41, why: 'missing_side' }]);
  });

  it('a current host: `box` is the locked one and `liveBox` jumps beside it; guidance never reads the live box', () => {
    const { controller, tick, lines } = setup();
    for (let i = 0; i < 25; i += 1) {
      controller.onSignals(signal(LOCKED, camera, { liveBox: liveBox(LIVE[i % LIVE.length]!) }));
      tick(200);
    }
    expect(new Set(lines())).toEqual(new Set(['Ön henüz yok: sola doğru yürü']));
  });

  it('the coverage poses a still against the locked box, not the live one at that moment', async () => {
    // Behind the product (the back) by the locked box; the live box then is turned 63° (yaw 1.1), which would make it a side.
    const behind = cameraAt(LOCKED, 180, 15, target);
    const transform = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...behind, 1];
    const capture = jest.fn(async () => ({ index: 0, sharpness: 300, mask: true, maskMargin: 0.1, transform, measuredSize: null }));
    const { controller } = setup(capture);
    controller.onSignals(signal(oldHostBox(LIVE[0]!), behind));
    const turned = oldHostBox(LIVE[3]!);
    expect(poseFromPosition(behind, turned)!.azimuth).toBeLessThan(150);
    controller.onSignals(signal(turned, behind));
    controller.onAction('shutter');
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
    expect(capture).toHaveBeenCalledTimes(1);
    expect(controller.coverage.sidesSeen).toEqual(['back']);
  });

  it('no box from the host (a new tap, "Tekrar dene") ends the lock; the next box is locked again', () => {
    const { controller, tick, lines } = setup();
    controller.onSignals(signal(oldHostBox(LIVE[0]!), camera));
    controller.onSignals(signal(null, null));
    // The next box (the product found again) is locked: a camera 12° off *that* box reads "left", whatever comes after.
    const again = oldHostBox(LIVE[3]!);
    const near = cameraAt(again, 12, 15, target);
    for (let i = 0; i < 10; i += 1) { controller.onSignals(signal(i === 0 ? again : oldHostBox(LIVE[i % LIVE.length]!), near)); tick(200); }
    expect(lines().at(-1)).toBe('Ön henüz yok: sola doğru yürü');
  });
});

describe('device test 2: hysteresis', () => {
  const front = requestStep({ side: 'front' });
  const at = (azimuth: number) => signal(LOCKED, cameraAt(LOCKED, azimuth, 15, 1.4 * CONFIRMED.height));

  it('a pose gate enters at ±10° and leaves only past ±15°', () => {
    expect(guide(front, at(11)).gates.azimuth).toBe(false);
    expect(guide(front, at(11), false, { latch: { distance: true, azimuth: true, elevation: true } }).gates.azimuth).toBe(true);
    expect(guide(front, at(AZIMUTH_LEAVE_DEG + 1), false, { latch: { distance: true, azimuth: true, elevation: true } }).gates.azimuth).toBe(false);
  });

  it('a pose at the edge (9° / 11°) holds "kıpırdama" and the auto-shutter fires; without the latch it would flip', () => {
    const { controller, deps, tick, lines } = setup();
    for (let i = 0; i < 6; i += 1) { controller.onSignals(at(i % 2 === 0 ? 9 : 11)); tick(HOLD_MS / 4); }
    // Never a direction: "kıpırdama" until the shutter's own "Çekiliyor".
    expect(lines()[0]).toBe('Ön henüz yok: kıpırdama');
    expect(lines().every((line) => line === 'Ön henüz yok: kıpırdama' || line === 'Çekiliyor')).toBe(true);
    expect(deps.capture).toHaveBeenCalledWith({ target: 'front', role: 'view', part: null, auto: true });
    expect(guide(front, at(11)).prompt).toBe('left');
  });

  it('a direction stays at least 1.5 s before another replaces it; anything else is shown at once', () => {
    let shown = steadyPrompt(NO_PROMPT, 'left', 0);
    shown = steadyPrompt(shown, 'back', PROMPT_MIN_HOLD_MS - 1);
    expect(shown.prompt).toBe('left');
    expect(steadyPrompt(shown, 'back', PROMPT_MIN_HOLD_MS).prompt).toBe('back');
    expect(steadyPrompt(shown, 'hold', 1).prompt).toBe('hold');
    expect(steadyPrompt({ prompt: 'hold', since: 0 }, 'left', 1).prompt).toBe('left');
  });

  it('in the controller: alternating "left" and "closer" signals within 1.5 s show the first direction only', () => {
    const { controller, tick, lines } = setup();
    const target = 1.4 * CONFIRMED.height;
    const left = signal(LOCKED, cameraAt(LOCKED, 25, 15, target));
    const closer = signal(LOCKED, cameraAt(LOCKED, 0, 15, target + 0.3));
    for (let i = 0; i < 7; i += 1) { controller.onSignals(i % 2 === 0 ? left : closer); tick(200); }
    expect(new Set(lines())).toEqual(new Set(['Ön henüz yok: sola doğru yürü']));
    tick(PROMPT_MIN_HOLD_MS); controller.onSignals(closer);
    expect(lines().at(-1)).toBe('Ön henüz yok: biraz yaklaş');
  });
});

describe('device test 2: the 20 s fallback ("Buradan çek")', () => {
  // 60° off the front: the front is not seen from there (the right is).
  const far = signal(LOCKED, cameraAt(LOCKED, 60, 15, 1.4 * CONFIRMED.height));

  it('a target not reached in 20 s is shot from here: the line says so, the auto-shutter fires, and the loop moves on', async () => {
    const { controller, deps, tick, lines } = setup();
    // Signals every 200 ms: the count reaches 20 s on the signal at 20 s.
    for (let elapsed = 0; elapsed < TARGET_FALLBACK_MS; elapsed += 200) { controller.onSignals(far); tick(200); }
    expect(deps.capture).not.toHaveBeenCalled();
    expect(lines().at(-1)).toBe('Ön henüz yok: sola doğru yürü');
    tick(200); controller.onSignals(far);
    expect(lines().at(-1)).toBe('Ön henüz yok: buradan çek');
    tick(HOLD_MS); controller.onSignals(far);
    // OC-12 §21.2: a view shot from here keeps its request's target (no `manual`); its face label says what it shows.
    expect(deps.capture).toHaveBeenCalledWith({ target: 'front', role: 'view', part: null, auto: true });
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
    // The front is still missing (the pose does not show it) but was tried: another side is asked first.
    expect(controller.coverage.missingSides).toContain('front');
    expect(controller.currentRequest).not.toEqual({ side: 'front' });
    expect(deps.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'prompt', prompt: 'shoot_here', step: 'front' }));
  });

  it('the 20 s count does not run while the measure lines are up or the tracking is lost', () => {
    const { controller, deps, tick, lines } = setup();
    for (let elapsed = 0; elapsed < 30_000; elapsed += 200) {
      controller.onSignals(signal(LOCKED, far.camera!, elapsed % 400 === 0 ? { measure: 'measuring' } : { tracking: 'limited' }));
      tick(200);
    }
    expect(deps.capture).not.toHaveBeenCalled();
    expect(lines().some((line) => line.includes('buradan çek'))).toBe(false);
  });
});

describe('device test 2: each request says why', () => {
  it('names the missing side, the back, a part\'s close-up (tr and en)', () => {
    expect(i18n.t('objectCapture.guided.why.missing.right')).toBe('Sağ yan henüz yok');
    expect(i18n.t('objectCapture.guided.why.missing.back')).toBe('Arka görünmedi');
    expect(i18n.t('objectCapture.guided.why.part', { part: 'Kolçak' })).toBe('Kolçak yakın plan eksik');
    expect(i18n.t('objectCapture.guided.prompts.shoot_here')).toBe('buradan çek');
    expect(i18n.t('objectCapture.guided.why.missing.right', { lng: 'en' })).toBe('No right side yet');
    expect(i18n.t('objectCapture.guided.prompts.shoot_here', { lng: 'en' })).toBe('shoot from here');
  });

  it('has the same keys in tr and en, none empty (held sentences: PRODUCT_DEPTH_CAPTURE_SENTENCES_RELEASED is false)', () => {
    const keys = (value: unknown, prefix = ''): string[] => (value && typeof value === 'object'
      ? Object.entries(value).flatMap(([k, v]) => keys(v, `${prefix}.${k}`)) : [`${prefix}=${typeof value === 'string' && value.trim() !== ''}`]);
    expect(keys(tr.objectCapture.guided.why)).toEqual(keys(en.objectCapture.guided.why));
    expect(keys(tr.objectCapture.guided.why).every((k) => k.endsWith('=true'))).toBe(true);
    expect([tr.objectCapture.guided.prompts.shoot_here, en.objectCapture.guided.prompts.shoot_here].every(Boolean)).toBe(true);
  });

  it('a part close-up line starts with the part, in capitals for the language', () => {
    const { controller } = setup();
    const step = requestStep({ part: 'arm' });
    Object.assign(controller as unknown as { request: unknown }, { request: { part: 'arm' } });
    expect(controller.why(step)).toEqual({ code: 'missing_part', line: 'Kolçak yakın plan eksik' });
    expect(controller.line(step, 'closer')).toBe('Kolçak yakın plan eksik: biraz yaklaş');
  });
});
