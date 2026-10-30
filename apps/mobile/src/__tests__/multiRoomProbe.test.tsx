import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { requireOptionalNativeModule } from 'expo';
import { Platform, Share } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import MultiRoomProbeRoute from '../app/dev/multiroom';
import {
  deleteMultiRoomProbes,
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
  expect(options).toEqual({ presentFallback: '1' });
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
  expect(options).toEqual({ presentFallback: '0', detector: 'ane', detectorClasses: expect.any(String) });
  expect(JSON.parse(options.detectorClasses)).toBeTruthy();
  expect(labels.detectorStatus).toBe(i18n.t('capture.detector.status'));
  native.startMultiRoomProbe.mockClear();
  await startMultiRoomProbe({ presentFallback: false, detector: 'off' });
  expect(native.startMultiRoomProbe.mock.calls[0]![1]).toEqual({ presentFallback: '0' });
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
  await waitFor(() => expect(native.startMultiRoomProbe).toHaveBeenCalledWith(expect.any(Object), { presentFallback: '1' }));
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
