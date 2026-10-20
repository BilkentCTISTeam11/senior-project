import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { startCapture } from '../capture/capture';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ principal: { id: 'owner' } }) } }));
jest.mock('../i18n', () => ({ __esModule: true, default: { t: (key: string) => key, language: 'en' } }));
jest.mock('../capture/markDefaults', () => ({ markKeysJSON: () => '[]' }));
// A static value import, or an eager production require, fails this suite immediately.
jest.mock('../capture/detectorClasses', () => { throw new Error('Detector table must not be loaded'); });

const originalDev = __DEV__;
afterEach(() => {
  Object.defineProperty(globalThis, '__DEV__', { value: originalDev, configurable: true, writable: true });
  jest.restoreAllMocks();
});
it.each(['ane', 'gpu', 'off'] as const)('does not load the table in Release when %s is requested', async (detector) => {
  Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
  jest.replaceProperty(Platform, 'OS', 'ios');
  const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue({ version: 2 }) };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  await startCapture({ detector });
  const options = native.startCapture.mock.calls[0]![1];
  expect(options).not.toHaveProperty('detector');
  expect(options).not.toHaveProperty('detectorClasses');
});
it('does not load the table in development with detector off', async () => {
  Object.defineProperty(globalThis, '__DEV__', { value: true, configurable: true, writable: true });
  jest.replaceProperty(Platform, 'OS', 'ios');
  (requireOptionalNativeModule as jest.Mock).mockReturnValue({ listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue({ version: 2 }) });
  await expect(startCapture({ detector: 'off' })).resolves.toEqual({ scan: { version: 2 }, rawScan: null });
});
