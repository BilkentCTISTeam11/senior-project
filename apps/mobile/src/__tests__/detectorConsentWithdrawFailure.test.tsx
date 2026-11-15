import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ReactNode } from 'react';
import RawScans from '../app/settings/raw-scans';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { DetectorConsentSettings } from '../capture/DetectorConsentSettings';
import { sweepDetectorData } from '../capture/detectorConsentPurge';
import { isWithdrawalInFlight } from '../capture/detectorState';
import { deleteObjectCrops } from '../capture/objectCrops';
import i18n from '../i18n';

// C3 of the 2026-11-15 audit: a withdrawal that fails (offline, 5xx) changes nothing: the real purge/sweep module and the real raw-scans
// screen run against the cache the failed attempt leaves behind.
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: jest.fn((callback: () => void) => jest.requireActual('react').useEffect(callback, [callback])) }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn() } }));
jest.mock('../capture/objectCrops', () => ({ deleteObjectCrops: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../capture/detectorModel', () => ({ syncDetectorModel: jest.fn() }));

const POST = client.POST as unknown as jest.Mock;
const requirements = { CAPTURE: 4, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const row = (type: string) => ({ type, grantedAt: '2026-11-10T10:00:00Z', withdrawnAt: null, textVersion: 1 });
const meData = { id: 'customer', role: 'END_USER', features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true }, consents: [row('DETECTOR'), row('OBJECT_PHOTOS')], consentRequirements: requirements };
const scan = { id: `${Date.parse('2026-11-10T12:00:00Z')}-AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE`, createdAt: '2026-11-10T12:00:00Z', bytes: 2048, version: 2 as const };
const native = {
  listRoomScans: jest.fn(async () => [scan]),
  roomScanFileURL: jest.fn(async () => 'file:///scan.json'),
  deleteRoomScan: jest.fn(),
  deleteRoomScans: jest.fn(),
  stripRoomScanDetector: jest.fn(),
};
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{children}</SafeAreaProvider>
  </QueryClientProvider>
);

beforeEach(async () => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, 'OS', 'ios');
  await i18n.changeLanguage('en');
  queryClient.setDefaultOptions({ queries: { retry: false } });
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'c@test.local' } });
  queryClient.setQueryData(['me'], meData);
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  native.listRoomScans.mockResolvedValue([scan]);
});
afterEach(async () => {
  await cleanup();
  queryClient.clear();
  jest.restoreAllMocks();
});

const failWith = (kind: 'offline' | 'server') => POST.mockImplementation(() => (kind === 'offline'
  ? Promise.reject(new TypeError('Network request failed'))
  : Promise.resolve({ error: { statusCode: 500, code: 'BOOM', message: 'BOOM' }, response: { ok: false, status: 500 } })));

describe.each(['offline', 'server'] as const)('a withdrawal that fails (%s)', (kind) => {
  it('leaves the consent rows as they were, purges nothing, and the sweep and the raw-scans screen see an unchanged consent', async () => {
    failWith(kind);
    const settings = await render(<DetectorConsentSettings me={queryClient.getQueryData(['me']) as never} />, { wrapper });
    await fireEvent.press(settings.getByLabelText(/Object recognition\./));
    await fireEvent.press(settings.getByTestId('consent-withdraw-confirm'));
    await waitFor(() => expect(settings.getByText(kind === 'offline' ? 'No connection. Connect to the internet and try again.' : 'The consent could not be withdrawn. Try again.')).toBeTruthy());
    expect(isWithdrawalInFlight()).toBe(false);

    const after = queryClient.getQueryData(['me']) as typeof meData;
    // The provisional mark is gone: nothing reads as withdrawn, so "Not given" never shows.
    expect(after.consents.map((c) => c.withdrawnAt)).toEqual([null, null]);
    settings.rerender(<DetectorConsentSettings me={after as never} />);
    expect(settings.getByLabelText(/Object recognition\. Given on/)).toBeTruthy();
    expect(settings.queryByLabelText(/Object recognition\. Not given/)).toBeNull();

    // The sweep that follows the failed attempt (a `/me` change) removes nothing from the phone.
    await sweepDetectorData(after as never, 'customer');
    expect(deleteObjectCrops).not.toHaveBeenCalled();
    expect(native.stripRoomScanDetector).not.toHaveBeenCalled();
    expect(native.deleteRoomScan).not.toHaveBeenCalled();

    // The raw-scans screen lists the scan and strips/deletes nothing.
    (useMe as jest.Mock).mockReturnValue({ data: after, isPending: false, isError: false });
    const library = await render(<RawScans />, { wrapper });
    await waitFor(() => expect(library.getByTestId(`raw-scan-${scan.id}`)).toBeTruthy());
    expect(native.stripRoomScanDetector).not.toHaveBeenCalled();
    expect(native.deleteRoomScan).not.toHaveBeenCalled();
    expect(deleteObjectCrops).not.toHaveBeenCalled();
  });
});

it('a fresh `/me` that already shows the server-side withdrawal (the answer was lost) still purges', async () => {
  failWith('offline');
  const settings = await render(<DetectorConsentSettings me={queryClient.getQueryData(['me']) as never} />, { wrapper });
  await fireEvent.press(settings.getByLabelText(/Object recognition\./));
  await fireEvent.press(settings.getByTestId('consent-withdraw-confirm'));
  await waitFor(() => expect(settings.getByText('No connection. Connect to the internet and try again.')).toBeTruthy());
  // The refetch after the failure brings the truth: the server did apply it.
  const withdrawn = { ...meData, consents: meData.consents.map((c) => ({ ...c, withdrawnAt: '2026-11-15T10:00:00Z' })) };
  await sweepDetectorData(withdrawn as never, 'customer');
  expect(deleteObjectCrops).toHaveBeenCalledWith('customer');
  expect(native.stripRoomScanDetector).toHaveBeenCalled();
});
