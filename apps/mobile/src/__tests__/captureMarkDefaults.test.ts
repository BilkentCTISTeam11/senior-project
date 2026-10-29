import * as schema from '@keyif/scene-schema';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { markKeysJSON, QUICK_MARK_KEYS } from '../capture/markDefaults';
import { startCapture } from '../capture/capture';
import { sampleScanV2 } from '../capture/sample';
import { useSession } from '../auth/session';

jest.mock('@keyif/scene-schema', () => {
  const actual = jest.requireActual('@keyif/scene-schema');
  return { ...actual, searchCaptureKeys: jest.fn(actual.searchCaptureKeys) };
});
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
afterEach(() => jest.restoreAllMocks());

it('continues native capture with only the quick keys when the full UTF-8 key list exceeds 64 KB', async () => {
  (schema.searchCaptureKeys as jest.Mock).mockReturnValue(Array(1000).fill('decor.wall_art'));
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.replaceProperty(Platform, 'OS', 'ios');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer-1', email: 'test@test.local', role: 'END_USER' } });
  const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue(sampleScanV2()) };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  await expect(startCapture()).resolves.toMatchObject({ scan: { version: 2 } });
  const options = native.startCapture.mock.calls[0]![1];
  expect(JSON.parse(options.markKeys).map((entry: { key: string }) => entry.key)).toEqual(QUICK_MARK_KEYS);
  expect(Buffer.byteLength(options.markKeys, 'utf8')).toBeLessThanOrEqual(65536);
  expect(warn).toHaveBeenCalledWith('Mark keys exceed native limit; using quick keys only');
});
it('falls back without logging in production', () => {
  (schema.searchCaptureKeys as jest.Mock).mockReturnValue(Array(1000).fill('decor.wall_art'));
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const original = __DEV__;
  Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
  try {
    expect(JSON.parse(markKeysJSON('tr')).map((entry: { key: string }) => entry.key)).toEqual(QUICK_MARK_KEYS);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(globalThis, '__DEV__', { value: original, configurable: true, writable: true });
  }
});
