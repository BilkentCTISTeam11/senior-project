import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { requireOptionalNativeModule } from 'expo';
import { Platform, Share } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import MultiRoomProbeRoute from '../app/dev/multiroom';
import {
  deleteMultiRoomProbes,
  EXTERIOR_ATTRIBUTES,
  EXTERIOR_LABELS,
  isMultiRoomProbeAvailable,
  listMultiRoomProbes,
  MULTI_ROOM_NAMES,
  multiRoomProbeLabels,
  startMultiRoomProbe,
  type MultiRoomProbeRun,
} from '../capture/multiRoomProbe';
import i18n from '../i18n';
import { toast } from '../ui';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true } }));

const run: MultiRoomProbeRun = {
  id: 'run-1791547200000', fileUrl: 'file:///probe/run-1791547200000.json', startedAt: '2026-10-29T10:00:00.000Z',
  rooms: 7, builtRooms: 6, endReason: 'finished', structureOk: true, charging: false, mode: 'roomBuilder', endPending: false, bytes: 4096,
};
const native = {
  startMultiRoomProbe: jest.fn(),
  listMultiRoomProbes: jest.fn(),
  deleteMultiRoomProbes: jest.fn(),
};
const originalDev = __DEV__;
function setDev(value: boolean) {
  Object.defineProperty(globalThis, '__DEV__', { value, configurable: true, writable: true });
}

let show: jest.SpyInstance;
beforeEach(async () => {
  await i18n.changeLanguage('en');
  // The real toast schedules an 1800 ms dismissal timer that would keep Jest alive after the run.
  show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  jest.replaceProperty(Platform, 'OS', 'ios');
  (requireOptionalNativeModule as jest.Mock).mockReset().mockReturnValue(native);
  native.startMultiRoomProbe.mockReset().mockResolvedValue({ fileUrl: run.fileUrl, rooms: 7, builtRooms: 6, endReason: 'finished' });
  native.listMultiRoomProbes.mockReset().mockResolvedValue([run]);
  native.deleteMultiRoomProbes.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  setDev(originalDev);
  jest.restoreAllMocks();
});

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const renderScreen = () => render(<SafeAreaProvider initialMetrics={metrics}><MultiRoomProbeRoute /></SafeAreaProvider>);

it('renders nothing outside __DEV__ and never touches the native module', async () => {
  setDev(false);
  const screen = await render(<MultiRoomProbeRoute />);
  expect(screen.toJSON()).toBeNull();
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
});

it('treats a missing native function as unavailable', async () => {
  for (const mod of [null, {}, { startMultiRoomProbe: 'nope', listMultiRoomProbes: jest.fn(), deleteMultiRoomProbes: jest.fn() }]) {
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(mod);
    expect(isMultiRoomProbeAvailable()).toBe(false);
    await expect(startMultiRoomProbe({ presentFallback: false })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(listMultiRoomProbes()).resolves.toEqual([]);
    await expect(deleteMultiRoomProbes()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  }
  jest.replaceProperty(Platform, 'OS', 'android');
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  expect(isMultiRoomProbeAvailable()).toBe(false);
  setDev(false);
  jest.replaceProperty(Platform, 'OS', 'ios');
  expect(isMultiRoomProbeAvailable()).toBe(false);
});

it.each(['en', 'tr'])('passes %s labels and the fallback toggle to the native probe', async (language) => {
  await i18n.changeLanguage(language);
  await startMultiRoomProbe({ presentFallback: true });
  const [labels, options] = native.startMultiRoomProbe.mock.calls[0]!;
  expect(options).toEqual({ presentFallback: '1', startWith: 'room', overlay: '0' });
  expect(labels).toEqual(multiRoomProbeLabels());
  expect(labels.finishRoom).toBe(i18n.t('dev.multiroom.native.finishRoom'));
  expect(labels['room.corridor']).toBe(i18n.t('dev.multiroom.rooms.corridor'));
  expect(Object.values(labels).every((value) => typeof value === 'string' && value.length > 0 && !value.startsWith('dev.'))).toBe(true);
  if (language === 'tr') expect(labels.nextRoom).toBe('Sonraki oda');
  expect(labels.detectorStatus).toBeUndefined();
  expect(options.detector).toBeUndefined();
});

it.each([
  ['en', ['Balcony', 'Storage', 'Garden']],
  ['tr', ['Balkon', 'Depo', 'Bahçe']],
])('offers the balcony, storage and garden chips in %s', async (language, names) => {
  await i18n.changeLanguage(language);
  const labels = multiRoomProbeLabels();
  expect([labels['room.balcony'], labels['room.storage'], labels['room.garden']]).toEqual(names);
});

it('keeps the chip order identical to the native list', () => {
  const swift = readFileSync(join(__dirname, '../../modules/capabilities/ios/MultiRoomProbeHost.swift'), 'utf8');
  const match = /static let roomNames = \[([^\]]*)\]/.exec(swift);
  expect(match).not.toBeNull();
  const native = [...match![1]!.matchAll(/"([a-z]+)"/g)].map((item) => item[1]);
  expect(native).toEqual([...MULTI_ROOM_NAMES]);
  expect(MULTI_ROOM_NAMES).toEqual(expect.arrayContaining(['balcony', 'storage', 'garden']));
});

it('sends the ANE detector with its classes and status label only when chosen', async () => {
  await startMultiRoomProbe({ presentFallback: false, detector: 'ane' });
  const [labels, options] = native.startMultiRoomProbe.mock.calls[0]!;
  expect(options).toEqual({ presentFallback: '0', startWith: 'room', overlay: '0', detector: 'ane', detectorClasses: expect.any(String) });
  expect(JSON.parse(options.detectorClasses)).toBeTruthy();
  expect(labels.detectorStatus).toBe(i18n.t('capture.detector.status'));
  native.startMultiRoomProbe.mockClear();
  await startMultiRoomProbe({ presentFallback: false, detector: 'off' });
  expect(native.startMultiRoomProbe.mock.calls[0]![1]).toEqual({ presentFallback: '0', startWith: 'room', overlay: '0' });
});

it('lists runs, starts with the fallback toggle, shares and deletes all', async () => {
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
  const screen = await renderScreen();
  expect(await screen.findByTestId(`multiroom-run-${run.id}`)).toBeTruthy();
  expect(screen.getByText('7 rooms (6 built) · ended by finished')).toBeTruthy();
  await fireEvent.press(screen.getByTestId(`multiroom-share-${run.id}`));
  await waitFor(() => expect(share).toHaveBeenCalledWith({ url: run.fileUrl }));

  await fireEvent.press(screen.getByTestId('multiroom-fallback'));
  await fireEvent.press(screen.getByTestId('multiroom-start'));
  await waitFor(() => expect(native.startMultiRoomProbe).toHaveBeenCalledWith(
    expect.any(Object), { presentFallback: '1', startWith: 'room', overlay: '0' },
  ));
  await waitFor(() => expect(native.listMultiRoomProbes).toHaveBeenCalledTimes(2));
  // The toast uses the same room counts as the native end message and the list row.
  expect(show).toHaveBeenCalledWith('Run saved: 7 rooms (6 built), ended by finished');

  await fireEvent.press(screen.getByTestId('multiroom-delete'));
  expect(native.deleteMultiRoomProbes).not.toHaveBeenCalled();
  native.listMultiRoomProbes.mockResolvedValue([]);
  await fireEvent.press(screen.getByTestId('multiroom-delete-confirm'));
  await waitFor(() => expect(native.deleteMultiRoomProbes).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(i18n.t('dev.multiroom.empty'))).toBeTruthy();
});

it('starts with the detector radio and shows the run version and detector', async () => {
  native.listMultiRoomProbes.mockResolvedValue([
    run, { ...run, id: 'run-2', version: 2, sharedFrame: false, detector: 'ane' },
  ]);
  const screen = await renderScreen();
  await screen.findByTestId(`multiroom-run-${run.id}`);
  // A v1 file (no version from older native lists) renders as v1.
  expect(screen.getByText(/· v1/)).toBeTruthy();
  expect(screen.getByText(/· v2 · ANE/)).toBeTruthy();
  expect(screen.getByTestId('multiroom-detector-off').props.accessibilityState.checked).toBe(true);
  await fireEvent.press(screen.getByTestId('multiroom-detector-ane'));
  await fireEvent.press(screen.getByTestId('multiroom-start'));
  await waitFor(() => expect(native.startMultiRoomProbe).toHaveBeenCalledWith(
    expect.objectContaining({ detectorStatus: expect.any(String) }),
    expect.objectContaining({ detector: 'ane', presentFallback: '0' }),
  ));
});

it('shows the native error code when the probe fails', async () => {
  native.startMultiRoomProbe.mockRejectedValue(Object.assign(new Error('BUSY'), { code: 'BUSY' }));
  const screen = await renderScreen();
  await screen.findByTestId(`multiroom-run-${run.id}`);
  await fireEvent.press(screen.getByTestId('multiroom-start'));
  expect(await screen.findByText(i18n.t('dev.multiroom.failed', { code: 'BUSY' }))).toBeTruthy();
});

it('disables Start when the dev client lacks the probe', async () => {
  (requireOptionalNativeModule as jest.Mock).mockReturnValue({});
  const screen = await renderScreen();
  expect(await screen.findByTestId('multiroom-unavailable')).toBeTruthy();
  expect(screen.getByTestId('multiroom-start').props.accessibilityState.disabled).toBe(true);
});

it('sends the start radio and the overlay switch as startWith and overlay', async () => {
  const screen = await renderScreen();
  await screen.findByTestId(`multiroom-run-${run.id}`);
  expect(screen.getByTestId('multiroom-start-room').props.accessibilityState.checked).toBe(true);
  expect(screen.getByTestId('multiroom-overlay').props.accessibilityState.checked).toBe(false);
  await fireEvent.press(screen.getByTestId('multiroom-start-exterior'));
  await fireEvent.press(screen.getByTestId('multiroom-overlay'));
  expect(screen.getByTestId('multiroom-start-exterior').props.accessibilityState.checked).toBe(true);
  await fireEvent.press(screen.getByTestId('multiroom-start'));
  await waitFor(() => expect(native.startMultiRoomProbe).toHaveBeenCalledWith(
    expect.any(Object), { presentFallback: '0', startWith: 'exterior', overlay: '1' },
  ));
});

it.each([
  ['en', { floorLine: 'Floor line', checkpoint: 'Checkpoint', baseline: 'Tape baseline' }, 'Add point', 'Street'],
  ['tr', { floorLine: 'Kat hattı', checkpoint: 'Kontrol noktası', baseline: 'Ölçü bandı' }, 'Nokta ekle', 'Sokak'],
])('passes the exterior labels in %s', async (language, names, add, street) => {
  await i18n.changeLanguage(language);
  const labels = multiRoomProbeLabels();
  for (const [key, name] of Object.entries(names)) expect(labels[`exterior.label.${key}`]).toBe(name);
  expect(labels.exteriorAdd).toBe(add);
  expect(labels['exterior.side.street']).toBe(street);
  for (const key of EXTERIOR_LABELS) expect(labels[`exterior.label.${key}`]).toBeTruthy();
  for (const key of EXTERIOR_ATTRIBUTES) expect(labels[`exterior.${key}`]).toBeTruthy();
  for (const key of ['exterior', 'exteriorFinish', 'exteriorUndo', 'exteriorNewGroup', 'exteriorHoldStill', 'exteriorStatus',
    'exteriorRayLine', 'exteriorRayPoint', 'exteriorEnded', 'previewLive', 'previewDark']) {
    expect(labels[key]).toBeTruthy();
  }
  // Native placeholders stay single-brace ({n}), never i18next's {{n}}.
  expect(labels.exteriorStatus).toContain('{tracking}');
  expect(Object.values(labels).every((value) => typeof value === 'string' && value.length > 0 && !value.startsWith('dev.'))).toBe(true);
});

it('keeps the exterior label and attribute keys identical to the native lists', () => {
  const swift = readFileSync(join(__dirname, '../../modules/capabilities/ios/MultiRoomProbeHost.swift'), 'utf8');
  const parse = (name: string) => {
    const match = new RegExp(`static let ${name} = \\[([^\\]]*)\\]`).exec(swift);
    expect(match).not.toBeNull();
    return [...match![1]!.matchAll(/"([A-Za-z0-9.]+)"/g)].map((item) => item[1]);
  };
  expect(parse('exteriorLabels')).toEqual([...EXTERIOR_LABELS]);
  expect(parse('exteriorAttributes')).toEqual([...EXTERIOR_ATTRIBUTES]);
});

it('renders the exterior segment count of a v3 run', async () => {
  native.listMultiRoomProbes.mockResolvedValue([
    { ...run, id: 'run-3', version: 3, exteriorSegments: 3 }, { ...run, id: 'run-4', version: 3, exteriorSegments: 0 },
  ]);
  const screen = await renderScreen();
  await screen.findByTestId('multiroom-run-run-3');
  expect(screen.getByText(/· v3 · 3 exterior segments/)).toBeTruthy();
  expect(screen.getAllByText(/exterior segments/)).toHaveLength(1);
});

it.each([
  ['en', 'REFUSED_BATTERY', /Battery below 80 %/], ['tr', 'REFUSED_BATTERY', /Pil %80'in altında/],
  ['en', 'REFUSED_THERMAL', /The phone is warm/], ['tr', 'REFUSED_THERMAL', /Telefon sıcak/],
])('maps the %s exterior-first refusal %s to text', async (language, code, text) => {
  await i18n.changeLanguage(language);
  native.startMultiRoomProbe.mockRejectedValue(Object.assign(new Error(code), { code }));
  const screen = await renderScreen();
  await screen.findByTestId(`multiroom-run-${run.id}`);
  await fireEvent.press(screen.getByTestId('multiroom-start'));
  expect(await screen.findByText(text)).toBeTruthy();
  expect(screen.queryByText(new RegExp(code))).toBeNull();
});

it.each([['en', /preview overlay refused/], ['tr', /önizleme katmanı reddedildi/]])(
  'shows the overlayRefused end reason as text in %s', async (language, text) => {
    await i18n.changeLanguage(language);
    native.listMultiRoomProbes.mockResolvedValue([{ ...run, endReason: 'overlayRefused' }]);
    native.startMultiRoomProbe.mockResolvedValue({ fileUrl: run.fileUrl, rooms: 0, builtRooms: 0, endReason: 'overlayRefused' });
    const screen = await renderScreen();
    expect(await screen.findByText(text)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('multiroom-start'));
    await waitFor(() => expect(show).toHaveBeenCalledWith(expect.stringMatching(text)));
  });

it.each([['en', 'Entrance'], ['tr', 'Giriş']])('offers the entrance (porch) chip in %s', async (language, name) => {
  await i18n.changeLanguage(language);
  expect(multiRoomProbeLabels()['room.entrance']).toBe(name);
  expect(MULTI_ROOM_NAMES.indexOf('entrance')).toBe(MULTI_ROOM_NAMES.indexOf('garden') + 1);
});
