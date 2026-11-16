import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { AccessibilityInfo, Alert, StyleSheet } from 'react-native';
import type * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import Capture from '../app/rooms/capture';
import HomeReview from '../app/rooms/home-review';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import * as homeCapture from '../capture/homeCapture';
import { ApiError } from '@keyif/api-client';
import { fetchReviewRoom, renameHomeLevel, renameHomeRoom, saveRoomOpenings, updateHomeSpace, useHome } from '../capture/homeCapture.api';
import { readResumeIntent } from '../capture/resumeIntents';
import { saveResumedAsNewHome, scheduleHomeUpload, updateHomeLedger, useHomeCaptureStore, type HomeCaptureLedger, type HomeSessionView } from '../capture/homeUploader';
import { buildReviewModel, connectedOpeningIds, droppedHintKey, neighbourDoorHints, placedSpaceIds } from '../capture/homeReview';
import type { DroppedOpening } from '../capture/types';
import { addStateOnWall } from '../capture/OpeningList';
import { rotateY } from '@keyif/scene-schema';
import { deleteRoom } from '../rooms/rooms.api';
import i18n, { CAPTURE_CONSENT_TEXT_VERSION } from '../i18n';
import * as announcer from '../ui/announce';
import * as roomCapture from '../capture/capture';
import { colors } from '../theme';
import { isScanRunning, setDetectorReadiness } from '../capture/detectorState';
import { sweepDetectorData } from '../capture/detectorConsentPurge';
import { HOME_DETECTOR_TOGGLE_KEY } from '../capture/homeDetectorToggle';

let announceSpy: jest.SpyInstance;

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  Redirect: () => null,
  useLocalSearchParams: jest.fn(() => ({})),
}));
jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn(), GET: jest.fn(), DELETE: jest.fn() } }));
jest.mock('../api/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn(), setQueryData: jest.fn(), fetchQuery: jest.fn(), getQueryData: jest.fn() },
}));
jest.mock('../rooms/rooms.api', () => ({ refreshRooms: jest.fn().mockResolvedValue(undefined), deleteRoom: jest.fn().mockResolvedValue(undefined), createDesign: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../capture/homeCapture', () => ({
  ...jest.requireActual('../capture/homeCapture'),
  isHomeCaptureAvailable: jest.fn(() => true),
  startHomeCapture: jest.fn(),
  newSessionId: jest.fn(() => '6f1c2a10-1111-4222-8333-444455556666'),
}));
jest.mock('../capture/homeCapture.api', () => ({
  ...jest.requireActual('../capture/homeCapture.api'),
  useHome: jest.fn(() => ({ data: undefined })),
  renameHomeLevel: jest.fn().mockResolvedValue(undefined),
  renameHomeRoom: jest.fn().mockResolvedValue(undefined),
  updateHomeSpace: jest.fn().mockResolvedValue(undefined),
  fetchReviewRoom: jest.fn(),
  saveRoomOpenings: jest.fn(),
}));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
// P3-2f7c: the editor's sheet has a GestureHandlerRootView and an animated view inside its Modal.
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

/** The last render of the review plan; the opening editor's live preview (P3-2f6b) is the canvas with `offsetDimension`. */
const reviewPlan = (mock: jest.Mock) => mock.mock.calls.filter((call) => !('offsetDimension' in (call[0] ?? {}))).at(-1);
jest.mock('../capture/homeUploader', () => ({
  ...jest.requireActual('../capture/homeUploader'),
  scheduleHomeUpload: jest.fn().mockResolvedValue(undefined),
  updateHomeLedger: jest.fn().mockResolvedValue(undefined),
  saveResumedAsNewHome: jest.fn().mockResolvedValue(undefined),
}));

// M9-2 J1: an order log of the start sequence (the options, the resume intent, the scan flag, the native call).
const mockOrder: string[] = [];
jest.mock('../capture/homeStartOptions', () => {
  const actual = jest.requireActual('../capture/homeStartOptions');
  return { ...actual, homeDetectorPlan: jest.fn((...args: unknown[]) => { mockOrder.push('plan'); return actual.homeDetectorPlan(...args); }) };
});
jest.mock('../capture/resumeIntents', () => {
  const actual = jest.requireActual('../capture/resumeIntents');
  return { ...actual, rememberResumeIntent: jest.fn(async (...args: unknown[]) => { mockOrder.push('remember'); return actual.rememberResumeIntent(...args); }) };
});
jest.mock('../capture/detectorState', () => {
  const actual = jest.requireActual('../capture/detectorState');
  return { ...actual, scanStarted: jest.fn(() => { mockOrder.push('scanStarted'); actual.scanStarted(); }), scanEnded: jest.fn(() => { mockOrder.push('scanEnded'); actual.scanEnded(); }) };
});
jest.mock('../capture/detectorConsentPurge', () => ({
  ...jest.requireActual('../capture/detectorConsentPurge'),
  sweepDetectorData: jest.fn((..._args: unknown[]) => { mockOrder.push('sweep'); return Promise.resolve(); }),
}));

const SESSION = '6f1c2a10-1111-4222-8333-444455556666';
const consent = { type: 'CAPTURE', grantedAt: '2026-10-08', withdrawnAt: null, textVersion: CAPTURE_CONSENT_TEXT_VERSION };
const me = (enabled = true, consents: unknown[] = [consent]) => ({
  data: { role: 'END_USER', entitlements: { captureEnabled: enabled }, consents }, isPending: false, isError: false, refetch: jest.fn(),
});
const wrap = (element: ReactElement) => render(
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{element}</SafeAreaProvider>,
);

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  await i18n.changeLanguage('tr');
  useSession.setState({ status: 'authenticated', principal: { id: 'owner-1', email: 'o@test.local', role: 'END_USER' } });
  (useMe as jest.Mock).mockReturnValue(me());
  jest.mocked(homeCapture.isHomeCaptureAvailable).mockReturnValue(true);
  useHomeCaptureStore.setState({ sessions: {}, consent: {}, resume: {} });
  jest.mocked(useLocalSearchParams).mockReturnValue({});
  jest.mocked(useHome).mockReturnValue({ data: undefined } as never);
  mockOrder.length = 0;
  setDetectorReadiness({ state: 'off' });
  announceSpy = jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});
afterEach(() => announceSpy.mockRestore());
afterAll(async () => { await i18n.changeLanguage('en'); });

const twoLevels = [{ id: 'up', name: '1. kat', elevation: 2.8, sortOrder: 1 }, { id: 'ground', name: 'Zemin kat', elevation: 0, sortOrder: 0 }];

describe('capture.tsx entry (§2.1)', () => {
  it('is hidden where home capture is unavailable (Android, no LiDAR, old client, flag off)', async () => {
    jest.mocked(homeCapture.isHomeCaptureAvailable).mockReturnValue(false);
    const screen = await wrap(<Capture />);
    expect(screen.getByTestId('capture-start')).toBeTruthy();
    expect(screen.queryByTestId('capture-home-start')).toBeNull();
  });
  it('uses the same consent gate as the single-room scan', async () => {
    (useMe as jest.Mock).mockReturnValue(me(true, []));
    const screen = await wrap(<Capture />);
    expect(screen.getByTestId('capture-home-start').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-home-start'));
    expect(screen.queryByTestId('capture-home-intro')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-consent'));
    expect(screen.getByTestId('capture-home-start').props.accessibilityState.disabled).toBe(false);
  });
  it('sends a user without the capture entitlement to the plans', async () => {
    (useMe as jest.Mock).mockReturnValue(me(false));
    const screen = await wrap(<Capture />);
    await fireEvent.press(screen.getByTestId('capture-home-start'));
    expect(router.push).toHaveBeenCalledWith('/plans?reason=capture');
  });
  it('opens the intro with "Evim", starts one session and opens the review', async () => {
    jest.mocked(homeCapture.startHomeCapture).mockResolvedValue({ sessionId: SESSION, rooms: 3, endReason: 'finished' });
    const screen = await wrap(<Capture />);
    await fireEvent.press(screen.getByTestId('capture-home-start'));
    expect(screen.getByText(i18n.t('capture.home.intro'))).toBeTruthy();
    expect(screen.getByTestId('capture-home-name').props.value).toBe('Evim');
    await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
    expect(homeCapture.startHomeCapture).toHaveBeenCalledWith({ ownerKey: 'owner-1', sessionId: SESSION, homeName: 'Evim' });
    expect(scheduleHomeUpload).toHaveBeenCalledWith('owner-1', SESSION);
    expect(router.replace).toHaveBeenCalledWith(`/rooms/home-review?session=${SESSION}`);
    // Current consent: nothing new to send with the rooms.
    expect(useHomeCaptureStore.getState().consent).toEqual({});
  });
  it('P3-5a: with ?resumeHome the session adds rooms to that home, says the new rooms are placed by hand, and asks for no name', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7' });
    jest.mocked(useHome).mockReturnValue({ data: { id: 'home-7', name: 'Kadıköy evi', spaces: [{}, {}, {}], levels: twoLevels } } as never);
    jest.mocked(homeCapture.startHomeCapture).mockResolvedValue({ sessionId: SESSION, rooms: 2, endReason: 'finished' });
    const screen = await wrap(<Capture />);
    expect(screen.getByTestId('capture-home-start')).toHaveTextContent(i18n.t('capture.home.resume.start'));
    await fireEvent.press(screen.getByTestId('capture-home-start'));
    expect(screen.queryByTestId('capture-home-name')).toBeNull();
    expect(screen.getByTestId('capture-home-resume-note')).toHaveTextContent(i18n.t('capture.home.resume.intro', { name: 'Kadıköy evi', count: 3 }));
    expect(screen.getByTestId('capture-home-resume-note')).toHaveTextContent(/elle yerleştirin/);
    await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
    expect(homeCapture.startHomeCapture).toHaveBeenCalledWith({ ownerKey: 'owner-1', sessionId: SESSION, homeName: 'Kadıköy evi' });
    // The uploader reads this when it builds the ledger and sends it as `homeId` with every room of the session.
    expect(useHomeCaptureStore.getState().resume).toEqual({ [SESSION]: { homeId: 'home-7', baseElevation: 0 } });
    expect(router.replace).toHaveBeenCalledWith(`/rooms/home-review?session=${SESSION}`);
  });
  it('P3-5a: the resume entry waits for the home to load', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7' });
    const screen = await wrap(<Capture />);
    expect(screen.getByTestId('capture-home-start').props.accessibilityState.disabled).toBe(true);
    expect(useHomeCaptureStore.getState().resume).toEqual({});
  });
  it('P3-5a: a failed home load shows an error with a retry, and the start button stays off until it loads', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7' });
    const refetch = jest.fn();
    jest.mocked(useHome).mockReturnValue({ data: undefined, isError: true, refetch } as never);
    const screen = await wrap(<Capture />);
    expect(screen.getByTestId('capture-home-resume-error')).toHaveTextContent(new RegExp(i18n.t('capture.home.resume.loadError')));
    expect(screen.getByTestId('capture-home-start').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-home-resume-retry'));
    expect(refetch).toHaveBeenCalled();
  });
  it('P3-5a: a cancelled resume scan drops its resume entry', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7' });
    jest.mocked(useHome).mockReturnValue({ data: { id: 'home-7', name: 'Kadıköy evi', spaces: [] } } as never);
    jest.mocked(homeCapture.startHomeCapture).mockRejectedValue(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }));
    const screen = await wrap(<Capture />);
    await fireEvent.press(screen.getByTestId('capture-home-start'));
    await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
    expect(useHomeCaptureStore.getState().resume).toEqual({});
  });
  describe('P3-5a: the level the resumed scan starts on', () => {
    const resumeHomeData = (levels = twoLevels) => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7' });
      jest.mocked(useHome).mockReturnValue({ data: { id: 'home-7', name: 'Kadıköy evi', spaces: [{}, {}, {}], levels } } as never);
      jest.mocked(homeCapture.startHomeCapture).mockResolvedValue({ sessionId: SESSION, rooms: 2, endReason: 'finished' });
    };
    const begin = async (screen: Awaited<ReturnType<typeof wrap>>) => {
      await fireEvent.press(screen.getByTestId('capture-home-start'));
      return screen;
    };
    it('lists the home’s levels lowest first plus "Yeni üst kat" and "Yeni alt kat", with the 3 m help line; the lowest is selected', async () => {
      resumeHomeData();
      const screen = await begin(await wrap(<Capture />));
      const picker = screen.getByTestId('capture-home-levels');
      const chips = within(picker).getAllByRole('button').map((chip) => chip.props.testID);
      expect(chips).toEqual(['capture-home-level-ground', 'capture-home-level-up', 'capture-home-level-new-up', 'capture-home-level-new-down']);
      expect(screen.getByTestId('capture-home-level-new-up')).toHaveTextContent('Yeni üst kat');
      expect(screen.getByTestId('capture-home-level-new-down')).toHaveTextContent('Yeni alt kat');
      expect(screen.getByTestId('capture-home-level-ground').props.accessibilityState.selected).toBe(true);
      expect(screen.getByTestId('capture-home-levels-help')).toHaveTextContent(i18n.t('capture.home.resume.levelHelp'));
    });
    it('a home with a single level still shows the picker', async () => {
      resumeHomeData([{ id: 'ground', name: 'Zemin kat', elevation: 0, sortOrder: 0 }]);
      const screen = await begin(await wrap(<Capture />));
      expect(screen.getByTestId('capture-home-level-ground')).toBeTruthy();
      expect(screen.getByTestId('capture-home-level-new-up')).toBeTruthy();
    });
    it('the level the home screen shows (?level=) is the default', async () => {
      resumeHomeData();
      jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7', level: 'up' });
      const screen = await begin(await wrap(<Capture />));
      expect(screen.getByTestId('capture-home-level-up').props.accessibilityState.selected).toBe(true);
      await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
      expect(useHomeCaptureStore.getState().resume).toEqual({ [SESSION]: { homeId: 'home-7', baseElevation: 2.8 } });
    });
    it.each([['capture-home-level-up', 2.8], ['capture-home-level-new-up', 5.8], ['capture-home-level-new-down', -3]])('choosing %s reaches the store and the stored intent (%s m) before the scan starts', async (testID, expected) => {
      resumeHomeData();
      let intentAtStart: unknown = 'not called';
      jest.mocked(homeCapture.startHomeCapture).mockImplementation(async () => {
        intentAtStart = await readResumeIntent('owner-1', SESSION);
        return { sessionId: SESSION, rooms: 2, endReason: 'finished' };
      });
      const screen = await begin(await wrap(<Capture />));
      await fireEvent.press(screen.getByTestId(testID));
      expect(screen.getByTestId(testID).props.accessibilityState.selected).toBe(true);
      await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
      expect(useHomeCaptureStore.getState().resume).toEqual({ [SESSION]: { homeId: 'home-7', baseElevation: expected } });
      expect(intentAtStart).toEqual({ homeId: 'home-7', baseElevation: expected });
    });
    it('does not start the scan when the intent cannot be stored', async () => {
      resumeHomeData();
      const set = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
      try {
        const screen = await begin(await wrap(<Capture />));
        await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
        expect(homeCapture.startHomeCapture).not.toHaveBeenCalled();
        expect(screen.getByText(i18n.t('capture.home.errors.STORAGE_FAILED'))).toBeTruthy();
      } finally {
        set.mockRestore();
      }
    });
    it('a cancelled scan drops the stored intent with the store entry', async () => {
      resumeHomeData();
      jest.mocked(homeCapture.startHomeCapture).mockRejectedValue(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }));
      const screen = await begin(await wrap(<Capture />));
      await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
      expect(useHomeCaptureStore.getState().resume).toEqual({});
      expect(await readResumeIntent('owner-1', SESSION)).toBeNull();
    });
    it('the home scan is the primary button with ?resumeHome, the single-room scan the secondary one', async () => {
      resumeHomeData();
      const screen = await wrap(<Capture />);
      const background = (element: { props: { style?: unknown } }) => (StyleSheet.flatten(element.props.style as never) as { backgroundColor?: string } | undefined)?.backgroundColor;
      expect(background(screen.getByTestId('capture-home-start'))).toBe(colors.emerald[500]);
      expect(background(screen.getByTestId('capture-start'))).toBe(colors.white);
    });
  });
  it('records a consent ticked on this screen for the scan’s first room', async () => {
    (useMe as jest.Mock).mockReturnValue(me(true, []));
    jest.mocked(homeCapture.startHomeCapture).mockResolvedValue({ sessionId: SESSION, rooms: 1, endReason: 'finished' });
    const screen = await wrap(<Capture />);
    await fireEvent.press(screen.getByTestId('capture-consent'));
    await fireEvent.press(screen.getByTestId('capture-home-start'));
    await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
    expect(useHomeCaptureStore.getState().consent).toEqual({ [SESSION]: { version: CAPTURE_CONSENT_TEXT_VERSION, at: expect.any(String) } });
  });
  it('shows a native start error in the existing error region', async () => {
    jest.mocked(homeCapture.startHomeCapture).mockRejectedValue(Object.assign(new Error('BUSY'), { code: 'BUSY' }));
    const screen = await wrap(<Capture />);
    await fireEvent.press(screen.getByTestId('capture-home-start'));
    await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); });
    await waitFor(() => expect(screen.getByText(i18n.t('capture.home.errors.BUSY'))).toBeTruthy());
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe('M9-2 J1: the home scan with the on-device detector', () => {
  const row = (type: string) => ({ type, grantedAt: '2026-11-01T00:00:00Z', withdrawnAt: null, textVersion: 1 });
  const flaggedMe = (consents: unknown[] = [consent, row('DETECTOR'), row('OBJECT_PHOTOS'), row('OBJECT_PHOTOS_GEN')]) => ({
    data: {
      role: 'END_USER', features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true },
      consentRequirements: { DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1 }, consents,
    },
    isPending: false, isError: false, refetch: jest.fn(),
  });
  const ready = () => setDetectorReadiness({ state: 'ready', version: 'm42' });
  const finished = () => jest.mocked(homeCapture.startHomeCapture).mockResolvedValue({ sessionId: SESSION, rooms: 2, endReason: 'finished' });
  const openIntro = async (screen: Awaited<ReturnType<typeof wrap>>) => { await fireEvent.press(screen.getByTestId('capture-home-start')); };
  const begin = async (screen: Awaited<ReturnType<typeof wrap>>) => { await act(async () => { await fireEvent.press(screen.getByTestId('capture-home-begin')); }); };
  const accept = async (screen: Awaited<ReturnType<typeof wrap>>) => {
    expect(screen.getByTestId('scan-notice')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('scan-notice-continue'));
    await waitFor(() => expect(homeCapture.startHomeCapture).toHaveBeenCalledTimes(1));
  };
  const options = () => jest.mocked(homeCapture.startHomeCapture).mock.calls[0]![0];

  it('shows the T4 notice first (without the photo line), starts after Anladım with the detector, mark keys and mark labels', async () => {
    (useMe as jest.Mock).mockReturnValue(flaggedMe());
    ready();
    finished();
    const screen = await wrap(<Capture />);
    await openIntro(screen);
    await begin(screen);
    const notice = within(screen.getByTestId('scan-notice'));
    expect(notice.getByText('Taramadan önce')).toBeTruthy();
    expect(notice.getByText(i18n.t('consent.legal.notice.detectorOn'))).toBeTruthy();
    expect(screen.queryByText(new RegExp(i18n.t('consent.legal.notice.photos')))).toBeNull();
    expect(homeCapture.startHomeCapture).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('scan-notice-continue'));
    // Deferred past the sheet's fade-out, as for the single-room scan.
    expect(homeCapture.startHomeCapture).not.toHaveBeenCalled();
    await waitFor(() => expect(homeCapture.startHomeCapture).toHaveBeenCalledTimes(1));
    expect(options()).toMatchObject({
      ownerKey: 'owner-1', sessionId: SESSION, homeName: 'Evim', detector: 'ane', detectorVersion: 'm42',
      detectorClasses: expect.any(String), detectorKeyLimits: expect.any(String), markKeys: expect.any(String),
      markLabels: expect.objectContaining({ addItem: 'Eşya ekle', undo: 'Geri al', markPrompt: expect.stringContaining('{name}') }),
    });
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/rooms/home-review?session=${SESSION}`));
  });
  it('the home notice speaks of the scanned rooms (plural), and cancelling it moves the screen-reader focus to "Başla" of the intro', async () => {
    (useMe as jest.Mock).mockReturnValue(flaggedMe());
    ready();
    const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
    const handle = jest.spyOn(jest.requireActual<typeof ReactNative>('react-native'), 'findNodeHandle').mockImplementation(((node: unknown) => (node as { props?: { testID?: string } } | null)?.props?.testID === 'capture-home-begin' ? 777 : 1) as never);
    try {
      const screen = await wrap(<Capture />);
      await openIntro(screen);
      await begin(screen);
      const notice = within(screen.getByTestId('scan-notice'));
      expect(notice.getByText('Taranan odalarda kimse olmasın.')).toBeTruthy();
      expect(notice.queryByText('Odada kimse olmasın.')).toBeNull();
      focus.mockClear();
      await fireEvent.press(screen.getByTestId('scan-notice-cancel'));
      await waitFor(() => expect(focus).toHaveBeenCalledWith(777));
    } finally { focus.mockRestore(); handle.mockRestore(); }
  });
  it('the single-room notice keeps its own first line', async () => {
    (useMe as jest.Mock).mockReturnValue(flaggedMe());
    ready();
    const screen = await wrap(<Capture />);
    await fireEvent.press(screen.getByTestId('capture-start'));
    expect(within(screen.getByTestId('scan-notice')).getByText('Odada kimse olmasın.')).toBeTruthy();
  });
  it('Vazgeç closes the notice and starts nothing', async () => {
    (useMe as jest.Mock).mockReturnValue(flaggedMe());
    ready();
    const screen = await wrap(<Capture />);
    await openIntro(screen);
    await begin(screen);
    await fireEvent.press(screen.getByTestId('scan-notice-cancel'));
    expect(homeCapture.startHomeCapture).not.toHaveBeenCalled();
    expect(mockOrder).not.toContain('remember');
  });
  it('shows no notice and sends no detector, mark or label key for an unflagged account (also with the DEBUG detector switch on, H2)', async () => {
    finished();
    ready();
    const screen = await wrap(<Capture />);
    await fireEvent.press(screen.getByTestId('capture-detector-gpu'));
    await openIntro(screen);
    await begin(screen);
    expect(screen.queryByTestId('scan-notice')).toBeNull();
    expect(homeCapture.startHomeCapture).toHaveBeenCalledWith({ ownerKey: 'owner-1', sessionId: SESSION, homeName: 'Evim' });
  });
  it.each([
    ['without DETECTOR + OBJECT_PHOTOS consent', () => flaggedMe([consent, row('DETECTOR')]), () => ready()],
    ['while the model readiness is off', () => flaggedMe(), () => setDetectorReadiness({ state: 'off' })],
  ])('shows no notice and sends no detector key for a flagged account %s', async (_name, account, readiness) => {
    (useMe as jest.Mock).mockReturnValue(account());
    readiness();
    finished();
    const screen = await wrap(<Capture />);
    await openIntro(screen);
    await begin(screen);
    expect(screen.queryByTestId('scan-notice')).toBeNull();
    expect(homeCapture.startHomeCapture).toHaveBeenCalledWith({ ownerKey: 'owner-1', sessionId: SESSION, homeName: 'Evim' });
  });
  it('the start order is: options, resume intent, scan flag, native call, scan flag off, sweep (H2); nothing between the intent and the native call', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7' });
    jest.mocked(useHome).mockReturnValue({ data: { id: 'home-7', name: 'Kadıköy evi', spaces: [], levels: twoLevels } } as never);
    (useMe as jest.Mock).mockReturnValue(flaggedMe());
    ready();
    jest.mocked(homeCapture.startHomeCapture).mockImplementation(async () => {
      mockOrder.push('start');
      expect(isScanRunning()).toBe(true);
      return { sessionId: SESSION, rooms: 2, endReason: 'finished' };
    });
    const screen = await wrap(<Capture />);
    mockOrder.length = 0;
    await openIntro(screen);
    await begin(screen);
    mockOrder.push('notice');
    await accept(screen);
    expect(mockOrder).toEqual(['plan', 'notice', 'plan', 'remember', 'scanStarted', 'start', 'scanEnded', 'sweep']);
    expect(isScanRunning()).toBe(false);
  });
  it('brackets the native call with the scan flag and runs the sweep once after it, also when the scan rejects', async () => {
    (useMe as jest.Mock).mockReturnValue(flaggedMe());
    ready();
    jest.mocked(homeCapture.startHomeCapture).mockRejectedValue(Object.assign(new Error('BUSY'), { code: 'BUSY' }));
    const screen = await wrap(<Capture />);
    await openIntro(screen);
    await begin(screen);
    await accept(screen);
    await waitFor(() => expect(screen.getByText(i18n.t('capture.home.errors.BUSY'))).toBeTruthy());
    expect(mockOrder.filter((entry) => entry === 'scanStarted')).toHaveLength(1);
    expect(mockOrder.slice(-2)).toEqual(['scanEnded', 'sweep']);
    expect(sweepDetectorData).toHaveBeenCalledTimes(1);
    expect(sweepDetectorData).toHaveBeenCalledWith(undefined, 'owner-1');
    expect(isScanRunning()).toBe(false);
  });
  it('a failed resume intent never raises the scan flag (nothing to lower) and starts nothing', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7' });
    jest.mocked(useHome).mockReturnValue({ data: { id: 'home-7', name: 'Kadıköy evi', spaces: [], levels: twoLevels } } as never);
    const set = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
    try {
      const screen = await wrap(<Capture />);
      await openIntro(screen);
      await begin(screen);
      expect(mockOrder).not.toContain('scanStarted');
      expect(mockOrder).not.toContain('scanEnded');
      expect(sweepDetectorData).not.toHaveBeenCalled();
      expect(homeCapture.startHomeCapture).not.toHaveBeenCalled();
    } finally { set.mockRestore(); }
  });
  it('CANCELLED forgets the resume intent and still lowers the scan flag and runs the sweep', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ resumeHome: 'home-7' });
    jest.mocked(useHome).mockReturnValue({ data: { id: 'home-7', name: 'Kadıköy evi', spaces: [], levels: twoLevels } } as never);
    (useMe as jest.Mock).mockReturnValue(flaggedMe());
    ready();
    jest.mocked(homeCapture.startHomeCapture).mockRejectedValue(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }));
    const screen = await wrap(<Capture />);
    await openIntro(screen);
    await begin(screen);
    await accept(screen);
    await waitFor(() => expect(sweepDetectorData).toHaveBeenCalledTimes(1));
    expect(await readResumeIntent('owner-1', SESSION)).toBeNull();
    expect(useHomeCaptureStore.getState().resume).toEqual({});
    expect(isScanRunning()).toBe(false);
  });
  it('leaving the screen during the 400 ms wait cancels the home start', async () => {
    (useMe as jest.Mock).mockReturnValue(flaggedMe());
    ready();
    const screen = await wrap(<Capture />);
    await openIntro(screen);
    await begin(screen);
    await fireEvent.press(screen.getByTestId('scan-notice-continue'));
    await screen.unmount();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(homeCapture.startHomeCapture).not.toHaveBeenCalled();
  });
  it('writes the capture consent once per session, before the scan', async () => {
    (useMe as jest.Mock).mockReturnValue(flaggedMe([row('DETECTOR'), row('OBJECT_PHOTOS'), row('OBJECT_PHOTOS_GEN')]));
    ready();
    const writes: unknown[] = [];
    const unsubscribe = useHomeCaptureStore.subscribe((state, previous) => { if (state.consent !== previous.consent) writes.push(state.consent); });
    jest.mocked(homeCapture.startHomeCapture).mockImplementation(async () => {
      expect(useHomeCaptureStore.getState().consent[SESSION]).toBeDefined();
      return { sessionId: SESSION, rooms: 1, endReason: 'finished' };
    });
    const screen = await wrap(<Capture />);
    await fireEvent.press(screen.getByTestId('capture-consent'));
    await openIntro(screen);
    await begin(screen);
    await accept(screen);
    unsubscribe();
    expect(writes).toHaveLength(1);
  });

  describe('the development toggle of the OFF arm (D7)', () => {
    it('is shown in development builds, on by default', async () => {
      const screen = await wrap(<Capture />);
      expect(screen.getByTestId('capture-home-detector')).toBeTruthy();
      expect(screen.getByTestId('capture-home-detector-on').props.accessibilityState.checked).toBe(true);
      expect(screen.getByTestId('capture-home-detector-off').props.accessibilityState.checked).toBe(false);
    });
    it('off omits every detector, mark and label key, shows no notice and keeps the consents and the model untouched', async () => {
      (useMe as jest.Mock).mockReturnValue(flaggedMe());
      ready();
      finished();
      const screen = await wrap(<Capture />);
      await fireEvent.press(screen.getByTestId('capture-home-detector-off'));
      await openIntro(screen);
      await begin(screen);
      expect(screen.queryByTestId('scan-notice')).toBeNull();
      expect(homeCapture.startHomeCapture).toHaveBeenCalledWith({ ownerKey: 'owner-1', sessionId: SESSION, homeName: 'Evim' });
      expect(await AsyncStorage.getItem(HOME_DETECTOR_TOGGLE_KEY)).toBe('off');
    });
    it('is read once at mount: a stored "off" starts the home scan without the detector', async () => {
      await AsyncStorage.setItem(HOME_DETECTOR_TOGGLE_KEY, 'off');
      (useMe as jest.Mock).mockReturnValue(flaggedMe());
      ready();
      finished();
      const screen = await wrap(<Capture />);
      await waitFor(() => expect(screen.getByTestId('capture-home-detector-off').props.accessibilityState.checked).toBe(true));
      await openIntro(screen);
      await begin(screen);
      expect(screen.queryByTestId('scan-notice')).toBeNull();
      expect(homeCapture.startHomeCapture).toHaveBeenCalledWith({ ownerKey: 'owner-1', sessionId: SESSION, homeName: 'Evim' });
    });
    it('turning it back on removes the stored value and the detector runs again', async () => {
      await AsyncStorage.setItem(HOME_DETECTOR_TOGGLE_KEY, 'off');
      (useMe as jest.Mock).mockReturnValue(flaggedMe());
      ready();
      finished();
      const screen = await wrap(<Capture />);
      await waitFor(() => expect(screen.getByTestId('capture-home-detector-off').props.accessibilityState.checked).toBe(true));
      await fireEvent.press(screen.getByTestId('capture-home-detector-on'));
      expect(await AsyncStorage.getItem(HOME_DETECTOR_TOGGLE_KEY)).toBeNull();
      await openIntro(screen);
      await begin(screen);
      await accept(screen);
      expect(options()).toMatchObject({ detector: 'ane' });
    });
  });

  describe('a production build (no __DEV__), owner Q3 (b)', () => {
    const dev = (globalThis as unknown as { __DEV__: boolean }).__DEV__;
    afterEach(() => { Object.defineProperty(globalThis, '__DEV__', { value: dev, configurable: true, writable: true }); });
    it('runs the home detector for a flagged, consented account, shows no dev toggle and ignores a stored "off"', async () => {
      await AsyncStorage.setItem(HOME_DETECTOR_TOGGLE_KEY, 'off');
      Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
      (useMe as jest.Mock).mockReturnValue(flaggedMe());
      ready();
      finished();
      const screen = await wrap(<Capture />);
      expect(screen.queryByTestId('capture-home-detector')).toBeNull();
      await openIntro(screen);
      await begin(screen);
      await accept(screen);
      expect(options()).toMatchObject({ detector: 'ane', markKeys: expect.any(String) });
    });
    it('sends nothing for an unflagged account', async () => {
      Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
      finished();
      ready();
      const screen = await wrap(<Capture />);
      await openIntro(screen);
      await begin(screen);
      expect(homeCapture.startHomeCapture).toHaveBeenCalledWith({ ownerKey: 'owner-1', sessionId: SESSION, homeName: 'Evim' });
    });
  });
});

describe('capture.tsx from a web link (P3-2i)', () => {
  let focus: jest.SpyInstance;
  let handle: jest.SpyInstance;
  let startRoom: jest.SpyInstance;
  beforeEach(() => {
    focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
    handle = jest.spyOn(jest.requireActual<typeof ReactNative>('react-native'), 'findNodeHandle').mockReturnValue(321);
    startRoom = jest.spyOn(roomCapture, 'startCapture');
  });
  afterEach(() => {
    focus.mockRestore(); handle.mockRestore(); startRoom.mockRestore();
    jest.mocked(useLocalSearchParams).mockReturnValue({});
  });
  const background = (element: { props: { style?: unknown } }) => (StyleSheet.flatten(element.props.style as never) as { backgroundColor?: string } | undefined)?.backgroundColor;

  it.each([['home'], [['home', 'room']], [' home ']])('mode=%j points at "Evi tara" without starting a scan', async (mode) => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ mode });
    const screen = await wrap(<Capture />);
    expect(background(screen.getByTestId('capture-home-start'))).toBe(colors.emerald[500]);
    expect(background(screen.getByTestId('capture-start'))).toBe(colors.white);
    await waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
    expect(focus).toHaveBeenCalledWith(321);
    expect(screen.queryByTestId('capture-home-intro')).toBeNull();
    expect(startRoom).not.toHaveBeenCalled();
    expect(homeCapture.startHomeCapture).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });
  it('without consent keeps the home cue and targets the consent box first', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ mode: 'home' });
    (useMe as jest.Mock).mockReturnValue(me(true, []));
    const screen = await wrap(<Capture />);
    await waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
    expect(handle.mock.calls.at(-1)?.[0]).toBeTruthy();
    // Primary while disabled: the filled variant greys out instead of the white outline.
    expect(background(screen.getByTestId('capture-home-start'))).toBe(colors.ink[100]);
    expect(screen.getByTestId('capture-home-start').props.accessibilityState.disabled).toBe(true);
    expect(homeCapture.startHomeCapture).not.toHaveBeenCalled();
  });
  it.each([[undefined], ['room'], ['Home'], ['homes']])('mode=%j keeps the room scan as the main action', async (mode) => {
    jest.mocked(useLocalSearchParams).mockReturnValue(mode === undefined ? {} : { mode });
    const screen = await wrap(<Capture />);
    expect(background(screen.getByTestId('capture-start'))).toBe(colors.emerald[500]);
    expect(background(screen.getByTestId('capture-home-start'))).toBe(colors.white);
    expect(focus).not.toHaveBeenCalled();
  });
  it('mode=home changes nothing where home capture is unavailable', async () => {
    jest.mocked(homeCapture.isHomeCaptureAvailable).mockReturnValue(false);
    jest.mocked(useLocalSearchParams).mockReturnValue({ mode: 'home' });
    const screen = await wrap(<Capture />);
    expect(screen.queryByTestId('capture-home-start')).toBeNull();
    expect(background(screen.getByTestId('capture-start'))).toBe(colors.emerald[500]);
    expect(focus).not.toHaveBeenCalled();
  });
});

const KEYS = ['0a6c1a3e-0000-4000-8000-000000000000', '1b6c1a3e-0000-4000-8000-000000000001', '2c6c1a3e-0000-4000-8000-000000000002', '3d6c1a3e-0000-4000-8000-000000000003'];
const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const home = {
  id: 'home-1', name: 'Evim', customName: 'Evim', createdAt: '', updatedAt: '',
  levels: [{ id: 'up', name: '1. kat', elevation: 3, sortOrder: 1 }, { id: 'ground', name: 'Zemin kat', elevation: 0, sortOrder: 0 }],
  spaces: [
    { id: 's0', kind: 'ROOM', roomType: 'LIVING', levelId: 'ground', x: 0, z: 0, rotationY: 0, elevation: 0, room: { id: 'r0', name: 'Salon', ceilingHeight: 2.7, floorPolygon: square, openings: [], structureOpenings: [], structures: [], invalid: false } },
    { id: 's1', kind: 'ROOM', roomType: 'KITCHEN', levelId: 'ground', x: 0.5, z: 0, rotationY: 0, elevation: 0, room: { id: 'r1', name: 'Mutfak', ceilingHeight: 2.7, floorPolygon: square, openings: [], structureOpenings: [], structures: [], invalid: false } },
    { id: 's2', kind: 'ROOM', roomType: 'BEDROOM', levelId: 'up', x: 0, z: 0, rotationY: 0, elevation: 0, room: { id: 'r2', name: 'Yatak odası', ceilingHeight: 2.7, floorPolygon: square, openings: [], structureOpenings: [], structures: [], invalid: false } },
  ],
  connections: [{ id: 'c1', kind: 'DOOR', source: 'CAPTURE', spaceAId: 's0', spaceBId: 's1', openingAId: 'a', openingBId: 'b', params: null, stale: false }],
};
function view(overrides: Partial<HomeSessionView> = {}, ledger: Partial<HomeCaptureLedger> = {}): HomeSessionView {
  return {
    ownerKey: 'owner-1', sessionId: SESSION, paused: null, retrying: false, running: false, skipped: 0,
    entry: { sessionId: SESSION, startedAt: '', homeName: 'Evim', end: { reason: 'finished', at: '' }, rooms: 4, pendingRooms: 1, removedRooms: 0, uploadedRooms: 3, layoutRevision: 4, hasLedger: true, active: false },
    session: { version: 1, sessionId: SESSION, startedAt: '', homeName: 'Evim', end: { reason: 'finished', at: '' } },
    layout: { version: 1, revision: 4, ok: true, datumY: 0, anchor: 0, stories: [{ story: 0, floorY: 0 }, { story: 1, floorY: 3 }], rooms: [
      { index: 0, placement: { yaw: 0, x: 0, z: 0, floorY: 0 }, story: 0, rms: 0, estimated: false },
      { index: 1, placement: { yaw: 0, x: 0.5, z: 0, floorY: 0 }, story: 0, rms: 0.4, estimated: true },
      { index: 2, placement: { yaw: 0, x: 0, z: 0, floorY: 0.1 }, story: 1, rms: 0, estimated: false },
      { index: 3, placement: null, story: null, rms: null, estimated: false },
    ] },
    ledger: {
      version: 1, sessionId: SESSION, homeId: 'home-1', homeName: 'Evim', layout: { sentRevision: 4, dirty: false },
      rooms: {
        0: { captureKey: KEYS[0]!, state: 'saved', roomId: 'r0', spaceId: 's0', chip: 'living' },
        1: { captureKey: KEYS[1]!, state: 'saved', roomId: 'r1', spaceId: 's1', chip: 'kitchen' },
        2: { captureKey: KEYS[2]!, state: 'saved', roomId: 'r2', spaceId: 's2', chip: 'bedroom', storyHint: 1 },
        3: { captureKey: KEYS[3]!, state: 'failed', error: 'TOO_COMPLEX', chip: null },
      },
      ...ledger,
    },
    ...overrides,
  };
}

describe('home-review (§2.4)', () => {
  beforeEach(() => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    jest.mocked(useHome).mockReturnValue({ data: home } as never);
  });
  it('groups rooms by level (lowest first) with states and badges', async () => {
    const model = buildReviewModel(view(), home as never, (index) => `Oda ${index + 1}`);
    expect(model.levels.map((level) => [level.name, level.rooms.map((room) => room.name)])).toEqual([
      ['Zemin kat', ['Salon', 'Mutfak']], ['1. kat', ['Yatak odası']],
    ]);
    const [salon, kitchen] = model.levels[0]!.rooms;
    expect(salon!.badges).toEqual(['duplicate']);
    expect(kitchen!.badges).toEqual(['estimated', 'duplicate']);
    // "Kat değiştir" said +1 but the structure put room 2 on (almost) the same floor as room 1.
    expect(model.levels[1]!.rooms[0]!.badges).toEqual(['story']);
    expect(model.waiting).toEqual([expect.objectContaining({ index: 3, state: 'failed', badges: ['unplaced'], name: 'Oda 4' })]);
    expect(model.doorLinks).toBe(1);
    expect(model.unlocked).toBe(true);
    expect(salon!.area).toBe(12);
  });
  it('renders the review with accessible rows and the door-link footer', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    expect(scheduleHomeUpload).toHaveBeenCalledWith('owner-1', SESSION, { force: true });
    expect(screen.getByTestId('home-review-level-ground')).toBeTruthy();
    expect(screen.getByTestId('home-review-badge-1-estimated').props.children).toBe('Yerleşim tahmini');
    expect(screen.getByTestId('home-review-badge-0-duplicate').props.children).toBe('Olası tekrar');
    expect(screen.getByTestId('home-review-badge-3-unplaced').props.children).toBe('Yerleşim bulunamadı');
    expect(screen.getByTestId('home-review-state-3').props.children).toBe('Kaydedilemedi');
    expect(screen.getByLabelText('Salon, Salon, 12 m², Kaydedildi, Olası tekrar, Aynı odayı iki kez taramış olabilirsin; fazlasını silebilirsin.')).toBeTruthy();
    expect(screen.getByText('1 kapı bağlantısı (taramadan)')).toBeTruthy();
    expect(screen.getByTestId('home-review-doors-note').props.children).toBe('Burada eklediğin kapılar henüz bağlantı oluşturmaz.');
    expect(screen.getByText(i18n.t('capture.home.review.failedHint'))).toBeTruthy();
    expect(screen.queryByTestId('home-review-interrupted')).toBeNull();
  });
  it('keeps edits locked until the final layout is acknowledged (R4)', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({}, { layout: { sentRevision: 3, dirty: false } }) } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-locked')).toBeTruthy();
    expect(screen.queryByTestId('home-review-edit-0')).toBeNull();
    expect(screen.queryByTestId('home-review-level-rename-ground')).toBeNull();
  });
  it('changes chip and level, renames a level and deletes a room once unlocked', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    await fireEvent.press(screen.getByTestId('home-review-edit-0'));
    await fireEvent.press(screen.getByTestId('home-review-chip-0-dining'));
    await fireEvent.press(screen.getByTestId('home-review-level-choice-0-up'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-save-0')); });
    expect(updateHomeSpace).toHaveBeenCalledWith('home-1', 's0', { kind: 'ROOM', roomType: 'DINING', levelId: 'up' });
    expect(announceSpy).toHaveBeenCalledWith('Salon kaydedildi');

    await fireEvent.press(screen.getByTestId('home-review-level-rename-ground'));
    await fireEvent.changeText(screen.getByTestId('home-review-level-name-ground'), 'Giriş');
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-level-save-ground')); });
    expect(renameHomeLevel).toHaveBeenCalledWith('home-1', 'ground', 'Giriş');

    await fireEvent.press(screen.getByTestId('home-review-edit-2'));
    await fireEvent.press(screen.getByTestId('home-review-delete-2'));
    expect(deleteRoom).not.toHaveBeenCalled();
    // The confirmation is the app's modal pattern (accessibilityViewIsModal), and the save button keeps no spinner.
    expect(screen.getByTestId('home-review-confirm-text').props.children).toBe(i18n.t('capture.home.review.deleteConfirm', { name: 'Yatak odası' }));
    expect(screen.getByTestId('home-review-save-2').props.accessibilityState.busy).toBe(false);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-confirm')); });
    expect(deleteRoom).toHaveBeenCalledWith('r2');
    expect(updateHomeLedger).toHaveBeenCalled();
    expect(announceSpy).toHaveBeenCalledWith('Yatak odası silindi');
  });
  it('offers "Planınızı yükseltin" when the quota paused the uploads (D1)', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({ paused: 'quota' }) } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByText(i18n.t('capture.home.review.paused.quota'))).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-review-upgrade'));
    expect(router.push).toHaveBeenCalledWith('/plans?reason=quota');
  });
  it('names the per-home room cap and offers a retry when HOME_LIMIT for rooms paused the uploads', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({ paused: 'rooms', pausedLimit: 30 }) } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByText(i18n.t('capture.home.review.paused.rooms', { limit: 30 }))).toBeTruthy();
    expect(i18n.t('capture.home.review.paused.rooms', { limit: 30 })).toContain('en çok 30 oda');
    expect(screen.getByTestId('home-review-paused-retry')).toBeTruthy();
    expect(screen.queryByTestId('home-review-upgrade')).toBeNull();
  });
  describe('P3-5a: a resumed session in the review', () => {
    const resumed = (resume: object, rooms: object = {}) => view({}, {
      resume: resume as never,
      rooms: {
        0: { captureKey: KEYS[0]!, state: 'saved', roomId: 'r0', spaceId: 's0', chip: 'living' },
        1: { captureKey: KEYS[1]!, state: 'saved', roomId: 'r1', spaceId: 's1', chip: 'kitchen' },
        ...rooms,
      } as never,
    });
    it('shows no level note when the base level is known, and says plainly "lowest floor" for an older ledger', async () => {
      useHomeCaptureStore.setState({ sessions: { [SESSION]: resumed({ homeId: 'home-1', baseElevation: 2.8 }) } });
      const known = await wrap(<HomeReview />);
      expect(known.queryByTestId('home-review-level-unknown')).toBeNull();
      await known.unmount();
      useHomeCaptureStore.setState({ sessions: { [SESSION]: resumed({ homeId: 'home-1' }) } });
      const old = await wrap(<HomeReview />);
      expect(old.getByTestId('home-review-level-unknown')).toHaveTextContent('Bu odalar evin en alt katına eklendi.');
      expect(i18n.t('capture.home.review.levelUnknown')).not.toMatch(/yerleşim modunda/);
    });
    it('a resumed room shows the unplaced state with the text that says where to place it', async () => {
      useHomeCaptureStore.setState({ sessions: { [SESSION]: resumed({ homeId: 'home-1', baseElevation: 0 }) } });
      const screen = await wrap(<HomeReview />);
      expect(screen.getByTestId('home-review-badge-hint-0-unplaced')).toHaveTextContent(i18n.t('capture.home.review.badgeHints.unplacedResumed'));
      expect(screen.getByTestId('home-review-badge-hint-0-unplaced')).toHaveTextContent('Yerleştirilmedi: evin planında yerine koyun');
      expect(screen.queryByTestId('home-review-badge-0-duplicate')).toBeNull();
    });
    it('a deleted home asks "save as a new home?" and does nothing until the user taps', async () => {
      const gone = resumed({ homeId: 'home-1', baseElevation: 0, homeGone: true }, {
        0: { captureKey: KEYS[0]!, state: 'failed', error: 'HOME_NOT_FOUND', chip: 'living' },
        1: { captureKey: KEYS[1]!, state: 'failed', error: 'HOME_NOT_FOUND', chip: 'kitchen' },
      });
      useHomeCaptureStore.setState({ sessions: { [SESSION]: gone } });
      const screen = await wrap(<HomeReview />);
      expect(within(screen.getByTestId('home-review-home-gone')).getByText(i18n.t('capture.home.review.homeGone.question'))).toBeTruthy();
      expect(i18n.t('capture.home.review.homeGone.question')).toBe('Ev silinmiş; yeni ev olarak kaydedilsin mi?');
      expect(screen.getByTestId('home-review-home-gone-new')).toHaveTextContent('Yeni ev olarak kaydet');
      expect(screen.queryByTestId('home-review-retry-0')).toBeNull();
      expect(saveResumedAsNewHome).not.toHaveBeenCalled();
      expect(updateHomeLedger).not.toHaveBeenCalled();
      await act(async () => { await fireEvent.press(screen.getByTestId('home-review-home-gone-new')); });
      expect(saveResumedAsNewHome).toHaveBeenCalledWith('owner-1', SESSION);
    });
    it('"Vazgeç" leaves the review without touching the ledger (the scan files stay)', async () => {
      const gone = resumed({ homeId: 'home-1', baseElevation: 0, homeGone: true }, { 0: { captureKey: KEYS[0]!, state: 'failed', error: 'HOME_NOT_FOUND', chip: 'living' } });
      useHomeCaptureStore.setState({ sessions: { [SESSION]: gone } });
      const screen = await wrap(<HomeReview />);
      await fireEvent.press(screen.getByTestId('home-review-home-gone-cancel'));
      expect(saveResumedAsNewHome).not.toHaveBeenCalled();
      expect(updateHomeLedger).not.toHaveBeenCalled();
      expect(router.replace).toHaveBeenCalledWith('/rooms');
    });
    it('a normal session shows no deleted-home card', async () => {
      useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
      const screen = await wrap(<HomeReview />);
      expect(screen.queryByTestId('home-review-home-gone')).toBeNull();
    });
  });
  it('explains an early end and retries or dismisses a failed room', async () => {
    const stopped = view({ session: { version: 1, sessionId: SESSION, startedAt: '', homeName: 'Evim', end: { reason: 'background', at: '' } } });
    useHomeCaptureStore.setState({ sessions: { [SESSION]: stopped } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-interrupted')).toBeTruthy();
    // The count is the rooms saved (3), not every row.
    expect(screen.getByText(i18n.t('capture.home.review.interrupted', { count: 3 }))).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-retry-3')); });
    const change = jest.mocked(updateHomeLedger).mock.calls[0]![2];
    const ledger = view().ledger;
    change(ledger);
    expect(ledger.rooms[3]).toMatchObject({ state: 'pending' });
    expect(ledger.rooms[3]!.error).toBeUndefined();
  });
  it('"Bitti" marks the scan reviewed and goes to the room list', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-done')); });
    const change = jest.mocked(updateHomeLedger).mock.calls[0]![2];
    const ledger = view().ledger;
    change(ledger);
    expect(ledger.reviewed).toBe(true);
    expect(router.replace).toHaveBeenCalledWith('/rooms');
  });
  it('says so when the scan is no longer on the phone', async () => {
    const screen = await wrap(<HomeReview />);
    await waitFor(() => expect(screen.getByTestId('home-review-missing')).toBeTruthy());
  });
});

describe('home-review: review fixes', () => {
  beforeEach(() => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    jest.mocked(useHome).mockReturnValue({ data: home } as never);
  });
  it('shows a hint line under every badge, inside the row label', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-badge-hint-3-unplaced').props.children).toBe('Planda yeri bulunamadı; oda kaydedildi.');
    expect(screen.getByTestId('home-review-badge-hint-1-estimated').props.children).toBe('Konumu yaklaşık; kontrol et.');
    expect(screen.getByTestId('home-review-badge-hint-0-duplicate').props.children).toBe('Aynı odayı iki kez taramış olabilirsin; fazlasını silebilirsin.');
    expect(screen.getByTestId('home-review-badge-hint-2-story').props.children).toBe("Kat belirsiz; Düzenle'den doğru katı seç.");
  });
  it('M9-2: says how many of the person\'s own marks the build fallback could not save (ledger note), and only then', async () => {
    const base = view();
    base.ledger.rooms[0] = { ...base.ledger.rooms[0]!, detections: { included: 0, reason: 'BUILD_ERROR', manualDropped: 2 } };
    base.ledger.rooms[1] = { ...base.ledger.rooms[1]!, detections: { included: 0, reason: 'BUILD_ERROR' } };
    base.ledger.rooms[2] = { ...base.ledger.rooms[2]!, detections: { included: 0, reason: 'API_400', manualDropped: 1 } };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: base } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-marks-dropped-0').props.children).toBe('2 işaretlediğin eşya kaydedilemedi.');
    expect(screen.queryByTestId('home-review-marks-dropped-1')).toBeNull();
    expect(screen.queryByTestId('home-review-marks-dropped-2')).toBeNull();
    await i18n.changeLanguage('en');
    const english = await wrap(<HomeReview />);
    expect(english.getAllByTestId('home-review-marks-dropped-0').at(-1)!.props.children).toBe('2 items you marked could not be saved.');
    await i18n.changeLanguage('tr');
  });
  it('confirms "Listeden kaldır" in a modal that says the scan leaves the phone', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    await fireEvent.press(screen.getByTestId('home-review-dismiss-3'));
    expect(updateHomeLedger).not.toHaveBeenCalled();
    expect(screen.getByTestId('home-review-confirm-text').props.children).toContain('telefondan silinecek');
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-confirm')); });
    const ledger = view().ledger;
    jest.mocked(updateHomeLedger).mock.calls[0]![2](ledger);
    expect(ledger.rooms[3]!.dismissed).toBe(true);
  });
  it('hides "Tekrar dene" for 409 CAPTURE_KEY_CONFLICT and explains it', async () => {
    const base = view();
    base.ledger.rooms[3] = { ...base.ledger.rooms[3]!, error: 'CAPTURE_KEY_CONFLICT' };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: base } });
    const screen = await wrap(<HomeReview />);
    expect(screen.queryByTestId('home-review-retry-3')).toBeNull();
    expect(screen.getByTestId('home-review-dismiss-3')).toBeTruthy();
    expect(screen.getByText(i18n.t('capture.home.review.conflictHint'))).toBeTruthy();
  });
  it('E22c: a room held back by conflicting scanned openings lists them, leaves the chosen one out and retries', async () => {
    const base = view();
    base.ledger.rooms[3] = { ...base.ledger.rooms[3]!, error: 'OPENING_CONFLICT',
      openingConflicts: [{ index: 0, type: 'DOOR', width: 0.9, height: 2.1 }, { index: 2, type: 'WINDOW', width: 1.2, height: 1.2 }] };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: base } });
    const screen = await wrap(<HomeReview />);
    expect(screen.queryByTestId('home-review-retry-3')).toBeNull();
    expect(screen.getByTestId('home-review-conflicts-3')).toBeTruthy();
    expect(screen.getByTestId('home-review-conflict-apply-3').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('home-review-conflict-3-2'));
    expect(screen.getByTestId('home-review-conflict-3-2').props.accessibilityState.checked).toBe(true);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-conflict-apply-3')); });
    const ledger = view().ledger;
    ledger.rooms[3] = { ...ledger.rooms[3]!, error: 'OPENING_CONFLICT', openingConflicts: [] };
    jest.mocked(updateHomeLedger).mock.calls[0]![2](ledger);
    expect(ledger.rooms[3]).toMatchObject({ state: 'pending', excludedOpenings: [2] });
    expect(ledger.rooms[3]!.error).toBeUndefined();
    expect(ledger.rooms[3]).not.toHaveProperty('openingConflicts');
  });
  it('E22c: a conflict that names no scanned entry lists every scanned opening, shows the reason and can be tried anyway', async () => {
    const base = view();
    base.ledger.rooms[3] = { ...base.ledger.rooms[3]!, error: 'OPENING_CONFLICT', openingConflictsAll: true, openingConflictReasons: ['OVERLAP', 'bogus'],
      openingConflicts: [{ index: 0, type: 'DOOR', width: 0.9, height: 2.1 }, { index: 1, type: 'DOOR', width: 0.8, height: 2 }] };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: base } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-conflict-reasons-3')).toHaveTextContent(i18n.t('capture.openings.reasons.OVERLAP'));
    expect(screen.getByText(i18n.t('capture.home.review.conflictAllOpenings'))).toBeTruthy();
    expect(screen.getByTestId('home-review-conflict-3-0')).toBeTruthy();
    expect(screen.getByTestId('home-review-conflict-3-1')).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-conflict-anyway-3')); });
    const ledger = view().ledger;
    ledger.rooms[3] = { ...ledger.rooms[3]!, error: 'OPENING_CONFLICT', openingConflictsAll: true, openingConflicts: [] };
    jest.mocked(updateHomeLedger).mock.calls.at(-1)![2](ledger);
    expect(ledger.rooms[3]).toMatchObject({ state: 'pending', excludedOpenings: [] });
    expect(ledger.rooms[3]).not.toHaveProperty('openingConflictsAll');
  });
  it('a PUT that failed for good at the final revision unlocks edits, shows the error and retries', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({}, { layout: { sentRevision: 3, errorRevision: 4, error: 'HOME_LIMIT', dirty: false } }) } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-layout-error')).toBeTruthy();
    expect(screen.getByText(i18n.t('capture.home.review.layoutLimit'))).toBeTruthy();
    expect(screen.queryByTestId('home-review-locked')).toBeNull();
    expect(screen.getByTestId('home-review-edit-0')).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-layout-retry')); });
    const ledger = view({}, { layout: { sentRevision: 3, errorRevision: 4, error: 'HOME_LIMIT' } }).ledger;
    jest.mocked(updateHomeLedger).mock.calls[0]![2](ledger);
    expect(ledger.layout).toMatchObject({ errorRevision: null, dirty: true });
    expect(ledger.layout.error).toBeUndefined();
  });
  it('shows the waiting note under "Bitti" while rooms wait, and hides 0 floors', async () => {
    const waiting = view();
    waiting.ledger.rooms[3] = { ...waiting.ledger.rooms[3]!, state: 'pending' };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: waiting } });
    jest.mocked(useHome).mockReturnValue({ data: undefined } as never);
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-waiting-note').props.children).toBe(i18n.t('capture.home.review.waitingNote'));
    expect(screen.getByTestId('home-review-summary').props.children).toBe('Evim · 4 oda');
  });
  it('uses English plurals', async () => {
    await i18n.changeLanguage('en');
    expect(i18n.t('capture.home.review.doorLinks', { count: 1 })).toBe('1 door link (from the scan)');
    expect(i18n.t('capture.home.review.doorLinks', { count: 2 })).toBe('2 door links (from the scan)');
    expect(i18n.t('capture.home.review.doorLinksNote')).toBe("Doors you add here don't create links yet.");
    expect(i18n.t('capture.home.review.summaryRooms', { count: 1 })).toBe('1 room');
    expect(i18n.t('capture.home.review.interrupted', { count: 1 })).toContain('1 room was saved');
    await i18n.changeLanguage('tr');
  });
  it('keeps the consent text behind "Ayrıntılar" and records the acceptance time', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({ paused: 'consent' }) } });
    const screen = await wrap(<HomeReview />);
    expect(screen.queryByTestId('home-review-consent-body')).toBeNull();
    await fireEvent.press(screen.getByTestId('home-review-consent-details'));
    expect(screen.getByTestId('home-review-consent-body')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-review-consent'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-consent-continue')); });
    const ledger = view().ledger;
    jest.mocked(updateHomeLedger).mock.calls[0]![2](ledger);
    expect(ledger).toMatchObject({ consentVersion: CAPTURE_CONSENT_TEXT_VERSION, consentAcceptedAt: expect.any(String), consentRecorded: false });
  });
  it('announces the totals once the queue drains', async () => {
    const waiting = view();
    waiting.ledger.rooms[3] = { ...waiting.ledger.rooms[3]!, state: 'pending' };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: waiting } });
    const screen = await wrap(<HomeReview />);
    expect(announceSpy).not.toHaveBeenCalled();
    const done = view();
    done.ledger.rooms[3] = { ...done.ledger.rooms[3]!, state: 'saved', roomId: 'r9', spaceId: 's9' };
    await act(async () => { useHomeCaptureStore.setState({ sessions: { [SESSION]: done } }); });
    expect(announceSpy).toHaveBeenCalledWith('Tüm odalar kaydedildi');
    await screen.unmount();
  });
});

describe('home-review: openings sheet (P3-2f §5.4)', () => {
  const door = { id: 'a', type: 'DOOR', wallIndex: 0, offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' };
  const glazing = { id: 'w', type: 'WINDOW', wallIndex: 1, offset: 0.5, width: 1.6, height: 1.2, sillHeight: 0.9, swing: 'NONE', captureConfidence: 'low' };
  const withOpenings = { ...home, spaces: home.spaces.map((space) => space.id === 's0' ? { ...space, room: { ...space.room, openings: [door, glazing] } } : space) };
  const room = (openings: unknown[] = [door, glazing], updatedAt = '2026-10-31T10:00:00.000Z') => ({
    id: 'r0', name: 'Salon', updatedAt,
    document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: square, ceilingHeight: 2.7, openings, capturedObjects: [] },
  });
  beforeEach(() => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    jest.mocked(useHome).mockReturnValue({ data: withOpenings } as never);
    jest.mocked(fetchReviewRoom).mockResolvedValue(room() as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(room([door, { ...glazing, kind: 'FIXED_GLAZING' }], '2026-10-31T10:05:00.000Z') as never);
  });
  const openSheet = async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-openings-0')); });
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    return screen;
  };
  const setKind = async (screen: Awaited<ReturnType<typeof wrap>>, index: number, kind: string) => {
    await fireEvent.press(screen.getByTestId(`capture-opening-${index}`));
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    await fireEvent.press(screen.getByTestId(`capture-opening-kind-option-${kind}`));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
  };

  it('counts the openings and the flagged ones; connected ids come from live connections only', () => {
    const model = buildReviewModel(view(), withOpenings as never, (index) => `Oda ${index + 1}`);
    expect(model.levels[0]!.rooms[0]).toMatchObject({ openings: 2, openingsToCheck: 1 });
    expect(connectedOpeningIds(withOpenings as never, 's0')).toEqual(['a']);
    expect(connectedOpeningIds(withOpenings as never, 's1')).toEqual(['b']);
    expect(connectedOpeningIds({ connections: [{ ...home.connections[0]!, stale: true }] } as never, 's0')).toEqual([]);
  });
  it('is hidden before the final layout is acknowledged', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({}, { layout: { sentRevision: 3, dirty: false } }) } });
    const screen = await wrap(<HomeReview />);
    expect(screen.queryByTestId('home-review-openings-0')).toBeNull();
  });
  it('shows the count and the openings to check on the room card', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-openings-0').props.accessibilityLabel).toBe('Açıklıklar (2), Salon, 1 açıklık kontrol bekliyor');
    expect(screen.getByTestId('home-review-openings-check-0', { includeHiddenElements: true }).props.children).toBe('1 açıklık kontrol bekliyor');
  });
  it('saves all openings with ids and baseUpdatedAt, then announces "Açıklıklar kaydedildi"', async () => {
    const screen = await openSheet();
    expect(fetchReviewRoom).toHaveBeenCalledWith('r0');
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    await setKind(screen, 1, 'FIXED_GLAZING');
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(saveRoomOpenings).toHaveBeenCalledWith('home-1', 'r0', [
      { id: 'a', type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE' },
      { id: 'w', type: 'WINDOW', wallIndex: 1, width: 1.6, height: 1.2, sillHeight: 0.9, offset: 0.5, swing: 'NONE', kind: 'FIXED_GLAZING' },
    ], '2026-10-31T10:00:00.000Z');
    expect(screen.getByTestId('capture-openings-status').props).toMatchObject({ accessibilityLiveRegion: 'polite', children: 'Açıklıklar kaydedildi' });
    // The saved state is the new base: nothing left to save, and the next save is guarded by the new updatedAt.
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    await setKind(screen, 0, 'SLIDING_DOOR');
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(jest.mocked(saveRoomOpenings).mock.calls[1]![3]).toBe('2026-10-31T10:05:00.000Z');
  });
  it('reloads the room on 409 and says so', async () => {
    jest.mocked(saveRoomOpenings).mockRejectedValueOnce(new ApiError(409, 'ROOM_CHANGED', 'The room changed.'));
    const screen = await openSheet();
    await setKind(screen, 1, 'FIXED_GLAZING');
    jest.mocked(fetchReviewRoom).mockResolvedValueOnce(room([door, { ...glazing, width: 1.2 }], '2026-10-31T11:00:00.000Z') as never);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(fetchReviewRoom).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('home-openings-error').props.children).toBe(i18n.t('capture.home.review.openingsConflict'));
    expect(screen.getByTestId('capture-opening-1').props.accessibilityLabel).toContain('1,20');
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
  });
  it('maps a 400 OPENING_* error to its reason text', async () => {
    jest.mocked(saveRoomOpenings).mockRejectedValueOnce(new ApiError(400, 'OPENING_OVERLAP', 'overlap'));
    const screen = await openSheet();
    await setKind(screen, 1, 'FIXED_GLAZING');
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(screen.getByTestId('home-openings-error').props.children).toBe(i18n.t('capture.openings.reasons.OVERLAP'));
  });
  it('a linked door cannot become a window kind', async () => {
    const screen = await openSheet();
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    expect(screen.getByTestId('capture-opening-connected').props.children).toBe('Bu kapı başka bir odaya bağlı.');
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    expect(screen.getByTestId('capture-opening-kind-option-WINDOW').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-opening-kind-option-WINDOW'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(jest.mocked(saveRoomOpenings).mock.calls[0]![2][0]).toMatchObject({ id: 'a', type: 'DOOR', kind: 'DOOR' });
    // The window is not linked: its kinds stay open.
    await fireEvent.press(screen.getByTestId('capture-opening-1'));
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    expect(screen.getByTestId('capture-opening-kind-option-PASSAGE').props.accessibilityState.disabled).toBeFalsy();
  });
  it('asks before hiding a linked door and before leaving with unsaved changes (native confirm)', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      const screen = await openSheet();
      await fireEvent.press(screen.getByTestId('capture-opening-0'));
      await fireEvent.press(screen.getByTestId('capture-opening-hide'));
      expect(screen.getByTestId('capture-opening-hide-connected').props.children).toBe('Bu kapı başka bir odaya bağlı. Gizlersen bağlantı kopar.');
      await fireEvent.press(screen.getByTestId('capture-opening-hide-confirm'));
      expect(screen.queryByTestId('capture-opening-1')).toBeNull();
      await fireEvent.press(screen.getByTestId('home-openings-close'));
      expect(alert).toHaveBeenCalledWith('Değişiklikler kaydedilmedi. Çıkılsın mı?', undefined, [
        expect.objectContaining({ text: 'Vazgeç', style: 'cancel' }), expect.objectContaining({ text: 'Çık', style: 'destructive' }),
      ]);
      expect(screen.getByTestId('home-openings-sheet')).toBeTruthy();
      await act(async () => { alert.mock.calls[0]![2]![1]!.onPress!(); });
      expect(screen.queryByTestId('home-openings-sheet')).toBeNull();
      expect(saveRoomOpenings).not.toHaveBeenCalled();
    } finally {
      alert.mockRestore();
    }
  });
  it('confirming the shown kind is not "Düzenlendi" but can be saved', async () => {
    const screen = await openSheet();
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(screen.queryByText('Düzenlendi')).toBeNull();
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(false);
  });
  it('sends an added opening without id or captureConfidence', async () => {
    const screen = await openSheet();
    await fireEvent.press(screen.getByTestId('capture-opening-add'));
    await fireEvent.press(screen.getByTestId('capture-opening-add-wall-2'));
    // P3-2f7f: a wall picked from the list starts mark mode once the screen reader is known to be off.
    expect((await screen.findByTestId('capture-opening-mark-prompt')).props.children).toBe('Açıklığın başladığı noktaya dokun.');
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(screen.getByText('Düzenlendi')).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const body = jest.mocked(saveRoomOpenings).mock.calls[0]![2];
    expect(body.map((opening) => opening.id)).toEqual(['a', 'w', undefined]);
    expect(body[2]).toEqual({ type: 'DOOR', kind: 'DOOR', wallIndex: 2, width: 0.9, height: 2.1, sillHeight: 0, offset: expect.any(Number), swing: 'NONE' });
    expect(body.some((opening) => 'captureConfidence' in opening)).toBe(false);
  });
  it('a merge keeps the linked id and warns when the link may move', async () => {
    const narrow = { id: 'n', type: 'WINDOW', wallIndex: 0, offset: 1.5, width: 0.6, height: 1.2, sillHeight: 0.9, swing: 'NONE' };
    jest.mocked(fetchReviewRoom).mockResolvedValue(room([door, narrow, glazing]) as never);
    const screen = await openSheet();
    await fireEvent.press(screen.getByTestId('capture-opening-1'));
    expect(screen.getByTestId('capture-opening-merge-0-moved', { includeHiddenElements: true }).props.children)
      .toBe('Bu açıklık başka bir odaya bağlı; yerini değiştirirsen bağlantı kopabilir.');
    await fireEvent.press(screen.getByTestId('capture-opening-merge-0'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(jest.mocked(saveRoomOpenings).mock.calls[0]![2].map((opening) => opening.id)).toEqual(['a', 'w']);
    expect(jest.mocked(saveRoomOpenings).mock.calls[0]![2][0]).toMatchObject({ type: 'DOOR', offset: 0.5, width: 1.6 });
  });
  it('P3-2f6c: widen a door into its neighbour and merge without "Bitir": substituted by id, saved as one', async () => {
    const neighbour = { id: 'n', type: 'WINDOW', wallIndex: 0, offset: 1.6, width: 0.8, height: 1.2, sillHeight: 0.9, swing: 'NONE' };
    jest.mocked(fetchReviewRoom).mockResolvedValue(room([door, neighbour, glazing]) as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(room([door, glazing], '2026-10-31T10:05:00.000Z') as never);
    const screen = await openSheet();
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    await fireEvent.press(screen.getByTestId('capture-opening-anchor'));
    await fireEvent.press(screen.getByTestId('capture-opening-anchor-option-start'));
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '2,2');
    expect(screen.getByTestId('capture-opening-merge-1').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-opening-merge-1'));
    expect(screen.queryByTestId('capture-opening-modal')).toBeNull();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const body = jest.mocked(saveRoomOpenings).mock.calls[0]![2];
    expect(body.map((opening) => opening.id)).toEqual(['a', 'w']);
    expect(body[0]).toMatchObject({ type: 'DOOR', offset: 0.5, width: 2.2 });
  });
  it('P3-2f6b: the editor preview follows the draft; the sheet list changes only on "Bitir"', async () => {
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    const screen = await openSheet();
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    await fireEvent.changeText(screen.getByTestId('capture-opening-width'), '1,2');
    const previewCall = canvas.mock.calls.filter((call) => 'offsetDimension' in call[0]).at(-1)![0];
    expect(previewCall.document.openings.find((opening: { id: string }) => opening.id === 'a')).toMatchObject({ width: 1.2 });
    expect(previewCall).toMatchObject({ wallNumbers: true, selectedWall: 0, wallStart: 0, highlightOpeningId: 'a' });
    // The list row (and the sheet plan) still show the stored 0,90 m.
    expect(screen.getByTestId('capture-opening-0').props.accessibilityLabel).toContain('0,90');
    expect(reviewPlan(canvas)![0].document.openings[0]).toMatchObject({ width: 0.9 });
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(screen.getByTestId('capture-opening-0').props.accessibilityLabel).toContain('1,20');
  });
  it('falls back to the generic error for an unmapped 400', async () => {
    jest.mocked(saveRoomOpenings).mockRejectedValueOnce(new ApiError(400, 'OPENING_KIND_INVALID', 'kind'));
    const screen = await openSheet();
    await setKind(screen, 1, 'FIXED_GLAZING');
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(screen.getByTestId('home-openings-error').props.children).toBe(i18n.t('common.error'));
  });
  it('shows the load error and its retry when the reload after a 409 fails', async () => {
    jest.mocked(saveRoomOpenings).mockRejectedValueOnce(new ApiError(409, 'ROOM_CHANGED', 'changed'));
    const screen = await openSheet();
    await setKind(screen, 1, 'FIXED_GLAZING');
    jest.mocked(fetchReviewRoom).mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'offline'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(screen.getByTestId('home-openings-load-error')).toBeTruthy();
    expect(screen.queryByTestId('home-openings-error')).toBeNull();
    expect(screen.queryByTestId('capture-openings')).toBeNull();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-reload')); });
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
  });
  it('is read-only with a note while the home is not loaded, and while the layout is sent again', async () => {
    const screen = await openSheet();
    jest.mocked(useHome).mockReturnValue({ data: undefined } as never);
    await screen.rerender(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><HomeReview /></SafeAreaProvider>);
    const expectLocked = async (note: string) => {
      expect(screen.getByTestId('home-openings-locked').props.children).toBe(note);
      expect(screen.getByTestId('capture-opening-add').props.accessibilityState.disabled).toBe(true);
      expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
      // Rows still open the editor, read-only.
      await fireEvent.press(screen.getByTestId('capture-opening-1'));
      expect(screen.getByTestId('capture-opening-done').props.accessibilityState.disabled).toBe(true);
      expect(screen.getByTestId('capture-opening-kind').props.accessibilityState.disabled).toBe(true);
      expect(screen.getByTestId('capture-opening-hide').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
    };
    await expectLocked(i18n.t('capture.home.review.openingsReadOnly'));
    jest.mocked(useHome).mockReturnValue({ data: withOpenings } as never);
    await act(async () => { useHomeCaptureStore.setState({ sessions: { [SESSION]: view({}, { layout: { sentRevision: 4, dirty: true } }) } }); });
    await expectLocked(i18n.t('capture.home.review.locked'));
  });
  it('hides the card\'s to-check line from VoiceOver (the button says it)', async () => {
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-openings-check-0', { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true);
  });
  it('P3-2f6a: the plan is numbered, shows visible objects and the selected wall; the picker sits under the plan', async () => {
    const wardrobe = { id: 'o1', category: 'storage', width: 1.2, depth: 0.6, height: 2, position: { x: 2, y: 0, z: 0.3 }, rotationY: 0, visible: true, userCorrected: false };
    jest.mocked(fetchReviewRoom).mockResolvedValue({ ...room(), document: { ...room().document, capturedObjects: [wardrobe, { ...wardrobe, id: 'o2', visible: false }] } } as never);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    const screen = await openSheet();
    expect(reviewPlan(canvas)![0]).toMatchObject({ wallNumbers: true, selectedWall: undefined, objects: [expect.objectContaining({ id: 'o1' })] });
    expect(reviewPlan(canvas)![0].objects).toHaveLength(1);
    expect(screen.getByTestId('capture-openings-plan-help')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-opening-1'));
    expect(reviewPlan(canvas)![0]).toMatchObject({ selectedWall: 1, wallStart: 1 });
    // The editor preview gets the same visible objects (P3-2f6b/g).
    expect(canvas.mock.calls.filter((call) => 'offsetDimension' in call[0]).at(-1)![0].objects.map((o: { id: string }) => o.id)).toEqual(['o1']);
    await fireEvent.press(screen.getByTestId('capture-opening-cancel'));
    await fireEvent.press(screen.getByTestId('capture-opening-add'));
    const ids: string[] = [];
    const walk = (node: { props?: { testID?: string }; children?: unknown[] } | string) => {
      if (typeof node === 'string') return;
      if (node.props?.testID) ids.push(node.props.testID);
      (node.children ?? []).forEach((child) => walk(child as never));
    };
    walk(screen.root as never);
    expect(ids.indexOf('capture-opening-add-step')).toBeGreaterThan(-1);
    expect(ids.indexOf('capture-opening-add-step')).toBeLessThan(ids.indexOf('capture-openings'));
    await fireEvent.press(screen.getByTestId('capture-opening-add-wall-2'));
    expect(reviewPlan(canvas)![0]).toMatchObject({ selectedWall: 2 });
  });
  it('closes at once without changes, and shows a retry when the room cannot be read', async () => {
    const screen = await openSheet();
    await fireEvent.press(screen.getByTestId('home-openings-close'));
    expect(screen.queryByTestId('home-openings-sheet')).toBeNull();
    jest.mocked(fetchReviewRoom).mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'x'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-openings-0')); });
    expect(screen.getByTestId('home-openings-load-error')).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-reload')); });
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
  });
});

describe('P3-2g §6.3: interior-wall openings in the home review', () => {
  // A partition from wall 1 (z = 0) at x = 2 into the room, with a door 0.5 m along it.
  const host = { id: 'h', kind: 'WALL', shape: 'RECT', x: 2, z: 0.9, width: 1.8, depth: 0.1, rotationY: -Math.PI / 2 };
  const hostDoor = { id: 'so', structureId: 'h', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE', captureConfidence: 'low' };
  const outerDoor = (offset: number) => ({ id: 'a', type: 'DOOR', wallIndex: 0, offset, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE', captureConfidence: 'high' });
  const withHost = (offset: number) => ({ ...home, spaces: home.spaces.map((space) => space.id === 's0'
    ? { ...space, room: { ...space.room, openings: [outerDoor(offset)], structures: [host], structureOpenings: [hostDoor] } } : space) });
  const room = (offset: number, structures: unknown[] = [host], structureOpenings: unknown[] = [hostDoor]) => ({
    id: 'r0', name: 'Salon', updatedAt: '2026-10-31T10:00:00.000Z',
    document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: square, ceilingHeight: 2.7, openings: [outerDoor(offset)], capturedObjects: [], structures, structureOpenings },
  });
  const openSheet = async (offset: number, structures?: unknown[]) => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    jest.mocked(useHome).mockReturnValue({ data: withHost(offset) } as never);
    jest.mocked(fetchReviewRoom).mockResolvedValue(room(offset, structures) as never);
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-openings-0')); });
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    return screen;
  };
  const changeKind = async (screen: Awaited<ReturnType<typeof wrap>>) => {
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    await fireEvent.press(screen.getByTestId('capture-opening-kind-option-SLIDING_DOOR'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
  };
  afterEach(() => { jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never); });

  it('counts outer and interior-wall openings; a low-confidence interior-wall door is to check (P3-2g-f §12 item 6)', () => {
    const model = buildReviewModel(view(), withHost(0.2) as never, (index) => `Oda ${index + 1}`);
    expect(model.levels[0]!.rooms[0]).toMatchObject({ openings: 2, openingsToCheck: 1 });
    // An explicit kind that fits clears it.
    const checked = { ...withHost(0.2), spaces: withHost(0.2).spaces.map((space) => space.id === 's0'
      ? { ...space, room: { ...space.room, structureOpenings: [{ ...hostDoor, kind: 'DOOR' }] } } : space) };
    expect(buildReviewModel(view(), checked as never, (index) => `Oda ${index + 1}`).levels[0]!.rooms[0]).toMatchObject({ openingsToCheck: 0 });
    // An API without P3-2g has no structureOpenings key.
    const old = { ...home, spaces: home.spaces.map(({ room: { structureOpenings: _so, ...rest }, ...space }) => ({ ...space, room: rest })) };
    expect(buildReviewModel(view(), old as never, (index) => `Oda ${index + 1}`).levels[0]!.rooms[0]).toMatchObject({ openings: 0 });
  });
  it('INTERIOR_WALL drops show the door hint and their reason text', () => {
    expect(droppedHintKey([{ type: 'DOOR', width: 0.79, reason: 'INTERIOR_WALL', hostIssue: 'API' }])).toBe('openingsDroppedDoor');
    expect(i18n.t('capture.home.review.droppedReasons.INTERIOR_WALL')).toBe('iç duvarı alınamadı');
    expect(i18n.getFixedT('en')('capture.home.review.droppedReasons.INTERIOR_WALL')).toBe('its interior wall could not be kept');
  });
  it('the sheet passes the hosts, their openings and the "İn" labels to the plan and lists them as "İç duvarlar" (TR, EN)', async () => {
    const screen = await openSheet(0.2);
    const canvas = jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
    const props = reviewPlan(canvas)![0];
    expect(props.structures).toEqual([expect.objectContaining({ id: 'h' })]);
    expect(props.structureOpenings).toEqual([expect.objectContaining({ id: 'so', structureId: 'h' })]);
    expect(props.structureLabels).toEqual({ h: 'İ1' });
    expect(screen.getByText('İç duvarlar')).toBeTruthy();
    expect(screen.getByText('İ1 · 1,80 m · 10 cm · 1 açıklık')).toBeTruthy();
    expect(screen.getByTestId('capture-interior-wall-row-1').props.accessibilityLabel).toBe('İç duvar 1, 1,80 metre, 10 santimetre kalınlıkta, 1 açıklık');
    expect(screen.getByTestId('capture-interior-wall-opening-so').props.accessibilityLabel).toBe('Kapı · 0,90 m · iç duvar 1');
    // The low-confidence interior door is in "to check", its label ending in "iç duvar 1".
    expect(screen.getByTestId('capture-opening-check-interior-button-so').props.accessibilityLabel).toBe('Kapı · 0,90 m · iç duvar 1 · Düşük güven — bu açıklığı kontrol et');
    const en = i18n.getFixedT('en');
    expect(en('capture.openings.interiorWallsTitle')).toBe('Interior walls');
    expect(en('capture.openings.interiorWallRow', { n: 1, length: '2.73 m', thickness: 10, count: 3 })).toBe('W1 · 2.73 m · 10 cm · 3 openings');
    expect(en('capture.openings.interiorWallRow', { n: 2, length: '1.03 m', thickness: 10, count: 1 })).toBe('W2 · 1.03 m · 10 cm · 1 opening');
    expect(en('capture.openings.interiorWallSpoken', { n: 1, length: '2.73', thickness: 10, count: 3 })).toBe('Interior wall 1, 2.73 metres, 10 centimetres thick, 3 openings');
    expect(en('capture.openings.interiorRow', { kind: 'Door', width: '0.79 m', n: 1 })).toBe('Door · 0.79 m · interior wall 1');
    // Rows are buttons now: tapping the wall selects it and the plan highlights it.
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(reviewPlan(canvas)![0].highlightStructureId).toBe('h');
    expect(screen.getByTestId('capture-interior-wall-row-1').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('capture-interior-wall-remove-1')).toBeTruthy();
  });
  it('an outer door at the host\'s foot blocks Save with the STRUCTURE text', async () => {
    const screen = await openSheet(1.55);
    await changeKind(screen);
    expect(screen.getByText(i18n.t('capture.openings.reasons.STRUCTURE'))).toBeTruthy();
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
  });
  it('the same edit without the host saves; a 400 STRUCTURE_INVALID shows the STRUCTURE text', async () => {
    jest.mocked(saveRoomOpenings).mockRejectedValueOnce(new ApiError(400, 'STRUCTURE_INVALID', 'blocked'));
    const screen = await openSheet(1.55, []);
    await changeKind(screen);
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(false);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(screen.getByTestId('home-openings-error').props.children).toBe(i18n.t('capture.openings.reasons.STRUCTURE'));
    expect(i18n.getFixedT('en')('capture.openings.reasons.STRUCTURE')).toBe('This opening runs into an interior wall. Move it.');
  });
});

describe('home-review: "Diğer" room type (P3-2f6d)', () => {
  // Room 2 (s2) is the only room on "1. kat"; the server space values come from `space`.
  const homeWith = (space: { kind: string; roomType: string | null }) => ({
    ...home, spaces: home.spaces.map((entry) => entry.id === 's2' ? { ...entry, ...space } : entry),
  });
  /** The mocked ledger write applies the change to the store, as the real uploader does. */
  const applyLedgerWrites = () => jest.mocked(updateHomeLedger).mockImplementation(async (_owner, sessionId, change) => {
    const current = useHomeCaptureStore.getState().sessions[sessionId]!;
    const ledger = structuredClone(current.ledger);
    change(ledger);
    useHomeCaptureStore.setState({ sessions: { [sessionId]: { ...current, ledger } } });
  });
  const card = (screen: Awaited<ReturnType<typeof wrap>>) => within(screen.getByTestId('home-review-room-2'));
  beforeEach(() => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
  });
  afterEach(() => {
    jest.mocked(updateHomeLedger).mockReset().mockResolvedValue(undefined);
    jest.mocked(updateHomeSpace).mockReset().mockResolvedValue(undefined as never);
    jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never);
  });

  it('builds the chip from the ledger: other / storage / none for OTHER + null', () => {
    const otherHome = homeWith({ kind: 'OTHER', roomType: null }) as never;
    const chipOf = (chip: 'other' | 'storage' | null) =>
      buildReviewModel(view({}, { rooms: { ...view().ledger.rooms, 2: { ...view().ledger.rooms[2]!, chip } } }), otherHome, String).levels[1]!.rooms[0]!.chip;
    expect(chipOf('other')).toBe('other');
    expect(chipOf('storage')).toBe('storage');
    expect(chipOf(null)).toBe('other');
  });
  it('a Storage room set to Diğer writes the ledger only; the card shows Diğer and Düzenle preselects it', async () => {
    jest.mocked(useHome).mockReturnValue({ data: homeWith({ kind: 'OTHER', roomType: null }) } as never);
    applyLedgerWrites();
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({}, { rooms: { ...view().ledger.rooms, 2: { ...view().ledger.rooms[2]!, chip: 'storage' } } }) } });
    const screen = await wrap(<HomeReview />);
    expect(card(screen).getByText('Depo · 12 m²')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-review-edit-2'));
    expect(screen.getByTestId('home-review-chip-2-storage').props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByTestId('home-review-chip-2-other'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-save-2')); });
    expect(updateHomeSpace).not.toHaveBeenCalled();
    expect(useHomeCaptureStore.getState().sessions[SESSION]!.ledger.rooms[2]!.chip).toBe('other');
    expect(card(screen).getByText('Diğer · 12 m²')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-review-edit-2'));
    expect(screen.getByTestId('home-review-chip-2-other').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('home-review-chip-2-storage').props.accessibilityState.selected).toBe(false);
  });
  it('a Bedroom set to Diğer sends OTHER/null and writes the ledger chip', async () => {
    let data = homeWith({ kind: 'ROOM', roomType: 'BEDROOM' });
    jest.mocked(useHome).mockImplementation(() => ({ data }) as never);
    jest.mocked(updateHomeSpace).mockImplementationOnce(async () => { data = homeWith({ kind: 'OTHER', roomType: null }); return undefined as never; });
    applyLedgerWrites();
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    await fireEvent.press(screen.getByTestId('home-review-edit-2'));
    await fireEvent.press(screen.getByTestId('home-review-chip-2-other'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-save-2')); });
    expect(updateHomeSpace).toHaveBeenCalledWith('home-1', 's2', { kind: 'OTHER', roomType: null });
    expect(useHomeCaptureStore.getState().sessions[SESSION]!.ledger.rooms[2]!.chip).toBe('other');
    expect(card(screen).getByText('Diğer · 12 m²')).toBeTruthy();
  });
  it('a name and Storage → Diğer together: rename, no PATCH, ledger chip written', async () => {
    jest.mocked(useHome).mockReturnValue({ data: homeWith({ kind: 'OTHER', roomType: null }) } as never);
    applyLedgerWrites();
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({}, { rooms: { ...view().ledger.rooms, 2: { ...view().ledger.rooms[2]!, chip: 'storage' } } }) } });
    const screen = await wrap(<HomeReview />);
    await fireEvent.press(screen.getByTestId('home-review-edit-2'));
    await fireEvent.changeText(screen.getByTestId('home-review-name-2'), 'Kiler');
    await fireEvent.press(screen.getByTestId('home-review-chip-2-other'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-save-2')); });
    expect(renameHomeRoom).toHaveBeenCalledWith('home-1', 'r2', 'Kiler');
    expect(updateHomeSpace).not.toHaveBeenCalled();
    expect(useHomeCaptureStore.getState().sessions[SESSION]!.ledger.rooms[2]!.chip).toBe('other');
    expect(card(screen).getByText('Diğer · 12 m²')).toBeTruthy();
    expect(announceSpy).toHaveBeenCalledWith('Kiler kaydedildi');
  });
  it('a failed ledger write shows the error; the card falls back to the generic Diğer', async () => {
    let data = homeWith({ kind: 'ROOM', roomType: 'BEDROOM' });
    jest.mocked(useHome).mockImplementation(() => ({ data }) as never);
    jest.mocked(updateHomeSpace).mockImplementationOnce(async () => { data = homeWith({ kind: 'OTHER', roomType: null }); return undefined as never; });
    jest.mocked(updateHomeLedger).mockRejectedValueOnce(new Error('disk'));
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    await fireEvent.press(screen.getByTestId('home-review-edit-2'));
    await fireEvent.press(screen.getByTestId('home-review-chip-2-other'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-save-2')); });
    expect(announceSpy).toHaveBeenCalledWith(i18n.t('common.error'));
    // No "saved" and the editor stays open, so the user can try again.
    expect(announceSpy).not.toHaveBeenCalledWith('Yatak odası kaydedildi');
    expect(screen.getByTestId('home-review-editor-2')).toBeTruthy();
    expect(screen.getByTestId('home-review-save-2').props.accessibilityState.busy).toBe(false);
    // The ledger still says "bedroom", which does not map to OTHER/null: the generic chip is shown (after the refetch).
    expect(useHomeCaptureStore.getState().sessions[SESSION]!.ledger.rooms[2]!.chip).toBe('bedroom');
    await fireEvent.press(screen.getByTestId('home-review-cancel-2'));
    expect(card(screen).getByText('Diğer · 12 m²')).toBeTruthy();
  });
});

describe('home-review: door-link text (P3-2f6e)', () => {
  beforeEach(() => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
  });
  afterEach(() => { jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never); });
  const live = home.connections[0]!;
  it('counts live DOOR / OPENING links only (no stale, no STAIR)', () => {
    const withConnections = (connections: unknown[]) => ({ ...home, connections }) as never;
    expect(buildReviewModel(view(), withConnections([live, { ...live, id: 'c2', stale: true }]), String).doorLinks).toBe(1);
    expect(buildReviewModel(view(), withConnections([live, { ...live, id: 'c3', kind: 'STAIR' }]), String).doorLinks).toBe(1);
    expect(buildReviewModel(view(), withConnections([live, { ...live, id: 'c4', kind: 'OPENING' }]), String).doorLinks).toBe(2);
  });
  it('shows the count "(taramadan)" in TR plurals and the note', async () => {
    jest.mocked(useHome).mockReturnValue({ data: { ...home, connections: [live, { ...live, id: 'c2', kind: 'OPENING' }] } } as never);
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-doors').props.children).toBe('2 kapı bağlantısı (taramadan)');
    expect(screen.getByTestId('home-review-doors-note')).toBeTruthy();
    expect(i18n.t('capture.home.review.doorLinks', { count: 1 })).toBe('1 kapı bağlantısı (taramadan)');
  });
  it('the add note is shown in the home sheet only', async () => {
    jest.mocked(useHome).mockReturnValue({ data: home } as never);
    jest.mocked(fetchReviewRoom).mockResolvedValue({ id: 'r0', name: 'Salon', updatedAt: '2026-10-31T10:00:00.000Z',
      document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: square, ceilingHeight: 2.7, openings: [], capturedObjects: [] } } as never);
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view() } });
    const screen = await wrap(<HomeReview />);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-openings-0')); });
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    expect(screen.getByTestId('capture-opening-add-note').props.children).toBe(i18n.t('capture.home.review.doorLinksNote'));
  });
});

describe('P3-2f6f: dropped openings and neighbour doors', () => {
  type Space = (typeof home)['spaces'][number];
  const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
  const space = (id: string, x: number, openings: unknown[] = [], extra: Partial<Space> = {}): Space => ({
    id, kind: 'ROOM', roomType: 'BEDROOM', levelId: 'ground', x, z: 0, rotationY: 0, elevation: 0,
    room: { id: `r-${id}`, name: id.toUpperCase(), ceilingHeight: 2.7, floorPolygon: rect(id === 'a' ? 4 : 3, 3), openings: openings as never[], structureOpenings: [], structures: [], invalid: false },
    ...extra,
  });
  const doorA = { id: 'da', type: 'DOOR', wallIndex: 1, offset: 1, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' };
  // A (4 × 3) and B (3 × 3) share a wall: A's wall 2 (x = 4) and B's wall 4 (x = 4.15, running back to its start).
  const pair = (bOpenings: unknown[] = [], connections: unknown[] = []) => ({
    ...home, levels: [{ id: 'ground', name: 'Zemin kat', elevation: 0, sortOrder: 0 }],
    spaces: [space('a', 0, [doorA]), space('b', 4.15, bOpenings)], connections,
  });
  /** The whole home turned by `angle` about the origin: every room keeps its place relative to the others. */
  const rotated = <T extends { spaces: Space[] }>(detail: T, angle: number): T => ({
    ...detail, spaces: detail.spaces.map((entry) => {
      const [x, z] = rotateY([entry.x, entry.z], angle);
      return { ...entry, x, z, rotationY: entry.rotationY + angle };
    }),
  });
  it('a door only in A gives B a hint on the shared wall, with along and width; the same at 90° and 37°', () => {
    const expected = { wallIndex: 3, along: 1.55, width: 0.9, roomName: 'A' };
    for (const angle of [0, Math.PI / 2, 37 * Math.PI / 180]) {
      const hints = neighbourDoorHints(rotated(pair(), angle) as never, 'b', []);
      expect(hints).toHaveLength(1);
      expect(hints[0]!.wallIndex).toBe(expected.wallIndex);
      expect(Math.abs(hints[0]!.along - expected.along)).toBeLessThan(0.001);
      expect(hints[0]).toMatchObject({ width: 0.9, roomName: 'A' });
    }
    // A has no hint: B has no door.
    expect(neighbourDoorHints(pair() as never, 'a', [doorA as never])).toEqual([]);
  });
  it('a door of B inside the ±0.35 m band clears the hint; one 0.5 m outside does not', () => {
    // The band on B's wall 4 is 1.55 ± (0.45 + 0.35) = 0.75 … 2.35.
    expect(neighbourDoorHints(pair() as never, 'b', [{ type: 'DOOR', wallIndex: 3, offset: 2.3, width: 0.6 }])).toEqual([]);
    expect(neighbourDoorHints(pair() as never, 'b', [{ type: 'OPENING', wallIndex: 3, offset: 0.4, width: 0.4 }])).toEqual([]);
    expect(neighbourDoorHints(pair() as never, 'b', [{ type: 'DOOR', wallIndex: 3, offset: 0, width: 0.25 }])).toHaveLength(1);
    // A window there is no door.
    expect(neighbourDoorHints(pair() as never, 'b', [{ type: 'WINDOW', wallIndex: 3, offset: 1, width: 1 }])).toHaveLength(1);
  });
  it('no hint for a linked door, a door on another level, or a door on a perpendicular wall', () => {
    const link = { id: 'c', kind: 'DOOR', source: 'CAPTURE', spaceAId: 'a', spaceBId: 'x', openingAId: 'da', openingBId: 'dx', params: null, stale: false };
    expect(neighbourDoorHints(pair([], [link]) as never, 'b', [])).toEqual([]);
    expect(neighbourDoorHints(pair([], [{ ...link, stale: true }]) as never, 'b', [])).toHaveLength(1);
    const upstairs = { ...pair(), levels: [...pair().levels, { id: 'up', name: '1. kat', elevation: 3, sortOrder: 1 }] };
    upstairs.spaces = [{ ...upstairs.spaces[0]!, levelId: 'up' }, upstairs.spaces[1]!];
    expect(neighbourDoorHints(upstairs as never, 'b', [])).toEqual([]);
    const perpendicular = { ...pair(), spaces: [space('a', 0, [{ ...doorA, wallIndex: 0, offset: 3 }]), space('b', 4.15)] };
    expect(neighbourDoorHints(perpendicular as never, 'b', [])).toEqual([]);
  });
  // P3-2g-d: B's partition at x = 4.15 + 1.5 runs along z; a door on it is a source, and this room's own partition door covers a hint.
  const hostWall = (x: number) => ({ id: 'h', kind: 'WALL', shape: 'RECT', x, z: 1.5, width: 3, depth: 0.1, rotationY: -Math.PI / 2 });
  const hostDoor = (offset: number) => ({ id: 'hd', structureId: 'h', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset, swing: 'NONE' });
  it('P3-2g-d: a door kept on another room\'s interior wall gives a hint; a door on this room\'s own interior wall clears it', () => {
    // C (3 x 3) at x = 4.15 has a partition on its west edge x = 0 (local), i.e. home x = 4.15, door centred at z = 1.5.
    const withHostDoor = { ...pair(), spaces: [space('a', 0), space('c', 4.15, [], { room: { ...space('c', 0).room, structures: [hostWall(0)] as never, structureOpenings: [hostDoor(1.05)] as never } })] };
    const hints = neighbourDoorHints(withHostDoor as never, 'a', []);
    expect(hints).toHaveLength(1);
    expect(hints[0]).toMatchObject({ wallIndex: 1, width: 0.9, roomName: 'C' });
    expect(hints[0]!.along).toBeCloseTo(1.5, 3);
    // A's own partition door at the same spot (within 0.35 m along the wall) covers it; 0.5 m away it does not.
    const own = (offset: number) => ({ ...withHostDoor, spaces: [space('a', 0, [], { room: { ...space('a', 0).room, structures: [hostWall(4)] as never, structureOpenings: [hostDoor(offset)] as never } }), withHostDoor.spaces[1]!] });
    expect(neighbourDoorHints(own(1.2) as never, 'a', [])).toEqual([]);
    expect(neighbourDoorHints(own(1.95) as never, 'a', [])).toHaveLength(1);
    // A window on the host is no door.
    const win = { ...withHostDoor, spaces: [withHostDoor.spaces[0]!, { ...withHostDoor.spaces[1]!, room: { ...withHostDoor.spaces[1]!.room, structureOpenings: [{ ...hostDoor(1.05), type: 'WINDOW' }] as never } }] };
    expect(neighbourDoorHints(win as never, 'a', [])).toEqual([]);
  });
  it('unplaced rooms give and get no hints (placedSpaceIds)', () => {
    expect(neighbourDoorHints(pair() as never, 'b', [], new Set(['a', 'b']))).toHaveLength(1);
    expect(neighbourDoorHints(pair() as never, 'b', [], new Set(['b']))).toEqual([]);
    expect(neighbourDoorHints(pair() as never, 'b', [], new Set(['a']))).toEqual([]);
    // From the scan: a ledger room without a layout placement is not placed; spaces of other scans are.
    const rooms = { 0: { captureKey: KEYS[0]!, state: 'saved' as const, roomId: 'r-a', spaceId: 'a' },
      1: { captureKey: KEYS[1]!, state: 'saved' as const, roomId: 'r-b', spaceId: 'b' } };
    const layout = { ...view().layout!, rooms: [view().layout!.rooms[0]!, { ...view().layout!.rooms[1]!, placement: null }] };
    const unplacedB = view({ layout }, { rooms });
    expect([...placedSpaceIds(unplacedB, { spaces: [...pair().spaces, space('z', 9)] } as never)]).toEqual(['a', 'z']);
    const model = buildReviewModel(unplacedB, pair() as never, String);
    expect(model.levels[0]!.rooms.find((entry) => entry.spaceId === 'b')).toMatchObject({ neighbourDoors: 0 });
  });
  it('A | B | C in a row: B gets A\'s door only, not a door of C more than 0.6 m from B\'s far wall', () => {
    const doorC = { id: 'dc', type: 'DOOR', wallIndex: 3, offset: 1, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' };
    const row = { ...pair(), spaces: [space('a', 0, [doorA]), space('b', 4.15), space('c', 4.15 + 3 + 0.7, [doorC])] };
    const hints = neighbourDoorHints(row as never, 'b', []);
    expect(hints.map((hint) => hint.roomName)).toEqual(['A']);
  });
  it('addStateOnWall uses a width that fits, else the default width', () => {
    const input = { floorPolygon: rect(3, 3) as never, ceilingHeight: 2.7 };
    expect(addStateOnWall(input, [], 'opening', 3, 1.55, 0.8).opening).toMatchObject({ width: 0.8, offset: expect.closeTo(1.15, 9) });
    const blocked = [{ type: 'WINDOW' as const, wallIndex: 3, offset: 0, width: 2.2, height: 1, sillHeight: 1, swing: 'NONE' as const }];
    // Only 0.8 m is free next to the window: 1.2 m does not fit, the 0.9 m default does not either; 0.8 does.
    expect(addStateOnWall(input, blocked, 'opening', 3, 2.6, 1.2)).toEqual({ mode: 'opening', noRoomWall: 3 });
    const wide = addStateOnWall(input, [], 'opening', 3, 1.5, 3.5).opening;
    expect(wide).toMatchObject({ width: 0.9 });
  });
  it('the review model counts dropped openings and neighbour doors; the card shows the badge and the line', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    const detail = pair();
    jest.mocked(useHome).mockReturnValue({ data: detail } as never);
    const rooms = { 0: { captureKey: KEYS[0]!, state: 'saved' as const, roomId: 'r-a', spaceId: 'a', chip: 'bedroom' as const },
      1: { captureKey: KEYS[1]!, state: 'saved' as const, roomId: 'r-b', spaceId: 'b', chip: 'bedroom' as const, openingsDropped: 1 } };
    const sessionView = view({ layout: { ...view().layout!, rooms: view().layout!.rooms.slice(0, 2) } }, { rooms });
    const model = buildReviewModel(sessionView, detail as never, String);
    const b = model.levels[0]!.rooms.find((entry) => entry.spaceId === 'b')!;
    expect(b).toMatchObject({ openingsDropped: 1, neighbourDoors: 1 });
    expect(b.badges).toContain('openingsDropped');
    expect(model.levels[0]!.rooms.find((entry) => entry.spaceId === 'a')).toMatchObject({ openingsDropped: 0, neighbourDoors: 0 });
    useHomeCaptureStore.setState({ sessions: { [SESSION]: sessionView } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-badge-1-openingsDropped').props.children).toBe('1 parça alınmadı');
    // An old ledger (count only): the generic hint.
    expect(screen.getByTestId('home-review-badge-hint-1-openingsDropped').props.children).toBe(i18n.t('capture.home.review.badgeHints.openingsDroppedGeneric'));
    expect(screen.getByTestId('home-review-neighbour-doors-1').props.children).toBe('Komşu odada eşleşmeyen kapı var');
    expect(screen.queryByTestId('home-review-neighbour-doors-0')).toBeNull();
    expect(i18n.getFixedT('en')('capture.home.review.badges.openingsDropped', { count: 2 })).toBe('2 scan parts not imported');
    expect(i18n.getFixedT('en')('capture.home.review.badges.openingsDropped', { count: 1 })).toBe('1 scan part not imported');
    jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never);
  });
  it('P3-2f7d: the drop hint follows the items; INVALID_SIZE never shows a width', async () => {
    const item = (type: 'DOOR' | 'WINDOW' | 'OPENING', reason: DroppedOpening['reason'], width: number | null = 0.9): DroppedOpening => ({ type, width, reason });
    expect(droppedHintKey([item('OPENING', 'NO_WALL')])).toBe('openingsDroppedDoor');
    expect(droppedHintKey([item('WINDOW', 'TOO_SMALL'), item('DOOR', 'OFF_WALL')])).toBe('openingsDroppedDoor');
    expect(droppedHintKey([item('WINDOW', 'TOO_SMALL'), item('DOOR', 'COVERED')])).toBe('openingsDroppedDoor');
    expect(droppedHintKey([item('WINDOW', 'TOO_SMALL'), item('DOOR', 'TOO_SMALL', 0.2)])).toBe('openingsDropped');
    expect(droppedHintKey([item('WINDOW', 'NO_WALL'), item('DOOR', 'LIMIT')])).toBe('openingsDroppedGeneric');
    expect(droppedHintKey([item('DOOR', 'TOO_SMALL'), item('WINDOW', 'TOO_LARGE')])).toBe('openingsDroppedGeneric');
    expect(droppedHintKey([])).toBe('openingsDroppedGeneric');
    const en = i18n.getFixedT('en');
    expect(en('capture.home.review.badgeHints.openingsDroppedDoor')).toBe('A door or passage was not imported; add it under Openings if needed.');
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    jest.mocked(useHome).mockReturnValue({ data: pair() } as never);
    const rooms = { 0: { captureKey: KEYS[0]!, state: 'saved' as const, roomId: 'r-a', spaceId: 'a', chip: 'bedroom' as const, openingsDropped: 2,
      openingsDroppedItems: [item('WINDOW', 'TOO_SMALL', 0.2), item('WINDOW', 'INVALID_SIZE', 1.1)] },
    1: { captureKey: KEYS[1]!, state: 'saved' as const, roomId: 'r-b', spaceId: 'b', chip: 'bedroom' as const, openingsDropped: 1,
      openingsDroppedItems: [item('DOOR', 'TOO_SMALL', 0.2)] } };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({ layout: { ...view().layout!, rooms: view().layout!.rooms.slice(0, 2) } }, { rooms }) } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-badge-hint-1-openingsDropped').props.children).toBe(i18n.t('capture.home.review.badgeHints.openingsDropped'));
    expect(screen.getByTestId('home-review-badge-hint-0-openingsDropped').props.children).toBe(i18n.t('capture.home.review.badgeHints.openingsDroppedGeneric'));
    await fireEvent.press(screen.getByTestId('home-review-dropped-toggle-0'));
    expect(screen.getByTestId('home-review-dropped-0-0').props.children).toBe('Pencere · 0,20 m · çok küçük (30 cm’den dar ya da alçak)');
    expect(screen.getByTestId('home-review-dropped-0-1').props.children).toBe('Pencere · ölçüsü okunamadı');
    jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never);
  });
  it('P3-2g-g A3: an open-plan line reads as one sentence in the dropped list (TR, EN)', async () => {
    const openPlan = { type: 'OPENING' as const, width: 2.72, reason: 'OPEN_PLAN' as const };
    expect(droppedHintKey([openPlan])).toBe('openingsDroppedGeneric');
    expect(i18n.getFixedT('en')('capture.home.review.droppedOpenPlan', { width: '2.72' })).toBe('Open-plan boundary not kept as a wall (2.72 m opening)');
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    jest.mocked(useHome).mockReturnValue({ data: pair() } as never);
    const rooms = { 0: { captureKey: KEYS[0]!, state: 'saved' as const, roomId: 'r-a', spaceId: 'a', chip: 'bedroom' as const, openingsDropped: 1,
      openingsDroppedItems: [openPlan] },
    1: { captureKey: KEYS[1]!, state: 'saved' as const, roomId: 'r-b', spaceId: 'b', chip: 'bedroom' as const } };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({ layout: { ...view().layout!, rooms: view().layout!.rooms.slice(0, 2) } }, { rooms }) } });
    const screen = await wrap(<HomeReview />);
    await fireEvent.press(screen.getByTestId('home-review-dropped-toggle-0'));
    expect(screen.getByTestId('home-review-dropped-0-0').props.children).toBe('Açık plan sınırı duvar sayılmadı (2,72 m geçiş)');
    jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never);
  });
  it('P3-2f7d: new badge texts; "Ayrıntıları göster" lists type, width and reason outside the grouped summary', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    jest.mocked(useHome).mockReturnValue({ data: pair() } as never);
    const items = [
      { type: 'DOOR' as const, width: 0.9, reason: 'COVERED' as const },
      { type: 'OPENING' as const, width: null, reason: 'INVALID_SIZE' as const },
    ];
    const rooms = { 0: { captureKey: KEYS[0]!, state: 'saved' as const, roomId: 'r-a', spaceId: 'a', chip: 'bedroom' as const, openingsDropped: 3 },
      1: { captureKey: KEYS[1]!, state: 'saved' as const, roomId: 'r-b', spaceId: 'b', chip: 'bedroom' as const, openingsDropped: 2, openingsDroppedItems: items } };
    const sessionView = view({ layout: { ...view().layout!, rooms: view().layout!.rooms.slice(0, 2) } }, { rooms });
    expect(buildReviewModel(sessionView, pair() as never, String).levels[0]!.rooms.find((entry) => entry.spaceId === 'b')!.openingsDroppedItems).toEqual(items);
    useHomeCaptureStore.setState({ sessions: { [SESSION]: sessionView } });
    const screen = await wrap(<HomeReview />);
    expect(screen.getByTestId('home-review-badge-1-openingsDropped').props.children).toBe('2 parça alınmadı');
    expect(screen.getByTestId('home-review-badge-hint-1-openingsDropped').props.children).toBe(
      // A door covered by a window: the door-or-passage hint.
      'Bir kapı ya da geçiş alınamadı; gerekiyorsa Açıklıklar’dan ekle.');
    const toggle = screen.getByTestId('home-review-dropped-toggle-1');
    expect(toggle.props.accessibilityState).toMatchObject({ expanded: false });
    expect(screen.queryByTestId('home-review-dropped-1-0')).toBeNull();
    await fireEvent.press(toggle);
    expect(screen.getByTestId('home-review-dropped-toggle-1').props.accessibilityState).toMatchObject({ expanded: true });
    expect(screen.getByText('Ayrıntıları gizle')).toBeTruthy();
    expect(screen.getByTestId('home-review-dropped-1-0').props.children).toBe('Kapı · 0,90 m · yanındaki pencereyle üst üste geldi; kalan parçası çok dar');
    // OPENING is "Kapısız geçiş"; a null width shows no "m".
    expect(screen.getByTestId('home-review-dropped-1-1').props.children).toBe('Kapısız geçiş · ölçüsü okunamadı');
    // Not descendants of the grouped (accessible) summary view, so VoiceOver reaches them.
    const card = screen.getByTestId('home-review-room-1');
    const groupedAncestors = (testID: string) => {
      const found: unknown[] = [];
      for (let node = screen.getByTestId(testID).parent; node && node !== card; node = node.parent) if (node.props.accessible) found.push(node);
      return found;
    };
    expect(groupedAncestors('home-review-dropped-toggle-1')).toEqual([]);
    expect(groupedAncestors('home-review-dropped-1-0')).toEqual([]);
    // The badge itself is inside the grouped summary (the check above would see it).
    expect(groupedAncestors('home-review-badge-1-openingsDropped')).toHaveLength(1);
    // An old ledger has only the count.
    await fireEvent.press(screen.getByTestId('home-review-dropped-toggle-0'));
    expect(screen.getByTestId('home-review-dropped-none-0').props.children).toBe('Bu tarama için ayrıntı yok.');
    expect(screen.queryByTestId('home-review-dropped-0-0')).toBeNull();
    const en = i18n.getFixedT('en');
    expect(en('capture.home.review.badgeHints.openingsDropped')).toBe(
      'These are usually thin slivers at a wall edge. If the room looks right, there is nothing to do; if a door or window is missing, add it under Openings.');
    expect(en('capture.home.review.droppedNoDetails')).toBe('No details for this scan.');
    expect(en('capture.home.review.droppedShow')).toBe('Show details');
    expect(i18n.getFixedT('tr')('capture.home.review.badges.openingsDropped', { count: 1 })).toBe('1 parça alınmadı');
    jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never);
  });
  it('the sheet shows the hint; "Buraya kapı ekle" adds a door with the neighbour\'s width and the hint goes away', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    const detail = pair();
    jest.mocked(useHome).mockReturnValue({ data: detail } as never);
    jest.mocked(fetchReviewRoom).mockResolvedValue({ id: 'r-b', name: 'B', updatedAt: '2026-10-31T10:00:00.000Z',
      document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: rect(3, 3), ceilingHeight: 2.7, openings: [], capturedObjects: [] } } as never);
    const rooms = { 0: { captureKey: KEYS[0]!, state: 'saved' as const, roomId: 'r-a', spaceId: 'a', chip: 'bedroom' as const },
      1: { captureKey: KEYS[1]!, state: 'saved' as const, roomId: 'r-b', spaceId: 'b', chip: 'bedroom' as const } };
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view({ layout: { ...view().layout!, rooms: view().layout!.rooms.slice(0, 2) } }, { rooms }) } });
    const screen = await wrap(<HomeReview />);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-review-openings-1')); });
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    expect(screen.getByTestId('home-openings-neighbour-door-0').props.children).toBe('A tarafında bu odanın 4. duvarına yakın bir kapı var. Bu odada eksik olabilir.');
    expect(screen.getByTestId('home-openings-neighbour-doors-note').props.children).toBe(i18n.t('capture.home.review.doorLinksNote'));
    // One note only, and the button does not repeat the hint line.
    expect(screen.queryByTestId('capture-opening-add-note')).toBeNull();
    expect(screen.getByTestId('home-openings-neighbour-door-add-0').props.accessibilityHint).toBeUndefined();
    expect(announceSpy.mock.calls.filter(([text]) => text === 'A tarafında bu odanın 4. duvarına yakın bir kapı var. Bu odada eksik olabilir.')).toHaveLength(1);
    await fireEvent.press(screen.getByTestId('home-openings-neighbour-door-add-0'));
    expect(screen.getByTestId('capture-opening-width').props.value).toBe('0,90');
    // P3-2f7f (F6): the neighbour-door add opens without mark mode.
    expect(await screen.findByTestId('capture-opening-mark')).toBeTruthy();
    expect(screen.queryByTestId('capture-opening-mark-prompt')).toBeNull();
    expect(screen.getByTestId('capture-opening-wall-chip-3').props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    expect(screen.queryByTestId('home-openings-neighbour-door-0')).toBeNull();
    expect(screen.getByTestId('capture-opening-add-note')).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(jest.mocked(saveRoomOpenings).mock.calls.at(-1)![2][0]).toMatchObject({ type: 'DOOR', wallIndex: 3, width: 0.9, offset: 1.1 });
    jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never);
  });
});
