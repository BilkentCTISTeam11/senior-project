import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { startCapture } from '../capture/capture';
import { sampleScan, sampleScanV2 } from '../capture/sample';
import { levelCaptureProbe } from '../test-utils/captureProbe';
import i18n from '../i18n';
import { useSession } from '../auth/session';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.requireMock('../capabilities').capabilityClass = 'A';
  (requireOptionalNativeModule as jest.Mock).mockReset();
  useSession.setState({
    status: 'authenticated',
    principal: { id: 'customer-1', email: 'test@test.local', role: 'END_USER' },
  });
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
    await expect(startCapture()).resolves.toEqual({ scan: raw, rawScan: null });
    expect(requireOptionalNativeModule).toHaveBeenCalledWith('KeyifCapabilities');
    expect(native.startCapture).toHaveBeenCalledWith(expect.objectContaining({
      cancel: i18n.t('capture.native.cancel'),
      done: i18n.t('capture.native.done'),
      confirm: i18n.t('capture.native.confirm'),
      scanning: i18n.t('capture.native.scanning'),
      processing: i18n.t('capture.native.processing'),
      preview: i18n.t('capture.native.preview'),
    }));
    expect(native.startCapture.mock.calls[0]).toHaveLength(1);
  },
);
it('returns the unmodified v2 native contract', async () => {
  const raw = sampleScanV2();
  (requireOptionalNativeModule as jest.Mock).mockReturnValue({
    startCapture: jest.fn().mockResolvedValue(raw),
  });
  await expect(startCapture()).resolves.toEqual({ scan: raw, rawScan: null });
});
it('passes the LV-1c level counts through unchanged (numbers only, no sections)', async () => {
  const raw = { ...sampleScanV2(), probe: levelCaptureProbe() };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue({ startCapture: jest.fn().mockResolvedValue(raw) });
  const { scan } = await startCapture({ probe: 'level2' });
  expect(scan).toBe(raw);
  const { level } = (scan as typeof raw).probe;
  expect(level).toMatchObject({ mixedCells: 12, slopeCells: 340, gridSectionsDropped: false });
  expect(JSON.stringify(level)).not.toMatch(/mixedUp|mixedDown|"slope"|"grid"/);
});
it('requires an authenticated owner before calling native capture', async () => {
  useSession.setState({ principal: null });
  await expect(startCapture()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
});
it.each([{ id: 'scan-file', createdAt: '2026-10-09T12:00:00.000Z', bytes: 1234 }, null])(
  'unwraps the new client envelope and passes ownerKey separately from labels: %s',
  async (rawScan) => {
    const scan = sampleScanV2();
    const native = {
      listRoomScans: jest.fn(),
      startCapture: jest.fn().mockResolvedValue({ result: scan, rawScan }),
    };
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
    await expect(startCapture()).resolves.toEqual({ scan, rawScan });
    expect(native.startCapture).toHaveBeenCalledWith(
      expect.not.objectContaining({ ownerKey: expect.anything() }),
      expect.objectContaining({ ownerKey: 'customer-1', markKeys: expect.any(String) }),
    );
    expect(native.startCapture.mock.calls[0]).toHaveLength(2);
  },
);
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

it.each(['off', 'default', 'customSession', 'customSessionRerun', 'customSessionMesh', 'level2', 'level3', 'level4'] as const)(
  'passes the DEBUG probe option %s with the unchanged two native arguments', async (probe) => {
    const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue(sampleScanV2()) };
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
    await startCapture({ probe });
    expect(native.startCapture).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ ownerKey: 'customer-1', probe, markKeys: expect.any(String) }));
    expect(native.startCapture.mock.calls[0]).toHaveLength(2);
  },
);
it('omits probe in production even if explicitly requested', async () => {
  const original = __DEV__;
  Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
  try {
    const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue(sampleScanV2()) };
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
    await startCapture({ probe: 'customSessionRerun' });
    expect(native.startCapture).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ ownerKey: 'customer-1', markKeys: expect.any(String) }));
  } finally {
    Object.defineProperty(globalThis, '__DEV__', { value: original, configurable: true, writable: true });
  }
});
it('keeps old-client feature detection when a probe is requested', async () => {
  const native = { startCapture: jest.fn().mockResolvedValue(sampleScanV2()) };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  await startCapture({ probe: 'default' });
  expect(native.startCapture.mock.calls[0]).toHaveLength(1);
});

it('sends ordered localized registry keys, anchors and folded terms as a bounded JSON string', async () => {
  const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue(sampleScanV2()) };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  await i18n.changeLanguage('tr');
  await startCapture();
  const options = native.startCapture.mock.calls[0]![1];
  const keys = JSON.parse(options.markKeys);
  expect(Buffer.byteLength(options.markKeys)).toBeLessThanOrEqual(65536);
  expect(keys.slice(0, 8).map((entry: { key: string }) => entry.key)).toEqual([
    'lighting.chandelier', 'lighting.pendant', 'lighting.spotlight', 'textiles.curtain',
    'openings.glass_door', 'climate.air_conditioner', 'textiles.rug', 'climate.radiator',
  ]);
  expect(keys.find((entry: { key: string }) => entry.key === 'climate.radiator')).toMatchObject({ anchors: ['WALL'], terms: expect.arrayContaining(['petek']) });
  expect(keys.some((entry: { key: string }) => entry.key === 'unknown' || entry.key.startsWith('surfaces.') || entry.key === 'openings.door')).toBe(false);
});

it.each(['ane', 'gpu'] as const)('passes detector %s and its taxonomy only in dev', async (detector) => {
  const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue(sampleScanV2()) };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  await startCapture({ detector });
  const options = native.startCapture.mock.calls[0]![1];
  expect(options.detector).toBe(detector);
  expect(JSON.parse(options.detectorClasses)).toHaveLength(65);
  expect(JSON.parse(options.detectorKeyLimits)).toEqual({
  'lighting.spotlight': 20, 'decor.plant': 16, 'textiles.curtain': 10, 'decor.mirror': 3, 'appliances.range_hood': 2,
  'utilities.water_dispenser': 2, 'climate.air_conditioner': 4, 'appliances': 2, 'kitchen.base_cabinet': 3, 'bathroom.basin': 2, 'climate.ceiling_fan': 3, 'appliances.freezer': 2,
});
});
it.each([true, false])('omits detector options when off (dev=%s)', async (dev) => {
  const original = __DEV__;
  Object.defineProperty(globalThis, '__DEV__', { value: dev, configurable: true, writable: true });
  try {
    const native = { listRoomScans: jest.fn(), startCapture: jest.fn().mockResolvedValue(sampleScanV2()) };
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
    await startCapture({ detector: dev ? 'off' : 'ane' });
    const options = native.startCapture.mock.calls[0]![1];
    expect(options).not.toHaveProperty('detector');
    expect(options).not.toHaveProperty('detectorClasses');
    expect(options).not.toHaveProperty('detectorKeyLimits');
    expect(native.startCapture.mock.calls[0]![0]).not.toHaveProperty('detectorStatus');
  } finally { Object.defineProperty(globalThis, '__DEV__', { value: original, configurable: true, writable: true }); }
});
