import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { startCapture } from '../capture/capture';
import { sampleScan, sampleScanV2 } from '../capture/sample';
import i18n from '../i18n';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.requireMock('../capabilities').capabilityClass = 'A';
  (requireOptionalNativeModule as jest.Mock).mockReset();
});
afterEach(() => jest.restoreAllMocks());

it.each(['android', 'web'] as const)(
  'keeps %s unsupported without looking up a native module',
  async (platform) => {
    jest.replaceProperty(Platform, 'OS', platform);
    await expect(startCapture()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(requireOptionalNativeModule).not.toHaveBeenCalled();
  },
);
it('uses the existing capability class and rejects iOS without LiDAR', async () => {
  jest.requireMock('../capabilities').capabilityClass = 'B';
  await expect(startCapture()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
});
it.each([null, {}])('handles a dev client without the capture function: %s', async (native) => {
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  await expect(startCapture()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
});
it.each(['en', 'tr'])(
  'passes %s UI labels and returns the unmodified v1 contract',
  async (language) => {
    await i18n.changeLanguage(language);
    const raw = sampleScan();
    const native = { startCapture: jest.fn().mockResolvedValue(raw) };
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
    await expect(startCapture()).resolves.toBe(raw);
    expect(requireOptionalNativeModule).toHaveBeenCalledWith('KeyifCapabilities');
    expect(native.startCapture).toHaveBeenCalledWith({
      cancel: i18n.t('capture.native.cancel'),
      done: i18n.t('capture.native.done'),
      confirm: i18n.t('capture.native.confirm'),
      scanning: i18n.t('capture.native.scanning'),
      processing: i18n.t('capture.native.processing'),
      preview: i18n.t('capture.native.preview'),
    });
  },
);
it('returns the unmodified v2 native contract', async () => {
  const raw = sampleScanV2();
  (requireOptionalNativeModule as jest.Mock).mockReturnValue({
    startCapture: jest.fn().mockResolvedValue(raw),
  });
  await expect(startCapture()).resolves.toBe(raw);
});
it.each([
  'BUSY',
  'CAMERA_DENIED',
  'CANCELLED',
  'INTERRUPTED',
  'PROCESSING_FAILED',
  'SCENE_TOO_LARGE',
  'TOO_HOT',
  'TRACKING_LOST',
])('preserves native %s errors', async (code) => {
  const error = Object.assign(new Error(code), { code });
  (requireOptionalNativeModule as jest.Mock).mockReturnValue({
    startCapture: jest.fn().mockRejectedValue(error),
  });
  await expect(startCapture()).rejects.toBe(error);
});
