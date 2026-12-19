import AsyncStorage from '@react-native-async-storage/async-storage';
import { rememberUncertainUpload, rememberUpload, readUploadReceipt } from '../objectCapture/uploadReceipts';
import { usePreventRemove } from 'expo-router/react-navigation';
import type * as ReactModule from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, AppState, Platform } from 'react-native';
import type * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Redirect, router } from 'expo-router';
import { ObjectCaptureScanScreen } from '../objectCapture/ScanScreen';
import { ObjectCaptureStatusScreen } from '../objectCapture/StatusScreen';
import { CAPTURE_HOLD_SENTENCES_RELEASED } from '../objectCapture/unreadSentences';
import * as capture from '../objectCapture/objectCapture';
import { loadScanAsset } from '../objectCapture/products.api';
import { loadScanWarning, runPrecheck } from '../objectCapture/precheck.api';
import { phonePhotosEnabled, takePhonePhoto } from '../objectCapture/photos';
import { holdEvidenceForCloseUp, resendWithCloseUps } from '../objectCapture/evidenceUpload';
import { requestLeaveCheck } from '../objectCapture/leaveCheck.api';
import { rememberLeaveAdvice } from '../objectCapture/leaveAdvice';
import { recoverSentUpload, ScanUploadError, UploadUncertainError, uploadObjectCapture } from '../objectCapture/upload';
import { viewInAR } from '../product/ar';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import type { ObjectReconstructionResult, StoredObjectCapture } from '../objectCapture/objectCapture';
import type { ScanAsset, ScanProduct } from '../objectCapture/model';
// OC-19: the scan is behind its build flag (off by default); these tests run the test stack's build with it on.
process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1';

const mockPrincipal = { id: 'user', role: 'VENDOR_USER', vendorId: 'vendor' };
const mockVendor = { id: 'vendor', status: 'APPROVED' };
const mockProduct: ScanProduct = { id: '00000000-0000-4000-8000-000000000002', name: 'Chair', thumbnailUrl: 'https://cdn.test/chair.jpg', asset: { id: 'old', status: 'VALIDATED', rejectionReason: null } };
const mockProducts = { data: { pages: [{ items: [mockProduct], page: 1, pageSize: 30, total: 1 }] }, isPending: false, isError: false,
  hasNextPage: false, isFetchingNextPage: false, fetchNextPage: jest.fn(), refetch: jest.fn() };
const mockParams = { productId: mockProduct.id, assetId: '00000000-0000-4000-8000-000000000003', productName: 'Chair' };
/** Route params of the rendered screen: none for the scan picker by default, `mockParams` for the status screen. */
const mockRoute: { params: Record<string, string> } = { params: {} };
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null),
  useNavigation: () => ({ dispatch: jest.fn() }),
  useLocalSearchParams: () => mockRoute.params,
  useFocusEffect: (callback: () => (() => void)) => jest.requireActual<typeof ReactModule>('react').useEffect(callback, [callback]),
}));
jest.mock('../auth/session', () => ({ useSession: (selector: (state: { principal: typeof mockPrincipal }) => unknown) => selector({ principal: mockPrincipal }) }));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: mockVendor }) }));
jest.mock('../objectCapture/products.api', () => ({ useScanProducts: () => mockProducts, loadScanAsset: jest.fn() }));
// OC-09 M1b: no stored pre-check unless a test says otherwise (the reader itself is covered in objectCapturePrecheck).
jest.mock('../objectCapture/precheck.api', () => ({ loadScanWarning: jest.fn(), runPrecheck: jest.fn(), PRECHECK_MAX_PHOTOS: 2 }));
// OC-06 06f: no phone camera in this build unless a test says otherwise.
jest.mock('../objectCapture/photos', () => ({ phonePhotosEnabled: jest.fn(() => false), takePhonePhoto: jest.fn() }));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('../objectCapture/upload', () => ({ ...jest.requireActual('../objectCapture/upload'), uploadObjectCapture: jest.fn(), recoverSentUpload: jest.fn() }));
jest.mock('../objectCapture/objectCapture', () => ({
  ...jest.requireActual('../objectCapture/objectCapture'), getObjectCaptureSupport: jest.fn(),
  listObjectCaptures: jest.fn(), startObjectCapture: jest.fn(), reconstructObject: jest.fn(), cancelReconstruction: jest.fn(),
  discardObjectCapture: jest.fn(), useObjectReconstructionProgress: () => 0.42,
}));
jest.mock('../product/ar', () => ({ viewInAR: jest.fn(), cancelARQuickLook: jest.fn(), arErrorKey: () => 'ar.errors.interrupted' }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn() } }));
// OC-06 06b/06c: the consent step and the frame upload have their own suites (objectCaptureConsent, objectCaptureEvidence).
let mockConsentState = 'off';
jest.mock('../objectCapture/consent', () => ({ sameGrant: () => false, useObjectCaptureConsent: () => ({ state: mockConsentState, text: null, userId: 'user', grant: 'unknown', request: null, give: jest.fn(), decline: jest.fn() }) }));
let mockEvidenceResult: 'sent' | 'pending' | 'failed' | null = null;
jest.mock('../objectCapture/useEvidenceOutbox', () => ({ useEvidenceOutbox: () => mockEvidenceResult }));
// OC-06 06c-3: the leave check's own request is covered in objectCaptureLeaveCheck; here only what the screen shows of it.
let mockLeaveAdvice: unknown[] = [];
const mockUseLeaveCheck = jest.fn((_productId: string, _assetId: string, sent: boolean) => (sent ? mockLeaveAdvice : []));
jest.mock('../objectCapture/leaveCheck.api', () => ({ useLeaveCheck: (...args: [string, string, boolean]) => mockUseLeaveCheck(...args), requestLeaveCheck: jest.fn(async () => []) }));
const mockRelease = jest.fn();
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn(async () => {}), evidenceIdle: jest.fn(async () => true), evidenceInFlight: jest.fn(() => null),
  holdEvidenceForCloseUp: jest.fn(() => mockRelease), resendWithCloseUps: jest.fn() }));
const model = { uri: 'file:///container/model.usdz', bytes: 2_097_152 };
const saved = (vendorId = 'vendor', hasModel = false): StoredObjectCapture => ({
  captureId: '00000000-0000-4000-8000-000000000001', imageCount: hasModel ? 0 : 24, hasModel, bytes: model.bytes,
  createdAt: '2026-10-09T12:00:00Z', meta: { productId: mockProduct.id, productName: 'Chair', vendorId },
});
const originalOS = Platform.OS;
const wrap = (screen: React.ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{screen}</SafeAreaProvider>;
beforeEach(async () => {
  jest.clearAllMocks(); await AsyncStorage.clear(); mockVendor.status = 'APPROVED'; mockRoute.params = {}; Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  AppState.currentState = 'active';
  await i18n.changeLanguage('en');
  jest.mocked(recoverSentUpload).mockResolvedValue(null);
  jest.mocked(loadScanWarning).mockResolvedValue(null);
  jest.mocked(phonePhotosEnabled).mockReturnValue(false);
  mockConsentState = 'off';
  jest.mocked(capture.getObjectCaptureSupport).mockReturnValue('supported');
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([]);
  jest.mocked(capture.reconstructObject).mockResolvedValue(model);
  jest.mocked(capture.discardObjectCapture).mockResolvedValue(undefined);
  jest.mocked(capture.cancelReconstruction).mockResolvedValue(undefined);
  jest.mocked(capture.startObjectCapture).mockResolvedValue({ captureId: saved().captureId, imageCount: 24 });
});
afterEach(() => Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }));

it.each(['en', 'tr'])('starts capture control names with visible labels and focuses step titles in %s', async (language) => {
  await i18n.changeLanguage(language);
  const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
  const handle = jest.spyOn(jest.requireActual<typeof ReactNative>('react-native'), 'findNodeHandle').mockReturnValue(123);
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved()]);
  try {
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    for (const [label, visible] of [['continueCapture', 'continue'], ['discardCapture', 'discard']] as const) {
      const name = i18n.t(`objectCapture.flow.${label}`, { name: 'Chair' });
      expect(name.startsWith(i18n.t(`objectCapture.flow.${visible}`))).toBe(true);
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    expect(i18n.t('objectCapture.flow.reloadSaved').startsWith(i18n.t('common.retry'))).toBe(true);
    expect(screen.getByRole('button', { name: i18n.t('objectCapture.flow.reloadSaved') })).toBeTruthy();
    focus.mockClear();
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('objectCapture.flow.pickAnother') }));
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith(123);
    const name = i18n.t('objectCapture.flow.selectProduct', { name: 'Chair' });
    expect(name.startsWith(i18n.t('objectCapture.flow.select'))).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name }));
    expect(screen.getByRole('header', { name: i18n.t('objectCapture.flow.tips.title') })).toBeTruthy();
    expect(focus).toHaveBeenCalledTimes(2);
  } finally { focus.mockRestore(); handle.mockRestore(); }
});

it('queues only the object-capture error, without re-announcing its title', async () => {
  jest.mocked(capture.listObjectCaptures).mockRejectedValueOnce({ code: 'CAPTURE_FAILED' });
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  try {
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    const error = screen.getByRole('alert').props.children;
    expect(screen.getByRole('alert').props.accessibilityLiveRegion).toBe('assertive');
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(error, { queue: true });
  } finally { announce.mockRestore(); }
});

it.each(['ios', 'android'])('moves focus to the title on a step change on %s without speaking titles', async (os) => {
  // Enter the iOS-only capability gate, then exercise the shared flow's platform-specific effect.
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved()]);
  const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
  const handle = jest.spyOn(jest.requireActual<typeof ReactNative>('react-native'), 'findNodeHandle').mockReturnValue(321);
  const speech = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  try {
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    focus.mockClear();
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('objectCapture.flow.pickAnother') }));
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith(321);
    expect(handle).toHaveBeenCalled();
    expect(speech).not.toHaveBeenCalled();
  } finally { focus.mockRestore(); handle.mockRestore(); speech.mockRestore(); }
});

it('keeps the capture error region mounted while an asynchronous error arrives', async () => {
  let reject!: (error: unknown) => void;
  jest.mocked(capture.listObjectCaptures).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  const region = screen.getByTestId('object-capture-error');
  expect(region.props.children).toBe('');
  expect(region.props.accessibilityLiveRegion).toBe('assertive');
  await act(() => reject({ code: 'CAPTURE_FAILED' }));
  expect(screen.getByTestId('object-capture-error')).toBe(region);
  expect(region.props.children).not.toBe('');
});
it('shows saved scans before the picker, and another vendor gets only Discard', async () => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('other')]);
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await waitFor(() => expect(screen.getByText('Saved scan from another account')).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Continue scanning Chair' })).toBeNull();
  expect(screen.queryByLabelText('Search your products')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /Discard saved scan/ }));
  await waitFor(() => expect(screen.getByLabelText('Search your products')).toBeTruthy());
  expect(capture.discardObjectCapture).toHaveBeenCalledWith(saved().captureId);
  expect(capture.reconstructObject).not.toHaveBeenCalled();
});
it('continues a completed model directly into review, with upload/discard and no preview of the phone\'s own model (rule 28 a)', async () => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  await waitFor(() => expect(screen.getByText('Model size: 2 MB')).toBeTruthy());
  expect(capture.reconstructObject).toHaveBeenCalledWith(saved().captureId);
  expect(screen.queryByRole('progressbar', { name: 'Creating the 3D model' })).toBeNull();
  // OC-00 rule 28 (a): the first model the vendor sees comes from the server; the review step keeps what decides an upload.
  expect(screen.queryByRole('button', { name: 'Preview at true scale' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy();
  expect(viewInAR).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Discard' }));
  expect(capture.discardObjectCapture).toHaveBeenCalledWith(saved().captureId);
});
it('shows reconstruction progress and cancels back to retained resume controls', async () => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved()]);
  let reject!: (reason: unknown) => void;
  jest.mocked(capture.reconstructObject).mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
  jest.mocked(capture.cancelReconstruction).mockImplementation(async () => { reject({ code: 'CANCELLED' }); });
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  expect(screen.getByRole('progressbar', { name: 'Creating the 3D model' }).props.accessibilityValue.now).toBe(42);
  expect(screen.getByText(/Keep the app open/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
  expect(capture.cancelReconstruction).toHaveBeenCalledWith(saved().captureId);
  expect(capture.discardObjectCapture).not.toHaveBeenCalled();
});
it('shows the current model, tips and own-product capture metadata, then reviews the result', async () => {
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  expect(screen.getByText('Current model: Live')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
  expect(screen.getByText('Place the object on a plain, matte surface that contrasts with it (not a patterned rug).')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
  await waitFor(() => expect(screen.getByText('Model size: 2 MB')).toBeTruthy());
  expect(capture.startObjectCapture).toHaveBeenCalledWith({ productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor' });
});
it('retains the accepted id before cleanup completes and routes to exactly that asset', async () => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  let resolve!: (result: { asset: ScanAsset; cleanupFailed: boolean }) => void;
  let options!: Parameters<typeof uploadObjectCapture>[1];
  jest.mocked(uploadObjectCapture).mockImplementation((_input, callbacks) => {
    options = callbacks;
    return { promise: new Promise((done) => { resolve = done; }), cancel: jest.fn() };
  });
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
  await act(() => options.onProgress(0.25));
  expect(screen.getByRole('progressbar', { name: 'Uploading the model' }).props.accessibilityValue.now).toBe(25);
  const asset: ScanAsset = { id: mockParams.assetId, status: 'PENDING', rejectionReason: null };
  await act(() => options.onAccepted(asset));
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Upload for review' })).toBeNull();
  await act(() => resolve({ asset, cleanupFailed: false }));
  expect(router.replace).toHaveBeenCalledWith({ pathname: '/vendor-scan/status', params: { productId: mockProduct.id, assetId: mockParams.assetId, productName: 'Chair' } });
});
it('cancels in-flight reconstruction when the flow unmounts', async () => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved()]);
  let resolve!: (model: ObjectReconstructionResult) => void;
  jest.mocked(capture.reconstructObject).mockReturnValue(new Promise((done) => { resolve = done; }));
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  await screen.unmount(); expect(capture.cancelReconstruction).toHaveBeenCalledWith(saved().captureId);
  await act(() => resolve(model)); expect(router.replace).not.toHaveBeenCalled();
});
it.each(['ADMIN_REVIEW', 'VALIDATED', 'REJECTED', 'FAILED'] as const)('renders terminal %s and opens the correct product panel', async (status) => {
  mockRoute.params = mockParams;
  jest.mocked(loadScanAsset).mockResolvedValue({ id: mockParams.assetId, status, rejectionReason: JSON.stringify({ issues: [{ code: 'USDZ_SOURCE_CONVERSION' }] }) });
  const screen = await render(wrap(<ObjectCaptureStatusScreen />));
  await waitFor(() => expect(screen.getByText(i18n.t(`objectCapture.flow.status.${status}`))).toBeTruthy());
  if (status === 'REJECTED' || status === 'FAILED') expect(screen.getByText(i18n.t('assetIssues.USDZ_SOURCE_CONVERSION'))).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Open in web panel' }));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-panel', params: { path: `/vendor/products/${mockProduct.id}/model` } });
  await fireEvent.press(screen.getByRole('button', { name: 'Done' })); expect(router.replace).toHaveBeenCalledWith('/(vendor)/vendor');
});

it.each([['failed', true], ['pending', false], ['sent', false], [null, false]] as const)('says quietly that the reference photos were not sent only when the result is %s', async (result, shown) => {
  mockRoute.params = mockParams; mockEvidenceResult = result;
  jest.mocked(loadScanAsset).mockResolvedValue({ id: mockParams.assetId, status: 'ADMIN_REVIEW', rejectionReason: null });
  const screen = await render(wrap(<ObjectCaptureStatusScreen />));
  await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy());
  expect(screen.getByTestId('object-capture-evidence').props.children).toBe(shown ? 'The reference photos could not be sent. Your model is not affected.' : '');
  mockEvidenceResult = null;
});

it.each(['PENDING', 'SUSPENDED'])('redirects both scan routes for an unapproved %s vendor', async (status) => {
  mockVendor.status = status; mockRoute.params = mockParams;
  for (const element of [<ObjectCaptureScanScreen key="scan" />, <ObjectCaptureStatusScreen key="status" />]) {
    const screen = await render(wrap(element));
    expect(Redirect).toHaveBeenLastCalledWith(expect.objectContaining({ href: '/(vendor)/vendor' }), undefined);
    expect(capture.listObjectCaptures).not.toHaveBeenCalled(); expect(loadScanAsset).not.toHaveBeenCalled();
    await screen.unmount();
  }
});
it('OC-19: redirects both scan routes (and a deep link) home while the scan build flag is off', async () => {
  mockRoute.params = mockParams;
  delete process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN;
  try {
    for (const element of [<ObjectCaptureScanScreen key="scan" />, <ObjectCaptureStatusScreen key="status" />]) {
      const screen = await render(wrap(element));
      expect(Redirect).toHaveBeenLastCalledWith(expect.objectContaining({ href: '/(vendor)/vendor' }), undefined);
      expect(capture.listObjectCaptures).not.toHaveBeenCalled(); expect(loadScanAsset).not.toHaveBeenCalled();
      await screen.unmount();
    }
  } finally { process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1'; }
});
it('only continues the own capture in a mixed resume list', async () => {
  const other = { ...saved('other', true), captureId: '00000000-0000-4000-8000-000000000005' };
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved(), other]);
  jest.mocked(capture.reconstructObject).mockReturnValue(new Promise(() => {}));
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await waitFor(() => expect(screen.getByText('Saved scan from another account')).toBeTruthy());
  expect(screen.getAllByRole('button', { name: /Continue scanning/ })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: /Discard saved scan/ })).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Retry: reload saved scans' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  expect(capture.reconstructObject).toHaveBeenCalledWith(saved().captureId);
  expect(capture.reconstructObject).toHaveBeenCalledTimes(1);
});
it('keeps an uploaded model protected across remounts and retries cleanup without offering Upload', async () => {
  const receipt = { assetId: mockParams.assetId, productId: mockProduct.id };
  await rememberUpload(saved().captureId, receipt);
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  jest.mocked(capture.discardObjectCapture).mockRejectedValue({ code: 'BUSY' });
  for (let mount = 0; mount < 2; mount++) {
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByText('Already uploaded')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /Continue scanning/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Upload for review' })).toBeNull();
    expect(capture.reconstructObject).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'View status' }));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-scan/status', params: { ...mockParams } });
    if (mount === 1) {
      jest.mocked(capture.discardObjectCapture).mockResolvedValue(undefined);
      await fireEvent.press(screen.getByRole('button', { name: /Discard saved scan/ }));
      await waitFor(() => expect(screen.getByLabelText('Search your products')).toBeTruthy());
      expect(await readUploadReceipt(saved().captureId)).toBeNull();
    }
    await screen.unmount();
  }
  expect(capture.discardObjectCapture).toHaveBeenCalledTimes(3);
});
it('silently removes an uploaded capture when cleanup succeeds on entry', async () => {
  await rememberUpload(saved().captureId, { assetId: mockParams.assetId, productId: mockProduct.id });
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await waitFor(() => expect(screen.getByLabelText('Search your products')).toBeTruthy());
  expect(screen.queryByRole('button', { name: /Continue scanning/ })).toBeNull();
  expect(await readUploadReceipt(saved().captureId)).toBeNull(); expect(capture.reconstructObject).not.toHaveBeenCalled();
});
it('double tapping Start calls native capture only once', async () => {
  jest.mocked(capture.startObjectCapture).mockReturnValue(new Promise(() => {}));
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
  const start = screen.getByRole('button', { name: 'Start product scan' });
  await fireEvent.press(start); await fireEvent.press(start);
  expect(capture.startObjectCapture).toHaveBeenCalledTimes(1);
});
it('double tapping Upload creates only one request and hides Cancel after sending the body', async () => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  let callbacks!: Parameters<typeof uploadObjectCapture>[1];
  jest.mocked(uploadObjectCapture).mockImplementation((_input, options) => {
    callbacks = options; return { promise: new Promise(() => {}), cancel: jest.fn() };
  });
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  const upload = screen.getByRole('button', { name: 'Upload for review' });
  await fireEvent.press(upload); await fireEvent.press(upload);
  expect(uploadObjectCapture).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  await act(() => callbacks.onProgress(1));
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull(); expect(screen.getByText('Finishing…')).toBeTruthy();
});
it.each(['TOO_LARGE', 'ASSET_FORMAT', 'NETWORK', 'UNAUTHORIZED'])('renders the real %s upload error translation', async (code) => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  jest.mocked(uploadObjectCapture).mockImplementation(() => ({ promise: Promise.reject(new ScanUploadError(code)), cancel: jest.fn() }));
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
  const key = { TOO_LARGE: 'tooLarge', ASSET_FORMAT: 'format', NETWORK: 'network', UNAUTHORIZED: 'unauthorized' }[code];
  await waitFor(() => expect(screen.getByText(i18n.t(`objectCapture.flow.uploadErrors.${key}`))).toBeTruthy());
});
it('offers Check again before Upload again when acceptance is uncertain, then opens the recovered asset', async () => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  jest.mocked(uploadObjectCapture).mockImplementation(() => ({ promise: Promise.reject(new UploadUncertainError(123)), cancel: jest.fn() }));
  jest.mocked(recoverSentUpload).mockImplementation(async (_input, _startedAt, onAccepted) => {
    const asset: ScanAsset = { id: mockParams.assetId, status: 'PENDING', rejectionReason: null };
    onAccepted(asset); return { asset, cleanupFailed: false };
  });
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Upload for review' })).toBeNull();
  expect(screen.getByText(i18n.t('objectCapture.flow.uploadErrors.uncertain'))).toBeTruthy();
  const buttons = screen.getAllByRole('button').map((button) => button.props.accessibilityLabel);
  expect(buttons.indexOf('Check again')).toBeLessThan(buttons.indexOf('Upload again'));
  await fireEvent.press(screen.getByRole('button', { name: 'Check again' }));
  expect(recoverSentUpload).toHaveBeenCalledWith(expect.objectContaining({ bytes: model.bytes }), 123, expect.any(Function));
  expect(uploadObjectCapture).toHaveBeenCalledTimes(1);
  expect(router.replace).toHaveBeenCalledWith({ pathname: '/vendor-scan/status', params: { ...mockParams } });
});
it('Back steps from tips to picker and review to saved scans', async () => {
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByLabelText('Search your products')).toBeTruthy(); expect(router.back).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
  await waitFor(() => expect(screen.getByText('Model size: 2 MB')).toBeTruthy());
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
  expect(router.back).not.toHaveBeenCalled();
});
it.each(['CANCELLED', 'CAPTURE_FAILED', 'INTERRUPTED', 'FINISH_FAILED'])('returns capture %s to the correct step with the same product', async (code) => {
  jest.mocked(capture.startObjectCapture).mockRejectedValue({ code });
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved()]);
  await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
  if (code === 'INTERRUPTED' || code === 'FINISH_FAILED') await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
  else {
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start product scan' })).toBeTruthy());
    expect(screen.getByRole('header', { name: 'Chair' })).toBeTruthy();
    expect(capture.listObjectCaptures).toHaveBeenCalledTimes(1);
  }
});
it.each(['reconstruction', 'upload'])('confirms Back during %s and cancels only after leaving', async (operation) => {
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', operation === 'upload')]);
  const cancel = jest.fn();
  if (operation === 'reconstruction') jest.mocked(capture.reconstructObject).mockReturnValue(new Promise(() => {}));
  else jest.mocked(uploadObjectCapture).mockReturnValue({ promise: new Promise(() => {}), cancel });
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  if (operation === 'upload') await fireEvent.press(screen.getByRole('button', { name: 'Upload for review' }));
  expect(usePreventRemove).toHaveBeenLastCalledWith(true, expect.any(Function));
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(router.back).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled(); expect(capture.cancelReconstruction).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Keep working' }));
  expect(router.back).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Leave scan' }));
  expect(router.back).toHaveBeenCalledTimes(1);
  await screen.unmount();
  if (operation === 'upload') expect(cancel).toHaveBeenCalledTimes(1);
  else expect(capture.cancelReconstruction).toHaveBeenCalledWith(saved().captureId);
});
it('marks product thumbnails as decorative', async () => {
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  expect(screen.queryByLabelText('Chair')).toBeNull();
  expect(screen.getByTestId(`product-thumbnail-${mockProduct.id}`, { includeHiddenElements: true }).props)
    .toMatchObject({ accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' });
});

it('preserves Check again after Back and remounting an uncertain uploaded model', async () => {
  await rememberUncertainUpload(saved().captureId, 123);
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  for (let mount = 0; mount < 2; mount++) {
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Upload for review' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
    await screen.unmount();
  }
  expect(uploadObjectCapture).not.toHaveBeenCalled();
});
it('returns an uncertain model to normal Review only after a successful no-match check', async () => {
  await rememberUncertainUpload(saved().captureId, 123);
  jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved('vendor', true)]);
  const screen = await render(wrap(<ObjectCaptureScanScreen />));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue scanning Chair' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Upload for review' })).toBeTruthy());
  expect(screen.getByText(i18n.t('objectCapture.flow.notFoundUpload'))).toBeTruthy();
  expect(recoverSentUpload).toHaveBeenCalledTimes(1); expect(uploadObjectCapture).not.toHaveBeenCalled();
});

describe('OC-09 M1b: one "scan anyway" confirm from the stored pre-check', () => {
  const tipsTitle = () => i18n.t('objectCapture.flow.tips.title');
  it('warns with the shared blocker sentences, and "Scan anyway" reaches the tips', async () => {
    jest.mocked(loadScanWarning).mockResolvedValue({ blockers: ['MIRROR', 'CHROME'] });
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
    await waitFor(() => expect(screen.getByRole('header', { name: 'A scan will most likely not work for this product' })).toBeTruthy());
    expect(loadScanWarning).toHaveBeenCalledWith(mockProduct.id);
    expect(screen.getByText(i18n.t('captureAdvice.blocker.MIRROR'))).toBeTruthy();
    expect(screen.getByText(i18n.t('captureAdvice.blocker.CHROME'))).toBeTruthy();
    expect(screen.queryByText(tipsTitle())).toBeNull();
    // Exactly two choices.
    expect(screen.getAllByRole('button').map((button) => button.props.accessibilityLabel)).toEqual(['Back', 'Scan anyway', 'Cancel']);
    await fireEvent.press(screen.getByRole('button', { name: 'Scan anyway' }));
    expect(screen.getByText(tipsTitle())).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Start product scan' }));
    await waitFor(() => expect(capture.startObjectCapture).toHaveBeenCalledWith({ productId: mockProduct.id, productName: 'Chair', vendorId: 'vendor' }));
    expect(loadScanWarning).toHaveBeenCalledTimes(1);
  });
  it('"Cancel" leaves the warning for the picker without scanning; Back does the same', async () => {
    jest.mocked(loadScanWarning).mockResolvedValue({ blockers: [] });
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    for (const leave of ['Cancel', 'Back']) {
      await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Scan anyway' })).toBeTruthy());
      // No known blocker: the warning still stands, with its title and both buttons.
      expect(screen.queryByTestId('object-capture-scan-warning')).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: leave }));
      expect(screen.getByLabelText('Search your products')).toBeTruthy();
    }
    expect(router.back).not.toHaveBeenCalled();
    expect(capture.startObjectCapture).not.toHaveBeenCalled();
  });
  it('asks at the panel entry (productId parameter) too, in Turkish', async () => {
    await i18n.changeLanguage('tr');
    mockRoute.params = { productId: mockProduct.id };
    jest.mocked(loadScanWarning).mockResolvedValue({ blockers: ['HIGH_GLOSS'] });
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('header', { name: 'Bu ürün için tarama büyük olasılıkla işe yaramaz' })).toBeTruthy());
    expect(screen.getByText(i18n.t('captureAdvice.blocker.HIGH_GLOSS'))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Vazgeç' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Yine de tara' }));
    expect(screen.getByText(i18n.t('objectCapture.flow.tips.title'))).toBeTruthy();
  });
  it('a failed, empty or late pre-check does not block: straight to the tips', async () => {
    mockRoute.params = { productId: mockProduct.id };
    let finish!: (value: null) => void;
    jest.mocked(loadScanWarning).mockReturnValue(new Promise((done) => { finish = done; }));
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(loadScanWarning).toHaveBeenCalledWith(mockProduct.id));
    expect(screen.getByRole('button', { name: 'Select product: Chair' }).props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => finish(null));
    await waitFor(() => expect(screen.getByText(tipsTitle())).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Scan anyway' })).toBeNull();
  });
  it('Back while the pre-check is read leaves, and a late warning is dropped', async () => {
    let finish!: (value: { blockers: [] }) => void;
    jest.mocked(loadScanWarning).mockReturnValue(new Promise((done) => { finish = done; }));
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(router.back).toHaveBeenCalledTimes(1);
    await act(async () => finish({ blockers: [] }));
    expect(screen.queryByRole('button', { name: 'Scan anyway' })).toBeNull();
    expect(screen.queryByText(tipsTitle())).toBeNull();
  });
});

describe('OC-09 M1c: advice on the status screen', () => {
  // With its server USDZ (rule 28 a), so that only the tips keep the screen polling here.
  const asset = (aiReview: unknown, status: ScanAsset['status'] = 'ADMIN_REVIEW') =>
    ({ id: mockParams.assetId, status, rejectionReason: null, aiReview, usdzUrl: 'https://assets.test/model.usdz' });
  const show = async (aiReview: unknown) => {
    mockRoute.params = mockParams;
    jest.mocked(loadScanAsset).mockResolvedValue(asset(aiReview));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy());
    return screen;
  };
  it('shows the shared sentences, the part as a label and the band, never a score, flaw, note or model', async () => {
    const screen = await show({ status: 'DONE', band: 'NEEDS_WORK', score: 37, flaws: [{ code: 'HOLES', view: 'front', severity: 'major' }],
      noteTr: 'Arka yüz delik', model: 'claude-x', promptVersion: 'judge-v3',
      advice: [{ code: 'RESHOOT_SLOWER', params: { part: 'HANDLE' } }, { code: 'NOT_A_CODE' }, { code: 'MORE_LIGHT', params: {} }] });
    expect(screen.getByTestId('object-capture-advice')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Tips for this scan' })).toBeTruthy();
    expect(screen.getByText(i18n.t('captureAdvice.RESHOOT_SLOWER'))).toBeTruthy();
    expect(screen.getByText('Part: handle')).toBeTruthy();
    expect(screen.getByText(i18n.t('captureAdvice.MORE_LIGHT'))).toBeTruthy();
    expect(screen.getByTestId('object-capture-band').props.children).toBe(i18n.t('captureAdvice.band.NEEDS_WORK'));
    expect(screen.getByText('These are tips. Our team reviews your model and decides.')).toBeTruthy();
    const text = JSON.stringify(screen.toJSON());
    for (const leak of ['37', 'HOLES', 'Arka yüz delik', 'claude-x', 'judge-v3', 'NOT_A_CODE', 'captureAdvice.']) expect(text).not.toContain(leak);
  });
  it('says the tips are being prepared while pending, and "no tips" when none were sent', async () => {
    let screen = await show({ status: 'PENDING' });
    expect(screen.getByText('Tips for this scan are being prepared.')).toBeTruthy();
    expect(screen.getByTestId('object-capture-timeout').props.children).toBe('');
    await screen.unmount();
    screen = await show({ status: 'DONE', advice: [] });
    expect(screen.getByText('No tips for this scan.')).toBeTruthy();
    expect(screen.queryByText('These are tips. Our team reviews your model and decides.')).toBeNull();
  });
  it.each([null, undefined, { status: 'DONE', advice: [{ code: 'NOT_A_CODE' }] }, { status: 'FAILED' }])('shows no card for %p', async (aiReview) => {
    const screen = await show(aiReview);
    expect(screen.queryByTestId('object-capture-advice')).toBeNull();
  });
  it('shows the Turkish sentence and label from the shared texts', async () => {
    await i18n.changeLanguage('tr');
    const screen = await show({ status: 'DONE', advice: [{ code: 'RESHOOT_MORE_LIGHT', params: { part: 'LEG' } }] });
    expect(screen.getByText('Ürünü daha aydınlık bir ortamda yeniden çekin.')).toBeTruthy();
    expect(screen.getByText('Bölüm: ayak')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Çekim önerileri' })).toBeTruthy();
  });
  it('keeps polling past ADMIN_REVIEW for pending tips, shows them when they come, and stops', async () => {
    jest.useFakeTimers();
    try {
      mockRoute.params = mockParams;
      jest.mocked(loadScanAsset).mockResolvedValueOnce(asset({ status: 'PENDING' }))
        .mockResolvedValue(asset({ status: 'DONE', advice: [{ code: 'CLEAR_SURROUNDINGS', params: {} }] }));
      const screen = await render(wrap(<ObjectCaptureStatusScreen />));
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      expect(screen.getByText('Tips for this scan are being prepared.')).toBeTruthy();
      await act(async () => { await jest.advanceTimersByTimeAsync(3000); });
      expect(screen.getByText(i18n.t('captureAdvice.CLEAR_SURROUNDINGS'))).toBeTruthy();
      await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
      expect(loadScanAsset).toHaveBeenCalledTimes(2);
    } finally { jest.useRealTimers(); }
  });
  it('tips still pending at the ten-minute limit read "not ready yet", without the model timeout', async () => {
    jest.useFakeTimers();
    try {
      mockRoute.params = mockParams;
      jest.mocked(loadScanAsset).mockResolvedValue(asset({ status: 'PENDING' }));
      const screen = await render(wrap(<ObjectCaptureStatusScreen />));
      await act(async () => { await jest.advanceTimersByTimeAsync(10 * 60_000 + 1); });
      expect(screen.getByText('Tips are not ready yet.')).toBeTruthy();
      expect(screen.getByTestId('object-capture-timeout').props.children).toBe('');
      expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy();
    } finally { jest.useRealTimers(); }
  });
  it.each([['en', en], ['tr', tr]] as const)('OC-11 A (rule 31, %s): a scan the score gate holds shows its tips, the hold title and body, and "shoot again", which opens a new scan of the product', async (lng, locale) => {
    // released by the owner 2026-11-16 (plan rule 31)
    expect(CAPTURE_HOLD_SENTENCES_RELEASED).toBe(true);
    await i18n.changeLanguage(lng);
    const hold = locale.objectCapture.hold;
    for (const key of ['title', 'body', 'reshoot'] as const) expect(hold[key]).toBeTruthy();
    mockRoute.params = mockParams;
    jest.mocked(loadScanAsset).mockResolvedValue(asset({ status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }], hold: { reason: 'LOW_SCORE' } }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await waitFor(() => expect(screen.getByTestId('object-capture-advice')).toBeTruthy());
    expect(screen.getByText(i18n.t('captureAdvice.RESHOOT_SIDE_PASS'))).toBeTruthy();
    // The status line is the hold title ("Sent for review" is false for it), the body stands above the tips.
    expect(screen.getByRole('alert', { name: hold.title })).toBeTruthy();
    expect(screen.getByTestId('object-capture-hold').props.children).toBe(hold.body);
    expect(screen.queryByText(locale.objectCapture.flow.status.ADMIN_REVIEW)).toBeNull();
    expect(screen.queryByText(locale.objectCapture.advice.decides)).toBeNull();
    const reshoot = screen.getByTestId('object-capture-reshoot');
    expect(screen.getByRole('button', { name: hold.reshoot })).toBe(reshoot);
    await fireEvent.press(reshoot);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/vendor-scan', params: { productId: mockParams.productId } });
  });
});

describe('OC-06 06c-3: the leave check on the status screen', () => {
  const show = async (evidence: typeof mockEvidenceResult, advice: unknown[], aiReview: unknown = null) => {
    mockRoute.params = mockParams; mockEvidenceResult = evidence; mockLeaveAdvice = advice;
    jest.mocked(loadScanAsset).mockResolvedValue({ id: mockParams.assetId, status: 'ADMIN_REVIEW', rejectionReason: null, aiReview });
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy());
    return screen;
  };
  afterEach(() => { mockEvidenceResult = null; mockLeaveAdvice = []; });

  it('asks only once the reference photos are stored (201), for this product and asset', async () => {
    for (const evidence of ['failed', 'pending', null] as const) {
      const screen = await show(evidence, [{ code: 'SHOOT_BLURRED', params: {} }]);
      expect(mockUseLeaveCheck).toHaveBeenLastCalledWith(mockProduct.id, mockParams.assetId, false);
      expect(screen.queryByTestId('object-capture-leave-check')).toBeNull();
      await screen.unmount();
    }
    await show('sent', []);
    expect(mockUseLeaveCheck).toHaveBeenLastCalledWith(mockProduct.id, mockParams.assetId, true);
  });

  it('shows the shared sentences with the part as a label and the "decides" line; unknown codes are left out', async () => {
    const screen = await show('sent', [
      { code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }, { code: 'SHOOT_BLURRED', params: {} }, { code: 'NOT_A_CODE', params: {} },
      { code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } },
    ]);
    const card = screen.getByTestId('object-capture-leave-check');
    expect(card).toBeTruthy();
    expect(screen.getByText(i18n.t('captureAdvice.SHOOT_BLURRED'))).toBeTruthy();
    expect(screen.getByText(i18n.t('captureAdvice.TAKE_CLOSEUP'))).toBeTruthy();
    expect(screen.getByText('Part: handle')).toBeTruthy();
    expect(screen.getByText('Part: back')).toBeTruthy();
    expect(screen.getByText('These are tips. Our team reviews your model and decides.')).toBeTruthy();
    const text = JSON.stringify(screen.toJSON());
    for (const leak of ['NOT_A_CODE', 'captureAdvice.', 'No tips for this scan.']) expect(text).not.toContain(leak);
    // Done is never held by it.
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    expect(router.replace).toHaveBeenCalledWith('/(vendor)/vendor');
  });

  it.each([[[]], [[{ code: 'NOT_A_CODE', params: {} }]]])('shows nothing at all for %p (no "nothing to add" sentence)', async (advice) => {
    const screen = await show('sent', advice);
    expect(screen.queryByTestId('object-capture-leave-check')).toBeNull();
    expect(screen.queryByText('No tips for this scan.')).toBeNull();
    expect(screen.queryByRole('header', { name: 'Tips for this scan' })).toBeNull();
  });

  it('stands beside the judge\'s card, which keeps its own state', async () => {
    const screen = await show('sent', [{ code: 'MORE_LIGHT', params: {} }], { status: 'PENDING' });
    expect(screen.getByTestId('object-capture-leave-check')).toBeTruthy();
    expect(screen.getByTestId('object-capture-advice')).toBeTruthy();
    expect(screen.getByText('Tips for this scan are being prepared.')).toBeTruthy();
  });

  it('in Turkish: the shared sentence and the advice card\'s own line in the polite plural (OC-00 rule 25 (c))', async () => {
    await i18n.changeLanguage('tr');
    const screen = await show('sent', [{ code: 'TAKE_CLOSEUP', params: { part: 'LEG' } }]);
    expect(screen.getByText('Bu bölüm çekimin fotoğraflarında seçilemiyor; yakından bir fotoğrafını çekin.')).toBeTruthy();
    expect(screen.getByText('Bölüm: ayak')).toBeTruthy();
    expect(screen.getByText('Bunlar öneridir. Modelinizi ekibimiz inceler ve kararı ekibimiz verir.')).toBeTruthy();
  });
});

describe('OC-07 07e: the closed-side advice on the status screen (owner-approved 2026-11-15)', () => {
  const flag = (advice: unknown) => ({ sourceAssetId: mockParams.assetId, closedSide: { suspected: true, code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'], side: 'back', phone: 'NO_SCAN_PASS', advice } });
  const show = async (repairReview: unknown, aiReview: unknown = null) => {
    mockRoute.params = mockParams;
    jest.mocked(loadScanAsset).mockResolvedValue({ id: mockParams.assetId, status: 'ADMIN_REVIEW', rejectionReason: null, aiReview, repairReview });
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy());
    return screen;
  };

  it('shows the shared sentence in its own card with no judgement at all, and nothing else of the flag', async () => {
    const screen = await show(flag([{ code: 'SIDE_NOT_SHOT', params: {} }]));
    expect(screen.getByTestId('object-capture-closed-side')).toBeTruthy();
    expect(screen.getByText('One side of the product seems not to have been shot; the model may not be right on that side. If you can shoot that side too, shoot again.')).toBeTruthy();
    expect(screen.queryByTestId('object-capture-advice')).toBeNull();
    const text = JSON.stringify(screen.toJSON());
    for (const leak of ['SIDE_NOT_SHOT', 'CLOSED_SIDE', 'NO_SCAN_PASS', 'captureAdvice.', 'No tips for this scan.']) expect(text).not.toContain(leak);
  });

  it('in Turkish, the owner-approved sentence', async () => {
    await i18n.changeLanguage('tr');
    const screen = await show(flag([{ code: 'SIDE_NOT_SHOT', params: {} }]));
    expect(screen.getByText('Ürünün bir tarafı çekilmemiş görünüyor; modelde o taraf doğru olmayabilir. O tarafı da çekebiliyorsanız yeniden çekin.')).toBeTruthy();
  });

  it.each([undefined, null, { previews: {} }, flag([]), flag([{ code: 'NOT_A_CODE', params: {} }]), flag('SIDE_NOT_SHOT')])('shows no card for %p', async (repairReview) => {
    const screen = await show(repairReview);
    expect(screen.queryByTestId('object-capture-closed-side')).toBeNull();
  });

  it('stands beside the judge\'s card', async () => {
    const screen = await show(flag([{ code: 'SIDE_NOT_SHOT', params: {} }]), { status: 'DONE', advice: [{ code: 'MORE_LIGHT', params: {} }] });
    expect(screen.getByTestId('object-capture-closed-side')).toBeTruthy();
    expect(screen.getByTestId('object-capture-advice')).toBeTruthy();
  });

  it('is not shown while a rejected root is still being completed (its repair child may withhold it)', async () => {
    jest.useFakeTimers();
    try {
      mockRoute.params = mockParams;
      const sizeOnly = JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { ratio: 1.6 } }], text: 'size' });
      jest.mocked(loadScanAsset).mockResolvedValue({ id: mockParams.assetId, status: 'REJECTED', rejectionReason: sizeOnly, repairedAssetId: null, repair: 'CHECKING', aiReview: null,
        repairReview: flag([{ code: 'SIDE_NOT_SHOT', params: {} }]) });
      const screen = await render(wrap(<ObjectCaptureStatusScreen />));
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      expect(screen.getByText(i18n.t('objectCapture.flow.status.VALIDATING'))).toBeTruthy();
      expect(screen.queryByTestId('object-capture-closed-side')).toBeNull();
    } finally { jest.useRealTimers(); }
  });
});

describe('opened for one product (vendor panel "3D tara")', () => {
  it('skips the picker and shows the tips for that product', async () => {
    mockRoute.params = { productId: mockProduct.id.toUpperCase() };
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.tips.title'))).toBeTruthy());
    expect(screen.getByText('Chair')).toBeTruthy();
    expect(screen.queryByRole('button', { name: i18n.t('objectCapture.flow.selectProduct', { name: 'Chair' }) })).toBeNull();
    // Back from tips goes to the picker and stays there.
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('common.back') }));
    expect(screen.getByRole('button', { name: i18n.t('objectCapture.flow.selectProduct', { name: 'Chair' }) })).toBeTruthy();
  });
  it.each<Record<string, string>>([{}, { productId: '00000000-0000-4000-8000-0000000000ff' }, { productId: 'new' }])('shows the picker for params %p', async (params) => {
    mockRoute.params = params;
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: i18n.t('objectCapture.flow.selectProduct', { name: 'Chair' }) })).toBeTruthy());
    expect(screen.queryByText(i18n.t('objectCapture.flow.tips.title'))).toBeNull();
  });
  it('still offers a saved unfinished capture first', async () => {
    mockRoute.params = { productId: mockProduct.id };
    jest.mocked(capture.listObjectCaptures).mockResolvedValue([saved()]);
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue scanning Chair' })).toBeTruthy());
    expect(screen.queryByText(i18n.t('objectCapture.flow.tips.title'))).toBeNull();
  });
});

describe('OC-06 06d-4: the status screen follows a rejected root to its repair child', () => {
  const rootId = mockParams.assetId;
  const childId = '00000000-0000-4000-8000-000000000009';
  const sizeOnly = JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { ratio: 1.6 } }], text: 'size' });
  // The worker's size check still runs (`repair: 'CHECKING'`) unless a case says otherwise.
  const root = (overrides: Partial<ScanAsset> = {}): ScanAsset => ({ id: rootId, status: 'REJECTED', rejectionReason: sizeOnly, repairedAssetId: null, repair: 'CHECKING', aiReview: null, ...overrides });
  beforeEach(() => { mockRoute.params = mockParams; jest.useFakeTimers(); });
  afterEach(() => jest.useRealTimers());
  const tick = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

  it('reads "checking your model" while the child is made, then polls and shows the child and its tips', async () => {
    jest.mocked(loadScanAsset).mockImplementation(async (_product, id) => id === childId
      ? { id: childId, status: 'ADMIN_REVIEW', rejectionReason: null, aiReview: { status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: {} }] } }
      : jest.mocked(loadScanAsset).mock.calls.length < 3 ? root() : root({ repairedAssetId: childId, repair: 'CHILD' }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.VALIDATING'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('objectCapture.flow.status.REJECTED'))).toBeNull();
    expect(screen.getByTestId('object-capture-reason').props.children).toBe('');
    await tick(3000);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.VALIDATING'))).toBeTruthy();
    await tick(3000); // the root now names its child
    await tick(3000); // the child is polled
    expect(jest.mocked(loadScanAsset).mock.calls.map((call) => call[1])).toEqual([rootId, rootId, rootId, childId]);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy();
    expect(screen.getByText(i18n.t('captureAdvice.RESHOOT_SIDE_PASS'))).toBeTruthy();
    expect(screen.getByTestId('object-capture-status-error').props.children).toBe('');
    // The leave check and the reference photos stay the root's.
    expect(mockUseLeaveCheck).toHaveBeenLastCalledWith(mockProduct.id, rootId, false);
    await tick(30_000);
    expect(loadScanAsset).toHaveBeenCalledTimes(4);
  });

  it('shows the root\'s rejection as today when the limit passes without a child', async () => {
    jest.mocked(loadScanAsset).mockResolvedValue(root());
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(10 * 60_000 + 1);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.REJECTED'))).toBeTruthy();
    expect(screen.getByTestId('object-capture-reason').props.children).not.toBe('');
    expect(screen.getByTestId('object-capture-timeout').props.children).toBe('');
  });

  it.each([
    ['says no child follows', { repair: 'NONE' }],
    ['says nothing about a child (an older server)', { repair: undefined }],
  ] as [string, Partial<ScanAsset>][])('a size-only rejection whose server %s shows the rejection and its reason at once', async (_case, overrides) => {
    jest.mocked(loadScanAsset).mockResolvedValue(root(overrides));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.REJECTED'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('objectCapture.flow.status.VALIDATING'))).toBeNull();
    expect(screen.getByTestId('object-capture-reason').props.children).not.toBe('');
    await tick(30_000);
    expect(loadScanAsset).toHaveBeenCalledTimes(1);
  });

  it('stops waiting as soon as the worker\'s check ends without a child', async () => {
    jest.mocked(loadScanAsset).mockImplementation(async () => (jest.mocked(loadScanAsset).mock.calls.length < 3 ? root() : root({ repair: 'NONE' })));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.VALIDATING'))).toBeTruthy();
    // While it waits, the vendor is told they need not.
    expect(screen.getByTestId('object-capture-no-need-to-wait')).toBeTruthy();
    expect(screen.getByText(i18n.t('objectCapture.flow.noNeedToWait'))).toBeTruthy();
    await tick(3000);
    await tick(3000);
    expect(screen.queryByTestId('object-capture-no-need-to-wait')).toBeNull();
    expect(screen.getByText(i18n.t('objectCapture.flow.status.REJECTED'))).toBeTruthy();
    expect(screen.getByTestId('object-capture-reason').props.children).not.toBe('');
    expect(screen.getByTestId('object-capture-timeout').props.children).toBe('');
    await tick(30_000);
    expect(loadScanAsset).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['another issue as well', JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH' }, { code: 'TOO_MANY_TRIANGLES' }], text: 'x' })],
    ['another issue', JSON.stringify({ issues: [{ code: 'TOO_MANY_TRIANGLES' }], text: 'x' })],
    ['an admin\'s free text', 'Please shoot again'],
  ])('a rejection with %s reads as today and is not followed', async (_case, rejectionReason) => {
    jest.mocked(loadScanAsset).mockResolvedValue(root({ rejectionReason, repairedAssetId: childId }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.REJECTED'))).toBeTruthy();
    await tick(30_000);
    expect(loadScanAsset).toHaveBeenCalledTimes(1);
  });

  it('accepts no other id than the root\'s and, once named, its child\'s', async () => {
    jest.mocked(loadScanAsset).mockResolvedValue({ ...root(), id: '00000000-0000-4000-8000-0000000000aa' });
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    for (let index = 0; index < 4; index += 1) await tick(3000);
    // Never shown, never followed (as before 06d-4, the answer is dropped and the root asked for again).
    expect(jest.mocked(loadScanAsset).mock.calls.every((call) => call[1] === rootId)).toBe(true);
    expect(screen.queryByText(i18n.t('objectCapture.flow.status.REJECTED'))).toBeNull();
    expect(screen.queryByText(i18n.t('objectCapture.flow.status.VALIDATING'))).toBeNull();
  });
});

describe('OC-00 rule 28 (a): the first model the vendor sees is the server\'s, from the status screen', () => {
  const rootId = mockParams.assetId;
  const childId = '00000000-0000-4000-8000-000000000009';
  const rootUsdz = 'https://assets.test/products/p/assets/root/model-1.usdz';
  const childUsdz = 'https://assets.test/products/p/assets/child/model-2.usdz';
  const root = (overrides: Partial<ScanAsset> = {}): ScanAsset => ({ id: rootId, status: 'ADMIN_REVIEW', rejectionReason: null, repairedAssetId: null, repair: null, aiReview: null, usdzUrl: null, ...overrides });
  const child = (overrides: Partial<ScanAsset> = {}): ScanAsset => ({ id: childId, status: 'CONVERTING', rejectionReason: null, aiReview: null, usdzUrl: null, ...overrides });
  beforeEach(() => { mockRoute.params = mockParams; jest.useFakeTimers(); });
  afterEach(() => jest.useRealTimers());
  const tick = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const previewButton = (screen: Awaited<ReturnType<typeof render>>) => screen.queryByRole('button', { name: 'Preview at true scale' });

  it('a root in review is followed to its checkpoint child; the preview opens the child\'s server USDZ once the child is done', async () => {
    let answers = 0;
    jest.mocked(loadScanAsset).mockImplementation(async (_product, id) => {
      answers += 1;
      if (id === childId) return answers < 5 ? child() : child({ status: 'ADMIN_REVIEW', usdzUrl: childUsdz });
      // In review, no child and no USDZ yet (the checkpoint child comes before the root's USDZ), then the child is named.
      return answers < 2 ? root() : root({ repairedAssetId: childId, repair: 'CHILD', usdzUrl: rootUsdz });
    });
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(previewButton(screen)).toBeNull();
    await tick(3000); // the root names its child
    expect(previewButton(screen)).toBeNull(); // never the root's file while a repair is on its way
    await tick(3000); // the child, still converting
    expect(screen.getByText(i18n.t('objectCapture.flow.status.CONVERTING'))).toBeTruthy();
    expect(previewButton(screen)).toBeNull();
    await tick(3000);
    await tick(3000); // the child is in review with its USDZ
    expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy();
    await fireEvent.press(previewButton(screen)!);
    expect(viewInAR).toHaveBeenCalledWith({ name: 'Chair', asset: { usdzUrl: childUsdz } });
    const calls = jest.mocked(loadScanAsset).mock.calls.length;
    await tick(30_000);
    expect(loadScanAsset).toHaveBeenCalledTimes(calls); // done: nothing more to wait for
  });

  it('a checkpoint child that ends rejected made no repair: the root (in review) is shown again with its own USDZ', async () => {
    jest.mocked(loadScanAsset).mockImplementation(async (_product, id) => id === childId
      ? child({ status: 'REJECTED', rejectionReason: JSON.stringify({ issues: [{ code: 'NO_SAFE_REPAIR' }], text: 'x' }) })
      : root({ repairedAssetId: childId, repair: 'CHILD', usdzUrl: rootUsdz }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    await tick(3000);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('objectCapture.flow.status.REJECTED'))).toBeNull();
    expect(screen.getByTestId('object-capture-reason').props.children).toBe('');
    await fireEvent.press(previewButton(screen)!);
    expect(viewInAR).toHaveBeenCalledWith({ name: 'Chair', asset: { usdzUrl: rootUsdz } });
    const calls = jest.mocked(loadScanAsset).mock.calls.length;
    await tick(30_000);
    expect(loadScanAsset).toHaveBeenCalledTimes(calls); // the child is not followed a second time
  });

  it('a root in review without a child: polled on silently until its USDZ is there, then its own file', async () => {
    jest.mocked(loadScanAsset).mockImplementation(async () => (jest.mocked(loadScanAsset).mock.calls.length < 3 ? root() : root({ usdzUrl: rootUsdz })));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy();
    expect(screen.queryByTestId('object-capture-no-need-to-wait')).toBeNull();
    expect(previewButton(screen)).toBeNull();
    await tick(3000);
    await tick(3000);
    await fireEvent.press(previewButton(screen)!);
    expect(viewInAR).toHaveBeenCalledWith({ name: 'Chair', asset: { usdzUrl: rootUsdz } });
    await tick(30_000);
    expect(loadScanAsset).toHaveBeenCalledTimes(3);
  });

  it('a rejected root has no server file: no preview; a size rejection opens the product page, where the size is corrected (rule 28 b)', async () => {
    const sizeOnly = JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { model: '0.50 × 0.50 × 0.90', listing: '1.00 × 1.00 × 1.80', units: 0 } }], text: 'x' });
    // Even a row that carries a USDZ link: a rejected version is never previewed.
    jest.mocked(loadScanAsset).mockResolvedValue(root({ status: 'REJECTED', rejectionReason: sizeOnly, repair: 'NONE', usdzUrl: rootUsdz }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(screen.getByText(i18n.t('objectCapture.flow.status.REJECTED'))).toBeTruthy();
    expect(previewButton(screen)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open in web panel' }));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-panel', params: { path: `/vendor/products/${mockProduct.id}` } });
  });

  it('a link that is not http(s) is never opened', async () => {
    jest.mocked(loadScanAsset).mockResolvedValue(root({ status: 'VALIDATED', usdzUrl: 'file:///container/model.usdz' }));
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await tick(0);
    expect(previewButton(screen)).toBeNull();
  });
});

describe('OC-00 rule 28 (b): the listed size on the tips step', () => {
  it('shows the listing\'s size in centimetres with the sentence to correct it first', async () => {
    const original = mockProducts.data.pages[0]!.items;
    mockProducts.data.pages[0]!.items = [{ ...mockProduct, width: 1.8, depth: 0.905, height: 0.75 }];
    try {
      mockRoute.params = { productId: mockProduct.id };
      const screen = await render(wrap(<ObjectCaptureScanScreen />));
      await waitFor(() => expect(screen.getByTestId('object-capture-listed-size')).toBeTruthy());
      expect(screen.getByText('Listed size: 180 × 90.5 × 75 cm (width × depth × height)')).toBeTruthy();
      expect(screen.getByText(i18n.t('objectCapture.flow.listedSizeCheck'))).toBeTruthy();
    } finally { mockProducts.data.pages[0]!.items = original; }
  });
  it('shows nothing without a usable size (an older server, a zero)', async () => {
    const original = mockProducts.data.pages[0]!.items;
    mockProducts.data.pages[0]!.items = [{ ...mockProduct, width: 1.8, depth: 0, height: 0.75 }];
    try {
      mockRoute.params = { productId: mockProduct.id };
      const screen = await render(wrap(<ObjectCaptureScanScreen />));
      await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.tips.title'))).toBeTruthy());
      expect(screen.queryByTestId('object-capture-listed-size')).toBeNull();
    } finally { mockProducts.data.pages[0]!.items = original; }
  });
});

describe('OC-06 06c-3: the kept leave-check answer before the next shoot of the product', () => {
  it('shows the last answer for this product on the tips, without the close-up request or the "decides" line', async () => {
    await rememberLeaveAdvice('user', mockProduct.id, mockParams.assetId, [
      { code: 'SHOOT_BLURRED', params: {} }, { code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }, { code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } },
    ]);
    mockRoute.params = { productId: mockProduct.id };
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByTestId('object-capture-kept-advice')).toBeTruthy());
    expect(screen.getByText(i18n.t('captureAdvice.SHOOT_BLURRED'))).toBeTruthy();
    expect(screen.getByText('Part: back')).toBeTruthy();
    expect(screen.queryByText(i18n.t('captureAdvice.TAKE_CLOSEUP'))).toBeNull();
    expect(screen.queryByText('These are tips. Our team reviews your model and decides.')).toBeNull();
  });
  it('shows nothing for another product or another user', async () => {
    await rememberLeaveAdvice('someone-else', mockProduct.id, mockParams.assetId, [{ code: 'SHOOT_BLURRED', params: {} }]);
    await rememberLeaveAdvice('user', '00000000-0000-4000-8000-0000000000bb', mockParams.assetId, [{ code: 'MORE_LIGHT', params: {} }]);
    mockRoute.params = { productId: mockProduct.id };
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.tips.title'))).toBeTruthy());
    await act(async () => {});
    expect(screen.queryByTestId('object-capture-kept-advice')).toBeNull();
  });
});

describe('OC-06 06f: the pre-check screen', () => {
  const photo = (index: number) => ({ uri: `file:///cache/photo-${index}.jpg`, width: 1600, height: 1200 });
  const open = async () => {
    mockRoute.params = { productId: mockProduct.id };
    const screen = await render(wrap(<ObjectCaptureScanScreen />));
    await act(async () => {});
    return screen;
  };
  beforeEach(() => {
    let taken = 0;
    jest.mocked(takePhonePhoto).mockImplementation(async () => photo(taken++));
  });

  it.each([
    ['without the phone camera in this build', false, 'granted'],
    ['without a current consent', true, 'off'],
    ['after a decline', true, 'declined'],
  ])('is not reached %s: straight to the tips', async (_case, photos, consent) => {
    jest.mocked(phonePhotosEnabled).mockReturnValue(photos);
    mockConsentState = consent;
    const screen = await open();
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.tips.title'))).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Check the photos' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Take a photo' })).toBeNull();
  });

  describe('with the phone camera and a current consent', () => {
    beforeEach(() => { jest.mocked(phonePhotosEnabled).mockReturnValue(true); mockConsentState = 'granted'; });

    it('takes one or two photos with the shared hints, checks them and shows the route and advice from the shared texts', async () => {
      jest.mocked(runPrecheck).mockResolvedValue({ route: 'SCAN', scanWarning: false, blockers: [], advice: [{ code: 'MORE_LIGHT', params: {} }, { code: 'NOT_A_CODE' } as never] });
      const screen = await open();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Take a photo' })).toBeTruthy());
      expect(screen.getByRole('header', { name: 'Before you scan' })).toBeTruthy();
      expect(screen.getByText(i18n.t('captureAdvice.slotHint.FRONT'))).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Check the photos' })).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Take a photo' }));
      await waitFor(() => expect(screen.getByTestId('object-capture-precheck-photo-0', { includeHiddenElements: true })).toBeTruthy());
      expect(screen.getByText(i18n.t('captureAdvice.slotHint.DIAGONAL_LEFT'))).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: 'Take a photo' }));
      await waitFor(() => expect(screen.getByTestId('object-capture-precheck-photo-1', { includeHiddenElements: true })).toBeTruthy());
      // Two at most.
      expect(screen.queryByRole('button', { name: 'Take a photo' })).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Check the photos' }));
      await waitFor(() => expect(screen.getByTestId('object-capture-precheck')).toBeTruthy());
      expect(runPrecheck).toHaveBeenCalledWith(mockProduct.id, [photo(0), photo(1)]);
      expect(screen.getByText(i18n.t('captureAdvice.route.SCAN'))).toBeTruthy();
      expect(screen.getByText(i18n.t('captureAdvice.MORE_LIGHT'))).toBeTruthy();
      expect(screen.queryByText('These are tips. Our team reviews your model and decides.')).toBeNull();
      expect(JSON.stringify(screen.toJSON())).not.toContain('captureAdvice.');
      expect(screen.queryByRole('button', { name: 'Check the photos' })).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
      expect(screen.getByText(i18n.t('objectCapture.flow.tips.title'))).toBeTruthy();
    });

    it('a warning in the new answer leads to the one "scan anyway" confirm with its blockers', async () => {
      jest.mocked(runPrecheck).mockResolvedValue({ route: 'PHOTO', scanWarning: true, blockers: ['MIRROR'], advice: [] });
      const screen = await open();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Take a photo' })).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Take a photo' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Check the photos' })).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Check the photos' }));
      await waitFor(() => expect(screen.getByText(i18n.t('captureAdvice.route.PHOTO'))).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
      expect(screen.getByRole('header', { name: 'A scan will most likely not work for this product' })).toBeTruthy();
      expect(screen.getByText(i18n.t('captureAdvice.blocker.MIRROR'))).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: 'Scan anyway' }));
      expect(screen.getByText(i18n.t('objectCapture.flow.tips.title'))).toBeTruthy();
    });

    it('says the check is not available now on any failure, and the scan goes on', async () => {
      jest.mocked(runPrecheck).mockResolvedValue(null);
      const screen = await open();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Take a photo' })).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Take a photo' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Check the photos' })).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Check the photos' }));
      await waitFor(() => expect(screen.getByText('The check is not available now.')).toBeTruthy());
      expect(screen.queryByRole('button', { name: 'Check the photos' })).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
      expect(screen.getByText(i18n.t('objectCapture.flow.tips.title'))).toBeTruthy();
    });

    it('going on without a check keeps the stored warning\'s way; a cancelled photo adds nothing; Back returns to the picker', async () => {
      jest.mocked(loadScanWarning).mockResolvedValue({ blockers: ['CHROME'] });
      jest.mocked(takePhonePhoto).mockResolvedValue(null);
      const screen = await open();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Take a photo' })).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Take a photo' }));
      await act(async () => {});
      expect(screen.queryByTestId('object-capture-precheck-photo-0', { includeHiddenElements: true })).toBeNull();
      expect(runPrecheck).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
      expect(screen.getByText(i18n.t('captureAdvice.blocker.CHROME'))).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Select product: Chair' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Take a photo' })).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
      expect(screen.getByLabelText('Search your products')).toBeTruthy();
    });

    it('in Turkish: the two new labels', async () => {
      await i18n.changeLanguage('tr');
      jest.mocked(runPrecheck).mockResolvedValue(null);
      const screen = await open();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Fotoğraf çek' })).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Fotoğraf çek' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Fotoğrafları kontrol et' })).toBeTruthy());
      await fireEvent.press(screen.getByRole('button', { name: 'Fotoğrafları kontrol et' }));
      await waitFor(() => expect(screen.getByText('Kontrol şu anda yapılamıyor.')).toBeTruthy());
    });
  });
});

describe('OC-06 06c-3 with 06f: a close-up on the status screen', () => {
  const show = async (advice: unknown[]) => {
    mockRoute.params = mockParams; mockEvidenceResult = 'sent'; mockLeaveAdvice = advice;
    jest.mocked(loadScanAsset).mockResolvedValue({ id: mockParams.assetId, status: 'ADMIN_REVIEW', rejectionReason: null, aiReview: null });
    const screen = await render(wrap(<ObjectCaptureStatusScreen />));
    await waitFor(() => expect(screen.getByText(i18n.t('objectCapture.flow.status.ADMIN_REVIEW'))).toBeTruthy());
    return screen;
  };
  afterEach(() => { mockEvidenceResult = null; mockLeaveAdvice = []; });

  it('without the phone camera: no hold, no button; the request stays text', async () => {
    const screen = await show([{ code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }]);
    expect(holdEvidenceForCloseUp).not.toHaveBeenCalled();
    expect(screen.getByText(i18n.t('captureAdvice.TAKE_CLOSEUP'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take a photo' })).toBeNull();
  });

  it('holds the frames while open, takes a close-up for the request, sends the set again and checks it once more', async () => {
    jest.mocked(phonePhotosEnabled).mockReturnValue(true);
    jest.mocked(takePhonePhoto).mockResolvedValue({ uri: 'file:///cache/closeup.jpg', width: 1600, height: 1200 });
    jest.mocked(resendWithCloseUps).mockResolvedValue(true);
    const screen = await show([{ code: 'SHOOT_BLURRED', params: {} }, { code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }]);
    expect(holdEvidenceForCloseUp).toHaveBeenCalledWith(mockParams.assetId);
    // One button, under the close-up request only.
    expect(screen.getAllByRole('button', { name: 'Take a photo' })).toHaveLength(1);
    expect(screen.getByTestId('object-capture-closeup-take-1')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Take a photo' }));
    await waitFor(() => expect(screen.getByTestId('object-capture-closeup-1', { includeHiddenElements: true })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Check the photos' }));
    await waitFor(() => expect(requestLeaveCheck).toHaveBeenCalledWith(mockProduct.id, mockParams.assetId, undefined, 2));
    expect(resendWithCloseUps).toHaveBeenCalledWith(mockParams.assetId, [{ uri: 'file:///cache/closeup.jpg', bytes: 0 }]);
    expect(screen.queryByRole('button', { name: 'Take a photo' })).toBeNull();
    await screen.unmount();
    expect(mockRelease).toHaveBeenCalled();
  });

  it('a re-send that does not go through says the check is not available now', async () => {
    jest.mocked(phonePhotosEnabled).mockReturnValue(true);
    jest.mocked(takePhonePhoto).mockResolvedValue({ uri: 'file:///cache/closeup.jpg', width: 1600, height: 1200 });
    jest.mocked(resendWithCloseUps).mockResolvedValue(false);
    const screen = await show([{ code: 'TAKE_CLOSEUP', params: { part: 'LEG' } }]);
    await fireEvent.press(screen.getByRole('button', { name: 'Take a photo' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check the photos' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Check the photos' }));
    await waitFor(() => expect(screen.getByText('The check is not available now.')).toBeTruthy());
    expect(requestLeaveCheck).not.toHaveBeenCalled();
  });
});
