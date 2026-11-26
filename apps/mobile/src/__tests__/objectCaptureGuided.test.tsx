import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Redirect, router } from 'expo-router';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import i18n from '../i18n';
import { parseProductCaptureDraft } from '../objectCapture/depthCapture';
import { guidedFormOf, GuidedCaptureScreen } from '../objectCapture/GuidedCaptureScreen';
import {
  appendGuidedDiagnostics, captureGuidedStill, GUIDED_ERROR_CODES, guidedCaptureErrorMessage, guidedCaptureLabels, resumeGuidedCapture, startGuidedCapture,
  subscribeGuidedCapture,
} from '../objectCapture/guidedCapture';
import { GuidedController, sizeCheckNumbers, STILL_FAILED_LINE_MS, type GuidedControllerDeps } from '../objectCapture/guidedController';
import { currentStep, markDone, markNotShot, NO_PROGRESS, notShotTargets, progressCounts, progressFromDraft } from '../objectCapture/guidedPlan';
import { HOLD_MS, PROMPT_KEYS, STORED_PAUSE_MS, type CaptureSignals } from '../objectCapture/guidance';
import { shotPlan } from '../objectCapture/shotPlan';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null) }));
let mockConsent: { state: string; userId: string | undefined; text: unknown } = { state: 'granted', userId: 'vendor-user-1', text: null };
jest.mock('../objectCapture/consent', () => ({
  useObjectCaptureConsent: () => ({ ...mockConsent, grant: 'unknown', request: null, give: jest.fn(), decline: jest.fn() }),
}));

const flushPromises = () => new Promise((r) => setImmediate(r));
const FIXTURE = readFileSync(resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__/capture-manifest-v2.json'), 'utf8');
const CAPTURE_ID = '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
const chair = shotPlan('cantilever_chair');
const step = (id: string) => chair.find((s) => s.id === id)!;

const flag = process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
const nativeModule = () => {
  const listeners: Record<string, (body: unknown) => void> = {};
  return {
    listeners,
    isProductDepthCaptureSupported: jest.fn(() => true),
    listProductDepthCaptures: jest.fn(async () => [
      { captureId: CAPTURE_ID, createdAt: '2026-11-26T12:00:00.123Z', frameCount: 3, status: 'draft', templateId: 'cantilever_chair' },
      { captureId: '1b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b', createdAt: '2026-11-26T12:00:00.123Z', frameCount: 9, status: 'finished', templateId: 'box_cabinet' },
    ]),
    readProductDepthCaptureManifest: jest.fn(async () => FIXTURE),
    readProductDepthCaptureDraft: jest.fn(async () => JSON.stringify({ ...JSON.parse(FIXTURE), status: 'draft', segments: 2 })),
    deleteProductDepthCapture: jest.fn(async () => undefined),
    startProductDepthCapture: jest.fn(async () => ({ status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' })),
    setProductCaptureGuidance: jest.fn(async () => undefined),
    setProductCaptureNotShot: jest.fn(async () => undefined),
    captureProductStill: jest.fn(async () => ({ index: 0, target: 'front', role: 'view', highResolution: true, depth: true, mask: true, sharpness: 300, frameCount: 1 })),
    addListener: jest.fn((event: string, listener: (body: unknown) => void) => { listeners[event] = listener; return { remove: jest.fn(() => { delete listeners[event]; }) }; }),
  };
};

beforeEach(async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReset();
  mockConsent = { state: 'granted', userId: 'vendor-user-1', text: null };
  await i18n.changeLanguage('tr');
});
afterEach(() => {
  if (flag === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flag;
  jest.restoreAllMocks();
});

describe('the plan progress', () => {
  it('walks the plan, skips not-shot steps and lists their targets for the manifest', () => {
    let progress = NO_PROGRESS;
    expect(currentStep(chair, progress)?.id).toBe('front');
    progress = markDone(progress, step('front'));
    expect(currentStep(chair, progress)?.id).toBe('side');
    progress = markNotShot(progress, step('side'));
    expect(currentStep(chair, progress)?.id).toBe('three_quarter');
    expect(markNotShot(progress, step('front'))).toBe(progress);
    expect(markDone(progress, step('front'))).toBe(progress);
    progress = markNotShot(progress, step('closeup_detail:frame'));
    expect(notShotTargets(chair, progress)).toEqual(['side', 'closeup_detail']);
    // A stored detail close-up of another part covers the target.
    expect(notShotTargets(chair, markDone(progress, step('closeup_detail:seat')))).toEqual(['side']);
    expect(progressCounts(chair, progress)).toEqual({ done: 1, notShot: 2, total: 9 });
    expect(markDone(progress, step('side')).notShot).not.toContain('side');
  });
  it('is through when every step is done or skipped', () => {
    let progress = NO_PROGRESS;
    for (const s of chair) progress = s.id === 'top' ? progress : markDone(progress, s);
    expect(currentStep(chair, progress)).toBeNull();
  });
  it('rebuilds a resumed capture from its draft frames and not-shot targets', () => {
    const progress = progressFromDraft(chair, [{ target: 'front', part: null }, { target: 'closeup_detail', part: 'seat' }, { target: 'manual', part: null }], ['side']);
    expect(progress).toEqual({ done: ['front', 'closeup_detail:seat'], notShot: ['side'] });
  });
});

describe('parseProductCaptureDraft', () => {
  const draft = { ...JSON.parse(FIXTURE), status: 'draft', segments: 2 };
  it('accepts a draft, also with no frame yet', () => {
    expect(parseProductCaptureDraft(JSON.stringify(draft))).toMatchObject({ status: 'draft', segments: 2, templateId: 'cantilever_chair' });
    expect(parseProductCaptureDraft(JSON.stringify({ ...draft, frames: [] }))?.frames).toEqual([]);
  });
  it.each<[string, Record<string, unknown>]>([
    ['a finished manifest', { status: undefined }], ['no session count', { segments: 0 }], ['a bad template', { templateId: 'sofa' }],
    ['a bad frame', { frames: [{ index: 3 }] }],
  ])('refuses %s', (_name, patch) => {
    expect(parseProductCaptureDraft(JSON.stringify({ ...draft, ...patch }))).toBeNull();
  });
});

describe('guidedFormOf', () => {
  const base = { templateId: 'cantilever_chair' as const, width: '', depth: '', height: '', againstWall: false, bottomVisible: true, hints: {} };
  it('turns cm into metres, keeps the template parts\' hints and declares the back unseen against a wall', () => {
    expect(guidedFormOf({ ...base, width: '52', depth: '58,5', height: '82', againstWall: true, hints: { seat: ' black leather ', back: '', door: 'oak' } }))
      .toEqual({ templateId: 'cantilever_chair', declared: { width: 0.52, depth: 0.585, height: 0.82 }, againstWall: true, bottomVisible: true,
        materialHints: { seat: 'black leather' }, declaredUnseen: ['back'] });
    expect(guidedFormOf(base)).toMatchObject({ declared: null, declaredUnseen: [] });
  });
  it.each([['partly filled', { width: '52' }], ['zero', { width: '0', depth: '1', height: '1' }], ['text', { width: 'a', depth: '1', height: '1' }],
    ['over 10 m', { width: '1001', depth: '1', height: '1' }]])('refuses sizes %s', (_name, patch) => {
    expect(guidedFormOf({ ...base, ...patch })).toBeNull();
  });
});

describe('GuidedController', () => {
  const SIZE = { width: 0.5, depth: 0.6, height: 0.8 };
  const ready = (patch: Partial<CaptureSignals> = {}) => ({
    tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.01,
    exposureOffsetEV: 0, floorFound: true, productPicked: true, capturing: false, frameCount: 0,
    box: { centre: [0, 0.4, -1], size: SIZE, yaw: 0, floorY: 0, source: 'depth' }, pose: { azimuth: 0, elevation: 15, distance: 1.12 },
    aim: { pitch: 0, yaw: 0 }, maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, timestamp: 1, ...patch,
  });
  const setup = (capture: GuidedControllerDeps['capture'] = jest.fn(async () => ({}))) => {
    let now = 0;
    const deps = {
      t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
      capture, onProgress: jest.fn(), now: () => now, hints: { seat: 'siyah deri' },
    };
    const controller = new GuidedController(chair, NO_PROGRESS, deps);
    return { controller, deps, tick: (ms: number) => { now += ms; } };
  };
  const flush = () => new Promise((r) => setImmediate(r));

  it('holds, fires one auto still for the current step after HOLD_MS, marks it done and moves to the next', async () => {
    const { controller, deps, tick } = setup();
    controller.onSignals(ready());
    expect(deps.setLine).toHaveBeenLastCalledWith('Önden: kıpırdama', '0/9 çekildi, 0 çekilmedi', true);
    tick(HOLD_MS); controller.onSignals(ready());
    expect(deps.capture).toHaveBeenCalledTimes(1);
    expect(deps.capture).toHaveBeenCalledWith({ target: 'front', role: 'view', part: null, auto: true });
    tick(100); controller.onSignals(ready());
    expect(deps.capture).toHaveBeenCalledTimes(1);
    await flush();
    expect(controller.progress.done).toEqual(['front']);
    expect(deps.onProgress).toHaveBeenCalledWith({ done: ['front'], notShot: [] });
    controller.onSignals(ready());
    expect(deps.setLine).toHaveBeenLastCalledWith('Sağ yandan: kaydedildi', '1/9 çekildi, 0 çekilmedi', true);
    tick(STORED_PAUSE_MS); controller.onSignals(ready());
    expect(deps.setLine).toHaveBeenLastCalledWith('Sağ yandan: sağa doğru yürü', '1/9 çekildi, 0 çekilmedi', true);
  });

  it('a failed still goes back to waiting without marking the step', async () => {
    const { controller, deps, tick } = setup(jest.fn(async () => { throw Object.assign(new Error('BUSY'), { code: 'BUSY' }); }));
    controller.onSignals(ready()); tick(HOLD_MS); controller.onSignals(ready());
    await flush();
    expect(controller.progress.done).toEqual([]);
    expect(controller.shutterState.phase).toBe('ready');
    expect(deps.onProgress).not.toHaveBeenCalled();
  });

  it('§19: a failed still shows its code, keeps the line over the next signals and never re-fires by itself', async () => {
    const capture = jest.fn(async (): Promise<unknown> => { throw Object.assign(new Error('STILL_WRITE_FAILED'), { code: 'STILL_WRITE_FAILED' }); });
    const { controller, deps, tick } = setup(capture);
    controller.onSignals(ready()); tick(HOLD_MS); controller.onSignals(ready());
    expect(capture).toHaveBeenCalledTimes(1);
    await flush();
    const failed = "Önden: kare kaydedilemedi (STILL_WRITE_FAILED); Deklanşör'e basıp tekrar dene";
    expect(deps.setLine).toHaveBeenLastCalledWith(failed, '0/9 çekildi, 0 çekilmedi', true);
    // The next signals (5 a second) do not overwrite it, and every gate held for longer than HOLD_MS fires nothing.
    for (let i = 0; i < 10; i += 1) { tick(200); controller.onSignals(ready()); }
    expect(capture).toHaveBeenCalledTimes(1);
    expect(deps.setLine).toHaveBeenLastCalledWith(failed, expect.any(String), true);
    // After the line's time the guidance speaks again and asks for the shutter (the auto-shutter stays off).
    tick(STILL_FAILED_LINE_MS); controller.onSignals(ready()); tick(HOLD_MS * 3); controller.onSignals(ready());
    expect(deps.setLine).toHaveBeenLastCalledWith("Önden: hazır; Deklanşör'e bas", expect.any(String), true);
    expect(capture).toHaveBeenCalledTimes(1);
    // The vendor's press takes it again; a stored still moves on and the auto-shutter is armed for the next step.
    capture.mockImplementationOnce(async () => ({}));
    controller.onAction('shutter');
    expect(capture).toHaveBeenCalledTimes(2);
    await flush();
    expect(controller.progress.done).toEqual(['front']);
    const side = ready({ pose: { azimuth: 90, elevation: 10, distance: 1.12 } });
    tick(STORED_PAUSE_MS); controller.onSignals(side); controller.onSignals(side); tick(HOLD_MS); controller.onSignals(side);
    expect(capture).toHaveBeenLastCalledWith({ target: 'side', role: 'view', part: null, auto: true });
  });

  it('§19: "Çekilmedi" after a failed still arms the auto-shutter for the next step', async () => {
    const capture = jest.fn(async () => { throw { code: 'NOT_READY' }; });
    const { controller, deps, tick } = setup(capture);
    controller.onSignals(ready()); tick(HOLD_MS); controller.onSignals(ready());
    await flush();
    expect(deps.setLine).toHaveBeenLastCalledWith(expect.stringContaining('(NOT_READY)'), expect.any(String), true);
    controller.onAction('notShot');
    expect(deps.setLine).toHaveBeenLastCalledWith('Sağ yandan: kıpırdama', expect.any(String), true);
    const side = { pose: { azimuth: 90, elevation: 10, distance: 1.12 } };
    controller.onSignals(ready(side)); tick(HOLD_MS); controller.onSignals(ready(side));
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it('"Çekilmedi" skips the current step and sends the not-shot targets', () => {
    const { controller, deps } = setup();
    controller.onSignals(ready());
    controller.onAction('notShot');
    expect(controller.progress.notShot).toEqual(['front']);
    expect(deps.setNotShot).toHaveBeenCalledWith(['front']);
    expect(deps.setLine).toHaveBeenLastCalledWith('Sağ yandan: kıpırdama', '0/9 çekildi, 1 çekilmedi', true);
  });

  it('the manual shutter takes the current step at once; the size question is answered by it instead', async () => {
    const { controller, deps } = setup();
    controller.onSignals(ready({ declaredDifference: { width: 0.05, depth: 0, height: 0, disagrees: true } }));
    expect(deps.setLine).toHaveBeenLastCalledWith(expect.stringContaining('ölçü yazdığından farklı'), expect.any(String), true);
    controller.onAction('shutter');
    expect(deps.capture).not.toHaveBeenCalled();
    controller.onSignals(ready({ declaredDifference: { width: 0.05, depth: 0, height: 0, disagrees: true } }));
    expect(deps.setLine).toHaveBeenLastCalledWith('Önden: kıpırdama', expect.any(String), true);
    controller.onAction('shutter');
    expect(deps.capture).toHaveBeenCalledWith({ target: 'front', role: 'view', part: null, auto: false });
    await flush();
    expect(controller.progress.done).toEqual(['front']);
  });

  it('§19: the size question shows the measured and typed sizes side by side in cm, with the difference', () => {
    const deps = { t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
      capture: jest.fn(async () => ({})), onProgress: jest.fn(), now: () => 0, hints: {}, declared: { width: 0.8, depth: 0.85, height: 1.0 } };
    const controller = new GuidedController(chair, NO_PROGRESS, deps);
    const box = { centre: [0, 0.5, -1] as [number, number, number], size: { width: 0.9612, depth: 0.8791, height: 1.0084 }, yaw: 0, floorY: 0, source: 'depth' as const };
    controller.onSignals(ready({ box, declaredDifference: { width: 0.2, depth: 0.03, height: 0.01, disagrees: true } }));
    expect(deps.setLine).toHaveBeenLastCalledWith(
      "Önden: ölçülen 96×88×101 cm · yazdığın 80×85×100 cm (fark +16/+3/+1 cm); doğruysa Deklanşör'e bas", '0/9 çekildi, 0 çekilmedi', true);
    // The shutter still answers it.
    controller.onAction('shutter');
    expect(deps.capture).not.toHaveBeenCalled();
    controller.onSignals(ready({ box, declaredDifference: { width: 0.2, depth: 0.03, height: 0.01, disagrees: true } }));
    expect(deps.setLine).toHaveBeenLastCalledWith('Önden: biraz geri', expect.any(String), true);
    expect(sizeCheckNumbers({ width: 0.704, depth: 0.85, height: 0.995 }, { width: 0.8, depth: 0.85, height: 1 }))
      .toEqual({ measured: '70×85×100', declared: '80×85×100', difference: '-10/0/0' });
    void i18n.changeLanguage('en');
    controller.onAction('productPicked');
    controller.onSignals(ready({ box, declaredDifference: { width: 0.2, depth: 0.03, height: 0.01, disagrees: true } }));
    expect(deps.setLine).toHaveBeenLastCalledWith(
      'From the front: measured 96×88×101 cm · typed 80×85×100 cm (difference +16/+3/+1 cm); if right, press Shutter', expect.any(String), true);
  });

  it('names the material and the vendor\'s hint on a material close-up, and says when the plan is through', () => {
    const progress = { done: chair.filter((s) => s.id !== 'closeup_detail:seat').map((s) => s.id), notShot: [] };
    const deps = { t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
      capture: jest.fn(async () => ({})), onProgress: jest.fn(), now: () => 0, hints: { seat: 'siyah deri' } };
    const controller = new GuidedController(chair, progress, deps);
    controller.onSignals(ready({ pose: { azimuth: 0, elevation: 0, distance: 0.55 } }));
    expect(deps.setLine).toHaveBeenLastCalledWith('Oturak malzemesine yakından (siyah deri): kıpırdama', '8/9 çekildi, 0 çekilmedi', true);
    const through = new GuidedController(chair, { done: chair.map((s) => s.id), notShot: [] }, deps);
    through.onSignals(ready());
    expect(deps.setLine).toHaveBeenLastCalledWith("Plan tamam: Bitir'e bas ya da ek kare çek", '9/9 çekildi, 0 çekilmedi', false);
    through.onAction('shutter');
    expect(deps.capture).toHaveBeenCalledWith({ target: 'manual', role: 'view', part: null, auto: false });
  });

  it('§19 diagnostics: one line per change of the prompt key or shutter phase, keys and plan ids only, never the line or a hint', async () => {
    const log = jest.fn();
    const capture = jest.fn(async (): Promise<unknown> => { throw { code: 'STILL_INVALID' }; });
    const deps = { t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
      capture, onProgress: jest.fn(), now: () => now, hints: { seat: 'siyah deri' }, log };
    let now = 0;
    const controller = new GuidedController(chair, NO_PROGRESS, deps);
    controller.onSignals(ready({ floorFound: false }));
    controller.onSignals(ready({ floorFound: false }));
    controller.onSignals(ready());
    now += HOLD_MS; controller.onSignals(ready());
    await flush();
    controller.onSignals(ready());
    expect(log.mock.calls.map(([fields]) => fields)).toEqual([
      { event: 'prompt', prompt: 'find_floor', shutter: 'ready', step: 'front' },
      { event: 'prompt', prompt: 'hold', shutter: 'holding', step: 'front' },
      { event: 'prompt', prompt: 'capturing', shutter: 'capturing', step: 'front' },
      { event: 'stillFailed', code: 'STILL_INVALID', step: 'front' },
      { event: 'prompt', prompt: 'still_failed', shutter: 'ready', step: 'front' },
    ]);
    const material = new GuidedController(chair, { done: chair.filter((s) => s.id !== 'closeup_detail:seat').map((s) => s.id), notShot: [] }, deps);
    material.onSignals(ready({ pose: { azimuth: 0, elevation: 0, distance: 0.55 } }));
    expect(log).toHaveBeenLastCalledWith({ event: 'prompt', prompt: 'hold', shutter: 'holding', step: 'closeup_detail:seat' });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/siyah|Önden|kıpırdama/);
    for (const [fields] of log.mock.calls) expect(Object.keys(fields).every((k) => ['event', 'prompt', 'shutter', 'step', 'code'].includes(k))).toBe(true);
  });

  it('§19 diagnostics: every key JS can log is in the native whitelist (ProductDepthDiagnostics.swift)', () => {
    const swift = readFileSync(resolve(__dirname, '../../modules/capabilities/ios/ProductDepthDiagnostics.swift'), 'utf8');
    const block = /static let prompts: Set<String> = \[([^\]]*)\]/.exec(swift)![1]!;
    const native = new Set([...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]));
    for (const key of [...PROMPT_KEYS, 'complete', 'still_failed', 'press_shutter']) expect(native.has(key)).toBe(true);
    const parts = /static let partIds: Set<String> = \[([^\]]*)\]/.exec(swift)![1]!;
    const nativeParts = new Set([...parts.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]));
    for (const template of ['cantilever_chair', 'four_leg_chair', 'box_cabinet'] as const) {
      for (const step of shotPlan(template)) if (step.part) expect(nativeParts.has(step.part)).toBe(true);
    }
    const jsKeys = /static let jsKeys: Set<String> = \[([^\]]*)\]/.exec(swift)![1]!;
    expect([...jsKeys.matchAll(/"([a-zA-Z]+)"/g)].map((m) => m[1]).sort()).toEqual(['code', 'prompt', 'shutter', 'step']);
  });

  it('ignores malformed signals', () => {
    const { controller, deps } = setup();
    controller.onSignals({ tracking: 'x' });
    expect(deps.setLine).not.toHaveBeenCalled();
  });
});

describe('the live bridge', () => {
  it('passes the form or the resume id with the Turkish native labels, and checks the results', async () => {
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const form = guidedFormOf({ templateId: 'box_cabinet', width: '', depth: '', height: '', againstWall: false, bottomVisible: true, hints: {} })!;
    await expect(startGuidedCapture('vendor-user-1', form)).resolves.toEqual({ status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' });
    expect(native.startProductDepthCapture).toHaveBeenCalledWith('vendor-user-1', guidedCaptureLabels(), form);
    expect(guidedCaptureLabels()).toEqual({ shutter: 'Deklanşör', notShot: 'Çekilmedi', pause: 'Ara ver', finish: 'Bitir', cancel: 'Vazgeç', pickProduct: 'Ürüne dokun',
      retry: 'Tekrar dene', interrupted: 'Kamera durdu; geri gelince kaldığın yerden devam eder',
      resumed: 'Kamera döndü; ürüne yeniden dokunman gerekebilir', failed: "Kamera hata verdi ({code}); Tekrar dene'ye bas" });
    await resumeGuidedCapture('vendor-user-1', CAPTURE_ID);
    expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID });
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'odd' } as never);
    await expect(startGuidedCapture('vendor-user-1', form)).rejects.toMatchObject({ code: 'CAPTURE_FAILED' });
    await expect(captureGuidedStill({ target: 'front', role: 'view', part: null, auto: true })).resolves.toMatchObject({ index: 0, highResolution: true });
    native.captureProductStill.mockResolvedValueOnce({ index: 'x' } as never);
    await expect(captureGuidedStill({ target: 'front', role: 'view', part: null, auto: true })).rejects.toMatchObject({ code: 'CAPTURE_FAILED' });
  });
  it('subscribes to signals and known actions, and unsubscribes', () => {
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const onSignals = jest.fn(), onAction = jest.fn();
    const stop = subscribeGuidedCapture(onSignals, onAction);
    native.listeners.onProductCaptureSignals!({ a: 1 });
    native.listeners.onProductCaptureAction!({ action: 'notShot' });
    native.listeners.onProductCaptureAction!({ action: 'explode' });
    expect(onSignals).toHaveBeenCalledWith({ a: 1 });
    expect(onAction).toHaveBeenCalledTimes(1);
    stop();
    expect(native.listeners).toEqual({});
  });
  it('§19: asks for the diagnostics file only with the test-stack flag, and appends JS lines only then', async () => {
    const native = { ...nativeModule(), appendProductCaptureDiagnostics: jest.fn(async () => true) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const form = guidedFormOf({ templateId: 'box_cabinet', width: '', depth: '', height: '', againstWall: false, bottomVisible: true, hints: {} })!;
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    await startGuidedCapture('vendor-user-1', form);
    expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), form);
    appendGuidedDiagnostics({ event: 'prompt', prompt: 'hold' });
    expect(native.appendProductCaptureDiagnostics).not.toHaveBeenCalled();
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    await startGuidedCapture('vendor-user-1', form);
    expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { ...form, diagnostics: true });
    await resumeGuidedCapture('vendor-user-1', CAPTURE_ID);
    expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true });
    appendGuidedDiagnostics({ event: 'prompt', prompt: 'hold' });
    expect(native.appendProductCaptureDiagnostics).toHaveBeenCalledWith({ event: 'prompt', prompt: 'hold' });
    // A client without the function, or one that refuses, changes nothing.
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    expect(() => appendGuidedDiagnostics({ event: 'prompt', prompt: 'hold' })).not.toThrow();
    native.appendProductCaptureDiagnostics.mockRejectedValueOnce(new Error('x'));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    expect(() => appendGuidedDiagnostics({ event: 'prompt', prompt: 'hold' })).not.toThrow();
    await flushPromises();
  });

  it('is unavailable off iOS or without the functions', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue({ ...nativeModule(), captureProductStill: undefined });
    await expect(startGuidedCapture('u', guidedFormOf({ templateId: 'box_cabinet', width: '', depth: '', height: '', againstWall: false, bottomVisible: true, hints: {} })!))
      .rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(subscribeGuidedCapture(jest.fn(), jest.fn())).toEqual(expect.any(Function));
  });
});

describe('GuidedCaptureScreen (own route, test stack only)', () => {
  const wrap = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
    <GuidedCaptureScreen /></SafeAreaProvider>);

  it.each([['the flag is off', undefined, true], ['the phone has no depth', '1', false]])('redirects when %s', async (_name, value, supported) => {
    if (value === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = value;
    const native = { ...nativeModule(), isProductDepthCaptureSupported: jest.fn(() => supported) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    expect(screen.queryByTestId('guided-capture')).toBeNull();
    expect(Redirect).toHaveBeenCalled();
    expect(native.startProductDepthCapture).not.toHaveBeenCalled();
  });

  it('with the flag on: the form starts a capture with its answers and shows the result; drafts can be resumed', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId('guided-drafts')).toBeTruthy());
    expect(screen.getByText('Kızaklı (konsol) sandalye: 3 kare')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('guided-template-box_cabinet'));
    await fireEvent.changeText(screen.getByTestId('guided-size-width'), '80');
    expect(screen.getByTestId('guided-size-error')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('guided-size-depth'), '40');
    await fireEvent.changeText(screen.getByTestId('guided-size-height'), '90');
    await fireEvent.changeText(screen.getByTestId('guided-hint-door'), 'meşe');
    await fireEvent.press(screen.getByTestId('guided-against-wall'));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe('Ara verildi: 4 kare. Kaldığın yerden devam edebilirsin.'));
    expect(native.startProductDepthCapture).toHaveBeenCalledWith('vendor-user-1', expect.any(Object), {
      templateId: 'box_cabinet', declared: { width: 0.8, depth: 0.4, height: 0.9 }, againstWall: true, bottomVisible: true,
      materialHints: { door: 'meşe' }, declaredUnseen: ['back'], diagnostics: true });
    // The listeners were attached for the session and removed after it.
    expect(native.addListener).toHaveBeenCalledWith('onProductCaptureSignals', expect.any(Function));
    expect(native.listeners).toEqual({});
    await fireEvent.press(screen.getByTestId(`guided-resume-${CAPTURE_ID}`));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true }));
  });

  it('§19: the screen gives the controller the typed size, so the live size question carries the numbers', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const native = nativeModule();
    let finish: (value: unknown) => void = () => undefined;
    native.startProductDepthCapture.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }) as never);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-template-four_leg_chair'));
    await fireEvent.changeText(screen.getByTestId('guided-size-width'), '80');
    await fireEvent.changeText(screen.getByTestId('guided-size-depth'), '85');
    await fireEvent.changeText(screen.getByTestId('guided-size-height'), '100');
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(native.listeners.onProductCaptureSignals).toBeDefined());
    native.listeners.onProductCaptureSignals!({
      tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.01,
      exposureOffsetEV: 0, floorFound: true, productPicked: true, capturing: false, frameCount: 0,
      box: { centre: [0, 0.5, -1], size: { width: 0.96, depth: 0.88, height: 1.01 }, yaw: 0, floorY: 0, source: 'depth' },
      pose: { azimuth: 0, elevation: 15, distance: 1.5 }, aim: { pitch: 0, yaw: 0 }, maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2,
      sharpness: 400, declaredDifference: { width: 0.2, depth: 0.035, height: 0.01, disagrees: true, tolerance: 0.1 }, timestamp: 1,
    });
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith(expect.objectContaining({
      line: "Önden: ölçülen 96×88×101 cm · yazdığın 80×85×100 cm (fark +16/+3/+1 cm); doğruysa Deklanşör'e bas" }));
    finish({ status: 'cancelled' });
    await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
  });

  it('§19: "Başka bir ürün" says at the start that there is no template yet, points to the photo route and never opens the camera', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    expect(screen.queryByTestId('guided-other-note')).toBeNull();
    expect(screen.getByTestId('guided-template-other')).toBeTruthy();
    expect(screen.getByText('Başka bir ürün (koltuk, kanepe, masa…)')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('guided-template-other'));
    expect(screen.getByTestId('guided-other-note').props.children).toBe(i18n.t('objectCapture.guided.otherProductNote'));
    expect(screen.getByTestId('guided-other-note').props.children).toContain('Ürününü 3D tara');
    // No size, hint or wall questions for it, no size error, and the start does nothing.
    expect(screen.queryByTestId('guided-size-width')).toBeNull();
    expect(screen.queryByTestId('guided-size-error')).toBeNull();
    await fireEvent.press(screen.getByTestId('guided-start'));
    expect(native.startProductDepthCapture).not.toHaveBeenCalled();
    expect(native.addListener).not.toHaveBeenCalled();
    // Back to a template: the form returns and starts.
    await fireEvent.press(screen.getByTestId('guided-template-box_cabinet'));
    expect(screen.queryByTestId('guided-other-note')).toBeNull();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenCalledTimes(1));
    expect(guidedFormOf({ templateId: 'other', width: '80', depth: '85', height: '100', againstWall: false, bottomVisible: true, hints: {} })).toBeNull();
  });

  it('§19: the native buttons\' labels are at most 10 characters (ProductCaptureControls.swift keeps 17 pt at 320 pt with them)', () => {
    for (const language of ['tr', 'en']) {
      for (const key of ['shutter', 'notShot', 'pause', 'finish', 'cancel']) {
        expect(i18n.t(`objectCapture.guided.native.${key}`, { lng: language }).length).toBeLessThanOrEqual(10);
      }
    }
  });

  it('§19: a "Bitir" kept as paused because it could not be written says so, with the code', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const native = nativeModule();
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 6, endReason: 'storage' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children)
      .toBe('Çekim bitirilemedi ya da tam kaydedilemedi (STORAGE_FAILED); 6 kare duruyor. Ara verilen çekimlerden devam et.'));
  });

  it('shows nothing to start until the OBJECT_CAPTURE consent is granted', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    mockConsent = { state: 'declined', userId: 'vendor-user-1', text: null };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    const screen = await wrap();
    expect(screen.getByTestId('guided-capture')).toBeTruthy();
    expect(screen.queryByTestId('guided-start')).toBeNull();
  });

  it('shows the guided screen\'s own sentence with the code when the start fails (§19)', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const native = nativeModule();
    native.startProductDepthCapture.mockRejectedValueOnce({ code: 'STORAGE_FULL' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-error').props.children)
      .toBe("Telefonda yer yetmiyor (STORAGE_FULL). En az 500 MB yer aç, sonra Tekrar dene'ye bas."));
  });

  describe('§19: no error from the native start or resume takes the vendor off the screen', () => {
    const codes = [...GUIDED_ERROR_CODES, 'STILL_WRITE_FAILED', 'SOMETHING_NEW'];
    it.each(codes)('start rejecting %s: the code on screen, "Tekrar dene" starts the same form again', async (code) => {
      process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
      const native = nativeModule();
      native.startProductDepthCapture.mockRejectedValueOnce({ code });
      jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
      const screen = await wrap();
      await waitFor(() => expect(screen.getByTestId('guided-drafts')).toBeTruthy());
      jest.mocked(Redirect).mockClear();
      await fireEvent.changeText(screen.getByTestId('guided-size-width'), '80');
      await fireEvent.changeText(screen.getByTestId('guided-size-depth'), '85');
      await fireEvent.changeText(screen.getByTestId('guided-size-height'), '100');
      await fireEvent.press(screen.getByTestId('guided-start'));
      await waitFor(() => expect(screen.getByTestId('guided-retry')).toBeTruthy());
      const shown = code === 'SOMETHING_NEW' || code === 'STILL_WRITE_FAILED' ? 'UNKNOWN' : code;
      expect(screen.getByTestId('guided-error').props.children).toBe(i18n.t(`objectCapture.guided.errors.${shown}`, { code }));
      expect(screen.getByTestId('guided-error').props.children).toContain(`(${code})`);
      expect(screen.getByTestId('guided-capture')).toBeTruthy();
      expect(Redirect).not.toHaveBeenCalled();
      expect(router.push).not.toHaveBeenCalled(); expect(router.replace).not.toHaveBeenCalled(); expect(router.back).not.toHaveBeenCalled();
      const first = native.startProductDepthCapture.mock.calls[0];
      await fireEvent.press(screen.getByTestId('guided-retry'));
      await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenCalledTimes(2));
      expect(native.startProductDepthCapture.mock.calls[1]).toEqual(first);
      await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
      expect(screen.queryByTestId('guided-retry')).toBeNull();
    });
    it.each(codes)('resume rejecting %s: the code on screen, "Tekrar dene" resumes the same draft', async (code) => {
      process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
      const native = nativeModule();
      native.startProductDepthCapture.mockRejectedValueOnce({ code });
      jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
      const screen = await wrap();
      await waitFor(() => expect(screen.getByTestId('guided-drafts')).toBeTruthy());
      jest.mocked(Redirect).mockClear();
      await fireEvent.press(screen.getByTestId(`guided-resume-${CAPTURE_ID}`));
      await waitFor(() => expect(screen.getByTestId('guided-retry')).toBeTruthy());
      expect(screen.getByTestId('guided-error').props.children).toContain(`(${code})`);
      expect(Redirect).not.toHaveBeenCalled();
      expect(router.push).not.toHaveBeenCalled(); expect(router.replace).not.toHaveBeenCalled(); expect(router.back).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByTestId('guided-retry'));
      await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenCalledTimes(2));
      expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), expect.objectContaining({ resumeCaptureId: CAPTURE_ID }));
    });
    it('has a sentence with the code for every native code, and an unknown one', () => {
      for (const code of GUIDED_ERROR_CODES) expect(guidedCaptureErrorMessage({ code })).toContain(`(${code})`);
      expect(guidedCaptureErrorMessage({ code: 'NEW_CODE' })).toBe("Çekim açılamadı (NEW_CODE). Tekrar dene'ye bas.");
      expect(guidedCaptureErrorMessage(new Error('x'))).toBe("Çekim açılamadı (UNKNOWN). Tekrar dene'ye bas.");
      expect(guidedCaptureErrorMessage({ code: 'lower case words' })).toContain('(UNKNOWN)');
    });
  });
});
