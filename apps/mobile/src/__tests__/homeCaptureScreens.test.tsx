import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import Capture from '../app/rooms/capture';
import HomeReview from '../app/rooms/home-review';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import * as homeCapture from '../capture/homeCapture';
import { ApiError } from '@keyif/api-client';
import { fetchReviewRoom, renameHomeLevel, saveRoomOpenings, updateHomeSpace, useHome } from '../capture/homeCapture.api';
import { scheduleHomeUpload, updateHomeLedger, useHomeCaptureStore, type HomeCaptureLedger, type HomeSessionView } from '../capture/homeUploader';
import { buildReviewModel, connectedOpeningIds } from '../capture/homeReview';
import { deleteRoom } from '../rooms/rooms.api';
import i18n, { CAPTURE_CONSENT_TEXT_VERSION } from '../i18n';
import * as announcer from '../ui/announce';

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
jest.mock('../capture/homeUploader', () => ({
  ...jest.requireActual('../capture/homeUploader'),
  scheduleHomeUpload: jest.fn().mockResolvedValue(undefined),
  updateHomeLedger: jest.fn().mockResolvedValue(undefined),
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
  await i18n.changeLanguage('tr');
  useSession.setState({ status: 'authenticated', principal: { id: 'owner-1', email: 'o@test.local', role: 'END_USER' } });
  (useMe as jest.Mock).mockReturnValue(me());
  jest.mocked(homeCapture.isHomeCaptureAvailable).mockReturnValue(true);
  useHomeCaptureStore.setState({ sessions: {}, consent: {} });
  announceSpy = jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});
afterEach(() => announceSpy.mockRestore());
afterAll(async () => { await i18n.changeLanguage('en'); });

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

const KEYS = ['0a6c1a3e-0000-4000-8000-000000000000', '1b6c1a3e-0000-4000-8000-000000000001', '2c6c1a3e-0000-4000-8000-000000000002', '3d6c1a3e-0000-4000-8000-000000000003'];
const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const home = {
  id: 'home-1', name: 'Evim', customName: 'Evim', createdAt: '', updatedAt: '',
  levels: [{ id: 'up', name: '1. kat', elevation: 3, sortOrder: 1 }, { id: 'ground', name: 'Zemin kat', elevation: 0, sortOrder: 0 }],
  spaces: [
    { id: 's0', kind: 'ROOM', roomType: 'LIVING', levelId: 'ground', x: 0, z: 0, rotationY: 0, elevation: 0, room: { id: 'r0', name: 'Salon', ceilingHeight: 2.7, floorPolygon: square, openings: [], structureOpenings: [], invalid: false } },
    { id: 's1', kind: 'ROOM', roomType: 'KITCHEN', levelId: 'ground', x: 0.5, z: 0, rotationY: 0, elevation: 0, room: { id: 'r1', name: 'Mutfak', ceilingHeight: 2.7, floorPolygon: square, openings: [], structureOpenings: [], invalid: false } },
    { id: 's2', kind: 'ROOM', roomType: 'BEDROOM', levelId: 'up', x: 0, z: 0, rotationY: 0, elevation: 0, room: { id: 'r2', name: 'Yatak odası', ceilingHeight: 2.7, floorPolygon: square, openings: [], structureOpenings: [], invalid: false } },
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
    expect(screen.getByText('1 kapı bağlantısı bulundu')).toBeTruthy();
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
    expect(i18n.t('capture.home.review.doorLinks', { count: 1 })).toBe('1 door link found');
    expect(i18n.t('capture.home.review.doorLinks', { count: 2 })).toBe('2 door links found');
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
