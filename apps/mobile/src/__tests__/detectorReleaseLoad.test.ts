import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { queryClient } from '../api/queryClient';
import { startCapture } from '../capture/capture';
import { setDetectorReadiness } from '../capture/detectorState';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ principal: { id: 'owner' } }) } }));
jest.mock('../i18n', () => ({ __esModule: true, default: { t: (key: string) => key, language: 'en' } }));
jest.mock('../capture/markDefaults', () => ({ markKeysJSON: () => '[]' }));

const granted = (type: string) => ({ type, grantedAt: '2026-11-14T10:00:00Z', withdrawnAt: null, textVersion: 1 });
const consented = (consents: unknown[] = [granted('DETECTOR'), granted('OBJECT_PHOTOS')]) => ({
  features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true }, consents,
  consentRequirements: { CAPTURE: 2, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 },
});

// M9-1a: Release builds run the detector for flagged accounts, so the class table ships in Release too.
const originalDev = __DEV__;
beforeEach(() => {
  Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
  jest.replaceProperty(Platform, 'OS', 'ios');
  setDetectorReadiness({ state: 'off' });
  // M9-3c: a flagged account with a current DETECTOR consent (the detector never runs without it).
  queryClient.setQueryData(['me'], consented());
});
afterEach(() => {
  Object.defineProperty(globalThis, '__DEV__', { value: originalDev, configurable: true, writable: true });
  jest.restoreAllMocks();
});
async function nativeOptions(options?: Parameters<typeof startCapture>[0]) {
  const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue({ version: 2 }) };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  await startCapture(options);
  expect(native.startCapture.mock.calls[0]).toHaveLength(2);
  return native.startCapture.mock.calls[0]![1] as Record<string, string>;
}

it.each(['ane', 'gpu', 'off'] as const)('ignores the DEBUG switch (%s) in Release while the account is off', async (detector) => {
  const options = await nativeOptions({ detector });
  expect(options).not.toHaveProperty('detector');
  expect(options).not.toHaveProperty('detectorClasses');
  expect(options).not.toHaveProperty('detectorVersion');
});
it.each([
  [{ state: 'ready', version: 'm42-2026-10-30' }, 'm42-2026-10-30'],
  [{ state: 'pending', version: 'm43' }, 'm43'],
  [{ state: 'pending' }, undefined],
] as const)('passes the Neural Engine detector, classes and pinned version in Release: %j', async (readiness, version) => {
  setDetectorReadiness(readiness);
  const options = await nativeOptions({ detector: 'gpu' });
  expect(options.detector).toBe('ane');
  expect(JSON.parse(options.detectorClasses!)).toHaveLength(65);
  if (version) expect(options.detectorVersion).toBe(version);
  else expect(options).not.toHaveProperty('detectorVersion');
});
it('keeps the overlay status label DEBUG-only', async () => {
  setDetectorReadiness({ state: 'ready', version: 'm42' });
  const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue({ version: 2 }) };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  await startCapture();
  expect(native.startCapture.mock.calls[0]![0]).not.toHaveProperty('detectorStatus');
});
it('lets the DEBUG switch force a mode and still pins the flagged version in development', async () => {
  Object.defineProperty(globalThis, '__DEV__', { value: true, configurable: true, writable: true });
  setDetectorReadiness({ state: 'ready', version: 'm42' });
  expect(await nativeOptions({ detector: 'gpu' })).toMatchObject({ detector: 'gpu', detectorVersion: 'm42' });
  setDetectorReadiness({ state: 'off' });
  const off = await nativeOptions({ detector: 'off' });
  expect(off).not.toHaveProperty('detector');
});

it.each([
  ['a detector-only consent (no OBJECT_PHOTOS yet)', [granted('DETECTOR')]],
  ['no DETECTOR row', []],
  ['a withdrawn DETECTOR row', [{ ...granted('DETECTOR'), withdrawnAt: '2026-11-14T11:00:00Z' }, granted('OBJECT_PHOTOS')]],
])('passes no detector in Release with %s, even with a stale ready readiness', async (_label, consents) => {
  setDetectorReadiness({ state: 'ready', version: 'm42' });
  queryClient.setQueryData(['me'], consented(consents));
  const options = await nativeOptions();
  expect(options).not.toHaveProperty('detector');
  expect(options).not.toHaveProperty('detectorClasses');
});
