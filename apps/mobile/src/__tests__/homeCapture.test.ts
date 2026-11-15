import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import i18n from '../i18n';
import {
  addHomeCaptureListener,
  deleteAllHomeCaptures,
  homeCaptureLabels,
  isHomeCaptureAvailable,
  newSessionId,
  readHomeCaptureJSON,
  startHomeCapture,
  stripHomeCaptureDetector,
  writeHomeCaptureLedger,
} from '../capture/homeCapture';
import { onHomeDetectorStripped, stripHomeDetector } from '../capture/homeCaptureControl';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));

const fullModule = () => ({
  startHomeCapture: jest.fn().mockResolvedValue({ sessionId: 's', rooms: 2, endReason: 'finished' }),
  listHomeCaptures: jest.fn().mockResolvedValue([]),
  readHomeCaptureFile: jest.fn(),
  writeHomeCaptureLedger: jest.fn().mockResolvedValue(undefined),
  markHomeCaptureUploaded: jest.fn(),
  deleteHomeCapture: jest.fn(),
  deleteAllHomeCaptures: jest.fn().mockResolvedValue(undefined),
  addListener: jest.fn((_event: string, _listener: unknown) => ({ remove: jest.fn() })),
});

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.requireMock('../capabilities').capabilityClass = 'A';
  (requireOptionalNativeModule as jest.Mock).mockReset();
});
afterEach(() => jest.restoreAllMocks());

describe('availability (§2.1, D4)', () => {
  it('needs iOS class A and every bridge function', () => {
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(fullModule());
    expect(isHomeCaptureAvailable()).toBe(true);
    const { startHomeCapture: _missing, ...old } = fullModule();
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(old);
    expect(isHomeCaptureAvailable()).toBe(false);
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(null);
    expect(isHomeCaptureAvailable()).toBe(false);
  });
  it.each(['android', 'web'] as const)('hides the entry on %s without looking up the module', (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    expect(isHomeCaptureAvailable()).toBe(false);
    expect(requireOptionalNativeModule).not.toHaveBeenCalled();
  });
  it('hides the entry without LiDAR (class B)', () => {
    jest.requireMock('../capabilities').capabilityClass = 'B';
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(fullModule());
    expect(isHomeCaptureAvailable()).toBe(false);
  });
  it('is behind EXPO_PUBLIC_HOME_CAPTURE outside dev builds', () => {
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(fullModule());
    const dev = (globalThis as unknown as { __DEV__: boolean }).__DEV__;
    const flag = process.env.EXPO_PUBLIC_HOME_CAPTURE;
    try {
      (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
      delete process.env.EXPO_PUBLIC_HOME_CAPTURE;
      expect(isHomeCaptureAvailable()).toBe(false);
      process.env.EXPO_PUBLIC_HOME_CAPTURE = '1';
      expect(isHomeCaptureAvailable()).toBe(true);
    } finally {
      (globalThis as unknown as { __DEV__: boolean }).__DEV__ = dev;
      if (flag === undefined) delete process.env.EXPO_PUBLIC_HOME_CAPTURE; else process.env.EXPO_PUBLIC_HOME_CAPTURE = flag;
    }
  });
});

it.each(['tr', 'en'])('passes %s labels with the native {placeholders} and every chip', async (language) => {
  await i18n.changeLanguage(language);
  const mod = fullModule();
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(mod);
  await startHomeCapture({ ownerKey: 'owner', sessionId: 'abc', homeName: 'Evim' });
  const [labels, options] = mod.startHomeCapture.mock.calls[0]!;
  expect(options).toEqual({ ownerKey: 'owner', sessionId: 'abc', homeName: 'Evim' });
  expect(labels.roomSaved).toContain('{name}');
  expect(labels.roomSaved).toContain('{n}');
  expect(labels.roomSaved).toContain('{k}');
  expect(labels.roomLost).toContain('{reason}');
  expect(labels['chip.stairs']).toBe(i18n.t('capture.home.chips.stairs'));
  expect(labels['chip.garden']).toBeUndefined();
  expect(labels['error.SCENE_TOO_LARGE']).toBeTruthy();
  expect(Object.values(homeCaptureLabels()).every((value) => !value.startsWith('capture.home'))).toBe(true);
  await i18n.changeLanguage('en');
});

it('M9-2: sends the detector and mark keys as native options, merges the mark labels into the labels and never sends them as an option', async () => {
  const mod = fullModule();
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(mod);
  await startHomeCapture({
    ownerKey: 'owner', sessionId: 'abc', homeName: 'Evim', detector: 'ane', detectorClasses: '[]', detectorKeyLimits: '{}', detectorVersion: 'm42', markKeys: '[]',
    markLabels: { addItem: 'Eşya ekle', cancel: 'MARK CANCEL' },
  });
  const [labels, options] = mod.startHomeCapture.mock.calls[0]!;
  expect(options).toEqual({ ownerKey: 'owner', sessionId: 'abc', homeName: 'Evim', detector: 'ane', detectorClasses: '[]', detectorKeyLimits: '{}', detectorVersion: 'm42', markKeys: '[]' });
  expect(labels.addItem).toBe('Eşya ekle');
  expect(labels.cancel).toBe(homeCaptureLabels().cancel);
  expect(labels.finishRoom).toBeTruthy();
});

describe('stripHomeCaptureDetector (M9-2 D11, feature-detected)', () => {
  const withStrip = () => ({ ...fullModule(), stripHomeCaptureDetector: jest.fn().mockResolvedValue(undefined) });
  it('passes the owner and the cutoff, null without one', async () => {
    const mod = withStrip();
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(mod);
    await stripHomeCaptureDetector('owner', 1234);
    await stripHomeCaptureDetector('owner');
    expect(mod.stripHomeCaptureDetector.mock.calls).toEqual([['owner', 1234], ['owner', null]]);
  });
  it('is not required for home capture: an older client without it keeps the entry and strips nothing', async () => {
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(fullModule());
    expect(isHomeCaptureAvailable()).toBe(true);
    await expect(stripHomeCaptureDetector('owner', 1)).resolves.toBeUndefined();
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(null);
    await expect(stripHomeCaptureDetector('owner')).resolves.toBeUndefined();
  });
  it('propagates a native STORAGE_FAILED (the caller retries)', async () => {
    const mod = withStrip();
    mod.stripHomeCaptureDetector.mockRejectedValue(Object.assign(new Error('STORAGE_FAILED'), { code: 'STORAGE_FAILED' }));
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(mod);
    await expect(stripHomeCaptureDetector('owner', 1)).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
  });
  it('stripHomeDetector tells the uploader to forget its room files only after a successful strip', async () => {
    const mod = withStrip();
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(mod);
    const forgotten: string[] = [];
    const off = onHomeDetectorStripped((owner) => forgotten.push(owner));
    await stripHomeDetector('owner', 5);
    expect(forgotten).toEqual(['owner']);
    mod.stripHomeCaptureDetector.mockRejectedValueOnce(new Error('STORAGE_FAILED'));
    await expect(stripHomeDetector('owner', 5)).rejects.toThrow('STORAGE_FAILED');
    expect(forgotten).toEqual(['owner']);
    off();
  });
});

it.each([
  ['tr', 'Devam', '3 oda, 2 kat birleştirildi', 'Bu önizleme kaydedilmez', 'Bazı odalar yerleştirilemedi', 'Kat 2'],
  ['en', 'Continue', 'Merged · rooms: 3 · floors: 2', 'This preview is not saved', 'Some rooms could not be placed', 'Floor 2'],
])('passes the %s merged-preview labels with single-brace placeholders (P3-2k)', async (language, cont, summary, notSaved, partial, level) => {
  await i18n.changeLanguage(language);
  const labels = homeCaptureLabels();
  const fill = (text: string | undefined, values: Record<string, string>) =>
    Object.entries(values).reduce((acc, [name, value]) => acc.replaceAll(`{${name}}`, value), text ?? '');
  expect(labels.previewContinue).toBe(cont);
  expect(labels.previewSummary).toContain('{n}');
  expect(labels.previewSummary).toContain('{k}');
  expect(labels.previewSummary).not.toContain('{{');
  expect(fill(labels.previewSummary, { n: '3', k: '2' })).toBe(summary);
  expect(labels.previewNotSaved).toBe(notSaved);
  expect(labels.previewPartial?.startsWith(partial)).toBe(true);
  expect(fill(labels.previewLevel, { n: '2' })).toBe(level);
  expect(labels.previewAllLevels).toBeTruthy();
  expect(labels.previewLevelPicker).toBeTruthy();
  await i18n.changeLanguage('en');
});

it('rejects UNSUPPORTED without the bridge', async () => {
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(null);
  await expect(startHomeCapture({ ownerKey: 'o', sessionId: 's', homeName: 'h' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  await expect(deleteAllHomeCaptures('o')).resolves.toBeUndefined();
  expect(addHomeCaptureListener(() => {})).toEqual(expect.any(Function));
});

it('parses files as objects and treats missing or corrupt files as null', async () => {
  const mod = fullModule();
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(mod);
  mod.readHomeCaptureFile.mockResolvedValueOnce('{"version":1}').mockResolvedValueOnce(null).mockResolvedValueOnce('{oops').mockResolvedValueOnce('[1]');
  await expect(readHomeCaptureJSON('o', 's', 'upload.json')).resolves.toEqual({ version: 1 });
  await expect(readHomeCaptureJSON('o', 's', 'upload.json')).resolves.toBeNull();
  await expect(readHomeCaptureJSON('o', 's', 'upload.json')).resolves.toBeNull();
  await expect(readHomeCaptureJSON('o', 's', 'upload.json')).resolves.toBeNull();
  await writeHomeCaptureLedger('o', 's', { a: 1 });
  expect(mod.writeHomeCaptureLedger).toHaveBeenCalledWith('o', 's', '{"a":1}');
  await deleteAllHomeCaptures('o', 99);
  await deleteAllHomeCaptures('o');
  expect(mod.deleteAllHomeCaptures.mock.calls).toEqual([['o', 99], ['o', null]]);
});

it('subscribes to both nudges and removes them', () => {
  const mod = fullModule();
  const remove = jest.fn();
  mod.addListener.mockReturnValue({ remove });
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(mod);
  const stop = addHomeCaptureListener(() => {});
  expect(mod.addListener.mock.calls.map(([event]) => event)).toEqual(['onHomeCaptureRoom', 'onHomeCaptureLayout']);
  stop();
  expect(remove).toHaveBeenCalledTimes(2);
});

it('makes canonical lowercase v4 session ids', () => {
  const ids = new Set(Array.from({ length: 20 }, () => newSessionId()));
  expect(ids.size).toBe(20);
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
