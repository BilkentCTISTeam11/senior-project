import type * as ReactNativeModule from 'react-native';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Redirect, router } from 'expo-router';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import i18n from '../i18n';
import { AI_ROLES, CaptureAiError, type AiRole, type GuideAnswer } from '../objectCapture/captureAi';
import { parseProductCaptureDraft, PRODUCT_CAPTURE_TEMPLATES } from '../objectCapture/depthCapture';
import { draftRunning, guidedFormOf, GuidedCaptureScreen, PROVISIONAL_TEMPLATE_ID } from '../objectCapture/GuidedCaptureScreen';
import {
  appendGuidedDiagnostics, captureGuidedStill, endGuidedCapture, GUIDED_ERROR_CODES, guidedCaptureErrorMessage, guidedCaptureLabels, prepareGuidedAiImage,
  resumeGuidedCapture, setGuidedLine, setGuidedTemplate, setGuidedUnseen, startGuidedCapture, subscribeGuidedCapture,
} from '../objectCapture/guidedCapture';
import {
  BLURRED_LINE_MS, GUIDE_WAIT_MS, GuidedController, MAX_GUIDE_FAILURES, sizeCheckNumbers, STILL_FAILED_LINE_MS, type GuidedControllerDeps, type GuidedStart,
} from '../objectCapture/guidedController';
import { currentStep, markDone, markNotShot, NO_PROGRESS, notShotTargets, progressCounts, progressFromDraft } from '../objectCapture/guidedPlan';
import { fakeXhr, type FakeXhrRegistry } from '../test-utils/fakeXhr';
import { HOLD_MS, PROMPT_KEYS, STORED_PAUSE_MS, type CaptureSignals, type SignalBox, type TurnMode } from '../objectCapture/guidance';
import { materialParts, shotPlan, stepDistance } from '../objectCapture/shotPlan';
import { poseFromPosition, requestStep, type CoverageRequest } from '../objectCapture/coverage';
import type { ResumedStill } from '../objectCapture/guidedController';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null),
  useLocalSearchParams: () => ({}), useFocusEffect: jest.fn() }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), PATCH: jest.fn() }, useMe: jest.fn() }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn(async () => undefined) } }));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual<typeof ReactNativeModule>('react-native');
  return { Image: (props: Record<string, unknown>) => <View {...props} /> };
});
// OC-15 P2: the product step's list (no products here: the test build goes on without one).
jest.mock('../objectCapture/products.api', () => ({ useScanProducts: () => ({ data: { pages: [] }, isPending: false, isError: false, hasNextPage: false }) }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: async () => 'test-token' }) } }));
let mockConsent: { state: string; userId: string | undefined; text: unknown } = { state: 'granted', userId: 'vendor-user-1', text: null };
// OC-15 P2: the vendor build's screen guard reads the vendor (unused in the test build).
let mockVendorRead: { data: { status: string } | undefined; isLoading: boolean } = { data: { status: 'APPROVED' }, isLoading: false };
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => mockVendorRead }));
jest.mock('../objectCapture/consent', () => ({
  useObjectCaptureConsent: () => ({ ...mockConsent, grant: 'unknown', request: null, give: jest.fn(), decline: jest.fn(), undecline: jest.fn() }),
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
const xhrRegistries: FakeXhrRegistry[] = [];
afterEach(() => {
  while (xhrRegistries.length > 0) xhrRegistries.pop()!.restore();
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
  it('§20: reads the template and size confirmations, false when absent (a draft from before), and takes the armchair', () => {
    expect(parseProductCaptureDraft(JSON.stringify(draft))).toMatchObject({ templateConfirmed: false, sizeConfirmed: false });
    expect(parseProductCaptureDraft(JSON.stringify({ ...draft, templateId: 'armchair', templateConfirmed: true, sizeConfirmed: true })))
      .toMatchObject({ templateId: 'armchair', templateConfirmed: true, sizeConfirmed: true });
    expect(parseProductCaptureDraft(JSON.stringify({ ...draft, templateConfirmed: 'yes' }))?.templateConfirmed).toBe(false);
  });
  it.each<[string, Record<string, unknown>]>([
    ['a finished manifest', { status: undefined }], ['no session count', { segments: 0 }], ['a bad template', { templateId: 'sofa' }],
    ['a bad frame', { frames: [{ index: 3 }] }],
  ])('refuses %s', (_name, patch) => {
    expect(parseProductCaptureDraft(JSON.stringify({ ...draft, ...patch }))).toBeNull();
  });
});

describe('guidedFormOf (§20: no template asked, sizes optional, one hint)', () => {
  const base = { width: '', depth: '', height: '', hint: '' };
  it('turns cm into metres and keeps the one hint; §12 P2.3: no wall, no bottom (the sheet asks them); the template is a placeholder', () => {
    expect(guidedFormOf({ ...base, width: '52', depth: '58,5', height: '82', hint: ' kahve kumaş, ahşap ayak ' }))
      .toEqual({ templateId: PROVISIONAL_TEMPLATE_ID, declared: { width: 0.52, depth: 0.585, height: 0.82 }, againstWall: false, bottomVisible: false,
        materialHints: { product: 'kahve kumaş, ahşap ayak' }, declaredUnseen: [] });
    expect(guidedFormOf(base)).toEqual({ templateId: 'armchair', declared: null, againstWall: false, bottomVisible: false, materialHints: {}, declaredUnseen: [] });
  });
  it.each([['partly filled', { width: '52' }], ['zero', { width: '0', depth: '1', height: '1' }], ['text', { width: 'a', depth: '1', height: '1' }],
    ['over 10 m', { width: '1001', depth: '1', height: '1' }]])('refuses sizes %s', (_name, patch) => {
    expect(guidedFormOf({ ...base, ...patch })).toBeNull();
  });
});

const SIZE = { width: 0.5, depth: 0.6, height: 0.8 };
const BOX = { centre: [0, 0.4, -1] as [number, number, number], size: SIZE, yaw: 0, floorY: 0, source: 'depth' as const };
/** Signals with every gate open at a pose (azimuth, elevation; the view's distance for this box by default). */
const signal = (patch: Partial<CaptureSignals> = {}): CaptureSignals => ({
  tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.01,
  exposureOffsetEV: 0, floorFound: true, productPicked: true, capturing: false, frameCount: 0, box: BOX, pose: { azimuth: 0, elevation: 15, distance: 1.12 },
  aim: { pitch: 0, yaw: 0 }, maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, measure: 'confirmed',
  measuredSize: SIZE, timestamp: 1, ...patch,
});
const at = (azimuth: number, elevation: number, distance = 1.12) => signal({ pose: { azimuth, elevation, distance } });
const POSES = { front: at(0, 15), threeQuarter: at(-45, 20), right: at(90, 10), back: at(180, 15), left: at(-90, 10), top: at(0, 55, 0.96) };
const flush = async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r)); };
// OC-12 §21.2: the answers carry faces; these say nothing (unknown, confidence 0), so the §20 tests keep counting by the
// poses (objectCaptureFaces.test.ts covers the labels).
const NO_FACE = { face: 'unknown' as const, faceYawDeg: 0, faceConfidence: 0 };
const RECOGNISED = { answer: { product: 'Berjer', parts: ['leg', 'seat', 'cushion', 'back', 'arm'] as AiRole[], template: 'armchair' as const, confidence: 0.82, reason: 'x',
  faces: [NO_FACE, NO_FACE] }, usd: 0.0003, ms: 1200 };
const guided = (patch: Partial<GuideAnswer> = {}): { answer: GuideAnswer; usd: number; ms: number } => (
  { answer: { blurred: false, partsSeen: [] as AiRole[], next: null, reason: null, ...NO_FACE, ...patch }, usd: 0.0002, ms: 900 });

describe('GuidedController (§20: the adaptive loop)', () => {
  const setup = (start: Partial<GuidedStart> = {}, patch: Partial<GuidedControllerDeps> = {}) => {
    let now = 0, index = start.stills?.length ?? 0;
    const base = {
      t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
      capture: jest.fn(async (): Promise<unknown> => ({ index: index++, sharpness: 300, mask: true, maskMargin: 0.1, transform: null, measuredSize: SIZE })),
      now: () => now, hints: { product: 'kahve kumaş' }, log: jest.fn(),
      setTemplate: jest.fn(async () => true), setUnseen: jest.fn(async () => true), end: jest.fn(async () => true),
      aiImage: jest.fn(async (i: number) => ({ uri: `file:///c/${String(i).padStart(3, '0')}.ai.jpg` })),
      recognise: jest.fn(async () => RECOGNISED), guideAi: jest.fn(async () => guided()),
    };
    // A patched function is a jest.fn too (or absent, for an older client).
    const deps = { ...base, ...patch } as typeof base;
    const controller = new GuidedController({ templateId: 'armchair', templateConfirmed: false, againstWall: false, bottomVisible: false, ...start }, deps);
    const tick = (ms: number) => { now += ms; };
    /** Holds a pose until the auto-shutter fires, lets the still store, then waits out the stored pause. */
    const shoot = async (s: CaptureSignals) => {
      controller.onSignals(s); tick(HOLD_MS); controller.onSignals(s);
      await flush();
      tick(STORED_PAUSE_MS); controller.onSignals(s);
    };
    // OC-12 §21.3: the fifth argument is the dial (objectCaptureFaces.test.ts checks it).
    const lastLine = () => deps.setLine.mock.calls.at(-1)!.slice(0, 4) as [string, string, boolean, { id: string; label: string }[]];
    return { controller, deps, tick, shoot, lastLine };
  };

  it('opens with the front, then the front-left three-quarter, each fired by the auto-shutter', async () => {
    const { controller, deps, tick, shoot, lastLine } = setup();
    controller.onSignals(POSES.front);
    expect(lastLine()).toEqual(['Önden başlıyoruz: kıpırdama', '', true, []]);
    tick(HOLD_MS); controller.onSignals(POSES.front);
    expect(deps.capture).toHaveBeenCalledWith({ target: 'front', role: 'view', part: null, auto: true });
    await flush();
    controller.onSignals(POSES.front);
    expect(lastLine()).toEqual(['Kaydedildi', '', true, []]);
    tick(STORED_PAUSE_MS); controller.onSignals(POSES.front);
    expect(lastLine()[0]).toBe('Sol ön çapraz henüz yok: sola doğru yürü');
    await shoot(POSES.threeQuarter);
    expect(deps.capture).toHaveBeenLastCalledWith({ target: 'three_quarter', role: 'view', part: null, auto: true });
  });

  it('no still while the AR measure lines are up: the line asks for "Doğru", the shutter does nothing', async () => {
    const { controller, deps, tick, lastLine } = setup();
    const measuring = signal({ measure: 'measuring' });
    controller.onSignals(measuring); tick(HOLD_MS * 3); controller.onSignals(measuring);
    controller.onAction('shutter');
    expect(deps.capture).not.toHaveBeenCalled();
    expect(lastLine()[0]).toBe(i18n.t('objectCapture.guided.prompts.measure'));
    expect(lastLine()[0]).toContain("Doğru'ya bas");
    // After "Doğru" the box carries the confirmed size, sent with the name call.
    controller.onAction('sizeConfirmed', { size: { width: 0.74, depth: 0.78, height: 0.96 } });
    controller.onSignals(POSES.front); tick(HOLD_MS); controller.onSignals(POSES.front);
    expect(deps.capture).toHaveBeenCalledTimes(1);
  });

  it('recognise → one line with "Onayla" / "Değiştir"; "Onayla" sets the template natively and the loop goes on', async () => {
    const { controller, deps, shoot, lastLine } = setup();
    controller.onAction('sizeConfirmed', { size: { width: 0.74, depth: 0.78, height: 0.96 } });
    await shoot(POSES.front);
    await shoot(POSES.threeQuarter);
    expect(deps.aiImage.mock.calls.map(([i]) => i)).toEqual([0, 1]);
    expect(deps.recognise).toHaveBeenCalledWith([{ uri: 'file:///c/000.ai.jpg' }, { uri: 'file:///c/001.ai.jpg' }], { product: 'kahve kumaş' },
      { width: 0.74, depth: 0.78, height: 0.96 });
    await flush();
    expect(controller.phase).toBe('proposal');
    expect(lastLine()).toEqual(['Berjer: ayak, oturak, minder, sırt, kolçak', '', false,
      [{ id: 'confirm', label: 'Onayla' }, { id: 'change', label: 'Değiştir' }]]);
    // No still while the vendor decides.
    const captures = deps.capture.mock.calls.length;
    controller.onSignals(POSES.right); controller.onAction('shutter');
    expect(deps.capture).toHaveBeenCalledTimes(captures);
    controller.onAction('choice', { id: 'confirm' });
    expect(deps.setTemplate).toHaveBeenCalledWith('armchair');
    expect(controller.template).toEqual({ id: 'armchair', confirmed: true, none: false, decided: true });
    expect(controller.parts).toEqual(['leg', 'seat', 'cushion', 'back', 'arm']);
    expect(controller.currentRequest).toEqual({ side: 'right' });
    controller.onSignals(POSES.right);
    expect(lastLine()[0]).toBe('Sağ yan henüz yok: kıpırdama');
    // OC-12 §21.6: with the answer's parts, confidence, faces and reason (the model's text; 'x' here).
    expect(deps.log).toHaveBeenCalledWith({ event: 'ai', kind: 'recognise', ok: true, ms: 0, usd: 0.0003, template: 'armchair',
      parts: 'leg,seat,cushion,back,arm', confidence: 0.82, faces: 'unknown,unknown', faceConfidences: '0,0', aiReason: 'x' });
  });

  it('"Değiştir" opens the template chips; a chip sets that template and its own parts', async () => {
    const { controller, deps, shoot, lastLine } = setup();
    await shoot(POSES.front); await shoot(POSES.threeQuarter); await flush();
    controller.onAction('choice', { id: 'change' });
    expect(lastLine()[0]).toBe('Ürün tipini seç');
    expect(lastLine()[3].map((c) => c.id)).toEqual(['template:cantilever_chair', 'template:four_leg_chair', 'template:box_cabinet', 'template:armchair', 'template:none']);
    controller.onAction('choice', { id: 'template:four_leg_chair' });
    expect(deps.setTemplate).toHaveBeenCalledWith('four_leg_chair');
    expect(controller.parts).toEqual(['leg', 'seat', 'back']);
    expect(controller.phase).toBe('shooting');
  });

  describe('OC-14 template optional: no template goes on with the generic coverage loop', () => {
    const NONE = (parts: AiRole[] = RECOGNISED.answer.parts) => jest.fn(async () => ({ ...RECOGNISED, answer: { ...RECOGNISED.answer, product: 'Üçlü kanepe',
      template: 'none' as const, parts } }));

    it('a "none" answer continues shooting at once: setNoTemplate once, setTemplate never, the AI\'s parts, no photo route', async () => {
      const setNoTemplate = jest.fn(async () => true);
      const { controller, deps, shoot, lastLine } = setup({}, { recognise: NONE(), setNoTemplate } as Partial<GuidedControllerDeps>);
      controller.onAction('sizeConfirmed', { size: SIZE });
      await shoot(POSES.front); await shoot(POSES.threeQuarter); await flush();
      expect(controller.phase).toBe('shooting');
      expect(controller.template).toEqual({ id: 'armchair', confirmed: false, none: true, decided: true });
      expect(controller.parts).toEqual(RECOGNISED.answer.parts);
      expect(setNoTemplate).toHaveBeenCalledTimes(1);
      expect(deps.setTemplate).not.toHaveBeenCalled();
      expect(lastLine()[3]).toEqual([]);
      // The loop asks the next missing side and takes it.
      const captures = deps.capture.mock.calls.length;
      await shoot(POSES.right);
      expect(deps.capture.mock.calls.length).toBe(captures + 1);
      expect(deps.end).not.toHaveBeenCalledWith('paused');
      expect(deps.setLine.mock.calls.some((c) => /Fotoğrafla tara|Fotoğraflı yola/.test(String(c[0])))).toBe(false);
    });

    it('the "Başka bir ürün" chip does the same, also after a templated proposal and "Değiştir" (then with that answer\'s parts)', async () => {
      // The AI unreachable: the chips; none of the template's parts.
      const setNoTemplate = jest.fn(async () => true);
      const off = setup({}, { recognise: jest.fn(async () => { throw new CaptureAiError('TIMEOUT', 0); }), setNoTemplate } as Partial<GuidedControllerDeps>);
      await off.shoot(POSES.front); await off.shoot(POSES.threeQuarter); await flush();
      expect(off.controller.phase).toBe('choosing');
      off.controller.onAction('choice', { id: 'template:none' });
      expect(off.controller.phase).toBe('shooting');
      expect(off.controller.template.none).toBe(true);
      expect(off.controller.parts).toEqual([]);
      expect(setNoTemplate).toHaveBeenCalledTimes(1);
      expect(off.deps.setTemplate).not.toHaveBeenCalled();
      // A templated proposal, then "Değiştir" and the chip.
      const after = jest.fn(async () => true);
      const proposed = setup({}, { setNoTemplate: after } as Partial<GuidedControllerDeps>);
      await proposed.shoot(POSES.front); await proposed.shoot(POSES.threeQuarter); await flush();
      expect(proposed.controller.phase).toBe('proposal');
      proposed.controller.onAction('choice', { id: 'change' });
      proposed.controller.onAction('choice', { id: 'template:none' });
      expect(proposed.controller.template).toEqual({ id: 'armchair', confirmed: false, none: true, decided: true });
      expect(proposed.controller.parts).toEqual(RECOGNISED.answer.parts);
      expect(after).toHaveBeenCalledTimes(1);
      expect(proposed.deps.setTemplate).not.toHaveBeenCalled();
    });

    it('a late "none" answer (outside the name call\'s phase) is ignored', async () => {
      let answer: (value: unknown) => void = () => undefined;
      const recognise = jest.fn(() => new Promise((resolve) => { answer = resolve; }));
      const setNoTemplate = jest.fn(async () => true);
      const { controller, shoot } = setup({}, { recognise, setNoTemplate } as unknown as Partial<GuidedControllerDeps>);
      await shoot(POSES.front); await shoot(POSES.threeQuarter); await flush();
      expect(controller.phase).toBe('recognising');
      // The phase has moved on (as when the chips came up meanwhile): the answer no longer decides.
      Object.assign(controller as unknown as { phaseValue: string }, { phaseValue: 'choosing' });
      answer(await NONE()());
      await flush();
      expect(controller.phase).toBe('choosing');
      expect(controller.template.decided).toBe(false);
      expect(setNoTemplate).not.toHaveBeenCalled();
    });

    it('before a choice the parts are [] (the recognise request logs none, never the placeholder\'s); the guide request carries [] or the AI\'s', async () => {
      let partsAtRecognise: string[] | null = null;
      const parts = { current: null as GuidedController | null };
      const recognise = jest.fn(async () => { partsAtRecognise = [...parts.current!.parts]; throw new CaptureAiError('TIMEOUT', 0); });
      const off = setup({}, { recognise } as Partial<GuidedControllerDeps>);
      parts.current = off.controller;
      expect(off.controller.parts).toEqual([]);
      await off.shoot(POSES.front); await off.shoot(POSES.threeQuarter); await flush();
      expect(partsAtRecognise).toEqual([]);
      off.controller.onAction('choice', { id: 'template:none' });
      await off.shoot(POSES.right); await flush();
      expect(off.deps.guideAi).toHaveBeenCalledWith(expect.anything(), expect.anything(), [], null);
      const named = setup({}, { recognise: NONE(['arm', 'seat']) } as Partial<GuidedControllerDeps>);
      await named.shoot(POSES.front); await named.shoot(POSES.threeQuarter); await flush();
      await named.shoot(POSES.right); await flush();
      expect(named.deps.guideAi).toHaveBeenCalledWith(expect.anything(), expect.anything(), ['arm', 'seat'], 'Üçlü kanepe');
    });

    it('the generic loop ends on the five sides, the size and 4 counted views (no parts named)', async () => {
      const { controller, deps, shoot } = setup({}, { recognise: NONE([]) } as Partial<GuidedControllerDeps>);
      await shoot(POSES.front); await shoot(POSES.threeQuarter); await flush();
      for (let i = 0; i < 8 && deps.end.mock.calls.length === 0; i += 1) {
        const request = controller.currentRequest;
        const side = 'side' in request ? request.side : 'front';
        await shoot(POSES[side as keyof typeof POSES] ?? POSES.front); await flush();
      }
      expect(deps.end).toHaveBeenCalledWith('finished');
      expect(controller.coverage.sidesSeen).toEqual(['front', 'right', 'back', 'left', 'top']);
      expect(controller.coverage.done).toBe(true);
      expect(controller.coverage.viewStills).toBeGreaterThanOrEqual(4);
    });

    it('a named part is asked as its close-up, then dropped after two misses', async () => {
      const { controller, deps, shoot, tick } = setup({}, { recognise: NONE(['arm']) } as Partial<GuidedControllerDeps>);
      await shoot(POSES.front); await shoot(POSES.threeQuarter); await flush();
      for (let i = 0; i < 8 && !('part' in controller.currentRequest); i += 1) {
        const request = controller.currentRequest;
        await shoot(POSES[('side' in request ? request.side : 'front') as keyof typeof POSES] ?? POSES.front); await flush();
      }
      expect(controller.currentRequest).toEqual({ part: 'arm' });
      // Two close-ups shot for it (the 20 s fallback) that the AI answers without the arm: a miss each, then dropped.
      const shotsBefore = deps.capture.mock.calls.length;
      for (let i = 0; i < 60 && deps.capture.mock.calls.length < shotsBefore + 2; i += 1) {
        controller.onSignals(POSES.right); tick(1000); await flush();
      }
      tick(GUIDE_WAIT_MS + STORED_PAUSE_MS); controller.onSignals(POSES.right); await flush();
      expect((deps.capture.mock.calls as unknown as [{ target: string }][]).slice(shotsBefore).map(([r]) => r.target)).toEqual(['closeup_detail', 'closeup_detail']);
      // Dropped: no longer required (a part is never in the manifest's droppedRequests, which holds sides).
      expect(controller.coverage.missingParts).toEqual([]);
      expect(controller.coverage.partsSeen).toEqual([]);
      expect(deps.end).toHaveBeenCalledWith('finished');
    });

    it('a resumed "none" draft: parts [], no name call, the loop goes on', () => {
      const stills = [0, 1].map((index) => ({ index, role: 'view' as const, sharpness: 300, mask: true, transform: null, face: null, faceConfidence: null }));
      const { controller, deps } = setup({ templateNone: true, stills });
      controller.onSignals(POSES.right);
      expect(deps.recognise).not.toHaveBeenCalled();
      expect(controller.phase).toBe('shooting');
      expect(controller.template).toEqual({ id: 'armchair', confirmed: false, none: true, decided: true });
      expect(controller.parts).toEqual([]);
    });
  });

  it.each([
    ['the AI is off (404)', new CaptureAiError('NOT_FOUND', 404)], ['a timeout', new CaptureAiError('TIMEOUT', 0)],
    ['no network', new CaptureAiError('NETWORK', 0)], ['an invalid answer', new CaptureAiError('AI_INVALID_ANSWER', 502)],
  ])('recognise failing on %s: the chips, with a line that the AI could not be reached', async (_name, error) => {
    const { controller, deps, shoot, lastLine } = setup({}, { recognise: jest.fn(async () => { throw error; }) });
    await shoot(POSES.front); await shoot(POSES.threeQuarter); await flush();
    expect(controller.phase).toBe('choosing');
    expect(lastLine()[0]).toBe('Yapay zekâya ulaşılamadı; ürün tipini sen seç');
    expect(lastLine()[3]).toHaveLength(5);
    // Device test 2: with the HTTP status when there was an answer (and the reason when the error has one).
    expect(deps.log).toHaveBeenCalledWith({ event: 'ai', kind: 'recognise', ok: false, ms: 0, code: error.code, ...(error.status > 0 ? { status: error.status } : {}) });
  });

  it('without the AI functions (an older client): the chips at once', async () => {
    const { controller, shoot, lastLine } = setup({}, { recognise: undefined, aiImage: undefined, guideAi: undefined });
    await shoot(POSES.front); await shoot(POSES.threeQuarter);
    expect(controller.phase).toBe('choosing');
    expect(lastLine()[0]).toBe('Yapay zekâya ulaşılamadı; ürün tipini sen seç');
  });

  const confirmed = async (patch: Partial<GuidedControllerDeps> = {}, start: Partial<GuidedStart> = {}) => {
    const t = setup(start, patch);
    await t.shoot(POSES.front); await t.shoot(POSES.threeQuarter); await flush();
    t.controller.onAction('choice', { id: 'confirm' });
    return t;
  };

  it('guide: the AI\'s next request is taken when it answers within 4 s (and the shutter waits for it)', async () => {
    let answer: (value: ReturnType<typeof guided>) => void = () => undefined;
    const guideAi = jest.fn(() => new Promise<ReturnType<typeof guided>>((resolve) => { answer = resolve; }));
    const { controller, deps, tick, lastLine } = await confirmed({ guideAi });
    controller.onSignals(POSES.right); tick(HOLD_MS); controller.onSignals(POSES.right);
    await flush();
    expect(guideAi).toHaveBeenCalledWith({ uri: 'file:///c/002.ai.jpg' }, { sidesSeen: ['front', 'right', 'left'], partsSeen: [] },
      ['leg', 'seat', 'cushion', 'back', 'arm'], 'Berjer');
    // The rules' next (the back, nearest from the right) stands meanwhile; the shutter does not fire while the call is out.
    expect(controller.currentRequest).toEqual({ side: 'back' });
    const captures = deps.capture.mock.calls.length;
    tick(STORED_PAUSE_MS); controller.onSignals(POSES.back); tick(HOLD_MS); controller.onSignals(POSES.back); tick(HOLD_MS); controller.onSignals(POSES.back);
    expect(deps.capture).toHaveBeenCalledTimes(captures);
    answer(guided({ partsSeen: ['arm', 'seat'], next: { side: 'top' } }));
    await flush();
    expect(controller.currentRequest).toEqual({ side: 'top' });
    controller.onSignals(POSES.top);
    expect(lastLine()[0]).toBe('Üst görünmedi: kıpırdama');
    // OC-12 §22.5 wave 2 review (I2): a host that does not track the turn walks: no AI line, before or after the answer.
    expect(deps.setLine.mock.calls.some((call) => /Yapay zekâ bakıyor|Gördüğüm/.test(call[0] as string))).toBe(false);
    expect(controller.coverage.partsSeen).toEqual(['seat', 'arm']);
  });

  it('guide: no answer within 4 s → the rules\' next, and a late answer changes nothing', async () => {
    const answers: ((value: ReturnType<typeof guided>) => void)[] = [];
    const guideAi = jest.fn(() => new Promise<ReturnType<typeof guided>>((resolve) => { answers.push(resolve); }));
    const { controller, deps, tick } = await confirmed({ guideAi });
    controller.onSignals(POSES.right); tick(HOLD_MS); controller.onSignals(POSES.right);
    await flush();
    tick(GUIDE_WAIT_MS + 1);
    controller.onSignals(POSES.back); controller.onSignals(POSES.back); tick(HOLD_MS); controller.onSignals(POSES.back);
    // OC-12 §21.2: the back keeps a planned target (`side`; the vocabulary has no back), never `manual`.
    expect(deps.capture).toHaveBeenLastCalledWith({ target: 'side', role: 'view', part: null, auto: true });
    // The right still's answer comes after its 4 s: its judgement and its next are dropped.
    // (The legs count already by the offline rule: their sides are seen in stills the AI did not judge; the cushion's top is not.)
    answers[0]!(guided({ next: { side: 'top' }, partsSeen: ['cushion'] }));
    await flush();
    expect(controller.coverage.partsSeen).not.toContain('cushion');
  });

  it('guide: a still judged blurred counts for nothing and the same view is asked again ("biraz daha sabit")', async () => {
    const guideAi = jest.fn(async () => guided({ blurred: true, next: { side: 'front' } }));
    const { controller, tick, lastLine } = await confirmed({ guideAi });
    controller.onSignals(POSES.right); tick(HOLD_MS); controller.onSignals(POSES.right);
    await flush();
    expect(controller.currentRequest).toEqual({ side: 'right' });
    expect(controller.coverage.sidesSeen).toEqual(['front', 'left']);
    tick(STORED_PAUSE_MS); controller.onSignals(POSES.right);
    expect(lastLine()[0]).toBe('Bulanık çıktı; biraz daha sabit tut');
  });

  it('auto-finishes when the stop rule holds, and logs each AI call (numbers and closed words only)', async () => {
    const guideAi = jest.fn(async () => guided({ partsSeen: ['leg', 'seat', 'cushion', 'back', 'arm'] }));
    const { controller, deps, shoot, lastLine } = await confirmed({ guideAi });
    await shoot(POSES.right);
    await shoot(POSES.back);
    expect(deps.end).not.toHaveBeenCalled();
    await shoot(POSES.top);
    expect(controller.coverage).toMatchObject({ missingSides: [], missingParts: [], done: true });
    expect(deps.end).toHaveBeenCalledWith('finished');
    expect(controller.phase).toBe('finishing');
    expect(lastLine()[0]).toBe('Çekim tamam; kaydediliyor');
    const ai = deps.log.mock.calls.map(([f]) => f).filter((f) => f.event === 'ai');
    expect(ai.map((f) => f.kind)).toEqual(['recognise', 'guide', 'guide', 'guide']);
    // OC-12 §21.6: the answer's template, parts, confidence, faces and its reason (model text) join the line.
    for (const fields of ai) {
      expect(Object.keys(fields).every((k) => ['event', 'kind', 'ok', 'ms', 'usd', 'code', 'template', 'parts', 'confidence', 'faces', 'faceConfidences',
        'face', 'faceYaw', 'faceConfidence', 'aiReason'].includes(k))).toBe(true);
    }
    // Never the product's name (the AI's), the vendor's hint or a file.
    expect(JSON.stringify(deps.log.mock.calls)).not.toMatch(/Berjer|kahve|file:/);
  });

  it('after two guide failures in a row the capture stops calling; the rules alone then finish it', async () => {
    const guideAi = jest.fn(async () => { throw new CaptureAiError('NETWORK', 0); });
    const { controller, deps, shoot } = await confirmed({ guideAi }, { againstWall: true });
    await shoot(POSES.right);
    await shoot(POSES.top);
    await shoot(POSES.front);
    expect(guideAi).toHaveBeenCalledTimes(MAX_GUIDE_FAILURES);
    // Offline, the parts count by their sides: all seen once the front, the sides and the top are.
    expect(controller.coverage.missingParts).toEqual([]);
    expect(deps.end).toHaveBeenCalledWith('finished');
  });

  describe('§20 review: the stop rule waits for the closing still\'s guide answer', () => {
    const ALL = guided({ partsSeen: ['leg', 'seat', 'cushion', 'back', 'arm'] });
    /** The right and the back are answered at once (every part seen); the top's answer is held until `answer`. */
    const closing = async () => {
      let answer: (value: ReturnType<typeof guided>) => void = () => undefined;
      let calls = 0;
      const guideAi = jest.fn(() => (++calls === 3 ? new Promise<ReturnType<typeof guided>>((resolve) => { answer = resolve; }) : Promise.resolve(ALL)));
      const t = await confirmed({ guideAi });
      await t.shoot(POSES.right); await t.shoot(POSES.back); await t.shoot(POSES.top);
      // Every side is seen, but the top's answer is out: no end yet, and its still is no offline evidence meanwhile.
      expect(t.deps.end).not.toHaveBeenCalled();
      expect(t.controller.phase).toBe('shooting');
      return { ...t, guideAi, answer: (value: ReturnType<typeof guided>) => answer(value) };
    };
    it('answered blurred: no end, the same view is asked again; the next sharp one finishes', async () => {
      const { controller, deps, tick, shoot, answer, lastLine } = await closing();
      answer(guided({ blurred: true }));
      await flush();
      expect(deps.end).not.toHaveBeenCalled();
      expect(controller.currentRequest).toEqual({ side: 'top' });
      tick(1); controller.onSignals(POSES.top);
      expect(lastLine()[0]).toBe('Bulanık çıktı; biraz daha sabit tut');
      tick(BLURRED_LINE_MS);
      await shoot(POSES.top);
      expect(deps.end).toHaveBeenCalledWith('finished');
    });
    it('answered sharp in time: it finishes', async () => {
      const { deps, answer } = await closing();
      answer(ALL);
      await flush();
      expect(deps.end).toHaveBeenCalledWith('finished');
    });
    it('no answer within 4 s: the rules decide (and finish), the late answer changes nothing', async () => {
      const { controller, deps, tick, answer } = await closing();
      tick(GUIDE_WAIT_MS); controller.onSignals(POSES.top);
      expect(deps.end).toHaveBeenCalledWith('finished');
      answer(guided({ blurred: true }));
      await flush();
      expect(deps.end).toHaveBeenCalledTimes(1);
      expect(controller.phase).toBe('finishing');
    });
    it('a manual press while the answer is out: that still goes by the rules, the closing answer still decides', async () => {
      const { controller, deps, tick, guideAi, answer } = await closing();
      // The press is at the front (no new view of the top): if the top is judged blurred, the top is still missing.
      tick(STORED_PAUSE_MS); controller.onSignals(POSES.front); controller.onAction('shutter');
      await flush();
      expect(controller.coverage.stills).toBe(6);
      expect(guideAi).toHaveBeenCalledTimes(3);
      expect(deps.end).not.toHaveBeenCalled();
      answer(guided({ blurred: true }));
      await flush();
      expect(deps.end).not.toHaveBeenCalled();
      expect(controller.currentRequest).toEqual({ side: 'top' });
    });
    it('the call failing: the rules decide at once', async () => {
      let calls = 0;
      const guideAi = jest.fn(() => (++calls === 3 ? Promise.reject(new CaptureAiError('NETWORK', 0)) : Promise.resolve(ALL)));
      const { deps, shoot } = await confirmed({ guideAi });
      await shoot(POSES.right); await shoot(POSES.back); await shoot(POSES.top);
      expect(deps.end).toHaveBeenCalledWith('finished');
    });
  });

  it('§20 review (CLO c): only stills with a product mask go to the AI; with none the chips, NO_MASK logged', async () => {
    let i = 0;
    const capture = jest.fn(async (): Promise<unknown> => ({ index: i++, sharpness: 300, mask: false, maskMargin: null, transform: null, measuredSize: SIZE }));
    const { controller, deps, shoot, lastLine } = setup({}, { capture });
    await shoot(POSES.front); await shoot(POSES.threeQuarter); await flush();
    expect(deps.aiImage).not.toHaveBeenCalled();
    expect(deps.recognise).not.toHaveBeenCalled();
    expect(controller.phase).toBe('choosing');
    expect(lastLine()[0]).toBe('Ürün tipini seç');
    expect(deps.log).toHaveBeenCalledWith({ event: 'ai', kind: 'recognise', ok: false, ms: 0, code: 'NO_MASK' });
    // One masked view of the two: only its crop is sent.
    let j = 0;
    const one = setup({}, { capture: jest.fn(async (): Promise<unknown> => ({ index: j, sharpness: 300, mask: j++ === 1, maskMargin: null, transform: null, measuredSize: SIZE })) });
    await one.shoot(POSES.front); await one.shoot(POSES.threeQuarter); await flush();
    expect(one.deps.aiImage.mock.calls.map(([n]) => n)).toEqual([1]);
    expect(one.deps.recognise).toHaveBeenCalledWith([{ uri: 'file:///c/001.ai.jpg' }], { product: 'kahve kumaş' }, null);
  });

  it('§20 review (CLO c): a later still without a mask gets no guide call (NO_MASK, not a failure); nor does a native NO_MASK refusal count', async () => {
    let i = 0, masked = true;
    const capture = jest.fn(async (): Promise<unknown> => ({ index: i++, sharpness: 300, mask: masked, maskMargin: 0.1, transform: null, measuredSize: SIZE }));
    const aiImage = jest.fn(async (n: number) => {
      if (n === 3 || n === 4) throw Object.assign(new Error('NO_MASK'), { code: 'NO_MASK' });
      return { uri: `file:///c/${String(n).padStart(3, '0')}.ai.jpg` };
    });
    // The bottom visible: the capture needs a view from below after the top.
    const { deps, shoot } = await confirmed({ capture, aiImage }, { bottomVisible: true });
    masked = false;
    await shoot(POSES.right);
    expect(deps.guideAi).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith({ event: 'ai', kind: 'guide', ok: false, ms: 0, code: 'NO_MASK' });
    masked = true;
    await shoot(POSES.back); await shoot(POSES.top);
    expect(aiImage.mock.calls.map(([n]) => n)).toEqual([0, 1, 3, 4]);
    expect(deps.guideAi).not.toHaveBeenCalled();
    // Two native refusals in a row are not two failures: the AI is still called for the next still.
    // §23 P1.3: the bottom's target keeps the camera 15 cm above the floor (the centre 0.40 m up: -20° at 0.73 m).
    await shoot(at(0, -20, 0.73));
    expect(deps.guideAi).toHaveBeenCalledTimes(1);
  });

  it('§20 review: once the AI turns off mid-capture, the sides of stills it judged count for the parts offline', async () => {
    let calls = 0;
    const guideAi = jest.fn(() => (++calls === 1 ? Promise.resolve(guided()) : Promise.reject(new CaptureAiError('AI_NOT_OPEN', 403))));
    const { controller, deps, shoot } = await confirmed({ guideAi });
    await shoot(POSES.right);
    await shoot(POSES.back);
    await shoot(POSES.top);
    expect(guideAi).toHaveBeenCalledTimes(2);
    expect(controller.coverage.missingParts).toEqual([]);
    expect(deps.end).toHaveBeenCalledWith('finished');
  });

  it('§20 review: after "Tekrar dene" (a new ARKit session) the old box and the size window go', async () => {
    // A camera behind the product in the old world's box frame (the back, not seen yet).
    const camera = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.4, -2.12, 1];
    let i = 0, transform: number[] | null = null;
    const capture = jest.fn(async (): Promise<unknown> => ({ index: i++, sharpness: 300, mask: true, maskMargin: 0.1, transform, measuredSize: SIZE }));
    const { controller, shoot, tick } = await confirmed({ capture, guideAi: jest.fn(async () => { throw new CaptureAiError('NETWORK', 0); }) });
    controller.onSignals({ ...POSES.right, segment: 0 });
    await shoot({ ...POSES.right, segment: 0 });
    expect(controller.coverage.sizeConsistent).toBe(true);
    // The retry: the host's session number goes up and the box is gone until it is found again.
    const retried = signal({ segment: 1, box: null, pose: null, aim: null, productPicked: false });
    controller.onSignals(retried);
    expect(controller.coverage.sizeConsistent).toBe(false);
    // A still taken before the box is found again is not posed against the old world's box.
    transform = camera;
    const seen = controller.coverage.sidesSeen;
    tick(STORED_PAUSE_MS); controller.onSignals(retried); controller.onAction('shutter');
    await flush();
    expect(controller.coverage.stills).toBe(4);
    expect(controller.coverage.sidesSeen).toEqual(seen);
    // A box reported null (a tap, "Yeniden ölç") clears the box too, even without a session change.
    const fresh = setup({}, { capture: jest.fn(async (): Promise<unknown> => ({ index: 0, sharpness: 300, mask: true, maskMargin: 0.1, transform: camera, measuredSize: SIZE })) });
    fresh.controller.onSignals(POSES.front);
    fresh.controller.onSignals(signal({ box: null, pose: null, aim: null }));
    fresh.controller.onAction('shutter');
    await flush();
    expect(fresh.controller.coverage.sidesSeen).toEqual([]);
  });

  it('§20 review: the 24-still cap holds before the template is confirmed too', async () => {
    const blurred = (n: number) => Array.from({ length: n }, (_, i) => ({ index: i, role: 'view' as const, sharpness: 5, mask: true, transform: null }));
    const a = setup({ stills: blurred(23) });
    await a.shoot(POSES.front);
    expect(a.deps.end).toHaveBeenCalledWith('finished');
    expect(a.controller.phase).toBe('finishing');
    // The 24th still completes the opening: the cap still ends it, no name call.
    const b = setup({ stills: [...blurred(22), { index: 22, role: 'view' as const, sharpness: 300, mask: true, transform: null }] });
    await b.shoot(POSES.threeQuarter);
    expect(b.deps.recognise).not.toHaveBeenCalled();
    expect(b.deps.end).toHaveBeenCalledWith('finished');
  });

  it('"Çekilmedi" skips the requested side: it is no longer required, and the manifest labels it', async () => {
    const { controller, deps } = await confirmed();
    expect(controller.currentRequest).toEqual({ side: 'right' });
    controller.onAction('notShot');
    expect(deps.setNotShot).toHaveBeenLastCalledWith(['side']);
    expect(deps.setUnseen).toHaveBeenLastCalledWith(['right']);
    expect(controller.coverage.requiredSides).not.toContain('right');
    controller.onAction('notShot');
    expect(deps.setUnseen).toHaveBeenLastCalledWith(['right', 'back']);
    expect(deps.setNotShot).toHaveBeenLastCalledWith(['side']);
  });

  it('the cap: at 24 stills it ends, the missing sides labelled not shot', async () => {
    const blurred = Array.from({ length: 23 }, (_, i) => ({ index: i, role: 'view' as const, sharpness: 5, mask: true, transform: null }));
    const { deps, shoot } = setup({ templateConfirmed: true, stills: blurred });
    await shoot(POSES.front);
    expect(deps.setUnseen).toHaveBeenCalledWith(['right', 'back', 'left', 'top']);
    expect(deps.setNotShot).toHaveBeenCalledWith(['side', 'top']);
    expect(deps.end).toHaveBeenCalledWith('finished');
  });

  it('a resumed draft: its stills get their poses once the box is known; an appended capture never ends before a new still', async () => {
    const camera = (azimuth: number, elevation: number, d: number) => {
      const a = (azimuth * Math.PI) / 180, e = (elevation * Math.PI) / 180;
      return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, d * Math.sin(a) * Math.cos(e), 0.4 + d * Math.sin(e), -1 + d * Math.cos(a) * Math.cos(e), 1];
    };
    const stills = [[0, 15], [90, 10], [180, 15], [-90, 10], [0, 55]].map(([az, el], i) => ({ index: i, role: 'view' as const, sharpness: 300, mask: true,
      transform: camera(az!, el!, 1.2) }));
    const { controller, deps, shoot } = setup({ templateConfirmed: true, sizeConfirmed: true, stills });
    expect(controller.coverage.sidesSeen).toEqual([]);
    controller.onSignals(POSES.front);
    expect(controller.coverage.sidesSeen).toEqual(['front', 'right', 'back', 'left', 'top']);
    expect(controller.coverage.done).toBe(true);
    expect(deps.end).not.toHaveBeenCalled();
    // §23 P1.4: the resumed front still stands where the camera is: the auto-shutter waits, the vendor's press shoots.
    await shoot(POSES.front);
    expect(deps.capture).not.toHaveBeenCalled();
    controller.onAction('shutter');
    await flush();
    expect(deps.end).toHaveBeenCalledWith('finished');
    expect(deps.recognise).not.toHaveBeenCalled();
  });

  it('a resumed draft past its opening without a confirmed template is named as soon as it runs', async () => {
    const stills = [0, 1].map((i) => ({ index: i, role: 'view' as const, sharpness: 300, mask: true, transform: null }));
    const { controller, deps } = setup({ stills });
    controller.onSignals(POSES.front);
    expect(controller.phase).toBe('recognising');
    await flush();
    expect(deps.aiImage.mock.calls.map(([i]) => i)).toEqual([0, 1]);
    expect(controller.phase).toBe('proposal');
  });

  it('§19: a failed still shows its code, keeps the line and never re-fires by itself; the press takes it again', async () => {
    const capture = jest.fn(async (): Promise<unknown> => { throw Object.assign(new Error('STILL_WRITE_FAILED'), { code: 'STILL_WRITE_FAILED' }); });
    const { controller, deps, tick, lastLine } = setup({}, { capture });
    controller.onSignals(POSES.front); tick(HOLD_MS); controller.onSignals(POSES.front);
    await flush();
    const failed = "Kare kaydedilemedi (STILL_WRITE_FAILED); Deklanşör'e basıp tekrar dene";
    expect(lastLine()[0]).toBe(failed);
    for (let i = 0; i < 10; i += 1) { tick(200); controller.onSignals(POSES.front); }
    expect(capture).toHaveBeenCalledTimes(1);
    expect(lastLine()[0]).toBe(failed);
    tick(STILL_FAILED_LINE_MS); controller.onSignals(POSES.front); tick(HOLD_MS * 3); controller.onSignals(POSES.front);
    expect(lastLine()[0]).toBe("Önden başlıyoruz: hazır; Deklanşör'e bas");
    expect(capture).toHaveBeenCalledTimes(1);
    capture.mockImplementationOnce(async () => ({ index: 0, sharpness: 300, mask: true, maskMargin: 0.1 }));
    controller.onAction('shutter');
    expect(capture).toHaveBeenCalledTimes(2);
    await flush();
    expect(controller.coverage.sidesSeen).toEqual(['front']);
    expect(deps.log).toHaveBeenCalledWith({ event: 'stillFailed', code: 'STILL_WRITE_FAILED', step: 'front' });
  });

  it('§19: the size question (an older host that still sends it) shows both sizes and is answered by the shutter', () => {
    const { controller, deps, lastLine } = setup({}, { declared: { width: 0.8, depth: 0.85, height: 1.0 } });
    const box = { ...BOX, size: { width: 0.9612, depth: 0.8791, height: 1.0084 } };
    const asked = signal({ box, measure: null, declaredDifference: { width: 0.2, depth: 0.03, height: 0.01, disagrees: true } });
    controller.onSignals(asked);
    expect(lastLine()[0]).toBe("Önden başlıyoruz: ölçülen 96×88×101 cm · yazdığın 80×85×100 cm (fark +16/+3/+1 cm); doğruysa Deklanşör'e bas");
    controller.onAction('shutter');
    expect(deps.capture).not.toHaveBeenCalled();
    controller.onSignals(asked);
    expect(lastLine()[0]).toBe('Önden başlıyoruz: biraz geri');
    expect(sizeCheckNumbers({ width: 0.704, depth: 0.85, height: 0.995 }, { width: 0.8, depth: 0.85, height: 1 }))
      .toEqual({ measured: '70×85×100', declared: '80×85×100', difference: '-10/0/0' });
  });

  it('§19 diagnostics: one line per change of the prompt key, shutter phase or step; ids only, never a line or a hint', async () => {
    const { controller, deps, tick } = setup({}, { capture: jest.fn(async (): Promise<unknown> => { throw { code: 'STILL_INVALID' }; }) });
    controller.onSignals(signal({ floorFound: false })); controller.onSignals(signal({ floorFound: false }));
    controller.onSignals(POSES.front); tick(HOLD_MS); controller.onSignals(POSES.front);
    await flush();
    controller.onSignals(POSES.front);
    // Device test 2: each prompt line has the camera's pose to the box, the step's target and why it is asked.
    const at = { azimuth: 0, elevation: 15, distance: 1.12, targetAzimuth: 0, targetElevation: 15, targetDistance: 1.12, why: 'opening' };
    expect(deps.log.mock.calls.map(([fields]) => fields)).toEqual([
      { event: 'prompt', prompt: 'find_floor', shutter: 'ready', step: 'front', ...at },
      { event: 'prompt', prompt: 'hold', shutter: 'holding', step: 'front', ...at },
      { event: 'prompt', prompt: 'capturing', shutter: 'capturing', step: 'front', ...at },
      { event: 'stillFailed', code: 'STILL_INVALID', step: 'front' },
      { event: 'prompt', prompt: 'still_failed', shutter: 'ready', step: 'front', ...at },
    ]);
    // At most the native limit of fields beside `event` (ProductDepthDiagnostics.swift `maxJSFields`).
    for (const [fields] of deps.log.mock.calls) expect(Object.keys(fields).length - 1).toBeLessThanOrEqual(12);
    expect(JSON.stringify(deps.log.mock.calls)).not.toMatch(/kahve|Önden|kıpırdama/);
  });

  it('§19/§20 diagnostics: every key, prompt, step id and part JS can log is in the native whitelist (ProductDepthDiagnostics.swift)', () => {
    const swift = readFileSync(resolve(__dirname, '../../modules/capabilities/ios/ProductDepthDiagnostics.swift'), 'utf8');
    const list = (name: string) => new Set([...new RegExp(`static let ${name}: Set<String> = \\[([^\\]]*)\\]`).exec(swift)![1]!.matchAll(/"([a-zA-Z_]+)"/g)]
      .map((m) => m[1]!));
    const prompts = list('prompts');
    for (const key of [...PROMPT_KEYS, 'complete', 'still_failed', 'press_shutter', 'blurred', 'recognising', 'proposal', 'choose_template', 'no_template',
      'finishing', 'shoot_here']) expect(prompts.has(key)).toBe(true);
    // Device test 2: the reasons a prompt line may name.
    const why = new Set([.../"why": \.word\(\[([^\]]*)\]\)/.exec(swift)![1]!.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!));
    expect([...why].sort()).toEqual(['ai', 'missing_part', 'missing_side', 'more_views', 'opening', 'retake']);
    const parts = list('partIds');
    for (const role of AI_ROLES) expect(parts.has(role)).toBe(true);
    for (const template of PRODUCT_CAPTURE_TEMPLATES) for (const part of materialParts(template)) expect(parts.has(part)).toBe(true);
    const sides = list('sides');
    for (const side of ['front', 'back', 'left', 'right', 'top', 'bottom']) expect(sides.has(side)).toBe(true);
    // OC-12 §21.6: the AI line's answer fields and the label line.
    expect([...list('jsKeys')].sort()).toEqual(['aiReason', 'azimuth', 'code', 'confidence', 'detail', 'distance', 'elevation', 'face', 'faceConfidence',
      'faceConfidences', 'faceYaw', 'faces', 'frame', 'kind', 'labelSource', 'ms', 'ok', 'parts', 'prompt', 'shutter', 'status', 'step',
      'targetAzimuth', 'targetDistance', 'targetElevation', 'template', 'usd', 'why']);
    expect([...list('jsEvents')].sort()).toEqual(['ai', 'label', 'prompt', 'request', 'stillFailed']);
  });

  it('§20 review: the host sends its ARKit session number and ends a capture as paused (the photo route), ProductDepthCapture.swift', () => {
    const swift = readFileSync(resolve(__dirname, '../../modules/capabilities/ios/ProductDepthCapture.swift'), 'utf8');
    expect(swift).toMatch(/"segment": segment,/);
    expect(swift).toMatch(/case "paused":\s*guard !capturing else \{ return false \}\s*end\(\.paused\)/);
    expect(swift).toMatch(/guard let mask = frame\["mask"\] as\? \[String: Any\] else \{ completion\(\.failure\(\.noMask\)\); return \}/);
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
    const form = guidedFormOf({ width: '', depth: '', height: '', hint: '' })!;
    await expect(startGuidedCapture('vendor-user-1', form)).resolves.toEqual({ status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' });
    expect(native.startProductDepthCapture).toHaveBeenCalledWith('vendor-user-1', guidedCaptureLabels(), form);
    expect(guidedCaptureLabels()).toEqual({ shutter: 'Deklanşör', notShot: 'Çekilmedi', pause: 'Ara ver', finish: 'Bitir', cancel: 'Vazgeç', pickProduct: 'Ürüne dokun',
      retry: 'Tekrar dene', interrupted: 'Kamera durdu; geri gelince kaldığın yerden devam eder',
      resumed: 'Kamera döndü; ürüne yeniden dokunman gerekebilir', failed: "Kamera hata verdi ({code}); Tekrar dene'ye bas",
      measureConfirm: 'Doğru', measureAgain: 'Yeniden ölç', measureWidth: 'G {value} cm', measureDepth: 'D {value} cm', measureHeight: 'Y {value} cm', measureTyped: '(formda {value})', decimal: ',' });
    await resumeGuidedCapture('vendor-user-1', CAPTURE_ID);
    expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID });
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'odd' } as never);
    await expect(startGuidedCapture('vendor-user-1', form)).rejects.toMatchObject({ code: 'CAPTURE_FAILED' });
    await expect(captureGuidedStill({ target: 'front', role: 'view', part: null, auto: true })).resolves.toMatchObject({ index: 0, highResolution: true,
      transform: null, maskMargin: null, measuredSize: null });
    native.captureProductStill.mockResolvedValueOnce({ index: 1, target: 'side', role: 'view', sharpness: 200, transform: Array.from({ length: 16 }, (_, i) => i),
      maskMargin: 0.08, measuredSize: { width: 0.8, depth: 0.85, height: 1 } } as never);
    await expect(captureGuidedStill({ target: 'side', role: 'view', part: null, auto: true })).resolves.toMatchObject({ maskMargin: 0.08,
      measuredSize: { width: 0.8, depth: 0.85, height: 1 }, transform: expect.arrayContaining([15]) });
    native.captureProductStill.mockResolvedValueOnce({ index: 'x' } as never);
    await expect(captureGuidedStill({ target: 'front', role: 'view', part: null, auto: true })).rejects.toMatchObject({ code: 'CAPTURE_FAILED' });
  });
  it('subscribes to signals and known actions (a choice with its id, the confirmed size), and unsubscribes', () => {
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const onSignals = jest.fn(), onAction = jest.fn();
    const stop = subscribeGuidedCapture(onSignals, onAction);
    native.listeners.onProductCaptureSignals!({ a: 1 });
    native.listeners.onProductCaptureAction!({ action: 'notShot' });
    native.listeners.onProductCaptureAction!({ action: 'explode' });
    native.listeners.onProductCaptureAction!({ action: 'choice', id: 'template:armchair' });
    native.listeners.onProductCaptureAction!({ action: 'choice', id: 'Drop table' });
    native.listeners.onProductCaptureAction!({ action: 'sizeConfirmed', size: { width: 0.74, depth: 0.78, height: 0.96 } });
    native.listeners.onProductCaptureAction!({ action: 'sizeConfirmed', size: { width: -1 } });
    expect(onSignals).toHaveBeenCalledWith({ a: 1 });
    expect(onAction.mock.calls).toEqual([['notShot'], ['choice', { id: 'template:armchair' }], ['sizeConfirmed', { size: { width: 0.74, depth: 0.78, height: 0.96 } }]]);
    stop();
    expect(native.listeners).toEqual({});
  });
  it('§20: the line with its choices, the template, the unseen sides, the end and the AI crop; each degrades without its function', async () => {
    const native = { ...nativeModule(), setProductCaptureTemplate: jest.fn(async () => true), setProductCaptureUnseen: jest.fn(async () => true),
      endProductCapture: jest.fn(async () => true), prepareProductCaptureAiImage: jest.fn(async () => ({ uri: 'file:///c/000.ai.jpg', width: 768, height: 576 })) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    await setGuidedLine('Berjer: ayak', '2/24', false, [{ id: 'confirm', label: 'Onayla' }, { id: 'Bad id', label: 'x' }, { id: 'change', label: ' ' }]);
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith({ line: 'Berjer: ayak', progress: '2/24', notShotEnabled: false,
      choices: [{ id: 'confirm', label: 'Onayla' }] });
    await setGuidedLine('x', 'y', true);
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith({ line: 'x', progress: 'y', notShotEnabled: true, choices: [] });
    await expect(setGuidedTemplate('armchair')).resolves.toBe(true);
    expect(native.setProductCaptureTemplate).toHaveBeenCalledWith('armchair');
    await expect(setGuidedUnseen(['back'])).resolves.toBe(true);
    await expect(endGuidedCapture('finished')).resolves.toBe(true);
    expect(native.endProductCapture).toHaveBeenCalledWith('finished');
    await expect(endGuidedCapture('paused')).resolves.toBe(true);
    expect(native.endProductCapture).toHaveBeenLastCalledWith('paused');
    await expect(prepareGuidedAiImage(0)).resolves.toEqual({ uri: 'file:///c/000.ai.jpg', width: 768, height: 576 });
    native.prepareProductCaptureAiImage.mockResolvedValueOnce({ uri: 'https://elsewhere/x.jpg', width: 1, height: 1 });
    await expect(prepareGuidedAiImage(0)).rejects.toMatchObject({ code: 'CAPTURE_FAILED' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    await expect(setGuidedTemplate('armchair')).resolves.toBe(false);
    await expect(setGuidedUnseen(['back'])).resolves.toBe(false);
    await expect(endGuidedCapture('cancelled')).resolves.toBe(false);
    await expect(prepareGuidedAiImage(0)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
  it('§19: asks for the diagnostics file only with the test-stack flag, and appends JS lines only then', async () => {
    const native = { ...nativeModule(), appendProductCaptureDiagnostics: jest.fn(async () => true) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const form = guidedFormOf({ width: '', depth: '', height: '', hint: '' })!;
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
    appendGuidedDiagnostics({ event: 'ai', kind: 'guide', ok: true, ms: 900, usd: 0.0002 });
    expect(native.appendProductCaptureDiagnostics).toHaveBeenCalledWith({ event: 'ai', kind: 'guide', ok: true, ms: 900, usd: 0.0002 });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    expect(() => appendGuidedDiagnostics({ event: 'prompt', prompt: 'hold' })).not.toThrow();
    native.appendProductCaptureDiagnostics.mockRejectedValueOnce(new Error('x'));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    expect(() => appendGuidedDiagnostics({ event: 'prompt', prompt: 'hold' })).not.toThrow();
    await flushPromises();
  });

  it('is unavailable off iOS or without the functions', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue({ ...nativeModule(), captureProductStill: undefined });
    await expect(startGuidedCapture('u', guidedFormOf({ width: '', depth: '', height: '', hint: '' })!))
      .rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(subscribeGuidedCapture(jest.fn(), jest.fn())).toEqual(expect.any(Function));
  });
});

describe('GuidedCaptureScreen (own route, test stack only)', () => {
  const wrap = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
    <GuidedCaptureScreen /></SafeAreaProvider>);

  it.each([['the flag is off', undefined, true], ['the phone has no depth', '1', false]])('redirects when %s', async (_name, value, supported) => {
    if (value === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = value;
    // OC-15 P2: nor the vendor build's flag (objectCaptureVendorBuild.test.tsx covers it).
    const photoFlag = process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE;
    delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE;
    try {
      const native = { ...nativeModule(), isProductDepthCaptureSupported: jest.fn(() => supported) };
      // OC-28 §11: without the photo picker module there is no library-only path either.
      jest.mocked(requireOptionalNativeModule).mockImplementation(((name: string) => (name === 'ExponentImagePicker' ? null : native)) as never);
      const screen = await wrap();
      expect(screen.queryByTestId('guided-capture')).toBeNull();
      expect(Redirect).toHaveBeenCalled();
      expect(native.startProductDepthCapture).not.toHaveBeenCalled();
    } finally {
      if (photoFlag === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = photoFlag;
    }
  });

  it('OC-28 §11: a cold deep link on an iPhone without LiDAR waits for the vendor read (spinner), then opens the library-only screen', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    jest.mocked(Redirect).mockClear();
    const native = { ...nativeModule(), isProductDepthCaptureSupported: jest.fn(() => false) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    mockVendorRead = { data: undefined, isLoading: true };
    try {
      const screen = await wrap();
      expect(screen.queryByTestId('guided-capture')).toBeNull();
      expect(Redirect).not.toHaveBeenCalled();
      mockVendorRead = { data: { status: 'APPROVED' }, isLoading: false };
      await screen.rerender(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
        <GuidedCaptureScreen /></SafeAreaProvider>);
      await waitFor(() => expect(screen.getByTestId('guided-capture')).toBeTruthy());
      expect(Redirect).not.toHaveBeenCalled();
    } finally { mockVendorRead = { data: { status: 'APPROVED' }, isLoading: false }; }
  });

  it('OC-28 §11: an iPhone without LiDAR but with the picker gets the library-only screen: no camera start, no drafts', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const native = { ...nativeModule(), isProductDepthCaptureSupported: jest.fn(() => false) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId('guided-capture')).toBeTruthy());
    expect(screen.queryByTestId('guided-start')).toBeNull();
    expect(screen.queryByTestId('guided-drafts')).toBeNull();
    expect(screen.queryByTestId('guided-form-note')).toBeNull();
    expect(native.startProductDepthCapture).not.toHaveBeenCalled();
  });

  it('§20: the form asks no template (no chips) and starts with its optional sizes, the one hint and the placeholder template; drafts resume', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId('guided-drafts')).toBeTruthy());
    expect(screen.getByText('Kızaklı (konsol) sandalye: 3 kare')).toBeTruthy();
    for (const id of [...PRODUCT_CAPTURE_TEMPLATES, 'other']) expect(screen.queryByTestId(`guided-template-${id}`)).toBeNull();
    expect(screen.queryByText('Başka bir ürün (kanepe, masa…)')).toBeNull();
    expect(screen.getByTestId('guided-form-note')).toBeTruthy();
    // Without sizes the capture starts (they are only the AR lines' start); partly filled sizes refuse it.
    await fireEvent.changeText(screen.getByTestId('guided-size-width'), '80');
    expect(screen.getByTestId('guided-size-error')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('guided-size-depth'), '40');
    await fireEvent.changeText(screen.getByTestId('guided-size-height'), '90');
    await fireEvent.changeText(screen.getByTestId('guided-hint'), 'meşe');
    // OC-12 §12 P2.3: the form asks no wall and no bottom (the sheet after the scan does).
    expect(screen.queryByTestId('guided-against-wall')).toBeNull();
    expect(screen.queryByTestId('guided-bottom-visible')).toBeNull();
    expect(screen.queryByText(/Duvara dayalı|Altı görünüyor/)).toBeNull();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe('Ara verildi: 4 kare. Kaldığın yerden devam edebilirsin.'));
    expect(native.startProductDepthCapture).toHaveBeenCalledWith('vendor-user-1', expect.any(Object), {
      templateId: 'armchair', declared: { width: 0.8, depth: 0.4, height: 0.9 }, againstWall: false, bottomVisible: false,
      materialHints: { product: 'meşe' }, declaredUnseen: [], diagnostics: true });
    expect(native.addListener).toHaveBeenCalledWith('onProductCaptureSignals', expect.any(Function));
    expect(native.listeners).toEqual({});
    await fireEvent.press(screen.getByTestId(`guided-resume-${CAPTURE_ID}`));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true }));
  });

  /** A live capture driven through the native listeners, with the clock and the network faked. */
  const live = async (aiBody: unknown, aiStatus = 200) => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    let index = 0;
    const native = { ...nativeModule(), setProductCaptureTemplate: jest.fn(async () => true), setProductCaptureUnseen: jest.fn(async () => true),
      endProductCapture: jest.fn(async () => true),
      prepareProductCaptureAiImage: jest.fn(async (i: number) => ({ uri: `file:///c/${String(i).padStart(3, '0')}.ai.jpg`, width: 768, height: 576 })) };
    native.captureProductStill.mockImplementation(async () => ({ index: index, target: 'front', role: 'view', highResolution: true, depth: true, mask: true,
      sharpness: 300, frameCount: ++index, maskMargin: 0.1, measuredSize: SIZE }));
    let finish: (value: unknown) => void = () => undefined;
    native.startProductDepthCapture.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }) as never);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    // Device test 2: the AI call goes through the global XMLHttpRequest (xhrPost.ts), never fetch.
    const requests = fakeXhr(() => ({ status: aiStatus, body: aiBody }), { global: true });
    xhrRegistries.push(requests);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(native.listeners.onProductCaptureSignals).toBeDefined());
    const shoot = async (s: CaptureSignals) => {
      native.listeners.onProductCaptureSignals!(s); now += HOLD_MS; native.listeners.onProductCaptureSignals!(s);
      await flush(); now += STORED_PAUSE_MS; native.listeners.onProductCaptureSignals!(s);
    };
    return { screen, native, requests, shoot, finish: (value: unknown) => finish(value) };
  };

  it('§20: after two stills the AI names the product; "Onayla" in the host sets the template natively', async () => {
    const { screen, native, requests, shoot, finish } = await live({ kind: 'recognise', answer: RECOGNISED.answer, usd: 0.0003, ms: 1200 });
    await shoot(POSES.front);
    await shoot(POSES.threeQuarter);
    await waitFor(() => expect(requests.requests).toHaveLength(1));
    expect(requests.requests[0]!.url).toMatch(/\/vendor\/product-captures\/ai$/);
    expect(requests.requests[0]!.parts.map(([field]) => field)).toEqual(['request', 'images', 'images']);
    expect(native.prepareProductCaptureAiImage.mock.calls.map(([i]) => i)).toEqual([0, 1]);
    await waitFor(() => expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith(expect.objectContaining({
      line: 'Berjer: ayak, oturak, minder, sırt, kolçak', choices: [{ id: 'confirm', label: 'Onayla' }, { id: 'change', label: 'Değiştir' }] })));
    native.listeners.onProductCaptureAction!({ action: 'choice', id: 'confirm' });
    expect(native.setProductCaptureTemplate).toHaveBeenCalledWith('armchair');
    finish({ status: 'finished', captureId: CAPTURE_ID, frameCount: 2, endReason: 'finished' });
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe('Çekim bitti: 2 kare kaydedildi.'));
    expect(screen.queryByTestId('skeleton-error')).toBeNull();
  });

  it('OC-14 template optional: no template found: the capture goes on (setNoTemplate), then the sheet, no measuring card, no request', async () => {
    const { screen, native, requests, shoot, finish } = await live({ kind: 'recognise', answer: { ...RECOGNISED.answer, product: 'Kanepe', template: 'none' }, usd: 0.0003, ms: 900 });
    Object.assign(native, { setProductCaptureNoTemplate: jest.fn(async () => true),
      listProductDepthCaptureFiles: jest.fn(async () => [{ name: '000.depth', uri: 'file:///c/000.depth' }]) });
    // The manifest read is held, so a measuring card shown meanwhile (at the finish or at the measure's start) would stay up.
    let release: () => void = () => undefined;
    const noneManifest = JSON.stringify({ ...JSON.parse(FIXTURE), templateId: 'armchair', templateConfirmed: false, templateNone: true });
    native.readProductDepthCaptureManifest.mockImplementation(() => new Promise((resolve) => { release = () => resolve(noneManifest); }) as never);
    await shoot(POSES.front);
    await shoot(POSES.threeQuarter);
    await waitFor(() => expect((native as unknown as { setProductCaptureNoTemplate: jest.Mock }).setProductCaptureNoTemplate).toHaveBeenCalledTimes(1));
    expect(native.setProductCaptureTemplate).not.toHaveBeenCalled();
    // No photo-route choice: the loop asks the next side and takes it.
    expect(JSON.stringify(native.setProductCaptureGuidance.mock.calls)).not.toContain('"photo"');
    const stills = native.captureProductStill.mock.calls.length;
    // The next guide call stays out, so the finish waits for its label (the time a measuring card would flash).
    requests.responder = () => undefined;
    await shoot(POSES.right);
    await waitFor(() => expect(native.captureProductStill.mock.calls.length).toBeGreaterThan(stills));
    finish({ status: 'finished', captureId: CAPTURE_ID, frameCount: 3, endReason: 'finished' });
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe('Çekim bitti: 3 kare kaydedildi.'));
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    await waitFor(() => expect(native.readProductDepthCaptureManifest).toHaveBeenCalled(), { timeout: 6000 });
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    native.readProductDepthCaptureManifest.mockResolvedValue(noneManifest);
    release();
    // Owner answer d: the wall and bottom sheet, then no skeleton request, no card and no "not measured" line.
    await waitFor(() => expect(screen.getByTestId('guided-confirm-sheet')).toBeTruthy(), { timeout: 6000 });
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    if (screen.queryByTestId('guided-confirm-againstWall-no')) await fireEvent.press(screen.getByTestId('guided-confirm-againstWall-no'));
    if (screen.queryByTestId('guided-confirm-bottomVisible-no')) await fireEvent.press(screen.getByTestId('guided-confirm-bottomVisible-no'));
    await fireEvent.press(screen.getByTestId('guided-confirm-send'));
    await flush();
    expect(screen.queryByTestId('guided-confirm-sheet')).toBeNull();
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    expect(screen.queryByTestId('skeleton-error')).toBeNull();
    expect(screen.queryByTestId('guided-other-note')).toBeNull();
    expect(requests.requests.filter((r) => r.url.includes('/skeleton'))).toEqual([]);
    expect(router.push).not.toHaveBeenCalled();
  }, 15000);

  it('OC-14 template optional: an older native module without setNoTemplate falls back to "not measured"', async () => {
    const { screen, native, requests, shoot, finish } = await live({ kind: 'recognise', answer: { ...RECOGNISED.answer, product: 'Kanepe', template: 'none' }, usd: 0.0003, ms: 900 });
    Object.assign(native, { listProductDepthCaptureFiles: jest.fn(async () => [{ name: '000.depth', uri: 'file:///c/000.depth' }]) });
    // No flag reached the manifest: it is only unconfirmed.
    native.readProductDepthCaptureManifest.mockResolvedValue(JSON.stringify({ ...JSON.parse(FIXTURE), templateId: 'armchair', templateConfirmed: false }));
    await shoot(POSES.front);
    await shoot(POSES.threeQuarter);
    finish({ status: 'finished', captureId: CAPTURE_ID, frameCount: 2, endReason: 'finished' });
    await waitFor(() => expect(screen.getByTestId('skeleton-error').props.children).toBe(i18n.t('objectCapture.guided.result.notMeasured')), { timeout: 6000 });
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    expect(screen.queryByTestId('guided-confirm-sheet')).toBeNull();
    expect(requests.requests.filter((r) => r.url.includes('/skeleton'))).toEqual([]);
  }, 15000);

  it('OC-14 template optional: only a templateNone draft row reads "Başka bir ürün"; an undecided one keeps its template\'s name', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const native = nativeModule();
    native.listProductDepthCaptures.mockResolvedValue([
      { captureId: CAPTURE_ID, createdAt: '2026-11-26T12:00:00.123Z', frameCount: 3, status: 'draft', templateId: 'armchair', templateNone: true },
      { captureId: '2b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b', createdAt: '2026-11-26T11:00:00.123Z', frameCount: 2, status: 'draft', templateId: 'armchair' },
    ] as never);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId('guided-drafts')).toBeTruthy());
    expect(screen.getByText('Başka bir ürün (kanepe, masa…): 3 kare')).toBeTruthy();
    expect(screen.getByText(`${i18n.t('objectCapture.guided.templates.armchair')}: 2 kare`)).toBeTruthy();
  });

  it('§20: the AI off (404): the chips in the host; a capture finished before a template was confirmed is not measured', async () => {
    const { screen, native, requests, shoot, finish } = await live({ code: 'NOT_FOUND' }, 404);
    // The manifest the host wrote says the template was not confirmed; the files are there, but no skeleton request goes.
    Object.assign(native, { listProductDepthCaptureFiles: jest.fn(async () => [{ name: '000.depth', uri: 'file:///c/000.depth' }]) });
    native.readProductDepthCaptureManifest.mockResolvedValue(JSON.stringify({ ...JSON.parse(FIXTURE), templateId: 'armchair', templateConfirmed: false }));
    await shoot(POSES.front);
    await shoot(POSES.threeQuarter);
    await waitFor(() => expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith(expect.objectContaining({
      line: 'Yapay zekâya ulaşılamadı; ürün tipini sen seç' })));
    finish({ status: 'finished', captureId: CAPTURE_ID, frameCount: 2, endReason: 'finished' });
    await waitFor(() => expect(screen.getByTestId('skeleton-error').props.children).toBe(i18n.t('objectCapture.guided.result.notMeasured')));
    expect(native.setProductCaptureTemplate).not.toHaveBeenCalled();
    expect(requests.requests.filter((r) => r.url.includes('/skeleton'))).toEqual([]);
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

/**
 * OC-14 flow fix (docs/tasks/capture/OC-14-flow-fix-spec.md): A, walk mode does not trust the AI's left/right; B, a walk-mode
 * resume whose lock has the viewer's front keeps the earlier stills' labels; §4, the card's append asks the card's side.
 */
describe('OC-14 flow fix', () => {
  const SIZE14 = { width: 0.74, depth: 0.78, height: 0.96 };
  const LOCK14: SignalBox = { centre: [0.2, 0.48, -1.3], size: SIZE14, yaw: 0, floorY: 0, source: 'confirmed' };
  const cameraAt = (box: SignalBox, azimuth: number, elevation: number, distance: number): [number, number, number] => {
    const az = (azimuth * Math.PI) / 180, el = (elevation * Math.PI) / 180;
    const x = distance * Math.cos(el) * Math.sin(az), y = distance * Math.sin(el), z = distance * Math.cos(el) * Math.cos(az);
    return [box.centre[0] + x * Math.cos(box.yaw) + z * Math.sin(box.yaw), box.centre[1] + y, box.centre[2] - x * Math.sin(box.yaw) + z * Math.cos(box.yaw)];
  };
  const transformAt = (camera: [number, number, number]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...camera, 1];
  /** A host's signals: the camera at a world position, the (locked) box, the mode; the turn (yaw 0) tracked unless walking. */
  const host = (camera: [number, number, number], mode: TurnMode, patch: Partial<CaptureSignals> = {}): CaptureSignals => {
    const box = patch.box ?? LOCK14;
    return {
      tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.01, exposureOffsetEV: 0,
      floorFound: true, productPicked: true, capturing: false, frameCount: 0, box, camera, pose: poseFromPosition(camera, box), aim: { pitch: 0, yaw: 0 },
      maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, measure: 'confirmed', measuredSize: null, timestamp: 1,
      segment: 0, turnMode: mode, turn: mode === 'walk' ? null : { yaw: 0, shiftX: 0, shiftZ: 0, lost: false, reference: true }, ...patch,
    };
  };
  const reply = (face: GuideAnswer['face'], confidence: number) => ({ answer: { blurred: false, partsSeen: [] as AiRole[], next: null, reason: null, face,
    faceYawDeg: 0, faceConfidence: confidence }, usd: 0.0002, ms: 900 });
  const view = (side: 'front' | 'right' | 'back' | 'left' | 'top') => {
    const step = requestStep({ side });
    return cameraAt(LOCK14, step.azimuth ?? 0, step.elevation!, stepDistance(step, SIZE14)!);
  };
  const setup14 = (start: Partial<GuidedStart>, guideAi = jest.fn(async () => reply('unknown', 0))) => {
    let now = 0, camera = view('front'), index = start.stills?.length ?? 0;
    let turn: { yaw: number; accepted: boolean } | null = null;
    let margin = 0.1;
    const deps = {
      t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
      capture: jest.fn(async (): Promise<unknown> => ({ index: index++, sharpness: 300, mask: true, maskMargin: margin, transform: transformAt(camera), measuredSize: null,
        turn: turn ? { shiftX: 0, shiftZ: 0, rms: 0.008, inliers: 0.95, iterations: 12, ...turn } : null })),
      now: () => now, hints: {}, log: jest.fn(), setTemplate: jest.fn(async () => true), setUnseen: jest.fn(async () => true), end: jest.fn(async () => true),
      setFrameLabel: jest.fn(async () => true), setTurnMode: jest.fn(async () => true), setTurned: jest.fn(async () => true), setDropped: jest.fn(async () => true),
      aiImage: jest.fn(async (i: number) => ({ uri: `file:///c/${i}.ai.jpg` })), guideAi,
    };
    const controller = new GuidedController({ templateId: 'armchair', templateConfirmed: true, againstWall: false, bottomVisible: false, sizeConfirmed: true,
      ...start }, deps as unknown as GuidedControllerDeps);
    /** The vendor presses the shutter where the phone stands, the guide call settles, then the stored pause. */
    const press = async (s: CaptureSignals) => {
      camera = s.camera!;
      controller.onSignals(s); controller.onAction('shutter');
      await flush();
      now += STORED_PAUSE_MS; controller.onSignals(s);
      await flush();
      controller.onSignals(s);
    };
    const framesWritten = (i: number) => (deps.setFrameLabel.mock.calls as unknown as [number, string, number | null][])
      .filter((c) => c[0] === i).map((c) => c[1]);
    return { controller, deps, press, framesWritten, setTurn: (t: typeof turn) => { turn = t; }, tick: (ms: number) => { now += ms; },
      setMargin: (m: number) => { margin = m; } };
  };

  describe('A: the AI\'s left/right in walk mode', () => {
    it('walk: a guide answer "right" 0.8 on a still at -90 leaves the right missing and writes the left to the frame', async () => {
      const { controller, press, framesWritten, deps } = setup14({ captureMode: 'walk' }, jest.fn(async () => reply('right', 0.8)));
      await press(host(view('left'), 'walk'));
      expect(deps.guideAi).toHaveBeenCalledTimes(1);
      expect(controller.labels[0]!.label).toEqual({ face: 'left', confidence: null, source: 'phone' });
      expect(framesWritten(0)).toEqual(['left']);
      expect(controller.coverage.sidesSeen).toEqual(['left']);
      expect(controller.coverage.missingSides).toContain('right');
      expect(controller.dial()).toMatchObject({ left: 'seen', right: 'missing' });
    });

    it.each<TurnMode>(['turn', 'both'])('%s: the same answer is the label, credits the right and shows the dial as today', async (mode) => {
      const { controller, press, framesWritten, setTurn } = setup14({ captureMode: mode }, jest.fn(async () => reply('right', 0.8)));
      // The product stands still (its tracked turn 0, accepted); the phone walked to its left.
      setTurn({ yaw: 0, accepted: true });
      await press(host(view('left'), mode));
      expect(controller.labels[0]!.label).toEqual({ face: 'right', confidence: 0.8, source: 'ai' });
      expect(framesWritten(0)).toEqual(['left', 'right']);
      expect(controller.coverage.sidesSeen).toEqual(['right', 'left']);
      expect(controller.dial()).toMatchObject({ left: 'seen', right: 'seen' });
    });

    it('both: the "seen" line names the AI\'s right as today', async () => {
      const { press, deps, setTurn } = setup14({ captureMode: 'both' }, jest.fn(async () => reply('right', 0.8)));
      setTurn({ yaw: 0, accepted: true });
      await press(host(view('left'), 'both'));
      const lines = deps.setLine.mock.calls.map((c) => c[0] as string);
      expect(lines.some((l) => l.includes(i18n.t('objectCapture.guided.ai.faces.right')))).toBe(true);
    });

    it('turn: after "Çevirdim" for the right, an AI "left" 0.85 still opens "Ne kadar çevirdin?" as today', async () => {
      const { controller, press, deps, setTurn } = setup14({ captureMode: 'turn' }, jest.fn(async () => reply('left', 0.85)));
      setTurn({ yaw: 0, accepted: true });
      await press(host(view('front'), 'turn'));
      expect(controller.currentRequest).toEqual({ side: 'right' });
      controller.onSignals(host(view('front'), 'turn'));
      controller.onAction('choice', { id: 'turned' });
      await flush();
      expect(deps.setTurned).toHaveBeenCalledWith(-Math.PI / 2, false);
      // The product turned a quarter (its right to the phone, which stays at the front).
      const turned = { ...LOCK14, yaw: -Math.PI / 2 };
      setTurn({ yaw: -Math.PI / 2, accepted: true });
      await press(host(view('front'), 'turn', { box: turned, turn: { yaw: -Math.PI / 2, shiftX: 0, shiftZ: 0, lost: false, reference: true } }));
      expect(controller.labels[1]!.label.face).toBe('left');
      expect(deps.setLine.mock.calls.at(-1)![0]).toBe(i18n.t('objectCapture.guided.turn.question'));
    });
  });

  describe('B: a walk-mode resume keeps the earlier labels unless the lock kept the capture\'s front', () => {
    // Two stills of segment 0: the front, and one at -90 whose label was never decided (unknown).
    const resumed = (): ResumedStill[] => [
      { index: 0, role: 'view', sharpness: 300, mask: true, transform: transformAt(view('front')), face: 'front', faceConfidence: null },
      { index: 1, role: 'view', sharpness: 300, mask: true, transform: transformAt(view('left')), face: null, faceConfidence: null },
    ];
    // The new session's lock picked another front (a quarter turn off): what test 7 showed for every new ARKit session.
    const viewerLock: SignalBox = { ...LOCK14, yaw: Math.PI / 2, frontSource: 'viewer' };

    it('walk, frontSource "viewer": every earlier frame keeps its face (no label written for them)', () => {
      const { controller, deps } = setup14({ captureMode: 'walk', stills: resumed() });
      controller.onSignals(host(view('front'), 'walk', { segment: 1, box: viewerLock }));
      expect(deps.setFrameLabel).not.toHaveBeenCalled();
      expect(controller.labels.map((l) => l.label.face)).toEqual(['front', 'unknown']);
      expect(controller.coverage.sidesSeen).toEqual(['front']);
    });

    it('walk, no frontSource (an older host, or a live box before the lock): the earlier labels are kept too', () => {
      const { controller, deps } = setup14({ captureMode: 'walk', stills: resumed() });
      controller.onSignals(host(view('front'), 'walk', { segment: 1, box: { ...LOCK14, yaw: Math.PI / 2 } }));
      expect(deps.setFrameLabel).not.toHaveBeenCalled();
      expect(controller.labels.map((l) => l.label.face)).toEqual(['front', 'unknown']);
    });

    it('walk, frontSource "prior": the earlier stills are posed against the lock as before', () => {
      const { controller, framesWritten } = setup14({ captureMode: 'walk', stills: resumed() });
      controller.onSignals(host(view('front'), 'walk', { segment: 1, box: { ...LOCK14, frontSource: 'prior' } }));
      expect(controller.labels.map((l) => l.label.face)).toEqual(['front', 'left']);
      expect(framesWritten(1)).toEqual(['left']);
      expect(controller.coverage.sidesSeen).toEqual(['front', 'left']);
    });

    it('both (turn mode family): a resume with frontSource "viewer" poses them as today', () => {
      const { controller, framesWritten } = setup14({ captureMode: 'both', stills: resumed() });
      controller.onSignals(host(view('front'), 'both', { segment: 1, box: viewerLock }));
      // Against the quarter-turned lock the front still now reads as a side: today's relabel, unchanged here.
      expect(framesWritten(0)).toHaveLength(1);
      expect(framesWritten(0)[0]).not.toBe('front');
    });
  });

  describe('§4: the card\'s append asks the card\'s side (walk mode)', () => {
    const around = (sides: ('front' | 'right' | 'back' | 'left' | 'top')[]): ResumedStill[] => sides.map((side, i) => (
      { index: i, role: 'view', sharpness: 300, mask: true, transform: transformAt(view(side)), face: side, faceConfidence: null }));
    const prior = (s: Partial<CaptureSignals> = {}) => ({ segment: 1, box: { ...LOCK14, frontSource: 'prior' as const }, ...s });

    it('asks the left first with the coverage done, and the run ends once a still counts for it', async () => {
      const { controller, press, deps } = setup14({ captureMode: 'walk', stills: around(['front', 'right', 'back', 'left', 'top']), appendSide: 'left' });
      expect(controller.currentRequest).toEqual({ side: 'left' });
      controller.onSignals(host(view('front'), 'walk', prior()));
      expect(controller.coverage.done).toBe(true);
      expect(controller.currentRequest).toEqual({ side: 'left' });
      await press(host(view('left'), 'walk', prior()));
      expect(deps.end).toHaveBeenCalledWith('finished');
    });

    it('stops asking once a still of this run counts for it (the rules go on)', async () => {
      const { controller, press } = setup14({ captureMode: 'walk', stills: around(['front', 'right', 'back', 'left']), appendSide: 'left' });
      controller.onSignals(host(view('front'), 'walk', prior()));
      expect(controller.currentRequest).toEqual({ side: 'left' });
      await press(host(view('left'), 'walk', prior()));
      expect(controller.currentRequest).toEqual({ side: 'top' });
    });

    it('the two-miss rule with the coverage done: a miss asks it again, the second drops it and the run ends', async () => {
      const { controller, press, deps, setMargin } = setup14({ captureMode: 'walk', stills: around(['front', 'right', 'back', 'left', 'top']), appendSide: 'left' });
      controller.onSignals(host(view('front'), 'walk', prior()));
      expect(controller.coverage.done).toBe(true);
      setMargin(-0.1);
      await press(host(view('left'), 'walk', prior()));
      expect(deps.end).not.toHaveBeenCalled();
      expect(controller.currentRequest).toEqual({ side: 'left' });
      await press(host(view('left'), 'walk', prior()));
      expect(deps.setDropped).toHaveBeenLastCalledWith(['left']);
      expect(deps.end).toHaveBeenCalledWith('finished');
    });

    it('the two-miss rule: two stills shot for it that do not count for it drop it (its line, setDropped), and the rules go on', async () => {
      const { controller, press, deps, setMargin } = setup14({ captureMode: 'walk', stills: around(['front', 'right', 'back', 'left']), appendSide: 'left' });
      controller.onSignals(host(view('front'), 'walk', prior()));
      // The mask is cut by the frame: the still counts, but credits no side.
      setMargin(-0.1);
      await press(host(view('left'), 'walk', prior()));
      expect(controller.currentRequest).toEqual({ side: 'left' });
      expect(deps.setDropped).not.toHaveBeenCalled();
      await press(host(view('left'), 'walk', prior()));
      expect(deps.setDropped).toHaveBeenLastCalledWith(['left']);
      expect(controller.currentRequest).toEqual({ side: 'top' });
      expect(deps.end).not.toHaveBeenCalled();
    });

    it('never asks it once dropped', async () => {
      const { controller, press } = setup14({ captureMode: 'walk', stills: around(['front', 'right', 'back', 'top']), appendSide: 'left', dropped: ['left'] });
      const asked: CoverageRequest[] = [controller.currentRequest];
      controller.onSignals(host(view('front'), 'walk', prior()));
      asked.push(controller.currentRequest);
      await press(host(view('front'), 'walk', prior()));
      asked.push(controller.currentRequest);
      expect(asked).not.toContainEqual({ side: 'left' });
    });

    it('turn and "İkisi" mode ignore it', () => {
      for (const mode of ['turn', 'both'] as const) {
        const { controller } = setup14({ captureMode: mode, stills: around(['front', 'right', 'back', 'left', 'top']), appendSide: 'left' });
        const plain = setup14({ captureMode: mode, stills: around(['front', 'right', 'back', 'left', 'top']) }).controller;
        expect(controller.currentRequest).toEqual(plain.currentRequest);
      }
    });

    it('the failed card\'s appendStills path runs unchanged', async () => {
      const run = async (appendSide?: 'left') => {
        const { controller, press } = setup14({ captureMode: 'walk', stills: around(['front', 'right', 'back', 'left', 'top']), appendStills: 2,
          ...(appendSide ? { appendSide } : {}) });
        const asked: CoverageRequest[] = [controller.currentRequest];
        controller.onSignals(host(view('front'), 'walk', prior()));
        asked.push(controller.currentRequest);
        await press(host(view('front'), 'walk', prior()));
        asked.push(controller.currentRequest);
        return asked;
      };
      const plain = await run();
      expect(await run('left')).toEqual(plain);
      expect(plain).not.toContainEqual({ side: 'left' });
    });
  });
});

/** OC-14 template optional: the draft's `templateNone`, read from the fixture the Swift host test round-trips too. */
describe('OC-14 template optional: the draft parser and the resume', () => {
  const shared = JSON.parse(readFileSync(resolve(__dirname, '../../modules/capabilities/tests/fixtures/product-capture-template-none.json'), 'utf8')) as
    Record<'withTemplateNone' | 'withoutTemplateNone', Record<string, unknown>>;
  it('reads templateNone (absent: false) and a resume passes it on', () => {
    const none = parseProductCaptureDraft(JSON.stringify(shared.withTemplateNone));
    const plain = parseProductCaptureDraft(JSON.stringify(shared.withoutTemplateNone));
    expect(none?.templateNone).toBe(true);
    expect(plain?.templateNone).toBe(false);
    expect(draftRunning(none!).start.templateNone).toBe(true);
    expect(draftRunning(plain!).start).not.toHaveProperty('templateNone');
  });
});
