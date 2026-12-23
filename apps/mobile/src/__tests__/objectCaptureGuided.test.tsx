import type * as ReactNativeModule from 'react-native';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Redirect, router } from 'expo-router';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import i18n from '../i18n';
import { readCaptureAiCalls, readCaptureViews, saveCaptureViews } from '../objectCapture/captureViews';
import { type AiRole } from '../objectCapture/captureAi';
import { parseProductCaptureDraft, PRODUCT_CAPTURE_TEMPLATES } from '../objectCapture/depthCapture';
import { draftRunning, guidedFormOf, GuidedCaptureScreen, PROVISIONAL_TEMPLATE_ID } from '../objectCapture/GuidedCaptureScreen';
import {
  appendGuidedDiagnostics, captureGuidedStill, GUIDED_ERROR_CODES, guidedCaptureErrorMessage, guidedCaptureLabels, prepareGuidedAiImage,
  resumeGuidedCapture, setGuidedLine, setGuidedTemplate, startGuidedCapture, subscribeGuidedCapture,
} from '../objectCapture/guidedCapture';
import { fakeXhr, type FakeXhrRegistry } from '../test-utils/fakeXhr';
import { HOLD_MS, STORED_PAUSE_MS, type CaptureSignals } from '../objectCapture/guidance';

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
  it('§20: the line with its choices, the template and the AI crop; each degrades without its function', async () => {
    const native = { ...nativeModule(), setProductCaptureTemplate: jest.fn(async () => true),
      prepareProductCaptureAiImage: jest.fn(async () => ({ uri: 'file:///c/000.ai.jpg', width: 768, height: 576 })) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    await setGuidedLine('Berjer: ayak', '2/24', false, [{ id: 'confirm', label: 'Onayla' }, { id: 'Bad id', label: 'x' }, { id: 'change', label: ' ' }]);
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith({ line: 'Berjer: ayak', progress: '2/24', notShotEnabled: false,
      choices: [{ id: 'confirm', label: 'Onayla' }] });
    await setGuidedLine('x', 'y', true);
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith({ line: 'x', progress: 'y', notShotEnabled: true, choices: [] });
    await expect(setGuidedTemplate('armchair')).resolves.toBe(true);
    expect(native.setProductCaptureTemplate).toHaveBeenCalledWith('armchair');
    await expect(prepareGuidedAiImage(0)).resolves.toEqual({ uri: 'file:///c/000.ai.jpg', width: 768, height: 576 });
    native.prepareProductCaptureAiImage.mockResolvedValueOnce({ uri: 'https://elsewhere/x.jpg', width: 1, height: 1 });
    await expect(prepareGuidedAiImage(0)).rejects.toMatchObject({ code: 'CAPTURE_FAILED' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    await expect(setGuidedTemplate('armchair')).resolves.toBe(false);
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

  it('OC-40: the views are kept while the capture runs (iOS may close the app at any time); a cancelled one leaves none', async () => {
    const { screen, native, shoot, finish } = await live({ kind: 'recognise', answer: RECOGNISED.answer, usd: 0.0003, ms: 1200 });
    const id = '9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
    await shoot({ ...POSES.front, captureId: id } as CaptureSignals);
    await waitFor(async () => expect([...await readCaptureViews('vendor-user-1', id)]).toHaveLength(1));
    await shoot({ ...POSES.threeQuarter, captureId: id } as CaptureSignals);
    await waitFor(async () => expect([...await readCaptureViews('vendor-user-1', id)]).toHaveLength(2));
    // The name call was counted with the capture.
    await waitFor(async () => expect(await readCaptureAiCalls('vendor-user-1', id)).toBe(1));
    expect(native.captureProductStill).toHaveBeenCalledTimes(2);
    finish({ status: 'cancelled' });
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe(i18n.t('objectCapture.guided.result.cancelled')));
    expect((await readCaptureViews('vendor-user-1', id)).size).toBe(0);
  });

  it('OC-40: an AI answer after a paused run writes nothing: what a later session kept stands', async () => {
    const { screen, native, requests, shoot, finish } = await live({ kind: 'recognise', answer: RECOGNISED.answer, usd: 0.0003, ms: 1200 });
    const id = '9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e60';
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    native.prepareProductCaptureAiImage.mockImplementation(async (i: number) => { await held; return { uri: `file:///c/00${i}.ai.jpg`, width: 768, height: 576 }; });
    await shoot({ ...POSES.front, captureId: id } as CaptureSignals);
    await shoot({ ...POSES.threeQuarter, captureId: id } as CaptureSignals);
    await waitFor(async () => expect([...await readCaptureViews('vendor-user-1', id)]).toHaveLength(2));
    finish({ status: 'paused', captureId: id, frameCount: 2, endReason: 'paused' });
    await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
    await saveCaptureViews('vendor-user-1', id, new Map([[0, 'BACK']]), 3);
    release();
    await waitFor(() => expect(requests.requests).toHaveLength(1));
    await flush();
    await flush();
    expect([[...await readCaptureViews('vendor-user-1', id)], await readCaptureAiCalls('vendor-user-1', id)]).toEqual([[[0, 'BACK']], 3]);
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
