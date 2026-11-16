import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { requireOptionalNativeModule } from 'expo';
import { router, useFocusEffect } from 'expo-router';
import { Platform, Share } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ReactNode } from 'react';
import Settings from '../app/settings/index';
import RawScans from '../app/settings/raw-scans';
import { useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import * as captureApi from '../capture/capture.api';
import {
  deleteRoomScan,
  deleteRoomScans,
  listRoomScans,
  roomScanFileURL,
  type RawScanEntry,
} from '../capture/rawScans';
import { discardCapture, reviewCapture, useCaptureStore } from '../capture/store';
import { sampleScanV2 } from '../capture/sample';
import i18n from '../i18n';
import { toast } from '../ui';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
// The sign-out crop cleanup has its own suite (objectCropBoundaries.test.ts); keep these native-lookup counts raw-scan only.
jest.mock('../capture/objectCrops', () => ({ deleteObjectCrops: jest.fn().mockResolvedValue(undefined) }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: jest.fn((callback: () => void) =>
    jest.requireActual('react').useEffect(callback, [callback]),
  ),
}));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn() } }));

const owner = { id: 'customer', role: 'END_USER', email: 'customer@test.local' } as const;
const record = (date: string, uuid: string, summary = true): RawScanEntry => ({
  id: `${Date.parse(date)}-${uuid}`,
  createdAt: date,
  bytes: 2048,
  version: summary ? 2 : null,
  ...(summary ? { summary: { walls: 4, openings: 3, objects: 2 } } : {}),
});
const first = record('2026-10-07T12:00:00.000Z', 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE');
const second = record('2026-10-09T12:00:00.000Z', 'FFFFFFFF-BBBB-CCCC-DDDD-EEEEEEEEEEEE', false);
let files: RawScanEntry[];
const native = {
  listRoomScans: jest.fn(),
  roomScanFileURL: jest.fn(),
  deleteRoomScan: jest.fn(),
  deleteRoomScans: jest.fn(),
};
const activeConsent = { type: 'CAPTURE', grantedAt: '2026-10-01', withdrawnAt: null, textVersion: null as number | null };
const me = (consents: (typeof activeConsent)[] = []) => ({
  data: { role: 'END_USER', consents },
  isPending: false,
  isError: false,
});
function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        }}
      >
        {children}
      </SafeAreaProvider>
    </QueryClientProvider>
  );
}
beforeAll(async () => {
  await i18n.changeLanguage('en');
  queryClient.setDefaultOptions({ queries: { retry: false } });
});
beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.requireMock('../capabilities').capabilityClass = 'A';
  useSession.setState({ status: 'guest', principal: null });
  useSession.setState({ status: 'authenticated', principal: owner });
  discardCapture();
  files = [second, first];
  native.listRoomScans.mockImplementation(async () => [...files]);
  native.roomScanFileURL.mockResolvedValue('file:///room-scans/account/scan.json');
  native.deleteRoomScan.mockImplementation(async (_owner, id) => {
    files = files.filter((file) => file.id !== id);
  });
  native.deleteRoomScans.mockImplementation(async (_owner, cutoff) => {
    files = cutoff === null ? [] : files.filter((file) => Date.parse(file.createdAt) >= cutoff);
  });
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  (useMe as jest.Mock).mockReturnValue(me());
});
afterEach(async () => {
  await cleanup();
  queryClient.clear();
  jest.restoreAllMocks();
});

it('lists protected files with localized dates, sizes and optional counts, and shares URL only', async () => {
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  const screen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(screen.getByTestId(`raw-scan-${first.id}`)).toBeTruthy());
  expect(native.listRoomScans).toHaveBeenCalledWith(owner.id);
  expect(screen.getByText(new Date(first.createdAt).toLocaleString('en'))).toBeTruthy();
  expect(screen.getAllByText('2 KB')).toHaveLength(2);
  expect(screen.getAllByText('4 walls · 3 openings · 2 furniture items')).toHaveLength(1);
  expect(
    queryClient.getQueryCache().find({ queryKey: ['rawScans', owner.id] })?.options,
  ).toMatchObject({ staleTime: 0 });
  await fireEvent.press(screen.getByTestId(`raw-scan-share-${first.id}`));
  await waitFor(() =>
    expect(share).toHaveBeenCalledWith({ url: 'file:///room-scans/account/scan.json' }),
  );
  expect(native.roomScanFileURL).toHaveBeenCalledWith(owner.id, first.id);
});
it('M9-2: labels the raw scan of a home room "Home scan · room n" from homeCapture.index (0-based), and no other scan', async () => {
  files = [{ ...first, homeCapture: { index: 2 } }, second];
  native.listRoomScans.mockImplementation(async () => [...files]);
  const screen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(screen.getByTestId(`raw-scan-${first.id}`)).toBeTruthy());
  expect(screen.getByTestId(`raw-scan-home-${first.id}`)).toHaveTextContent('Home scan · room 3');
  expect(screen.queryByTestId(`raw-scan-home-${second.id}`)).toBeNull();
});
it('keeps the list and delete but hides sharing in a Release build (owner decision 2026-11-10)', async () => {
  const runtime = globalThis as typeof globalThis & { __DEV__: boolean };
  const previous = runtime.__DEV__;
  runtime.__DEV__ = false;
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  try {
    const screen = await render(<RawScans />, { wrapper });
    await waitFor(() => expect(screen.getByTestId(`raw-scan-${first.id}`)).toBeTruthy());
    expect(screen.queryByTestId(`raw-scan-share-${first.id}`)).toBeNull();
    expect(screen.queryByTestId(`raw-scan-share-${second.id}`)).toBeNull();
    expect(screen.getByTestId(`raw-scan-delete-${first.id}`)).toBeTruthy();
    expect(screen.getByTestId('raw-scans-delete-all')).toBeTruthy();
    expect(share).not.toHaveBeenCalled();
    expect(native.roomScanFileURL).not.toHaveBeenCalled();
  } finally {
    runtime.__DEV__ = previous;
  }
});
it('confirms individual deletion, clears the matching review id, and refreshes the list', async () => {
  reviewCapture(sampleScanV2(), true, 'Kept', first.id);
  const screen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(screen.getByTestId(`raw-scan-delete-${first.id}`)).toBeTruthy());
  await fireEvent.press(screen.getByTestId(`raw-scan-delete-${first.id}`));
  expect(native.deleteRoomScan).not.toHaveBeenCalled();
  expect(screen.getByText('Delete this raw scan from this phone?')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  expect(native.deleteRoomScan).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId(`raw-scan-delete-${first.id}`));
  await fireEvent.press(screen.getByTestId('raw-scans-confirm-delete'));
  await waitFor(() => expect(screen.queryByTestId(`raw-scan-${first.id}`)).toBeNull());
  expect(native.deleteRoomScan).toHaveBeenCalledWith(owner.id, first.id);
  expect(useCaptureStore.getState().rawScanId).toBeNull();
  expect(screen.getByTestId(`raw-scan-${second.id}`)).toBeTruthy();
});
it('confirms delete all and shows the empty state and retention footnote', async () => {
  reviewCapture(sampleScanV2(), true, 'Kept', first.id);
  const screen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('raw-scans-delete-all')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('raw-scans-delete-all'));
  expect(native.deleteRoomScans).not.toHaveBeenCalled();
  expect(screen.getByText('Delete all your raw scans from this phone?')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('raw-scans-confirm-delete'));
  await waitFor(() => expect(screen.getByText('No raw scans on this phone.')).toBeTruthy());
  expect(native.deleteRoomScans).toHaveBeenCalledWith(owner.id, null);
  expect(useCaptureStore.getState().rawScanId).toBeNull();
  expect(screen.getByText(i18n.t('rawScans.retention'))).toBeTruthy();
});
it('never looks up native without a principal and renders the empty state', async () => {
  useSession.setState({ status: 'guest', principal: null });
  const screen = await render(<RawScans />, { wrapper });
  expect(screen.getByText('No raw scans on this phone.')).toBeTruthy();
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
});
it('uses a separate query and resets pending confirmation on account changes', async () => {
  const screen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('raw-scans-delete-all')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('raw-scans-delete-all'));
  native.listRoomScans.mockResolvedValue([]);
  await act(() => useSession.setState({ principal: { ...owner, id: 'other' } }));
  await waitFor(() => expect(screen.getByText('No raw scans on this phone.')).toBeTruthy());
  expect(screen.queryByText('Delete all your raw scans from this phone?')).toBeNull();
  expect(native.listRoomScans).toHaveBeenCalledWith('other');
  expect(native.deleteRoomScans).not.toHaveBeenCalled();
});
it('shows the existing error toast for failed sharing and deletion', async () => {
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  native.roomScanFileURL.mockRejectedValue({ code: 'NOT_FOUND' });
  native.deleteRoomScan.mockRejectedValue({ code: 'NOT_FOUND' });
  const screen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(screen.getByTestId(`raw-scan-share-${first.id}`)).toBeTruthy());
  await fireEvent.press(screen.getByTestId(`raw-scan-share-${first.id}`));
  await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByTestId(`raw-scan-delete-${first.id}`));
  await fireEvent.press(screen.getByTestId('raw-scans-confirm-delete'));
  await waitFor(() => expect(show).toHaveBeenCalledTimes(2));
  expect(show).toHaveBeenLastCalledWith(i18n.t('common.error'));
  expect(screen.getByTestId(`raw-scan-${first.id}`)).toBeTruthy();
});
it.each([
  ['ios', 'A', true],
  ['ios', 'B', false],
  ['ios', 'C', false],
  ['android', 'A', false],
  ['web', 'A', false],
] as const)(
  'shows the Settings row only on class-A iOS, without requiring consent: %s / %s',
  async (platform, capability, shown) => {
    jest.replaceProperty(Platform, 'OS', platform);
    jest.requireMock('../capabilities').capabilityClass = capability;
    const screen = await render(<Settings />, { wrapper });
    expect(!!screen.queryByRole('button', { name: 'Raw scans' })).toBe(shown);
    expect(!!screen.queryByText(i18n.t('capture.privacy'))).toBe(shown);
    if (shown) {
      await fireEvent.press(screen.getByRole('button', { name: 'Raw scans' }));
      expect(router.push).toHaveBeenCalledWith('/settings/raw-scans');
    }
  },
);
it('keeps the privacy header for active consent on web without showing a Raw scans row', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  (useMe as jest.Mock).mockReturnValue(me([activeConsent]));
  const screen = await render(<Settings />, { wrapper });
  expect(screen.getByText(i18n.t('capture.privacy'))).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Room scan consent/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Raw scans' })).toBeNull();
});
it('withdraws locally before the API even if the API fails, clearing the deleted review id', async () => {
  (useMe as jest.Mock).mockReturnValue(me([activeConsent]));
  reviewCapture(sampleScanV2(), true, 'Kept', first.id);
  const withdrawal = jest
    .spyOn(captureApi, 'withdrawCaptureConsent')
    .mockRejectedValue(new Error('offline'));
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  const screen = await render(<Settings />, { wrapper });
  await fireEvent.press(screen.getByRole('button', { name: /^Room scan consent/ }));
  const before = Date.now();
  await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
  await waitFor(() => expect(show).toHaveBeenCalledWith(i18n.t('common.error')));
  const cutoff = native.deleteRoomScans.mock.calls[0]![1];
  expect(cutoff).toBeGreaterThanOrEqual(before);
  expect(cutoff).toBeLessThanOrEqual(Date.now());
  expect(native.deleteRoomScans.mock.invocationCallOrder[0]!).toBeLessThan(
    withdrawal.mock.invocationCallOrder[0]!,
  );
  expect(useCaptureStore.getState().rawScanId).toBeNull();
  expect(files).not.toContainEqual(first);
});
it('reports local deletion failure and still calls the withdrawal API', async () => {
  (useMe as jest.Mock).mockReturnValue(me([activeConsent]));
  native.deleteRoomScans.mockRejectedValue(new Error('locked'));
  const show = jest.spyOn(toast, 'show').mockImplementation(() => {});
  const withdrawal = jest.spyOn(captureApi, 'withdrawCaptureConsent').mockResolvedValue(undefined);
  const screen = await render(<Settings />, { wrapper });
  await fireEvent.press(screen.getByRole('button', { name: /^Room scan consent/ }));
  await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
  await waitFor(() => expect(withdrawal).toHaveBeenCalledTimes(1));
  expect(show).toHaveBeenCalledWith(i18n.t('common.error'));
});
it('purges withdrawn-elsewhere files once per session using the latest cutoff, preserving newer scans', async () => {
  const cutoff = Date.parse('2026-10-08T12:00:00Z') - 5 * 60 * 1000;
  (useMe as jest.Mock).mockReturnValue(
    me([
      { ...activeConsent, withdrawnAt: '2026-10-06T12:00:00Z' },
      { ...activeConsent, withdrawnAt: '2026-10-08T12:00:00Z' },
    ] as unknown as (typeof activeConsent)[]),
  );
  reviewCapture(sampleScanV2(), true, 'New scan awaiting consent save', second.id);
  const screen = await render(<Settings />, { wrapper });
  await waitFor(() => expect(native.deleteRoomScans).toHaveBeenCalledWith(owner.id, cutoff));
  expect(files).toEqual([second]);
  expect(useCaptureStore.getState().rawScanId).toBe(second.id);
  await screen.unmount();
  await render(<Settings />, { wrapper });
  expect(native.deleteRoomScans).toHaveBeenCalledTimes(1);
});
it.each([null, 1])('does not purge withdrawn history with active CAPTURE consent version %s', async (textVersion) => {
  (useMe as jest.Mock).mockReturnValue(
    me([
      { ...activeConsent, withdrawnAt: '2026-10-08T12:00:00Z' },
      { ...activeConsent, textVersion },
    ] as unknown as (typeof activeConsent)[]),
  );
  await render(<Settings />, { wrapper });
  expect(native.deleteRoomScans).not.toHaveBeenCalled();
});
it('keeps files on logout and allows the withdrawn purge again after a new login session', async () => {
  const cutoff = '2026-10-08T12:00:00Z';
  (useMe as jest.Mock).mockReturnValue(
    me([{ ...activeConsent, withdrawnAt: cutoff }] as unknown as (typeof activeConsent)[]),
  );
  const screen = await render(<Settings />, { wrapper });
  await waitFor(() => expect(native.deleteRoomScans).toHaveBeenCalledTimes(1));
  await screen.unmount();
  useSession.setState({ status: 'guest', principal: null });
  expect(files).toEqual([second]);
  expect(native.deleteRoomScans).toHaveBeenCalledTimes(1);
  useSession.setState({ status: 'authenticated', principal: owner });
  await render(<Settings />, { wrapper });
  await waitFor(() => expect(native.deleteRoomScans).toHaveBeenCalledTimes(2));
});
it('clears old review references after a cutoff deletion but leaves unrelated file references intact', async () => {
  reviewCapture(sampleScanV2(), true, 'Old', first.id);
  const invalidation = jest.spyOn(queryClient, 'invalidateQueries');
  await deleteRoomScans(owner.id, Date.parse('2026-10-08T12:00:00Z'));
  expect(useCaptureStore.getState().rawScanId).toBeNull();
  expect(invalidation).toHaveBeenCalledWith({ queryKey: ['rawScans', owner.id] });
  reviewCapture(sampleScanV2(), true, 'New', second.id);
  await deleteRoomScan(owner.id, first.id);
  expect(useCaptureStore.getState().rawScanId).toBe(second.id);
});
it.each(['android', 'web'] as const)('makes raw scan wrappers safe on %s', async (platform) => {
  jest.replaceProperty(Platform, 'OS', platform);
  await expect(listRoomScans(owner.id)).resolves.toEqual([]);
  await expect(deleteRoomScan(owner.id, first.id)).resolves.toBeUndefined();
  await expect(deleteRoomScans(owner.id)).resolves.toBeUndefined();
  await expect(roomScanFileURL(owner.id, first.id)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
});
it.each([null, {}])('handles clients without raw scan native functions: %s', async (module) => {
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(module);
  await expect(listRoomScans(owner.id)).resolves.toEqual([]);
  await expect(deleteRoomScans(owner.id)).resolves.toBeUndefined();
  await expect(roomScanFileURL(owner.id, first.id)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
});
it('refreshes partial delete-all results and clears the review id even when native rejects', async () => {
  reviewCapture(sampleScanV2(), true, 'Partial failure', first.id);
  native.deleteRoomScans.mockImplementationOnce(async () => {
    files = [second];
    throw new Error('one removal failed');
  });
  const invalidation = jest.spyOn(queryClient, 'invalidateQueries');
  await expect(deleteRoomScans(owner.id)).rejects.toThrow('one removal failed');
  expect(useCaptureStore.getState().rawScanId).toBeNull();
  expect(invalidation).toHaveBeenCalledWith({ queryKey: ['rawScans', owner.id] });
  await expect(listRoomScans(owner.id)).resolves.toEqual([second]);
});
it('invalidates and clears the matching id after a failed individual deletion', async () => {
  reviewCapture(sampleScanV2(), true, 'Failed removal', first.id);
  native.deleteRoomScan.mockRejectedValueOnce(new Error('locked'));
  const invalidation = jest.spyOn(queryClient, 'invalidateQueries');
  await expect(deleteRoomScan(owner.id, first.id)).rejects.toThrow('locked');
  expect(useCaptureStore.getState().rawScanId).toBeNull();
  expect(invalidation).toHaveBeenCalledWith({ queryKey: ['rawScans', owner.id] });
});
it('waits for the withdrawn purge before the first list fetch and skips the first focus refetch', async () => {
  (useMe as jest.Mock).mockReturnValue(
    me([
      { ...activeConsent, withdrawnAt: '2026-10-08T12:00:00Z' },
    ] as unknown as (typeof activeConsent)[]),
  );
  let resolve!: () => void;
  native.deleteRoomScans.mockReturnValueOnce(
    new Promise<void>((done) => {
      resolve = done;
    }),
  );
  const screen = await render(<RawScans />, { wrapper });
  expect(native.deleteRoomScans).toHaveBeenCalledWith(
    owner.id,
    Date.parse('2026-10-08T12:00:00Z') - 300_000,
  );
  expect(native.listRoomScans).not.toHaveBeenCalled();
  expect(screen.queryByTestId(`raw-scan-${first.id}`)).toBeNull();
  await act(async () => {
    resolve();
  });
  await waitFor(() => expect(screen.getByTestId(`raw-scan-${first.id}`)).toBeTruthy());
  expect(native.listRoomScans).toHaveBeenCalledTimes(1);
  // A subsequent actual focus refreshes the local list.
  const callback = jest.mocked(useFocusEffect).mock.calls.at(-1)![0];
  await act(() => callback());
  await waitFor(() => expect(native.listRoomScans).toHaveBeenCalledTimes(2));
});
it('does not refetch twice when the list first mounts without a purge', async () => {
  const screen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(screen.getByTestId(`raw-scan-${first.id}`)).toBeTruthy());
  expect(native.listRoomScans).toHaveBeenCalledTimes(1);
});
it('retries a failed purge on the next mount and remembers it only after success', async () => {
  (useMe as jest.Mock).mockReturnValue(
    me([
      { ...activeConsent, withdrawnAt: '2026-10-08T12:00:00Z' },
    ] as unknown as (typeof activeConsent)[]),
  );
  native.deleteRoomScans.mockRejectedValueOnce(new Error('locked'));
  const firstScreen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(native.listRoomScans).toHaveBeenCalledTimes(1));
  expect(native.deleteRoomScans).toHaveBeenCalledTimes(1);
  await firstScreen.unmount();
  const retryScreen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(native.deleteRoomScans).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(retryScreen.queryByTestId(`raw-scan-${first.id}`)).toBeNull());
  await retryScreen.unmount();
  await render(<Settings />, { wrapper });
  expect(native.deleteRoomScans).toHaveBeenCalledTimes(2);
});
it('shows error/retry for an unreadable native folder instead of claiming an empty library', async () => {
  native.listRoomScans.mockRejectedValueOnce({ code: 'NOT_FOUND' });
  const screen = await render(<RawScans />, { wrapper });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy());
  expect(screen.queryByText('No raw scans on this phone.')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.getByTestId(`raw-scan-${first.id}`)).toBeTruthy());
});
it('preserves scans created within the five-minute skew margin of a server withdrawal', async () => {
  const recent = record('2026-10-08T11:58:00Z', 'BBBBBBBB-BBBB-CCCC-DDDD-EEEEEEEEEEEE');
  files = [second, recent, first];
  (useMe as jest.Mock).mockReturnValue(
    me([
      { ...activeConsent, withdrawnAt: '2026-10-08T12:00:00Z' },
    ] as unknown as (typeof activeConsent)[]),
  );
  await render(<Settings />, { wrapper });
  await waitFor(() => expect(files).toEqual([second, recent]));
});
it('waits for consent loading and the required purge on direct library entry', async () => {
  (useMe as jest.Mock).mockReturnValue({ data: undefined, isPending: true, isError: false });
  const screen = await render(<RawScans />, { wrapper });
  expect(native.listRoomScans).not.toHaveBeenCalled();
  (useMe as jest.Mock).mockReturnValue(
    me([
      { ...activeConsent, withdrawnAt: '2026-10-08T12:00:00Z' },
    ] as unknown as (typeof activeConsent)[]),
  );
  let done!: () => void;
  native.deleteRoomScans.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      done = resolve;
    }),
  );
  await screen.rerender(<RawScans />);
  expect(native.deleteRoomScans).toHaveBeenCalledTimes(1);
  expect(native.listRoomScans).not.toHaveBeenCalled();
  await act(async () => {
    done();
  });
  await waitFor(() => expect(native.listRoomScans).toHaveBeenCalledTimes(1));
});

describe('M9-3c: the library waits for the detector sweep', () => {
  const flagged = (consents: unknown[]) => ({
    data: { id: 'customer', role: 'END_USER', features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true }, consents,
      consentRequirements: { CAPTURE: 4, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 } },
    isPending: false, isError: false,
  });
  it('lists nothing until the detector data of a withdrawn consent is stripped, and strips instead of deleting', async () => {
    let done!: () => void;
    const gate = new Promise<void>((resolve) => { done = resolve; });
    const strip = jest.fn(() => gate);
    (requireOptionalNativeModule as jest.Mock).mockReturnValue({ ...native, stripRoomScanDetector: strip });
    (useMe as jest.Mock).mockReturnValue(flagged([{ type: 'DETECTOR', grantedAt: '2026-10-01T00:00:00Z', withdrawnAt: '2026-10-20T00:00:00Z', textVersion: 1 }]));
    await render(<RawScans />, { wrapper });
    await waitFor(() => expect(strip).toHaveBeenCalled());
    expect(native.listRoomScans).toHaveBeenCalledTimes(1); // the strip's own listing; the screen's query has not run
    const listedByScreen = native.listRoomScans.mock.calls.length;
    await act(async () => { done(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(native.listRoomScans.mock.calls.length).toBeGreaterThan(listedByScreen));
    expect(native.deleteRoomScan).not.toHaveBeenCalled();
    expect(native.deleteRoomScans).not.toHaveBeenCalled();
  });
  it('an unreachable /me does not lock the person out of their scans', async () => {
    (useMe as jest.Mock).mockReturnValue({ data: undefined, isPending: false, isError: true });
    const screen = await render(<RawScans />, { wrapper });
    await waitFor(() => expect(native.listRoomScans).toHaveBeenCalled());
    expect(screen.queryByTestId('raw-scans-spinner')).toBeNull();
  });
});

describe('P3-2c: pending home scans follow the capture consent', () => {
  const homeNative = {
    startHomeCapture: jest.fn(), listHomeCaptures: jest.fn().mockResolvedValue([]), readHomeCaptureFile: jest.fn(),
    writeHomeCaptureLedger: jest.fn(), markHomeCaptureUploaded: jest.fn(), deleteHomeCapture: jest.fn(),
    deleteAllHomeCaptures: jest.fn().mockResolvedValue(undefined),
  };
  beforeEach(() => {
    homeNative.deleteAllHomeCaptures.mockClear();
    (requireOptionalNativeModule as jest.Mock).mockReturnValue({ ...native, ...homeNative });
  });
  it('withdraw() also deletes the owner’s pending home scans before the API call', async () => {
    (useMe as jest.Mock).mockReturnValue(me([activeConsent]));
    const withdrawal = jest.spyOn(captureApi, 'withdrawCaptureConsent').mockResolvedValue(undefined);
    const screen = await render(<Settings />, { wrapper });
    await fireEvent.press(screen.getByRole('button', { name: /^Room scan consent/ }));
    const before = Date.now();
    await fireEvent.press(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(withdrawal).toHaveBeenCalledTimes(1));
    expect(homeNative.deleteAllHomeCaptures).toHaveBeenCalledWith(owner.id, expect.any(Number));
    expect(homeNative.deleteAllHomeCaptures.mock.calls[0]![1]).toBeGreaterThanOrEqual(before);
    expect(homeNative.deleteAllHomeCaptures.mock.invocationCallOrder[0]!).toBeLessThan(withdrawal.mock.invocationCallOrder[0]!);
  });
  it('a withdrawal made elsewhere purges the home scans with the same cutoff as the raw scans', async () => {
    const cutoff = Date.parse('2026-10-08T12:00:00Z') - 5 * 60 * 1000;
    (useMe as jest.Mock).mockReturnValue(me([{ ...activeConsent, withdrawnAt: '2026-10-08T12:00:00Z' }] as unknown as (typeof activeConsent)[]));
    await render(<Settings />, { wrapper });
    await waitFor(() => expect(homeNative.deleteAllHomeCaptures).toHaveBeenCalledWith(owner.id, cutoff));
    expect(native.deleteRoomScans).toHaveBeenCalledWith(owner.id, cutoff);
  });
});
