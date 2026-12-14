import AsyncStorage from '@react-native-async-storage/async-storage';
import type * as ReactModule from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { AppState, Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ObjectCaptureStatusScreen } from '../objectCapture/StatusScreen';
import * as capture from '../objectCapture/objectCapture';
import { loadScanAsset } from '../objectCapture/products.api';
import { assetPollLimit, assetPollLimitRefining, pollScanAsset } from '../objectCapture/polling';
import { refinementNoteKey, refinementOf } from '../objectCapture/refinement';
import { viewInAR } from '../product/ar';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import type { ScanAsset } from '../objectCapture/model';
// OC-19: the scan is behind its build flag (off by default); these tests run the test stack's build with it on.
process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1';

/** OC-11 slice 2b: the status screen with the refinement layer (rule 32 c, RQ3, RQ6) and its held-back sentences (rule 29). */
const mockPrincipal = { id: 'user', role: 'VENDOR_USER', vendorId: 'vendor' };
const mockVendor = { id: 'vendor', status: 'APPROVED' };
const mockParams = { productId: '00000000-0000-4000-8000-000000000002', assetId: '00000000-0000-4000-8000-000000000003', productName: 'Chair' };
let mockRefineReleased = false;
jest.mock('../objectCapture/unreadSentences', () => ({
  CAPTURE_HOLD_SENTENCES_RELEASED: true,
  get CAPTURE_REFINE_SENTENCES_RELEASED() { return mockRefineReleased; },
  DETAILED_ENGINE_SENTENCES_RELEASED: true,
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null),
  useNavigation: () => ({ dispatch: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (callback: () => (() => void)) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback]),
}));
jest.mock('../auth/session', () => ({ useSession: (selector: (state: { principal: typeof mockPrincipal }) => unknown) => selector({ principal: mockPrincipal }) }));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: mockVendor }) }));
jest.mock('../objectCapture/products.api', () => ({ useScanProducts: jest.fn(), loadScanAsset: jest.fn() }));
jest.mock('../objectCapture/photos', () => ({ phonePhotosEnabled: jest.fn(() => false), takePhonePhoto: jest.fn() }));
jest.mock('../objectCapture/objectCapture', () => ({ ...jest.requireActual('../objectCapture/objectCapture'), getObjectCaptureSupport: jest.fn() }));
jest.mock('../product/ar', () => ({ viewInAR: jest.fn(), cancelARQuickLook: jest.fn(), arErrorKey: () => 'ar.errors.interrupted' }));
let mockEvidence: 'failed' | null = null;
jest.mock('../objectCapture/useEvidenceOutbox', () => ({ useEvidenceOutbox: () => mockEvidence }));
jest.mock('../objectCapture/leaveCheck.api', () => ({ useLeaveCheck: () => [], requestLeaveCheck: jest.fn(async () => []) }));
jest.mock('../objectCapture/evidenceUpload', () => ({ holdEvidenceForCloseUp: jest.fn(() => jest.fn()), resendWithCloseUps: jest.fn() }));

const originalOS = Platform.OS;
const wrap = (screen: React.ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{screen}</SafeAreaProvider>;
const rootId = mockParams.assetId;
const childId = '00000000-0000-4000-8000-000000000009';
const rootUsdz = 'https://assets.test/products/p/assets/root/model-1.usdz';
const childUsdz = 'https://assets.test/products/p/assets/child/model-2.usdz';
const root = (overrides: Partial<ScanAsset> = {}): ScanAsset => ({ id: rootId, status: 'ADMIN_REVIEW', rejectionReason: null, repairedAssetId: childId, repair: 'CHILD', aiReview: null, usdzUrl: rootUsdz, ...overrides });
const child = (overrides: Partial<ScanAsset> = {}): ScanAsset => ({ id: childId, status: 'CONVERTING', rejectionReason: null, aiReview: null, usdzUrl: null, refinement: { state: 'RUNNING' }, ...overrides });
const rawReason = (code: string) => JSON.stringify({ issues: [{ code, message: 'x' }], text: 'x' });
const tick = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const previewButton = (screen: Awaited<ReturnType<typeof render>>) => screen.queryByRole('button', { name: 'Preview at true scale' });
/** The child answers `childAnswer(n)` on its n-th poll; the root always names it. */
function serve(childAnswer: (n: number) => ScanAsset) {
  let n = 0;
  jest.mocked(loadScanAsset).mockImplementation(async (_product, id) => (id === childId ? childAnswer(++n) : root()));
}

beforeEach(async () => {
  jest.clearAllMocks(); await AsyncStorage.clear();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  AppState.currentState = 'active';
  await i18n.changeLanguage('en');
  jest.mocked(capture.getObjectCaptureSupport).mockReturnValue('supported');
  mockRefineReleased = false;
  mockEvidence = null;
  jest.useFakeTimers();
});
afterEach(() => { jest.useRealTimers(); Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }); });

describe('the refinement state, read through its parser', () => {
  it.each([
    [undefined, null], [null, null], ['RUNNING', null], [[], null], [{ state: 'OTHER' }, null],
    [{ state: 'RUNNING' }, { state: 'RUNNING' }],
    [{ state: 'REFINED', by: 'AI' }, { state: 'REFINED', by: 'AI' }],
    [{ state: 'REFINED' }, { state: 'REFINED', by: 'CLEANUP' }],
    [{ state: 'RAW', reason: 'NOTHING_TO_FIX', extra: 1 }, { state: 'RAW', reason: 'NOTHING_TO_FIX' }],
  ])('%j -> %j', (value, expected) => expect(refinementOf(value)).toEqual(expected));
  it.each([
    [{ state: 'RUNNING' }, null],
    [{ state: 'REFINED', by: 'AI' }, 'objectCapture.refine.done'],
    [{ state: 'REFINED', by: 'CLEANUP' }, null],
    [{ state: 'RAW', reason: 'NOTHING_TO_FIX' }, 'objectCapture.refine.nothing'],
    [{ state: 'RAW', reason: 'MAX_STEPS' }, 'objectCapture.refine.raw'],
    [{ state: 'RAW', reason: 'WATCH' }, 'objectCapture.refine.raw'],
    [{ state: 'RAW', reason: 'NOT_FIXED' }, 'objectCapture.refine.raw'],
    [{ state: 'RAW', reason: 'CALL_FAILED' }, 'objectCapture.refine.raw'],
    [{ state: 'RAW', reason: 'ADMIN_DECIDED' }, null],
  ] as const)('%j -> %s', (value, key) => expect(refinementNoteKey(refinementOf(value))).toBe(key));
  it('every drafted sentence exists in both languages', () => {
    for (const locale of [en, tr] as const) {
      const capture = locale.objectCapture as unknown as { refine: Record<string, string>; flow: Record<string, unknown> };
      expect(Object.keys(capture.refine).sort()).toEqual(['done', 'nothing', 'raw']);
      expect(typeof capture.flow.refining).toBe('string');
      expect(capture.flow.pollTimeoutMinutes).toMatch(/\{\{minutes\}\}/);
    }
  });
});

describe('pollScanAsset: the deadline moved by a refine run', () => {
  it('without `extendTo` the limit is ten minutes, as before', async () => {
    const onTimeout = jest.fn();
    const load = jest.fn(async () => child({ refinement: undefined }));
    pollScanAsset({ load, onAsset: jest.fn(), onError: jest.fn(), onTimeout, remainingMs: assetPollLimitRefining });
    await tick(assetPollLimit - 1);
    expect(onTimeout).not.toHaveBeenCalled();
    await tick(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
  it('a later deadline from `extendTo` moves the timeout; an earlier one does not', async () => {
    const onTimeout = jest.fn();
    const start = Date.now();
    const extendTo = jest.fn(() => start + assetPollLimitRefining);
    pollScanAsset({ load: async () => child(), onAsset: jest.fn(), onError: jest.fn(), onTimeout, extendTo });
    await tick(assetPollLimit);
    expect(onTimeout).not.toHaveBeenCalled();
    extendTo.mockReturnValue(start + 1000);
    await tick(assetPollLimitRefining - assetPollLimit - 1);
    expect(onTimeout).not.toHaveBeenCalled();
    await tick(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
  it('`limitMs` lets a refocused screen keep its remaining 25-minute deadline', async () => {
    const onTimeout = jest.fn();
    pollScanAsset({ load: async () => child(), onAsset: jest.fn(), onError: jest.fn(), onTimeout, remainingMs: 20 * 60_000, limitMs: assetPollLimitRefining });
    await tick(20 * 60_000 - 1);
    expect(onTimeout).not.toHaveBeenCalled();
    await tick(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});

describe('the status screen while a scan is refined (rule 32 c)', () => {
  it.each([false, true])('RUNNING (sentences released: %s): a progress state, no AR of the raw scan, checking up to 25 minutes', async (released) => {
    mockRefineReleased = released;
    serve(() => child());
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(3000);
    const line = released ? en.objectCapture.flow.refining : en.objectCapture.flow.status.CONVERTING;
    expect(screen.getByText(line)).toBeTruthy();
    if (released) expect(screen.queryByText(en.objectCapture.flow.status.CONVERTING)).toBeNull();
    expect(screen.getByTestId('object-capture-no-need-to-wait')).toBeTruthy();
    expect(previewButton(screen)).toBeNull(); // the root carries its own USDZ: never offered while it is being refined
    await tick(assetPollLimit + 60_000); // past the old ten minutes: still checking
    expect(screen.getByTestId('object-capture-timeout').props.children).toBe('');
    const calls = jest.mocked(loadScanAsset).mock.calls.length;
    await tick(3000);
    expect(jest.mocked(loadScanAsset).mock.calls.length).toBeGreaterThan(calls);
    await tick(assetPollLimitRefining);
    const timeout = screen.getByTestId('object-capture-timeout').props.children as string;
    // `pollTimeout` names 10 minutes and is never shown after the longer wait.
    expect(timeout).not.toBe(en.objectCapture.flow.pollTimeout);
    expect(timeout).toBe(released ? 'We stopped checking after 25 minutes. Follow the model in the web panel.' : en.objectCapture.flow.noNeedToWait);
    expect(previewButton(screen)).toBeNull();
  });

  it('the 25 minutes count from the screen\'s start, not from the first refining answer', async () => {
    let n = 0;
    jest.mocked(loadScanAsset).mockImplementation(async (_product, id) => {
      n += 1;
      if (id === childId) return child();
      return n < 3 ? root({ repairedAssetId: null, repair: null, usdzUrl: null }) : root();
    });
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(assetPollLimitRefining - 1);
    expect(screen.getByTestId('object-capture-timeout').props.children).toBe('');
    await tick(1);
    expect(screen.getByTestId('object-capture-timeout').props.children).toBe(en.objectCapture.flow.noNeedToWait);
  });

  it.each([false, true])('REFINED (released: %s): the refined child is shown and previewed', async (released) => {
    mockRefineReleased = released;
    serve((n) => (n < 2 ? child() : child({ status: 'ADMIN_REVIEW', usdzUrl: childUsdz, refinement: { state: 'REFINED', by: 'AI' } })));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(3000);
    await tick(3000);
    expect(screen.getByText(en.objectCapture.flow.status.ADMIN_REVIEW)).toBeTruthy();
    expect(screen.queryByTestId('object-capture-refine')?.props.children ?? null).toBe(released ? en.objectCapture.refine.done : null);
    await fireEvent.press(previewButton(screen)!);
    expect(viewInAR).toHaveBeenCalledWith({ name: 'Chair', asset: { usdzUrl: childUsdz } });
  });

  it('REFINED by the clean-up alone: no "compared with the photos" line, even when released', async () => {
    mockRefineReleased = true;
    serve(() => child({ status: 'ADMIN_REVIEW', usdzUrl: childUsdz, refinement: { state: 'REFINED', by: 'CLEANUP' } }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(3000);
    expect(screen.queryByTestId('object-capture-refine')).toBeNull();
    expect(previewButton(screen)).toBeTruthy();
  });

  it.each([
    [false, 'NOTHING_TO_FIX', null],
    [true, 'NOTHING_TO_FIX', en.objectCapture.refine.nothing],
    [true, 'CALL_FAILED', en.objectCapture.refine.raw],
  ])('RAW (released: %s, %s): the uploaded scan is shown and previewed, never as a rejection', async (released, reason, note) => {
    mockRefineReleased = released;
    serve((n) => (n < 2 ? child() : child({ status: 'REJECTED', rejectionReason: rawReason(`REFINE_${reason}`), refinement: { state: 'RAW', reason } })));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(3000);
    await tick(3000);
    expect(screen.getByText(en.objectCapture.flow.status.ADMIN_REVIEW)).toBeTruthy();
    expect(screen.queryByText(en.objectCapture.flow.status.REJECTED)).toBeNull();
    expect(screen.getByTestId('object-capture-reason').props.children).toBe('');
    expect(screen.queryByTestId('object-capture-refine')?.props.children ?? null).toBe(note);
    await fireEvent.press(previewButton(screen)!);
    expect(viewInAR).toHaveBeenCalledWith({ name: 'Chair', asset: { usdzUrl: rootUsdz } });
  });

  it('2026-11-26: a held scan shows the hold card alone, never "no fault that could be fixed was found" beside it', async () => {
    mockRefineReleased = true;
    const held = { status: 'DONE', advice: [], band: null, hold: { reason: 'LOW_SCORE' } };
    let n = 0;
    jest.mocked(loadScanAsset).mockImplementation(async (_product, id) => (id === childId
      ? (++n < 2 ? child() : child({ status: 'REJECTED', rejectionReason: rawReason('REFINE_NOTHING_TO_FIX'), refinement: { state: 'RAW', reason: 'NOTHING_TO_FIX' } }))
      : root({ aiReview: held as never })));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(3000);
    await tick(3000);
    expect(screen.getByTestId('object-capture-hold')).toBeTruthy();
    expect(screen.queryByTestId('object-capture-refine')?.props.children ?? null).toBeNull();
  });

  it('a refined child an admin turned down: the root is shown again without a refinement line', async () => {
    mockRefineReleased = true;
    serve(() => child({ status: 'REJECTED', rejectionReason: 'Bad', refinement: { state: 'REFINED', by: 'AI' } }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(3000);
    expect(screen.getByText(en.objectCapture.flow.status.ADMIN_REVIEW)).toBeTruthy();
    expect(screen.queryByTestId('object-capture-refine')).toBeNull();
  });

  it.each([
    [false, ''],
    [true, en.objectCapture.flow.evidenceNotSentRefine],
  ])('frames not sent during a refine run (released: %s): never "your model is not affected"', async (released, line) => {
    mockRefineReleased = released;
    mockEvidence = 'failed';
    serve(() => child());
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(screen.getByTestId('object-capture-evidence').props.children).toBe(en.objectCapture.flow.evidenceNotSent); // no run seen yet
    await tick(3000);
    expect(screen.getByTestId('object-capture-evidence').props.children).toBe(line);
  });

  it('flags off (no refinement anywhere): today\'s child flow, ten minutes and the 10-minute sentence', async () => {
    mockRefineReleased = true; // even released, nothing of 2b shows without a refine run
    mockEvidence = 'failed';
    serve(() => child({ refinement: undefined }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(3000);
    expect(screen.getByText(en.objectCapture.flow.status.CONVERTING)).toBeTruthy();
    expect(previewButton(screen)).toBeNull();
    await tick(assetPollLimit);
    expect(screen.getByTestId('object-capture-timeout').props.children).toBe(en.objectCapture.flow.pollTimeout);
    expect(screen.getByTestId('object-capture-evidence').props.children).toBe(en.objectCapture.flow.evidenceNotSent);
    expect(screen.queryByTestId('object-capture-refine')).toBeNull();
  });
});
