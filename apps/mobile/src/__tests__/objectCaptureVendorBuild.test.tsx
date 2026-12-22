import type * as ReactNativeModule from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Redirect } from 'expo-router';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { guidedCaptureBuild, guidedEntryShown, productDepthCaptureEnabled, productPhotoCaptureEnabled } from '../objectCapture/depthCapture';
import { guidedAiDeps, guidedFormOf, guidedNewStart, guidedStartFor, GuidedCaptureScreen } from '../objectCapture/GuidedCaptureScreen';
import { appendGuidedDiagnostics, resumeGuidedCapture, startGuidedCapture } from '../objectCapture/guidedCapture';
import { GuidedController } from '../objectCapture/guidedController';
import type * as GuidedControllerModule from '../objectCapture/guidedController';
import { fakeXhr } from '../test-utils/fakeXhr';
import { noteCaptureAiRoute, recordingStartOption, resetCaptureAiProbes } from '../objectCapture/recording';

/**
 * OC-15 P2 C1 (docs/tasks/capture/OC-15-p2-capture-to-model-spec.md §8, §14.3): the vendor build's flag, its gates, its
 * start options and the guided keys it can show.
 */
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null),
  useLocalSearchParams: () => ({}), useFocusEffect: jest.fn() }));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual<typeof ReactNativeModule>('react-native');
  return { Image: (props: Record<string, unknown>) => <View {...props} /> };
});
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), PATCH: jest.fn() }, useMe: jest.fn() }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn(async () => undefined) } }));
// OC-15 P2 C4: one product with its listed size (metres); the preflight finds no run.
const mockProduct = { id: '7d1c9a52-1111-4a2b-8c3d-0e1f2a3b4c5d', name: 'Koltuk', kind: 'OBJECT', thumbnailUrl: null, asset: null, width: 0.8, depth: 0.7, height: 0.9 };
jest.mock('../objectCapture/products.api', () => ({
  useScanProducts: () => ({ data: { pages: [{ items: [mockProduct], page: 1, pageSize: 30, total: 1 }] }, isPending: false, isError: false, hasNextPage: false }),
}));
jest.mock('../objectCapture/photoModel.api', () => ({
  ...jest.requireActual<object>('../objectCapture/photoModel.api'),
  getPhotoModelRun: jest.fn(async () => ({ kind: 'ok', value: { run: null, canStart: true, engines: ['FAST'] } })),
  getPhotoSet: jest.fn(async () => ({ kind: 'ok', value: null })),
}));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: async () => 'test-token' }) } }));
let mockConsent: { state: string; userId: string | undefined; text: unknown; blocked?: boolean } = { state: 'granted', userId: 'vendor-user-1', text: null };
const mockConsentCalls: unknown[] = [];
const mockUndecline = jest.fn(async () => undefined);
jest.mock('../objectCapture/consent', () => ({
  useObjectCaptureConsent: (options?: unknown) => {
    mockConsentCalls.push(options);
    return { ...mockConsent, grant: 'unknown', request: null, give: jest.fn(), decline: jest.fn(), undecline: mockUndecline };
  },
}));
// The controller as it is, its constructor's arguments recorded.
jest.mock('../objectCapture/guidedController', () => {
  const actual = jest.requireActual<typeof GuidedControllerModule>('../objectCapture/guidedController');
  return { ...actual, GuidedController: jest.fn((start: unknown, deps: unknown) => new actual.GuidedController(start as never, deps as never)) };
});
let mockVendor: { data: { status: string } | undefined; isLoading: boolean } = { data: { status: 'APPROVED' }, isLoading: false };
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => mockVendor }));
jest.mock('../messaging/messaging.api', () => ({ useUnreadCount: jest.fn() }));
let mockPhotoReleased = false;
// Every constant the import tree reads, the vendor one through a getter (a spread would read it once, at mock time).
jest.mock('../objectCapture/unreadSentences', () => ({
  CAPTURE_HOLD_SENTENCES_RELEASED: true, CAPTURE_REFINE_SENTENCES_RELEASED: true,
  PRODUCT_DEPTH_CAPTURE_SENTENCES_RELEASED: false, SKELETON_RESULT_SENTENCES_RELEASED: false, DETAILED_ENGINE_SENTENCES_RELEASED: true, VENDOR_CREDIT_SENTENCES_RELEASED: true, PHOTO_MODEL_LATER_SENTENCES_RELEASED: true,
  get PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED() { return mockPhotoReleased; },
}));

const OWNER = 'vendor-user-1';
const CAPTURE_ID = '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
const flags = { depth: process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE, photo: process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE };
const setFlags = (depth: boolean, photo: boolean) => {
  if (depth) process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1'; else delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
  if (photo) process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = '1'; else delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE;
};
const nativeModule = (extra: Record<string, unknown> = {}) => ({
  isProductDepthCaptureSupported: jest.fn(() => true), listProductDepthCaptures: jest.fn(async () => []),
  readProductDepthCaptureManifest: jest.fn(), readProductDepthCaptureDraft: jest.fn(), deleteProductDepthCapture: jest.fn(),
  startProductDepthCapture: jest.fn(async (..._args: unknown[]) => ({ status: 'finished', captureId: CAPTURE_ID, frameCount: 3, endReason: 'done' })),
  setProductCaptureGuidance: jest.fn(async () => undefined), setProductCaptureNotShot: jest.fn(async () => undefined),
  captureProductStill: jest.fn(), addListener: jest.fn(() => ({ remove: jest.fn() })),
  appendProductCaptureDiagnostics: jest.fn(async () => true), ...extra,
});
const form = guidedFormOf({ width: '', depth: '', height: '', hint: '' })!;
const FIXTURE = readFileSync(resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__/capture-manifest-v2.json'), 'utf8');
/** A finished capture that went on without a template, and the depth file the skeleton request would send. */
const NONE_MANIFEST = JSON.stringify({ ...JSON.parse(FIXTURE), templateId: 'armchair', templateConfirmed: false, templateNone: true });
const measurable = () => ({ readProductDepthCaptureManifest: jest.fn(async () => NONE_MANIFEST),
  listProductDepthCaptureFiles: jest.fn(async () => [{ name: '000.depth', uri: 'file:///c/000.depth' }]) });

beforeEach(async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReset();
  jest.mocked(GuidedController).mockClear();
  mockConsent = { state: 'granted', userId: OWNER, text: null };
  mockConsentCalls.length = 0;
  mockUndecline.mockClear();
  mockPhotoReleased = false;
  mockVendor = { data: { status: 'APPROVED' }, isLoading: false };
  await AsyncStorage.clear();
  resetCaptureAiProbes();
  await i18n.changeLanguage('tr');
});
afterEach(() => {
  if (flags.depth === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flags.depth;
  if (flags.photo === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = flags.photo;
  jest.restoreAllMocks();
});

describe('§8.1 the build matrix', () => {
  it.each([
    [false, false, null], [true, false, 'test'], [false, true, 'vendor'], [true, true, 'test'],
  ] as const)('depth flag %s, photo flag %s: %s', (depth, photo, build) => {
    setFlags(depth, photo);
    expect(productDepthCaptureEnabled()).toBe(depth);
    expect(productPhotoCaptureEnabled()).toBe(photo);
    expect(guidedCaptureBuild()).toBe(build);
  });
  it('is on only for exactly `1`', () => {
    process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = 'true';
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    expect(productPhotoCaptureEnabled()).toBe(false);
    expect(guidedCaptureBuild()).toBeNull();
  });
});

describe('§8.2 the recorder and the diagnostics stay on the test-stack flag', () => {
  it('never records, probes or writes diagnostics in the vendor build, even with the AI route stored on', async () => {
    setFlags(true, false);
    await noteCaptureAiRoute(OWNER, 'on');
    expect(await recordingStartOption(OWNER)).toEqual({ record: true });
    setFlags(false, true);
    const probe = jest.fn(async () => null);
    expect(await recordingStartOption(OWNER, probe)).toEqual({});
    expect(probe).not.toHaveBeenCalled();
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    await startGuidedCapture(OWNER, form, { record: true });
    await resumeGuidedCapture(OWNER, CAPTURE_ID, { record: true });
    for (const call of mod.startProductDepthCapture.mock.calls) {
      expect(call[2]).not.toHaveProperty('record');
      expect(call[2]).not.toHaveProperty('diagnostics');
    }
    appendGuidedDiagnostics({ event: 'prompt', prompt: 'hold' });
    expect(mod.appendProductCaptureDiagnostics).not.toHaveBeenCalled();
  });
});

describe('§8.2 the entry (VendorOverview)', () => {
  it.each([
    // depth, photo, released, status, supported, shown
    [false, false, true, 'APPROVED', true, false],
    [true, false, false, 'APPROVED', true, true],
    [true, false, false, 'PENDING', true, false],
    [true, false, false, 'APPROVED', false, false],
    [false, true, false, 'APPROVED', true, false],
    [false, true, true, 'APPROVED', true, true],
    [false, true, true, 'SUSPENDED', true, false],
    [false, true, true, 'APPROVED', false, false],
  ] as const)('depth %s, photo %s, released %s, %s, LiDAR %s: shown %s', (depth, photo, released, status, supported, shown) => {
    setFlags(depth, photo);
    mockPhotoReleased = released;
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ isProductDepthCaptureSupported: jest.fn(() => supported) }) as never);
    expect(guidedEntryShown(status)).toBe(shown);
  });
});

describe('§8.3 the vendor build start', () => {
  it('starts without a template and in "both"; the test build is unchanged', () => {
    expect(guidedNewStart('test', form)).toEqual({ start: { templateId: 'armchair', templateConfirmed: false, againstWall: false, bottomVisible: false }, form });
    expect(guidedNewStart(null, form).form).toBe(form);
    const vendor = guidedNewStart('vendor', form);
    expect(vendor.start).toEqual({ templateId: 'armchair', templateConfirmed: false, againstWall: false, bottomVisible: false, templateNone: true, captureMode: 'both' });
    expect(vendor.form).toEqual({ ...form, templateNone: true, captureMode: 'both' });
  });
  it('passes no AI deps in the vendor build', () => {
    const deps = { aiImage: jest.fn(), recognise: jest.fn(), guideAi: jest.fn() };
    expect(guidedAiDeps('vendor', deps)).toEqual({});
    expect(guidedAiDeps('test', deps)).toBe(deps);
  });

  const wrap = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
    <GuidedCaptureScreen /></SafeAreaProvider>);

  it('the screen: native start options with templateNone and "both", the product and its size, no diagnostics or record, a controller without AI', async () => {
    setFlags(false, true);
    mockPhotoReleased = true;
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    // OC-15 P2 §2: no form before the product; its listed size fills the form.
    expect(screen.queryByTestId('guided-start')).toBeNull();
    await fireEvent.press(screen.getByTestId(`guided-product-${mockProduct.id}`));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
    expect(mod.startProductDepthCapture).toHaveBeenCalledTimes(1);
    expect(mod.startProductDepthCapture.mock.calls[0]![2]).toEqual({ ...form, declared: { width: 0.8, depth: 0.7, height: 0.9 }, templateNone: true, captureMode: 'both',
      productId: mockProduct.id });
    const [start, deps] = jest.mocked(GuidedController).mock.calls[0]! as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(start).toMatchObject({ templateNone: true, captureMode: 'both', templateConfirmed: false });
    for (const key of ['aiImage', 'recognise', 'guideAi']) expect(deps).not.toHaveProperty(key);
    expect(mod.appendProductCaptureDiagnostics).not.toHaveBeenCalled();
  });

  // §7: a finished templateNone capture with a readable manifest and a depth file: the test build opens the confirm sheet;
  // the vendor build shows no sheet, reads no manifest and makes no request.
  it.each([['test', true, false], ['vendor', false, true]] as const)('a finished capture in the %s build: the confirm sheet %s', async (_build, depth, photo) => {
    setFlags(depth, photo);
    mockPhotoReleased = true;
    const requests = fakeXhr(() => ({ status: 404, body: {} }), { global: true });
    try {
      const files = measurable();
      const mod = { ...nativeModule(files), ...files };
      jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
      const screen = await wrap();
      if (photo && !depth) await fireEvent.press(screen.getByTestId(`guided-product-${mockProduct.id}`));
      await fireEvent.press(screen.getByTestId('guided-start'));
      await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
      if (depth) {
        await waitFor(() => expect(screen.getByTestId('guided-confirm-sheet')).toBeTruthy(), { timeout: 6000 });
      } else {
        await new Promise((r) => setTimeout(r, 50));
        expect(screen.queryByTestId('guided-confirm-sheet')).toBeNull();
        expect(screen.queryByTestId('skeleton-result')).toBeNull();
        expect(mod.readProductDepthCaptureManifest).not.toHaveBeenCalled();
        expect(files.listProductDepthCaptureFiles).not.toHaveBeenCalled();
        expect(requests.requests).toEqual([]);
      }
    } finally { requests.restore(); }
  }, 10000);

  it('resumes a draft with an undecided template without one and in "both", without AI deps', async () => {
    setFlags(false, true);
    mockPhotoReleased = true;
    const draft = { ...JSON.parse(FIXTURE), status: 'draft', segments: 2, templateConfirmed: false };
    delete draft.templateNone; delete draft.captureMode;
    const mod = nativeModule({
      listProductDepthCaptures: jest.fn(async () => [{ captureId: CAPTURE_ID, createdAt: '2026-12-13T12:00:00.123Z', frameCount: 3, status: 'draft', templateId: 'armchair' }]),
      readProductDepthCaptureDraft: jest.fn(async () => JSON.stringify(draft)),
    });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-resume-${CAPTURE_ID}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`guided-resume-${CAPTURE_ID}`));
    await waitFor(() => expect(mod.startProductDepthCapture).toHaveBeenCalled());
    expect(mod.startProductDepthCapture.mock.calls[0]![2]).toEqual({ resumeCaptureId: CAPTURE_ID });
    const [start, deps] = jest.mocked(GuidedController).mock.calls[0]! as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(start).toMatchObject({ templateConfirmed: false, templateNone: true, captureMode: 'both' });
    for (const key of ['aiImage', 'recognise', 'guideAi']) expect(deps).not.toHaveProperty(key);
    const controller = jest.mocked(GuidedController).mock.results[0]!.value as GuidedController;
    expect(controller.template).toMatchObject({ none: true, decided: true });
  });

  it('guidedStartFor: a confirmed template and a draft\'s own mode stand; the test build is unchanged', () => {
    const start = { templateId: 'box_cabinet' as const, templateConfirmed: true, againstWall: false, bottomVisible: false, captureMode: 'walk' as const };
    expect(guidedStartFor('vendor', start)).toEqual(start);
    expect(guidedStartFor('vendor', { ...start, templateConfirmed: false, captureMode: undefined }))
      .toEqual({ ...start, templateConfirmed: false, templateNone: true, captureMode: 'both' });
    const undecided = { ...start, templateConfirmed: false };
    expect(guidedStartFor('test', undecided)).toBe(undecided);
  });

  it('the test build keeps its AI deps and its native options (whatever the vendor or the constant say)', async () => {
    setFlags(true, true);
    mockVendor = { data: { status: 'PENDING' }, isLoading: false };
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(mod.startProductDepthCapture).toHaveBeenCalled());
    expect(mod.startProductDepthCapture.mock.calls[0]![2]).toEqual({ ...form, diagnostics: true });
    const deps = jest.mocked(GuidedController).mock.calls[0]![1] as unknown as Record<string, unknown>;
    for (const key of ['aiImage', 'recognise', 'guideAi']) expect(typeof deps[key]).toBe('function');
  });

  it('redirects without either flag', async () => {
    setFlags(false, false);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(screen.queryByTestId('guided-capture')).toBeNull();
    expect(Redirect).toHaveBeenCalled();
  });

  // §8.2: the vendor build's screen opens only as its entry does (a deep link cannot pass the rule-29 hold).
  it.each([
    ['the sentences are not released', false, { data: { status: 'APPROVED' }, isLoading: false }],
    ['the vendor is not approved', true, { data: { status: 'PENDING' }, isLoading: false }],
    ['the vendor is unknown', true, { data: undefined, isLoading: false }],
  ] as const)('the vendor build redirects when %s', async (_name, released, vendor) => {
    setFlags(false, true);
    mockPhotoReleased = released;
    mockVendor = vendor;
    jest.mocked(Redirect).mockClear();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(screen.queryByTestId('guided-capture')).toBeNull();
    expect(Redirect).toHaveBeenCalled();
  });
  it('the vendor build waits for the vendor (no redirect while it loads)', async () => {
    setFlags(false, true);
    mockPhotoReleased = true;
    mockVendor = { data: undefined, isLoading: true };
    jest.mocked(Redirect).mockClear();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(screen.queryByTestId('guided-capture')).toBeNull();
    expect(Redirect).not.toHaveBeenCalled();
  });
});

describe('C2 §3.3 the consent on the guided screen', () => {
  const wrap = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
    <GuidedCaptureScreen /></SafeAreaProvider>);
  it.each([[true, false, 'scanFrames'], [false, true, 'productPhotos'], [true, true, 'scanFrames']] as const)(
    'depth %s, photo %s: purpose %s', async (depth, photo, purpose) => {
      setFlags(depth, photo);
      mockPhotoReleased = true;
      jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
      await wrap();
      expect(mockConsentCalls.at(-1)).toEqual({ purpose });
    });
  it.each(['declined', 'off'])('%s: one line and "İzin ver" (forgets the decline); no form', async (state) => {
    setFlags(false, true);
    mockPhotoReleased = true;
    mockConsent = { state, userId: OWNER, text: null };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(screen.getByText('Fotoğraflar için izin vermeden 3B model hazırlanamaz.')).toBeTruthy();
    expect(screen.queryByTestId('guided-start')).toBeNull();
    expect(screen.queryByTestId('guided-capture-consent')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'İzin ver' }));
    expect(mockUndecline).toHaveBeenCalledTimes(1);
  });
  it('off for a reason a tap cannot change: the line, no "İzin ver"', async () => {
    setFlags(false, true);
    mockPhotoReleased = true;
    mockConsent = { state: 'off', userId: OWNER, text: null, blocked: true };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(screen.getByText('Fotoğraflar için izin vermeden 3B model hazırlanamaz.')).toBeTruthy();
    expect(screen.queryByTestId('guided-consent-give')).toBeNull();
  });
  it.each(['granted', 'loading'])('%s: no consent line', async (state) => {
    setFlags(false, true);
    mockPhotoReleased = true;
    mockConsent = { state, userId: OWNER, text: null };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(screen.queryByTestId('guided-consent-needed')).toBeNull();
  });
});

/**
 * §8.4: the keys the vendor build can show, for the owner to read before `PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED` turns
 * true. The spec's list, plus what the review found beyond it: the "both" mode's turn lines (`guidedController.ts`
 * turnLine), the dial, the finishing line, the screen's form and draft keys, and the consent keys the screen uses (the
 * card's labels, R19 and "İzin ver"). OC-15 P2 C4/C5/C7: the vendor title, hint and form note (R1, R2, R5 replace the test
 * build's), the product step (R3, R4 and the reused picker keys), the review grid (R6-R11), the result (R12-R14), the
 * pending row (R15), the lines (R16-R18, R20), the copied web sentences (`photoModel.*`), the append's lines and the
 * resume's not-found line. Full keys, matched against tr.json, sorted. (`captureAdvice.slot.*` is shared and approved.)
 */
const VENDOR_KEY_PREFIXES = [
  // §8.4
  ...['native', 'prompts', 'steps', 'why', 'sides', 'progress', 'result.finished', 'result.paused', 'result.cancelled',
    'result.pausedStorage', 'errors', 'retry', 'drafts', 'resume', 'delete'],
  // beyond §8.4 (code review): "both" mode, dial, finishing
  ...['turn.bothLine', 'turn.missingStart', 'turn.lower', 'dial', 'finishing'],
  // the screen's form and draft rows
  ...['width', 'depth', 'height', 'sizeInvalid', 'hint', 'start', 'draftRow', 'otherProduct'],
  // OC-15 P2 §9 R1-R5
  ...['vendorTitle', 'vendorEntryHint', 'pickProduct', 'sizeFromProduct', 'vendorFormNote', 'changeProduct'],
].map((key) => `objectCapture.guided.${key}`).concat([
  'consent.checkbox', 'consent.grant', 'consent.decline', 'consent.draft', 'consent.needed', 'consent.rowGive',
  // review M1: the guided screen's refused grant shows the scan flow's approved line
  'consent.grantFailed',
  // OC-15 P2 §9 R6-R18, R20 and the copied web sentences
  'review', 'result.open', 'result.keepGoing', 'result.refresh', 'pendingRow', 'pendingRowNoName', 'pendingOpen', 'errors.upload', 'errors.retryAt', 'errors.dayLimit', 'errors.sizeSave',
  'photoModel',
  // the product step (ScanScreen's picker keys), the replace warning's button, the grid's append and the resume's line
  'flow.search', 'flow.loadedSearch', 'flow.noProducts', 'flow.select', 'flow.selectProduct', 'flow.loadMore', 'flow.continue',
  'skeleton.appendFailed', 'skeleton.appendPaused', 'errors.notFound',
  // OC-28: the review grid's "add from library" (owner-approved 2026-12-20)
  'library',
  // OC-28 §8.6: the library-only path (owner-approved 2026-12-20)
  'libraryOnly',
  // OC-28 §9: the question before a replace (owner-approved 2026-12-20)
  'replaceAsk',
].map((key) => `objectCapture.${key}`)).concat(['common.cancel', 'common.retry', 'panel.tools.newProduct']);
const flatten = (node: unknown, prefix = ''): [string, string][] => typeof node === 'object' && node !== null
  ? Object.entries(node).flatMap(([key, value]) => flatten(value, prefix ? `${prefix}.${key}` : key))
  : [[prefix, String(node)]];
const matches = (key: string, prefix: string) => key === prefix || key.startsWith(`${prefix}.`) || key.startsWith(`${prefix}_`);

describe('§8.4 the keys reachable in the vendor build', () => {
  const trKeys = flatten(tr);
  const enKeys = new Map(flatten(en));
  it('every prefix matches a key in tr and in en', () => {
    for (const prefix of VENDOR_KEY_PREFIXES) {
      expect([prefix, trKeys.some(([key]) => matches(key, prefix))]).toEqual([prefix, true]);
      expect([prefix, [...enKeys.keys()].some((key) => matches(key, prefix))]).toEqual([prefix, true]);
    }
  });
  it('generates the list (key, tr, en)', () => {
    const reachable = trKeys.filter(([key]) => VENDOR_KEY_PREFIXES.some((prefix) => matches(key, prefix)))
      .map(([key, text]) => ({ key, tr: text, en: enKeys.get(key) ?? null }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const row of reachable) expect(row.en).not.toBeNull();
    expect({ count: reachable.length, keys: reachable }).toMatchSnapshot();
  });
});
