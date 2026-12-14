import i18n from '../i18n';
import { assetReasonText } from '../objectCapture/assetReason';
import { canResumeCapture, canScanVendorProduct, currentModelState, isScannableProduct, objectCaptureScanEnabled, type ScanAssetStatus } from '../objectCapture/model';
import { assetPollLimit, pollScanAsset } from '../objectCapture/polling';
import type { StoredObjectCapture } from '../objectCapture/objectCapture';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
// OC-19: the scan is behind its build flag (off by default); these tests run the test stack's build with it on.
process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1';

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(() => jest.useRealTimers());
it.each([
  ['ios', 'supported', 'APPROVED', true], ['ios', 'unsupported', 'APPROVED', false],
  ['android', 'supported', 'APPROVED', false], ['web', 'supported', 'APPROVED', false],
  ['ios', 'supported', 'PENDING', false], ['ios', 'supported', 'REJECTED', false],
  ['ios', 'supported', 'SUSPENDED', false], ['ios', 'supported', undefined, false],
] as const)('entry visibility: %s / %s / %s', (platform, support, status, expected) => {
  expect(canScanVendorProduct(platform, support, status)).toBe(expected);
});
it('OC-19: no entry anywhere while the scan build flag is off (only `1` turns it on)', () => {
  for (const value of [undefined, '', '0', 'true']) {
    if (value === undefined) delete process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN; else process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = value;
    expect(objectCaptureScanEnabled()).toBe(false);
    expect(canScanVendorProduct('ios', 'supported', 'APPROVED')).toBe(false);
  }
  process.env.EXPO_PUBLIC_OBJECT_CAPTURE_SCAN = '1';
  expect(objectCaptureScanEnabled()).toBe(true);
});
it('resumes photos or a completed model only for the current vendor; another account only discards', () => {
  for (const hasModel of [true, false]) {
    const capture = { captureId: 'scan', imageCount: hasModel ? 0 : 40, hasModel, meta: { vendorId: 'vendor' } } as StoredObjectCapture;
    expect(canResumeCapture(capture, 'vendor')).toBe(true);
    expect(canResumeCapture(capture, 'other')).toBe(false);
  }
});
it('uses current-model states, including processing and rejected/failed assets', () => {
  expect(currentModelState(null)).toBe('none');
  for (const status of ['PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW'] as const) expect(currentModelState({ id: 'a', status, rejectionReason: null })).toBe('inReview');
  expect(currentModelState({ id: 'a', status: 'VALIDATED', rejectionReason: null })).toBe('live');
  for (const status of ['REJECTED', 'FAILED'] as const) expect(currentModelState({ id: 'a', status, rejectionReason: null })).toBe('rejected');
});
it('localizes worker reasons, scale hints and USDZ codes in both languages, preserving plain and malformed text', async () => {
  for (const [language, locale] of [['en', en], ['tr', tr]] as const) {
    await i18n.changeLanguage(language);
    for (const code of ['USDZ_SOURCE_UNAVAILABLE', 'USDZ_SOURCE_CONVERSION'] as const) {
      expect(assetReasonText(JSON.stringify({ issues: [{ code }], text: 'old English' }))).toBe(locale.assetIssues[code]);
    }
    const scale = assetReasonText(JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { model: 0.5, listing: 1, units: 1 } }] }));
    expect(scale).toContain(i18n.t('assetIssues.SCALE_UNITS_HINT'));
    expect(scale).not.toContain('{{model}}');
    expect(assetReasonText(JSON.stringify({ issues: [{ code: 'NEW_CODE' }], text: 'Fallback text' }))).toBe(i18n.t('assetIssues.UNKNOWN'));
    expect(assetReasonText(JSON.stringify({ issues: [], text: 'Admin note' }))).toBe('Admin note');
    expect(assetReasonText(JSON.stringify({ issues: [null], text: 'Broken structured reason' }))).toBe(i18n.t('assetIssues.UNKNOWN'));
  }
  expect(assetReasonText('Admin decision')).toBe('Admin decision');
  expect(assetReasonText('{broken')).toBe('{broken'); expect(assetReasonText(null)).toBe('');
  expect(Object.keys(en.assetIssues).sort()).toEqual(Object.keys(tr.assetIssues).sort());
});
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
it('polls every 3 seconds through the processing states, then stops at admin review', async () => {
  jest.useFakeTimers();
  const load = jest.fn().mockResolvedValueOnce({ id: 'a', status: 'PENDING' }).mockResolvedValueOnce({ id: 'a', status: 'CONVERTING' })
    .mockResolvedValueOnce({ id: 'a', status: 'VALIDATING' }).mockResolvedValueOnce({ id: 'a', status: 'ADMIN_REVIEW' });
  const onAsset = jest.fn(); const onError = jest.fn(); const onTimeout = jest.fn();
  pollScanAsset({ load, onAsset, onError, onTimeout }); await settle();
  for (let i = 0; i < 3; i++) { jest.advanceTimersByTime(3000); await settle(); }
  expect(onAsset.mock.calls.map(([asset]) => asset.status)).toEqual(['PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW']);
  jest.advanceTimersByTime(assetPollLimit); await settle();
  expect(load).toHaveBeenCalledTimes(4); expect(onTimeout).not.toHaveBeenCalled(); expect(onError).not.toHaveBeenCalled();
});
it.each(['ADMIN_REVIEW', 'VALIDATED', 'REJECTED', 'FAILED'] as ScanAssetStatus[])('stops at final %s', async (status) => {
  jest.useFakeTimers(); const load = jest.fn().mockResolvedValue({ id: 'a', status });
  pollScanAsset({ load, onAsset: jest.fn(), onError: jest.fn(), onTimeout: jest.fn() }); await settle();
  jest.advanceTimersByTime(9000); expect(load).toHaveBeenCalledTimes(1);
});
it('stops on blur/unmount, aborts the in-flight request and ignores late results', async () => {
  jest.useFakeTimers(); let resolve!: (value: { id: string; status: string }) => void;
  const load = jest.fn().mockImplementation(() => new Promise((done) => { resolve = done; }));
  const onAsset = jest.fn(); const onTimeout = jest.fn();
  const stop = pollScanAsset({ load, onAsset, onError: jest.fn(), onTimeout });
  const signal = load.mock.calls[0]![0] as AbortSignal;
  stop(); expect(signal.aborted).toBe(true); resolve({ id: 'a', status: 'PENDING' }); await settle();
  jest.advanceTimersByTime(assetPollLimit); expect(load).toHaveBeenCalledTimes(1); expect(onAsset).not.toHaveBeenCalled(); expect(onTimeout).not.toHaveBeenCalled();
});
it('stops after 10 minutes, including a stuck request and a refocus with no remaining time', async () => {
  jest.useFakeTimers(); const load = jest.fn().mockReturnValue(new Promise(() => {}));
  const onTimeout = jest.fn(); pollScanAsset({ load, onAsset: jest.fn(), onError: jest.fn(), onTimeout });
  jest.advanceTimersByTime(assetPollLimit); expect(onTimeout).toHaveBeenCalledTimes(1);
  expect((load.mock.calls[0]![0] as AbortSignal).aborted).toBe(true);
  pollScanAsset({ load, onAsset: jest.fn(), onError: jest.fn(), onTimeout, remainingMs: 0 });
  expect(load).toHaveBeenCalledTimes(1); expect(onTimeout).toHaveBeenCalledTimes(2);
});
it('does not overlap slow requests and stops after three consecutive failures', async () => {
  jest.useFakeTimers(); let reject!: (reason: unknown) => void;
  const load = jest.fn().mockImplementation(() => new Promise((_done, fail) => { reject = fail; }));
  const onError = jest.fn(); pollScanAsset({ load, onAsset: jest.fn(), onError, onTimeout: jest.fn() });
  jest.advanceTimersByTime(9000); expect(load).toHaveBeenCalledTimes(1); reject(new Error('offline')); await settle();
  expect(onError).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) { jest.advanceTimersByTime(3000); expect(load).toHaveBeenCalledTimes(i + 2); reject(new Error('offline')); await settle(); }
  expect(onError).toHaveBeenCalledTimes(1); jest.advanceTimersByTime(9000); expect(load).toHaveBeenCalledTimes(3);
});

it('retains localized known issues alongside UNKNOWN instead of falling back to English text', async () => {
  await i18n.changeLanguage('tr');
  expect(assetReasonText(JSON.stringify({ issues: [{ code: 'USDZ_SOURCE_CONVERSION' }, { code: 'NEW_CODE' }], text: 'English text' })))
    .toBe(`${i18n.t('assetIssues.USDZ_SOURCE_CONVERSION')} ${i18n.t('assetIssues.UNKNOWN')}`);
});
it('resets the consecutive poll failure count after a successful response', async () => {
  jest.useFakeTimers(); const failure = new Error('offline');
  const load = jest.fn().mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ id: 'a', status: 'PENDING' }).mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure).mockResolvedValueOnce({ id: 'a', status: 'ADMIN_REVIEW' });
  const onError = jest.fn(); const onTimeout = jest.fn();
  pollScanAsset({ load, onAsset: jest.fn(), onError, onTimeout }); await settle();
  for (let i = 0; i < 5; i++) { jest.advanceTimersByTime(3000); await settle(); }
  expect(load).toHaveBeenCalledTimes(6); expect(onError).not.toHaveBeenCalled();
  jest.advanceTimersByTime(assetPollLimit); expect(onTimeout).not.toHaveBeenCalled();
});
it('does not retry failed polls after blur', async () => {
  jest.useFakeTimers(); const load = jest.fn().mockRejectedValue(new Error('offline')); const onError = jest.fn();
  const stop = pollScanAsset({ load, onAsset: jest.fn(), onError, onTimeout: jest.fn() }); await settle();
  stop(); jest.advanceTimersByTime(9000); await settle();
  expect(load).toHaveBeenCalledTimes(1); expect(onError).not.toHaveBeenCalled();
});

test('the scan picker offers only OBJECT products (surface finishes cannot take a 3D model)', () => {
  expect(isScannableProduct({ kind: 'OBJECT' })).toBe(true);
  expect(isScannableProduct({ kind: 'SURFACE' })).toBe(false);
  expect(isScannableProduct({})).toBe(true);
});
