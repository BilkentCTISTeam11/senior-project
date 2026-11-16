import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import type { ReactNode } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { applyPlacementDraft, blockDraft, homePlan, sessionBlocks, translateBlock, type BlockSpaceLike } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import HomeScreen from '../app/homes/[id]';
import { fitProjection } from '../rooms/HomeFloorPlan';
import { blockStart } from '../rooms/blockPlacement';
import { DRAG_SLOP_PT } from '../rooms/placementLayout';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { homeKey, type HomeDetail } from '../capture/homeCapture.api';
import { hasHomeCaptureStore } from '../capture/homeCapture';
import { useHomeCaptureStore, type HomeSessionView } from '../capture/homeUploader';
import { useBlockLinkStore } from '../rooms/blockLinkStore';
import { fakeStateManager, lastGestureWith, resetAnimatedProps, resetGestures, resetSharedValues } from '../test-utils/gestureMocks';
import { BLOCK_KEY, blockHome, TRUE_HOME } from '../test-utils/blockHome';
import { planInputOf } from '../test-utils/placementHome';
import { touches } from '../test-utils/panArbiter';
import { toast } from '../ui';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
// Passes through; one test makes the door snap answer NO_MATCH (a state the door pickers cannot reach).
jest.mock('@keyif/scene-engine', () => {
  const actual = jest.requireActual('@keyif/scene-engine');
  return { ...actual, blockDoorSnap: jest.fn(actual.blockDoorSnap) };
});
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PUT: jest.fn(), PATCH: jest.fn(), DELETE: jest.fn(), POST: jest.fn() }, useMe: jest.fn() }));
const mockNavigation = { addListener: jest.fn(() => jest.fn()), dispatch: jest.fn() };
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, Redirect: () => null, useLocalSearchParams: jest.fn(), useNavigation: () => mockNavigation,
  useFocusEffect: jest.fn((callback: () => void) => jest.requireActual('react').useEffect(callback, [callback])),
}));
jest.mock('../capture/homeCapture', () => ({ ...jest.requireActual('../capture/homeCapture'), isHomeCaptureAvailable: jest.fn(() => true), hasHomeCaptureStore: jest.fn(() => false) }));
jest.mock('../capture/HomeRoomOpenings', () => ({ HomeRoomOpenings: jest.fn(() => null) }));
jest.mock('../rooms/openRoom', () => ({ openRoom: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const fail = (status: number, code: string, details?: unknown) => ({ error: { statusCode: status, code, message: code, details }, response: { ok: false, status } });
type Handlers = Record<string, (...args: unknown[]) => void>;

const PUT_BLOCK = '/api/v1/homes/{id}/capture-blocks/{sessionKey}/placement';
const POST_LINK = '/api/v1/homes/{id}/connections';
const TRUE_POSE = (id: 'n1' | 'n2' | 'n3') => TRUE_HOME[id];

let current: HomeDetail;
/** The home after the block was placed (what the PUT answers). */
const placedHome = (home: HomeDetail, updatedAt = '2026-11-12T00:00:00Z'): HomeDetail => ({
  ...home, updatedAt, spaces: home.spaces.map((s) => (s.id.startsWith('n') ? { ...s, placed: true, sessionPose: null, captureManaged: false } : s)),
} as unknown as HomeDetail);

/** The plan as the mode draws it on open: the block at its start pose (the camera fit of the hook). */
function startProjection(home: HomeDetail, levelId = 'l1') {
  const block = sessionBlocks(home.spaces as unknown as BlockSpaceLike[])[0]!;
  const applied = applyPlacementDraft(home, blockDraft(block.members, blockStart(home, block)));
  return fitProjection(homePlan(planInputOf(applied), levelId).extent!, 340, 272);
}
const toScreen = (p: Vec2, home: HomeDetail, levelId = 'l1'): Vec2 => {
  const proj = startProjection(home, levelId);
  return [proj.origin[0] + p[0] * proj.pixelsPerMetre, proj.origin[1] + p[1] * proj.pixelsPerMetre];
};
const pan = () => lastGestureWith('Pan', 'manualActivation')!.handlers as unknown as Handlers;
async function dragBlock(home: HomeDetail, from: Vec2, to: Vec2) {
  const a = toScreen(from, home), b = toScreen(to, home), manager = fakeStateManager();
  await act(() => { pan().onTouchesDown!(touches([a]), manager); });
  expect(manager.activate).not.toHaveBeenCalled();
  await act(() => { pan().onTouchesMove!(touches([[a[0] + DRAG_SLOP_PT + 2, a[1]]]), manager); });
  expect(manager.activate).toHaveBeenCalledTimes(1);
  await act(() => { pan().onStart!({ x: a[0], y: a[1] }); });
  await act(() => { pan().onUpdate!({ x: b[0], y: b[1] }); });
  await act(() => { pan().onEnd!({ x: b[0], y: b[1] }, true); pan().onFinalize!({}, true); });
}
const answerAlerts = (answer: 'confirm' | 'cancel') =>
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => { const list = buttons ?? []; (answer === 'confirm' ? list.at(-1) : list[0])?.onPress?.(); });

async function open(home = blockHome()) {
  current = home;
  queryClient.setQueryData(homeKey('h1'), home);
  const screen = await render(<HomeScreen />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('home-floor-plan')).toBeTruthy());
  return screen;
}
async function enter(home = blockHome()) {
  const screen = await open(home);
  await fireEvent.press(screen.getByTestId(`home-block-place-${BLOCK_KEY}`));
  await waitFor(() => expect(screen.getByTestId('block-panel')).toBeTruthy());
  return screen;
}
const members = (home: HomeDetail) => sessionBlocks(home.spaces as unknown as BlockSpaceLike[])[0]!.members;
const bodyOfPut = () => (jest.mocked(client.PUT).mock.calls[0] as unknown as [string, { params: unknown; body: { baseUpdatedAt: string; spaces: { id: string; x: number; z: number; rotationY: number }[] } }]);

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks(); resetGestures(); resetSharedValues(); resetAnimatedProps();
  useHomeCaptureStore.setState({ sessions: {}, consent: {}, resume: {}, localSessions: null });
  useBlockLinkStore.setState({ links: {} });
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 't@example.com' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', onboardingSeenMobile: true, entitlements: {} } });
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1' });
  (client.GET as jest.Mock).mockImplementation(async (path: string) => (path === '/api/v1/homes/{id}' ? ok(current) : ok([])));
  (client.PUT as jest.Mock).mockImplementation(async () => ok(placedHome(current)));
  (client.POST as jest.Mock).mockImplementation(async () => ok(placedHome(current)));
  answerAlerts('confirm');
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });

describe('S4: the pending block on the home screen', () => {
  it('shows the card "N new rooms are waiting to be placed" with a Place button, and no card for a home without a pending block', async () => {
    const screen = await open();
    expect(screen.getByTestId(`home-block-title-${BLOCK_KEY}`).props.children).toBe('3 new rooms are waiting to be placed');
    expect(screen.getByTestId(`home-block-place-${BLOCK_KEY}`)).toBeTruthy();
    expect(screen.queryByTestId('block-panel')).toBeNull();
    await cleanup();
    const without = await open({ ...blockHome(), spaces: blockHome().spaces.filter((s) => s.placed) } as HomeDetail);
    expect(without.queryByTestId(`home-block-card-${BLOCK_KEY}`)).toBeNull();
  });

  it('says it in Turkish', async () => {
    await i18n.changeLanguage('tr');
    const screen = await open();
    expect(screen.getByTestId(`home-block-title-${BLOCK_KEY}`).props.children).toBe('3 yeni oda yerleştirilmeyi bekliyor');
    expect(screen.getByText('Yerleştir')).toBeTruthy();
  });

  it('while this phone’s scan of the block is still running the button is disabled with a note; once the final layout is acknowledged it is enabled', async () => {
    const view = (active: boolean): HomeSessionView => ({
      ownerKey: 'customer', sessionId: BLOCK_KEY.toUpperCase(), entry: { sessionId: BLOCK_KEY, active } as never, session: null, layout: null, paused: null, retrying: false, running: false, skipped: 0,
      ledger: { version: 1, sessionId: BLOCK_KEY.toUpperCase(), homeId: 'h1', homeName: 'Evim', rooms: {}, layout: { sentRevision: active ? null : 0 }, resume: { homeId: 'h1' } },
    });
    useHomeCaptureStore.setState({ sessions: { [BLOCK_KEY]: view(true) } });
    const screen = await open();
    expect(screen.getByTestId(`home-block-place-${BLOCK_KEY}`).props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId(`home-block-waiting-${BLOCK_KEY}`).props.children).toBe('The scan is still running. You can place it after "Finish home".');
    await act(() => { useHomeCaptureStore.setState({ sessions: { [BLOCK_KEY]: view(false) } }); });
    await waitFor(() => expect(screen.getByTestId(`home-block-place-${BLOCK_KEY}`).props.accessibilityState.disabled).toBe(false));
    expect(screen.queryByTestId(`home-block-waiting-${BLOCK_KEY}`)).toBeNull();
    // A session of another home, or no session at all (another device, files gone after "Bitti"), never holds the block back.
    await act(() => { useHomeCaptureStore.setState({ sessions: { [BLOCK_KEY]: { ...view(true), ledger: { ...view(true).ledger, homeId: 'other' } } } }); });
    expect(screen.getByTestId(`home-block-place-${BLOCK_KEY}`).props.accessibilityState.disabled).toBe(false);
  });

  // Review 2 minor 5: the gate was open at a cold start (the uploader had not published the session yet) and while rooms of the session were held.
  describe('the "scan still running" gate (review 2, minor 5)', () => {
    const ended = (extra: { rooms?: Record<number, unknown>; layout?: Record<string, unknown> } = {}): HomeSessionView => ({
      ownerKey: 'customer', sessionId: BLOCK_KEY.toUpperCase(), entry: { sessionId: BLOCK_KEY, active: false } as never, session: null, layout: null, paused: null, retrying: false, running: false, skipped: 0,
      ledger: { version: 1, sessionId: BLOCK_KEY.toUpperCase(), homeId: 'h1', homeName: 'Evim', rooms: (extra.rooms ?? {}) as never, layout: { sentRevision: 0, ...extra.layout }, resume: { homeId: 'h1', baseElevation: 0 } },
    });
    const placeDisabled = (screen: Awaited<ReturnType<typeof open>>) => screen.getByTestId(`home-block-place-${BLOCK_KEY}`).props.accessibilityState.disabled;
    beforeEach(() => { jest.mocked(hasHomeCaptureStore).mockReturnValue(true); });

    it('is closed at a cold start until the uploader has listed the session folders, then open for a block no folder on this phone belongs to', async () => {
      const screen = await open();
      expect(placeDisabled(screen)).toBe(true);
      expect(screen.getByTestId(`home-block-waiting-${BLOCK_KEY}`)).toBeTruthy();
      await act(() => { useHomeCaptureStore.setState({ localSessions: [] }); });
      expect(placeDisabled(screen)).toBe(false);
    });
    it('stays closed while a session folder of the block exists on this phone but its state is not published yet', async () => {
      useHomeCaptureStore.setState({ localSessions: [BLOCK_KEY] });
      const screen = await open();
      expect(placeDisabled(screen)).toBe(true);
      await act(() => { useHomeCaptureStore.setState({ sessions: { [BLOCK_KEY]: ended() } }); });
      expect(placeDisabled(screen)).toBe(false);
    });
    it.each([
      ['a room waiting to be saved (quota, consent or backoff)', { 0: { state: 'pending', captureKey: 'a' } }],
      ['a room held back for an opening conflict (failed, not dismissed)', { 0: { state: 'failed', error: 'OPENING_CONFLICT', captureKey: 'a' } }],
      ['a failed room that can still be retried', { 0: { state: 'failed', error: 'LOCAL_ERROR', captureKey: 'a' } }],
    ])('is closed while the session still holds %s', async (_name, rooms) => {
      useHomeCaptureStore.setState({ localSessions: [BLOCK_KEY], sessions: { [BLOCK_KEY]: ended({ rooms }) } });
      const screen = await open();
      expect(placeDisabled(screen)).toBe(true);
    });
    it('opens when every room of the session is saved or dismissed', async () => {
      useHomeCaptureStore.setState({ localSessions: [BLOCK_KEY], sessions: { [BLOCK_KEY]: ended({ rooms: { 0: { state: 'saved', captureKey: 'a' }, 1: { state: 'failed', error: 'NO_SCAN', dismissed: true, captureKey: 'b' } } }) } });
      const screen = await open();
      expect(placeDisabled(screen)).toBe(false);
    });
    it('does not open on a layout that failed for good (the pose never reached the server), but opens once it was sent', async () => {
      useHomeCaptureStore.setState({ localSessions: [BLOCK_KEY], sessions: { [BLOCK_KEY]: ended({ layout: { sentRevision: null, errorRevision: 0, error: 'HOME_LIMIT' } }) } });
      const screen = await open();
      expect(placeDisabled(screen)).toBe(true);
      await act(() => { useHomeCaptureStore.setState({ sessions: { [BLOCK_KEY]: ended() } }); });
      expect(placeDisabled(screen)).toBe(false);
    });
    it('without the native store (another platform) nothing waits for a listing that will never come', async () => {
      jest.mocked(hasHomeCaptureStore).mockReturnValue(false);
      const screen = await open();
      expect(placeDisabled(screen)).toBe(false);
    });
  });

  it('opens the block mode: the card gives way to the panel, the single-room entry and "add rooms" are hidden, nothing is written', async () => {
    const screen = await enter();
    expect(screen.queryByTestId(`home-block-card-${BLOCK_KEY}`)).toBeNull();
    expect(screen.queryByTestId('home-placement-enter')).toBeNull();
    expect(screen.queryByTestId('home-add-rooms')).toBeNull();
    expect(screen.queryByTestId('placement-panel')).toBeNull();
    expect(screen.getByTestId('home-plan-selected-group')).toBeTruthy();
    expect(screen.getByTestId('block-hint')).toBeTruthy();
    expect(client.PUT).not.toHaveBeenCalled();
  });

  it('drags the block by touching ANY member: Kaydet then sends one PUT naming exactly the three members with the dragged poses and the home version', async () => {
    const home = blockHome();
    const screen = await enter(home);
    // The touch starts inside the third room (n3, turned a quarter: its 3 x 3 square spans x 0..3, z -3..0 from its origin); the whole block moves 2 m right and 1 m down.
    const block = sessionBlocks(home.spaces as unknown as BlockSpaceLike[])[0]!;
    const start = blockDraft(block.members, blockStart(home, block));
    const n3 = start.n3!;
    await dragBlock(home, [n3.x + 1.5, n3.z - 1.5], [n3.x + 3.5, n3.z - 0.5]);
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    const [path, init] = bodyOfPut();
    expect(path).toBe(PUT_BLOCK);
    expect(init.params).toEqual({ path: { id: 'h1', sessionKey: BLOCK_KEY } });
    expect(init.body.baseUpdatedAt).toBe(home.updatedAt);
    expect(Object.keys(init.body).sort()).toEqual(['baseUpdatedAt', 'spaces']);
    expect(init.body.spaces.map((s) => s.id)).toEqual(['n1', 'n2', 'n3']);
    for (const s of init.body.spaces) {
      const from = start[s.id]!;
      expect(s.x).toBeCloseTo(from.x + 2, 6);
      expect(s.z).toBeCloseTo(from.z + 1, 6);
      expect(s.rotationY).toBeCloseTo(((from.rotationY + Math.PI) % (2 * Math.PI)) - Math.PI, 6);
      expect(Object.keys(s).sort()).toEqual(['id', 'rotationY', 'x', 'z']);
    }
  });

  it('after the answer the home in the cache is the answer, the mode closes, the block card is gone and "saved" is said', async () => {
    const home = blockHome();
    const answer = placedHome(home, '2026-11-12T00:00:00Z');
    (client.PUT as jest.Mock).mockResolvedValue(ok(answer));
    const screen = await enter(home);
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(screen.queryByTestId('block-panel')).toBeNull());
    expect(queryClient.getQueryData(homeKey('h1'))).toEqual(answer);
    expect(toast.show).toHaveBeenCalledWith('New rooms placed');
    await waitFor(() => expect(screen.queryByTestId(`home-block-card-${BLOCK_KEY}`)).toBeNull());
  });

  it('Rotate 90 and nudge are one undo step each for the whole block, Geri al brings the previous pose back', async () => {
    const home = blockHome();
    const screen = await enter(home);
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('block-turn-90-left'));
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('block-undo'));
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('block-nudge-right'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    const block = sessionBlocks(home.spaces as unknown as BlockSpaceLike[])[0]!;
    const start = blockDraft(block.members, blockStart(home, block));
    for (const s of bodyOfPut()[1].body.spaces) {
      expect(s.x).toBeCloseTo(start[s.id]!.x + 0.01, 9);
      expect(s.z).toBeCloseTo(start[s.id]!.z, 9);
    }
  });

  it('a block moved onto an old room shows the overlap marks and asks before saving; the answer is respected', async () => {
    const home = blockHome();
    const screen = await enter(home);
    const block = sessionBlocks(home.spaces as unknown as BlockSpaceLike[])[0]!;
    const n1 = blockDraft(block.members, blockStart(home, block)).n1!;
    // n1 (4 x 3) at x 6..10: seven metres left puts it inside the old salon (x 0..5, z 0..4).
    await dragBlock(home, [n1.x + 1, n1.z + 1], [n1.x - 6, n1.z + 1]);
    expect(screen.getByTestId('block-mark-overlaps').props.children).toBeTruthy();
    answerAlerts('cancel');
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(expect.stringMatching(/warning/), undefined, expect.any(Array), expect.anything()));
    expect(client.PUT).not.toHaveBeenCalled();
    answerAlerts('confirm');
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
  });

  it('Vazgeç with nothing changed closes at once and leaves the block pending; with changes it asks first', async () => {
    const screen = await enter();
    await fireEvent.press(screen.getByTestId('block-cancel'));
    expect(Alert.alert).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('block-panel')).toBeNull());
    expect(screen.getByTestId(`home-block-card-${BLOCK_KEY}`)).toBeTruthy();
    expect(client.PUT).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId(`home-block-place-${BLOCK_KEY}`));
    await fireEvent.press(screen.getByTestId('block-nudge-right'));
    answerAlerts('cancel');
    await fireEvent.press(screen.getByTestId('block-cancel'));
    expect(Alert.alert).toHaveBeenCalledWith('Discard your changes?', undefined, expect.any(Array), expect.anything());
    expect(screen.getByTestId('block-panel')).toBeTruthy();
    answerAlerts('confirm');
    await fireEvent.press(screen.getByTestId('block-cancel'));
    await waitFor(() => expect(screen.queryByTestId('block-panel')).toBeNull());
    expect(screen.getByTestId(`home-block-card-${BLOCK_KEY}`)).toBeTruthy();
    expect(client.PUT).not.toHaveBeenCalled();
  });

  it('409 BLOCK_CHANGED: the home is reloaded, the mode closes and the user is told in Turkish; nothing is kept that is not true any more', async () => {
    await i18n.changeLanguage('tr');
    const home = blockHome();
    const screen = await enter(home);
    // Another client placed n3 by hand meanwhile: the block is now n1 and n2.
    const fresh = { ...home, updatedAt: '2026-11-11T00:00:00Z', spaces: home.spaces.map((s) => (s.id === 'n3' ? { ...s, placed: true, sessionPose: null } : s)) } as unknown as HomeDetail;
    current = fresh;
    (client.PUT as jest.Mock).mockResolvedValue(fail(409, 'BLOCK_CHANGED', { missing: [], unexpected: ['n3'] }));
    const gets = jest.mocked(client.GET).mock.calls.length;
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('yeniden yüklendi')));
    expect(jest.mocked(client.GET).mock.calls.length).toBeGreaterThan(gets);
    expect(queryClient.getQueryData(homeKey('h1'))).toEqual(fresh);
    expect(screen.queryByTestId('block-panel')).toBeNull();
    expect(screen.getByTestId(`home-block-title-${BLOCK_KEY}`).props.children).toBe('2 yeni oda yerleştirilmeyi bekliyor');
  });

  it('409 HOME_CHANGED with the same block still pending: the draft is kept on the new base and the user is told', async () => {
    const home = blockHome();
    const screen = await enter(home);
    await fireEvent.press(screen.getByTestId('block-nudge-down'));
    const fresh = { ...home, updatedAt: '2026-11-11T00:00:00Z' } as HomeDetail;
    current = fresh;
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Your placement was kept')));
    expect(screen.getByTestId('block-panel')).toBeTruthy();
    (client.PUT as jest.Mock).mockResolvedValue(ok(placedHome(fresh)));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(2));
    const second = jest.mocked(client.PUT).mock.calls[1] as unknown as [string, { body: { baseUpdatedAt: string; spaces: { id: string }[] } }];
    expect(second[1].body.baseUpdatedAt).toBe('2026-11-11T00:00:00Z');
    expect(second[1].body.spaces.map((s) => s.id)).toEqual(['n1', 'n2', 'n3']);
  });

  it('HOME_CHANGED: the kept draft is rebuilt from the FRESH members (a room edit elsewhere shifted a stored session pose), so no entry is offset by that shift', async () => {
    const home = blockHome();
    const screen = await enter(home);
    await fireEvent.press(screen.getByTestId('block-nudge-down'));
    const block = sessionBlocks(home.spaces as unknown as BlockSpaceLike[])[0]!;
    const moved = translateBlock(blockStart(home, block), 0, 0.01);
    // n2's origin was shifted by 0.5 m in its session frame (a polygon edit moves `session_pose`, D4).
    const fresh = { ...home, updatedAt: '2026-11-11T00:00:00Z', spaces: home.spaces.map((s) => (s.id === 'n2'
      ? { ...s, sessionPose: { ...(s as unknown as { sessionPose: { key: string; x: number; z: number; rotationY: number } }).sessionPose, x: (s as unknown as { sessionPose: { x: number } }).sessionPose.x + 0.5 } } : s)) } as unknown as HomeDetail;
    current = fresh;
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('Your placement was kept')));
    (client.PUT as jest.Mock).mockResolvedValue(ok(placedHome(fresh)));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(2));
    const freshMembers = sessionBlocks(fresh.spaces as unknown as BlockSpaceLike[])[0]!.members;
    const expected = blockDraft(freshMembers, moved);
    const sent = (jest.mocked(client.PUT).mock.calls[1] as unknown as [string, { body: { spaces: { id: string; x: number; z: number; rotationY: number }[] } }])[1].body.spaces;
    for (const s of sent) {
      expect(s.x).toBeCloseTo(expected[s.id]!.x, 9);
      expect(s.z).toBeCloseTo(expected[s.id]!.z, 9);
    }
    // n2 really is placed differently from the stale draft: the old session pose would have given 0.5 m less.
    const stale = blockDraft(members(home), moved);
    expect(Math.abs(sent.find((s) => s.id === 'n2')!.x - stale.n2!.x)).toBeGreaterThan(0.1);
  });

  it('409 where the earlier write already went through (every member sits at the draft pose) is a success', async () => {
    const home = blockHome();
    const screen = await enter(home);
    const block = sessionBlocks(home.spaces as unknown as BlockSpaceLike[])[0]!;
    const start = blockDraft(block.members, blockStart(home, block));
    const fresh = { ...placedHome(home), spaces: placedHome(home).spaces.map((s) => (start[s.id] ? { ...s, ...start[s.id] } : s)) } as unknown as HomeDetail;
    current = fresh;
    (client.PUT as jest.Mock).mockResolvedValue(fail(409, 'BLOCK_CHANGED'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('New rooms placed'));
    expect(screen.queryByTestId('block-panel')).toBeNull();
  });

  it('the stair errors keep the draft, like the single-room save', async () => {
    const screen = await enter();
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'STAIR_OVERLAP'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('A staircase would overlap another one. Nothing was saved.'));
    expect(screen.getByTestId('block-panel')).toBeTruthy();
  });

  it('the single-room mode is unchanged: it opens its own panel, and the block card gives way to it', async () => {
    const screen = await open();
    expect(screen.getByTestId(`home-block-card-${BLOCK_KEY}`)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-placement-enter'));
    await waitFor(() => expect(screen.getByTestId('placement-panel')).toBeTruthy());
    expect(screen.queryByTestId('block-panel')).toBeNull();
    expect(screen.queryByTestId(`home-block-card-${BLOCK_KEY}`)).toBeNull();
    await fireEvent.press(screen.getByTestId('placement-cancel'));
    await waitFor(() => expect(screen.getByTestId(`home-block-card-${BLOCK_KEY}`)).toBeTruthy());
  });
});

describe('S5: the door snap in block mode', () => {
  const pickDoors = async (screen: Awaited<ReturnType<typeof enter>>, oldRoom: string, oldDoor: string, newRoom: string, newDoor: string) => {
    await fireEvent.press(screen.getByTestId('block-door-open'));
    await fireEvent.press(screen.getByTestId(`block-door-old-room-${oldRoom}`));
    await fireEvent.press(screen.getByTestId(`block-door-old-door-${oldDoor}`));
    await fireEvent.press(screen.getByTestId(`block-door-new-room-${newRoom}`));
    await fireEvent.press(screen.getByTestId(`block-door-new-door-${newDoor}`));
  };

  it('lists the doors of the old rooms and of the new rooms with width and wall number; windows and doors already in a connection are not offered', async () => {
    const connections = [{ id: 'c1', kind: 'DOOR', source: 'CAPTURE', params: null, stale: false, spaceAId: 'n2', openingAId: 'nd2', spaceBId: null, openingBId: null }];
    const screen = await enter(blockHome({ connections }));
    await fireEvent.press(screen.getByTestId('block-door-open'));
    expect(screen.getByTestId('block-door-old-room-o1')).toBeTruthy();
    expect(screen.getByTestId('block-door-old-room-o2')).toBeTruthy();
    expect(screen.queryByTestId('block-door-new-room-n2')).toBeNull();
    expect(screen.queryByTestId('block-door-new-room-n3')).toBeNull();
    await fireEvent.press(screen.getByTestId('block-door-new-room-n1'));
    expect(screen.getByText('Door 90 cm, wall 4')).toBeTruthy();
    expect(screen.queryByTestId('block-door-new-door-nw1')).toBeNull();
  });

  it('OK: the block lands on the doors at once as ONE undo step, the card says the numbers and that the pair will be linked', async () => {
    const home = blockHome();
    const answer = placedHome(home, '2026-11-12T00:00:00Z');
    (client.PUT as jest.Mock).mockResolvedValue(ok(answer));
    const screen = await enter(home);
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    expect(screen.getByTestId('block-door-result').props.children).toMatch(/^Door 90 cm, offset 0 cm\./);
    expect(screen.getByTestId('block-door-link-note')).toBeTruthy();
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('block-undo'));
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
  });

  it('after Kaydet the placement is saved first and the matched pair becomes a DOOR connection with the answer’s version; the poses are the single-session truth', async () => {
    const home = blockHome();
    const answer = placedHome(home, '2026-11-12T00:00:00Z');
    (client.PUT as jest.Mock).mockResolvedValue(ok(answer));
    const order: string[] = [];
    (client.PUT as jest.Mock).mockImplementation(async () => { order.push('put'); return ok(answer); });
    (client.POST as jest.Mock).mockImplementation(async () => { order.push('post'); return ok(answer); });
    const screen = await enter(home);
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    expect(order).toEqual(['put', 'post']);
    for (const s of bodyOfPut()[1].body.spaces) {
      const truth = TRUE_POSE(s.id as 'n1' | 'n2' | 'n3');
      expect(s.x).toBeCloseTo(truth.x, 6);
      expect(s.z).toBeCloseTo(truth.z, 6);
      expect(Math.abs(Math.atan2(Math.sin(s.rotationY - truth.rotationY), Math.cos(s.rotationY - truth.rotationY)))).toBeLessThan(1e-6);
    }
    expect(client.POST).toHaveBeenCalledWith(POST_LINK, { params: { path: { id: 'h1' } }, body: { kind: 'DOOR', spaceAId: 'o1', openingAId: 'od', spaceBId: 'n1', openingBId: 'nd', baseUpdatedAt: '2026-11-12T00:00:00Z' } });
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('New rooms placed, door linked'));
  });

  it('a link that fails keeps "Link the door": the card survives leaving the mode, and a retry (without the stale version) closes it', async () => {
    const home = blockHome();
    (client.POST as jest.Mock).mockResolvedValueOnce(fail(409, 'OPENING_IN_USE'));
    const screen = await enter(home);
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(screen.getByTestId('home-block-link-card')).toBeTruthy());
    expect(screen.queryByTestId('block-panel')).toBeNull();
    expect(screen.getByTestId('home-block-link-text').props.children).toBe('One of these doors already belongs to another connection.');
    (client.POST as jest.Mock).mockResolvedValue(ok(placedHome(home)));
    await fireEvent.press(screen.getByTestId('block-link-retry'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(2));
    expect(jest.mocked(client.POST).mock.calls[1]![1]).toEqual({ params: { path: { id: 'h1' } }, body: { kind: 'DOOR', spaceAId: 'o1', openingAId: 'od', spaceBId: 'n1', openingBId: 'nd' } });
    await waitFor(() => expect(screen.queryByTestId('home-block-link-card')).toBeNull());
  });

  it('a pair the block moved off (turned 90 degrees after the snap) is not linked, and the user is told', async () => {
    const screen = await enter();
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    await fireEvent.press(screen.getByTestId('block-turn-90-left'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('New rooms placed. The door was not linked because the block moved off it.'));
    expect(client.POST).not.toHaveBeenCalled();
  });

  it('the "will be linked" note is true only while the pair holds: a 90 degree turn takes it away, Geri al brings it back', async () => {
    const screen = await enter();
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    expect(screen.getByTestId('block-door-link-note')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('block-turn-90-left'));
    expect(screen.queryByTestId('block-door-link-note')).toBeNull();
    await fireEvent.press(screen.getByTestId('block-undo'));
    expect(screen.getByTestId('block-door-link-note')).toBeTruthy();
  });

  it('a small nudge after the snap keeps the pair (within the door tolerance) and still links it', async () => {
    const screen = await enter();
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    await fireEvent.press(screen.getByTestId('block-nudge-right'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
  });

  it('LEVEL: doors on different floors give a reason and nothing moves', async () => {
    const screen = await enter();
    await pickDoors(screen, 'o3', 'o3d', 'n1', 'nd');
    expect(screen.getByTestId('block-door-result').props.children).toBe('These doors are on different floors. The block did not move.');
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByTestId('block-door-link-note')).toBeNull();
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    expect(client.POST).not.toHaveBeenCalled();
  });

  it('WIDTH: a 150 cm opening is not a 90 cm door; the reason names the difference and nothing moves', async () => {
    const screen = await enter();
    await pickDoors(screen, 'o2', 'ow', 'n1', 'nd');
    expect(screen.getByTestId('block-door-result').props.children).toBe('The door widths differ by 60 cm; they cannot be the same door. The block did not move.');
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
  });

  it('NO_MATCH: the reason is shown and nothing moves', async () => {
    const engine = jest.requireMock('@keyif/scene-engine') as { blockDoorSnap: jest.Mock };
    engine.blockDoorSnap.mockReturnValueOnce({ reason: 'NO_MATCH', block: null, candidates: [], widthDelta: 0, offsetAlong: 0, gapAcross: 0 });
    const screen = await enter();
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    expect(screen.getByTestId('block-door-result').props.children).toBe('The doors do not match. Place the block by hand.');
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
  });

  it('AMBIGUOUS: a door on an interior wall offers two candidates; nothing moves until one is chosen, then it is one undo step', async () => {
    const screen = await enter(blockHome({ structureBlock: true }));
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    expect(screen.getByTestId('block-door-result').props.children).toBe('Two placements are possible. Pick one.');
    expect(screen.getByTestId('block-door-candidate-0')).toBeTruthy();
    expect(screen.getByTestId('block-door-candidate-1')).toBeTruthy();
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('block-door-candidate-1'));
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(false);
    expect(screen.queryByTestId('block-door-candidate-0')).toBeNull();
    await fireEvent.press(screen.getByTestId('block-undo'));
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
  });

  it('"Change door" forgets the pair (no link) and keeps the position', async () => {
    const screen = await enter();
    await pickDoors(screen, 'o1', 'od', 'n1', 'nd');
    await fireEvent.press(screen.getByTestId('block-door-clear'));
    expect(screen.queryByTestId('block-door-link-note')).toBeNull();
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    expect(client.POST).not.toHaveBeenCalled();
  });
});

describe('review 2, minors 6 to 8: the door pair and its link', () => {
  const pick = async (screen: Awaited<ReturnType<typeof enter>>, oldRoom: string, oldDoor: string, newRoom: string, newDoor: string) => {
    await fireEvent.press(screen.getByTestId('block-door-open'));
    await fireEvent.press(screen.getByTestId(`block-door-old-room-${oldRoom}`));
    await fireEvent.press(screen.getByTestId(`block-door-old-door-${oldDoor}`));
    await fireEvent.press(screen.getByTestId(`block-door-new-room-${newRoom}`));
    await fireEvent.press(screen.getByTestId(`block-door-new-door-${newDoor}`));
  };
  const linkBody = (updatedAt: string) => ({ kind: 'DOOR', spaceAId: 'o1', openingAId: 'od', spaceBId: 'n1', openingBId: 'nd', baseUpdatedAt: updatedAt });

  it('6: closing the door picker after a successful snap keeps the pair; the note stays visible and Kaydet still links it and says so', async () => {
    const home = blockHome();
    (client.PUT as jest.Mock).mockResolvedValue(ok(placedHome(home)));
    const screen = await enter(home);
    await pick(screen, 'o1', 'od', 'n1', 'nd');
    expect(screen.getByTestId('block-door-link-note')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('block-door-open')); // "Close"
    expect(screen.queryByTestId('block-door-picker')).toBeNull();
    expect(screen.getByTestId('block-door-link-note')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('New rooms placed, door linked'));
  });

  it('7: a new pick that does not snap drops the stale pair: no note, no link on Kaydet', async () => {
    const home = blockHome();
    (client.PUT as jest.Mock).mockResolvedValue(ok(placedHome(home)));
    const screen = await enter(home);
    await pick(screen, 'o1', 'od', 'n1', 'nd');
    expect(screen.getByTestId('block-door-link-note')).toBeTruthy();
    // The old door is changed to a 150 cm opening: WIDTH, nothing moves, and the first pair is no longer what the user picked.
    await fireEvent.press(screen.getByTestId('block-door-old-room-o2'));
    expect(screen.queryByTestId('block-door-link-note')).toBeNull();
    await fireEvent.press(screen.getByTestId('block-door-old-door-ow'));
    expect(screen.getByTestId('block-door-result').props.children).toMatch(/differ by 60 cm/);
    expect(screen.queryByTestId('block-door-link-note')).toBeNull();
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    expect(client.POST).not.toHaveBeenCalled();
  });

  it('8: a 409 where the earlier write already went through still creates the door link, with the fresh version', async () => {
    const home = blockHome();
    const screen = await enter(home);
    await pick(screen, 'o1', 'od', 'n1', 'nd');
    const placed = placedHome(home, '2026-11-13T00:00:00Z');
    current = { ...placed, spaces: placed.spaces.map((s) => (s.id.startsWith('n') ? { ...s, ...TRUE_POSE(s.id as 'n1' | 'n2' | 'n3') } : s)) } as unknown as HomeDetail;
    (client.PUT as jest.Mock).mockResolvedValue(fail(409, 'BLOCK_CHANGED'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    expect(client.POST).toHaveBeenCalledWith(POST_LINK, { params: { path: { id: 'h1' } }, body: linkBody('2026-11-13T00:00:00Z') });
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('New rooms placed, door linked'));
  });

  it('8: ... and does not link a pair the fresh home already holds as a connection', async () => {
    const home = blockHome();
    const screen = await enter(home);
    await pick(screen, 'o1', 'od', 'n1', 'nd');
    const placed = placedHome(home, '2026-11-13T00:00:00Z');
    const connection = { id: 'c9', kind: 'DOOR', source: 'USER', params: null, stale: false, spaceAId: 'o1', openingAId: 'od', spaceBId: 'n1', openingBId: 'nd' };
    current = { ...placed, connections: [connection], spaces: placed.spaces.map((s) => (s.id.startsWith('n') ? { ...s, ...TRUE_POSE(s.id as 'n1' | 'n2' | 'n3') } : s)) } as unknown as HomeDetail;
    (client.PUT as jest.Mock).mockResolvedValue(fail(409, 'BLOCK_CHANGED'));
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('New rooms placed'));
    expect(client.POST).not.toHaveBeenCalled();
  });

  it('8: a link that fails after the user left the screen is still there when the home screen opens again', async () => {
    const home = blockHome();
    (client.PUT as jest.Mock).mockResolvedValue(ok(placedHome(home)));
    let rejectLink!: (value: unknown) => void;
    (client.POST as jest.Mock).mockReturnValue(new Promise((resolve) => { rejectLink = resolve; }));
    const screen = await enter(home);
    await pick(screen, 'o1', 'od', 'n1', 'nd');
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledTimes(1));
    await cleanup(); // the user left the screen while the link call was in flight
    await act(async () => { rejectLink(fail(409, 'OPENING_IN_USE')); });
    expect(useBlockLinkStore.getState().links.h1).toMatchObject({ homeId: 'h1', reason: 'inUse', body: { kind: 'DOOR', spaceAId: 'o1', openingBId: 'nd' } });
    expect(useBlockLinkStore.getState().links.h1!.body).not.toHaveProperty('baseUpdatedAt');
    const again = await open(placedHome(home));
    expect(again.getByTestId('home-block-link-card')).toBeTruthy();
    expect(again.getByTestId('home-block-link-text').props.children).toBe('One of these doors already belongs to another connection.');
    // Another home never shows it.
    expect(useBlockLinkStore.getState().links.other).toBeUndefined();
    (client.POST as jest.Mock).mockResolvedValue(ok(placedHome(home)));
    await fireEvent.press(again.getByTestId('block-link-retry'));
    await waitFor(() => expect(again.queryByTestId('home-block-link-card')).toBeNull());
    expect(useBlockLinkStore.getState().links.h1).toBeUndefined();
  });
});

describe('P3-5 Rev 3: "Kaymaları düzelt" in block mode', () => {
  const snapThenNudge = async (screen: Awaited<ReturnType<typeof enter>>) => {
    await fireEvent.press(screen.getByTestId('block-door-open'));
    await fireEvent.press(screen.getByTestId('block-door-old-room-o1'));
    await fireEvent.press(screen.getByTestId('block-door-old-door-od'));
    await fireEvent.press(screen.getByTestId('block-door-new-room-n1'));
    await fireEvent.press(screen.getByTestId('block-door-new-door-nd'));
    await fireEvent.press(screen.getByTestId('block-step-5'));
    await fireEvent.press(screen.getByTestId('block-nudge-left'));
  };

  it('the button is in the block panel only: a home without a pending block and the single-room mode have none', async () => {
    const plain = await open(placedHome(blockHome()));
    expect(plain.queryByTestId('block-align-run')).toBeNull();
    expect(plain.queryByTestId('home-block-panel-card')).toBeNull();
    await cleanup();
    const screen = await open();
    expect(screen.queryByTestId('block-align-run')).toBeNull();
    await fireEvent.press(screen.getByTestId('home-placement-enter'));
    await waitFor(() => expect(screen.getByTestId('placement-panel')).toBeTruthy());
    expect(screen.queryByTestId('block-align-run')).toBeNull();
    expect(screen.getByTestId('placement-align-level')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('placement-cancel'));
    await waitFor(() => expect(screen.getByTestId(`home-block-card-${BLOCK_KEY}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`home-block-place-${BLOCK_KEY}`));
    await waitFor(() => expect(screen.getByTestId('block-align-run')).toBeTruthy());
  });

  it('MOVED: the summary card of the normal mode appears, and Geri al takes the whole result back in one tap', async () => {
    const screen = await enter();
    await snapThenNudge(screen);
    expect(screen.queryByTestId('placement-align-summary')).toBeNull();
    await fireEvent.press(screen.getByTestId('block-align-run'));
    await waitFor(() => expect(screen.getByTestId('placement-align-summary')).toBeTruthy());
    expect(screen.getByTestId('placement-align-move-block')).toBeTruthy();
    expect(screen.getByText(/^New rooms: .* right$/)).toBeTruthy();
    expect(screen.getByTestId('placement-align-fixed').props.children).toBe('Stayed in place: Salon, Mutfak, Yatak');
    expect(screen.queryByTestId('block-align-note')).toBeNull();
    // one tap on Geri al removes the result and its card (the step before it is the nudge)
    await fireEvent.press(screen.getByTestId('block-undo'));
    expect(screen.queryByTestId('placement-align-summary')).toBeNull();
  });

  it('NONE: one plain sentence, no card, nothing moves and nothing new to undo', async () => {
    const screen = await enter();
    await fireEvent.press(screen.getByTestId('block-align-run'));
    await waitFor(() => expect(screen.getByTestId('block-align-note')).toBeTruthy());
    expect(screen.getByTestId('block-align-note').props.children).toBe('No shared wall or door with the rooms of the home was found.');
    expect(screen.queryByTestId('placement-align-summary')).toBeNull();
    expect(screen.getByTestId('block-undo').props.accessibilityState.disabled).toBe(true);
  });

  it('is disabled while a save is in flight', async () => {
    let resolvePut!: (value: unknown) => void;
    (client.PUT as jest.Mock).mockReturnValue(new Promise((resolve) => { resolvePut = resolve; }));
    const screen = await enter();
    expect(screen.getByTestId('block-align-run').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('block-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('block-align-run').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('block-align-run'));
    expect(screen.queryByTestId('block-align-note')).toBeNull();
    await act(async () => { resolvePut(ok(placedHome(current))); });
  });
});
