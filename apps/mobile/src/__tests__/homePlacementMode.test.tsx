import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert, BackHandler } from 'react-native';
import type { ReactNode } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { homePlan, proposeAlignment, sharedWalls } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import HomeScreen from '../app/homes/[id]';
import { fitProjection } from '../rooms/HomeFloorPlan';
import { DRAG_SLOP_PT, LIVE_THROTTLE_MS, stripPoseOf } from '../rooms/placementLayout';
import { useHomePlacement } from '../rooms/useHomePlacement';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { homeKey, type HomeDetail } from '../capture/homeCapture.api';
import { animatedPropsOf, fakeStateManager, lastGestureWith, resetAnimatedProps, resetGestures, resetSharedValues, sharedValues } from '../test-utils/gestureMocks';
import { placementHome, planInputOf, space } from '../test-utils/placementHome';
import { playTouch, touches } from '../test-utils/panArbiter';
import { toast } from '../ui';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
// Passes through; one test makes the shared-wall pass fail to see the save prompt.
jest.mock('@keyif/scene-engine', () => {
  const actual = jest.requireActual('@keyif/scene-engine');
  return { ...actual, sharedWalls: jest.fn(actual.sharedWalls), proposeAlignment: jest.fn(actual.proposeAlignment) };
});
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PUT: jest.fn(), PATCH: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
const mockNavigation = { addListener: jest.fn(() => jest.fn()), dispatch: jest.fn() };
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, Redirect: () => null, useLocalSearchParams: jest.fn(), useNavigation: () => mockNavigation,
  useFocusEffect: jest.fn((callback: () => void) => jest.requireActual('react').useEffect(callback, [callback])),
}));
jest.mock('../capture/homeCapture', () => ({ ...jest.requireActual('../capture/homeCapture'), isHomeCaptureAvailable: jest.fn(() => true) }));
jest.mock('../capture/HomeRoomOpenings', () => ({ HomeRoomOpenings: jest.fn(() => null) }));
jest.mock('../rooms/openRoom', () => ({ openRoom: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const fail = (status: number, code: string, details?: unknown) => ({ error: { statusCode: status, code, message: code, details }, response: { ok: false, status } });
type Handlers = Record<string, (...args: unknown[]) => void>;
const sleep = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

let current: HomeDetail;
const base = placementHome();
const projectionOf = (home: HomeDetail, levelId: string) => fitProjection(homePlan(planInputOf(home), levelId).extent!, 340, 272);
const toScreen = (p: Vec2, levelId = 'l1', home = base): Vec2 => {
  const proj = projectionOf(home, levelId);
  return [proj.origin[0] + p[0] * proj.pixelsPerMetre, proj.origin[1] + p[1] * proj.pixelsPerMetre];
};
async function tap(p: Vec2, levelId = 'l1', home = base) {
  const at = toScreen(p, levelId, home);
  await act(() => { (lastGestureWith('Tap', 'maxDistance')!.handlers as unknown as Handlers).onEnd!({ x: at[0], y: at[1] }, true); });
}
const pan = () => lastGestureWith('Pan', 'manualActivation')!.handlers as unknown as Handlers;
const tapHandlers = () => lastGestureWith('Tap', 'maxDistance')!.handlers as unknown as Handlers;
/** A touch played through the pan and the tap behind it (see `playTouch`): the pan arms on touch down and activates after the slop. */
const touch = (down: Vec2, moves: Vec2[] = [], up?: Vec2) => playTouch(pan(), tapHandlers(), toScreen(down), moves.map((m) => toScreen(m)), up ? toScreen(up) : undefined);
async function dragStart(from: Vec2, to: Vec2, levelId = 'l1') {
  const a = toScreen(from, levelId), b = toScreen(to, levelId), manager = fakeStateManager();
  await act(() => { pan().onTouchesDown!(touches([a]), manager); });
  expect(manager.activate).not.toHaveBeenCalled();
  await act(() => { pan().onTouchesMove!(touches([[a[0] + DRAG_SLOP_PT + 2, a[1]]]), manager); });
  expect(manager.activate).toHaveBeenCalledTimes(1);
  await act(() => { pan().onStart!({ x: a[0], y: a[1] }); });
  await act(() => { pan().onUpdate!({ x: b[0], y: b[1] }); });
  return b;
}
async function dragEnd(b: Vec2) {
  await act(() => { pan().onEnd!({ x: b[0], y: b[1] }, true); pan().onFinalize!({}, true); });
}
async function drag(from: Vec2, to: Vec2, levelId = 'l1') { await dragEnd(await dragStart(from, to, levelId)); }
const alertSpy = () => jest.spyOn(Alert, 'alert');
/** The next Alert is answered with the button at `index` (-1 = the last one, the confirm button). */
function answerAlerts(answer: 'confirm' | 'cancel') {
  return alertSpy().mockImplementation((_title, _message, buttons) => { const list = buttons ?? []; (answer === 'confirm' ? list.at(-1) : list[0])?.onPress?.(); });
}

async function open(home = base) {
  current = home;
  queryClient.setQueryData(homeKey('h1'), home);
  const screen = await render(<HomeScreen />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('home-placement-enter')).toBeTruthy());
  return screen;
}
async function enter(home = base) {
  const screen = await open(home);
  await fireEvent.press(screen.getByTestId('home-placement-enter'));
  await waitFor(() => expect(screen.getByTestId('placement-panel')).toBeTruthy());
  await fireEvent(screen.getByTestId('placement-snap'), 'valueChange', false);
  return screen;
}

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks(); resetGestures(); resetSharedValues(); resetAnimatedProps();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 't@example.com' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', onboardingSeenMobile: true, entitlements: {} } });
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1' });
  (client.GET as jest.Mock).mockImplementation(async (path: string) => (path === '/api/v1/homes/{id}' ? ok(current) : ok([])));
  (client.PUT as jest.Mock).mockResolvedValue(ok({ ...base, updatedAt: '2026-11-10T09:00:00Z' }));
  answerAlerts('confirm');
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });

describe('layout mode on the home screen', () => {
  it('opens from "Adjust placement", shows the banner and rescan line, and closes without a prompt when nothing changed', async () => {
    const screen = await open();
    expect(screen.queryByTestId('placement-panel')).toBeNull();
    await fireEvent.press(screen.getByTestId('home-placement-enter'));
    expect(screen.getByTestId('placement-banner').props.children).toBe("Rooms are scanned separately; you correct the shift between them here. The rooms' own measurements do not change. Other rooms stay where they are.");
    expect(screen.getByTestId('placement-rescan-line').props.children).toBe('Rooms placed by hand are not placed automatically by later scans.');
    expect(screen.getByTestId('placement-footer').props.children).toBe('This plan rests on the scan and on manual adjustment; it is not an exact measurement.');
    expect(screen.queryByTestId('home-placement-enter')).toBeNull();
    // P3-5a: "Odaya devam / oda ekle" is offered outside the layout mode only (a scan session mid-edit would race the draft).
    expect(screen.queryByTestId('home-add-rooms')).toBeNull();
    expect(screen.getByTestId('placement-snap').props.value).toBe(true); // snaps are on by default
    await fireEvent.press(screen.getByTestId('placement-cancel'));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(screen.queryByTestId('placement-panel')).toBeNull();
    expect(screen.getByTestId('home-placement-enter')).toBeTruthy();
    expect(screen.getByTestId('home-add-rooms')).toBeTruthy();
  });
  it('has no entry for a home with fewer than two rooms', async () => {
    current = placementHome({}, [space('s-a', 'l1', 'Salon', 4, 3)]);
    queryClient.setQueryData(homeKey('h1'), current);
    const screen = await render(<HomeScreen />, { wrapper });
    await waitFor(() => expect(screen.getByTestId('home-floor-plan')).toBeTruthy());
    expect(screen.queryByTestId('home-placement-enter')).toBeNull();
  });
  it('selects a room by tap and deselects on an empty tap', async () => {
    const screen = await enter();
    expect(screen.getByTestId('placement-hint')).toBeTruthy();
    await tap([2, 1.5]);
    expect(screen.getByText('Selected: Salon')).toBeTruthy();
    await tap([2, 6]);
    expect(screen.queryByTestId('placement-selected')).toBeNull();
  });
  it('drags the selected room, shows the shift, and Geri al brings it back', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await drag([2, 1.5], [1.8, 1.5]);
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 20 cm left');
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('placement-undo'));
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: none');
    expect(screen.getByTestId('placement-undo').props.accessibilityState.disabled).toBe(true);
  });
  it('a touch on a room that is not selected does not start a drag', async () => {
    await enter();
    await tap([2, 1.5]);
    const manager = fakeStateManager();
    await act(() => { pan().onTouchesDown!(touches([toScreen([5.5, 1.5])]), manager); });
    expect(manager.fail).toHaveBeenCalledTimes(1);
    expect(manager.activate).not.toHaveBeenCalled();
  });
  it('moves the dragged room by transform and refreshes the feedback only on the throttle', async () => {
    // Animation frames are held by hand, to see the transform reset wait for the frame after the commit.
    const frames: FrameRequestCallback[] = [];
    jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length; });
    jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined);
    const screen = await enter();
    await tap([2, 1.5]);
    const b = await dragStart([2, 1.5], [2, 1.6]);
    // Nothing is in React state yet: no readout, but the group already carries the move.
    expect(screen.queryByTestId('home-plan-readout')).toBeNull();
    await sleep(160);
    expect(screen.getByTestId('home-plan-readout')).toBeTruthy();
    const proj = projectionOf(base, 'l1');
    const matrix = (animatedPropsOf('home-plan-selected-group') as { matrix: number[] }).matrix;
    expect(matrix[4]).toBeCloseTo(0, 6);
    expect(matrix[5]).toBeCloseTo(0.1 * proj.pixelsPerMetre, 3);
    await dragEnd(b);
    expect(screen.queryByTestId('home-plan-readout')).toBeNull();
    // The mocked animated props are read on render only; the transform itself (the shared value the UI thread reads) goes back to idle
    // one frame after the commit that holds the new pose, not in the same frame.
    const transformActive = () => sharedValues.some((v) => Array.isArray(v.value) && v.value.length === 7 && v.value[0] === 1);
    expect(transformActive()).toBe(true);
    await act(() => { for (const frame of frames.splice(0)) frame(0); });
    expect(sharedValues.some((v) => Array.isArray(v.value) && v.value.length === 7 && v.value[0] === 0)).toBe(true);
    expect(transformActive()).toBe(false);
  });
  it('snaps the door onto the matched door while dragging along the wall (snap on) and not with the switch off', async () => {
    const screen = await enter();
    await fireEvent(screen.getByTestId('placement-snap'), 'valueChange', true);
    await tap([2, 1.5]);
    // The doors are 8 cm out of line; a 3 cm drag down is inside the snap radius.
    expect(screen.getByTestId('placement-line-d-c-ab').props.children).toBe('Mutfak: 8 cm off');
    const b = await dragStart([2, 1.5], [2, 1.53]);
    await sleep(160);
    expect(screen.getAllByTestId('home-plan-snap-line').length).toBeGreaterThan(0);
    expect(screen.getByTestId('home-plan-readout').props.children.props.children).toBe('Shift: 8 cm down · door matched');
    await dragEnd(b);
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 8 cm down');
    expect(screen.getByTestId('placement-line-d-c-ab').props.children).toBe('Mutfak: door matched');
    await fireEvent.press(screen.getByTestId('placement-undo'));
    await fireEvent(screen.getByTestId('placement-snap'), 'valueChange', false);
    await drag([2, 1.5], [2, 1.53]);
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 3 cm down');
  });
  it('rotates by 1 degree about the centroid, counter-clockwise, and nudges 1 cm (5 cm on a long press)', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-rotate-left'));
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: turned 1°');
    await fireEvent.press(screen.getByTestId('placement-undo'));
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 1 cm right');
    await fireEvent(screen.getByTestId('placement-nudge-up'), 'longPress');
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 1 cm right, 5 cm up · ' .replace(' · ', '').trimEnd());
  });
  it('turns 90 degrees only under "Advanced" and after a confirmation', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    expect(screen.queryByTestId('placement-turn-90-left')).toBeNull();
    await fireEvent.press(screen.getByTestId('placement-advanced'));
    answerAlerts('cancel');
    await fireEvent.press(screen.getByTestId('placement-turn-90-left'));
    expect(Alert.alert).toHaveBeenCalledWith('This is not a shift correction, it is a change of layout.', 'Turn Salon by 90°?', expect.any(Array), expect.anything());
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: none');
    answerAlerts('confirm');
    await fireEvent.press(screen.getByTestId('placement-turn-90-left'));
    await waitFor(() => expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: turned 90°'));
  });
  it('Vazgec asks when there are changes: keep editing stays, discard leaves', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    answerAlerts('cancel');
    await fireEvent.press(screen.getByTestId('placement-cancel'));
    expect(Alert.alert).toHaveBeenCalledWith('Discard your changes?', undefined, expect.any(Array), expect.anything());
    expect(screen.getByTestId('placement-panel')).toBeTruthy();
    answerAlerts('confirm');
    await fireEvent.press(screen.getByTestId('placement-cancel'));
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
    expect(client.PUT).not.toHaveBeenCalled();
  });
});

describe('Kaydet', () => {
  it('sends one PUT with only the moved space and puts the response into the query cache', async () => {
    const saved = { ...base, updatedAt: '2026-11-10T09:00:00Z', name: 'Saved' } as HomeDetail;
    (client.PUT as jest.Mock).mockResolvedValue(ok(saved));
    const screen = await enter();
    await tap([5.5, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    const [path, init] = jest.mocked(client.PUT).mock.calls[0] as unknown as [string, { params: unknown; body: { baseUpdatedAt: string; spaces: { id: string; x: number; z: number; rotationY: number }[] } }];
    expect(path).toBe('/api/v1/homes/{id}/placements');
    expect(init.params).toEqual({ path: { id: 'h1' } });
    expect(init.body.baseUpdatedAt).toBe(base.updatedAt);
    expect(init.body.spaces).toHaveLength(1);
    expect(init.body.spaces[0]).toMatchObject({ id: 's-b', z: 0.08, rotationY: 0 });
    expect(init.body.spaces[0]!.x).toBeCloseTo(4.26, 9);
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
    expect(queryClient.getQueryData(homeKey('h1'))).toEqual(saved);
    expect(toast.show).toHaveBeenCalledWith('Placement saved');
  });
  it('a rotation keeps the centroid: the saved pose turns about the room centre', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-rotate-left'));
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    const pose = (jest.mocked(client.PUT).mock.calls[0] as unknown as [string, { body: { spaces: { x: number; z: number; rotationY: number }[] } }])[1].body.spaces[0]!;
    const phi = Math.PI / 180;
    expect(pose.rotationY).toBeCloseTo(phi, 9);
    // Centroid (2, 1.5): R(phi)((2, 1.5)) + (x, z) must still be (2, 1.5).
    expect(2 * Math.cos(phi) + 1.5 * Math.sin(phi) + pose.x).toBeCloseTo(2, 9);
    expect(-2 * Math.sin(phi) + 1.5 * Math.cos(phi) + pose.z).toBeCloseTo(1.5, 9);
  });
  it('saves nothing and just closes when the draft moves no room', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    await fireEvent.press(screen.getByTestId('placement-nudge-left'));
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(true);
    expect(client.PUT).not.toHaveBeenCalled();
  });
  it('warns about a crossing before saving and respects the answer', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await drag([2, 1.5], [2.3, 1.5]);
    expect(screen.getByTestId('placement-line-x-s-b').props.children).toBe('Mutfak: The rooms overlap by 5 cm: a scan shift or a room scanned inside another.');
    expect(screen.getByTestId('placement-line-x-s-b').props.style.color).toBe('#b3261e');
    answerAlerts('cancel');
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('1 warning, save anyway?', undefined, expect.any(Array), expect.anything()));
    expect(client.PUT).not.toHaveBeenCalled();
    answerAlerts('confirm');
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
  });
  it('asks before a move over a metre, on the home floor above', async () => {
    const screen = await enter();
    await fireEvent.press(screen.getByTestId('placement-level-l2'));
    await tap([2, 1.5], 'l2');
    await drag([2, 1.5], [3.3, 1.5], 'l2');
    answerAlerts('cancel');
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('This is not a shift correction, it is a change of layout.', 'Yatak moved by more than 1 m. Save anyway?', expect.any(Array), expect.anything()));
    expect(client.PUT).not.toHaveBeenCalled();
    answerAlerts('confirm');
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    expect((jest.mocked(client.PUT).mock.calls[0] as unknown as [string, { body: { spaces: { id: string }[] } }])[1].body.spaces.map((s) => s.id)).toEqual(['s-u']);
  });
  it('places an unplaced room from the frozen strip', async () => {
    const screen = await enter();
    const strip = homePlan(planInputOf(base), 'l1').rooms.find((r) => r.spaceId === 's-c')!;
    const centre: Vec2 = [(strip.polygon[0]![0] + strip.polygon[2]![0]) / 2, (strip.polygon[0]![1] + strip.polygon[2]![1]) / 2];
    await tap(centre);
    expect(screen.getByTestId('placement-not-placed')).toBeTruthy();
    expect(screen.queryByTestId('placement-shift')).toBeNull();
    await drag(centre, [centre[0] - 0.5, centre[1]]);
    // The strip does not slide: the frozen polygon stays where the base put it for the other unplaced rooms.
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    const pose = stripPoseOf(base.spaces.find((s) => s.id === 's-c')!, homePlan(planInputOf(base), 'l1'))!;
    const sent = (jest.mocked(client.PUT).mock.calls[0] as unknown as [string, { body: { spaces: { id: string; x: number; z: number; rotationY: number }[] } }])[1].body.spaces;
    expect(sent).toHaveLength(1);
    expect(sent[0]!.id).toBe('s-c');
    expect(sent[0]!.x).toBeCloseTo(pose.x - 0.5, 6);
    expect(sent[0]!.z).toBeCloseTo(pose.z, 6);
  });
  it('sets a shared wall to a chosen thickness only when the user picks it', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    const wall = screen.getByTestId(/^placement-wall-(?!thickness|load)/);
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: none');
    await fireEvent.press(wall);
    expect(screen.getByText('Shared wall ≈ 25 cm (estimated; from the gap between the two rooms)')).toBeTruthy();
    expect(screen.getByText('May be load-bearing; a structural engineer decides.')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Set the shared wall to 15 cm'));
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 10 cm right');
    expect(screen.getByText('Shared wall ≈ 15 cm (estimated; from the gap between the two rooms)')).toBeTruthy();
  });
});

describe('Kaydet failures', () => {
  const nudgeB = async (screen: Awaited<ReturnType<typeof enter>>) => {
    await tap([5.5, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    await fireEvent.press(screen.getByTestId('placement-save'));
  };
  it('409 HOME_CHANGED: refetches, keeps the draft of rooms whose base did not change, and saves against the new base', async () => {
    const fresh = placementHome({ updatedAt: '2026-11-10T08:00:00Z' }, base.spaces.map((s) => (s.id === 's-a' ? { ...s, x: -0.5 } : s)));
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    const screen = await enter();
    current = fresh;
    await nudgeB(screen);
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('The home changed elsewhere. Your adjustments to rooms that did not change were kept. Check them and save again.'));
    expect(screen.getByTestId('placement-panel')).toBeTruthy();
    expect(queryClient.getQueryData(homeKey('h1'))).toEqual(fresh);
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(2));
    expect((jest.mocked(client.PUT).mock.calls[1] as unknown as [string, { body: { baseUpdatedAt: string; spaces: { id: string }[] } }])[1].body).toMatchObject({ baseUpdatedAt: '2026-11-10T08:00:00Z', spaces: [{ id: 's-b' }] });
  });
  it('409 HOME_CHANGED: drops the draft of a room that changed, and says so', async () => {
    const fresh = placementHome({ updatedAt: '2026-11-10T08:00:00Z' }, base.spaces.map((s) => (s.id === 's-b' ? { ...s, z: 0.5 } : s)));
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    const screen = await enter();
    current = fresh;
    await nudgeB(screen);
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('The home changed elsewhere, and so did the rooms you adjusted: Mutfak. Place them again.'));
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(true);
  });
  it('409 HOME_CHANGED: a retry where the fresh home already holds the draft is a success', async () => {
    const fresh = placementHome({ updatedAt: '2026-11-10T08:00:00Z' }, base.spaces.map((s) => (s.id === 's-b' ? { ...s, x: 4.26 } : s)));
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    const screen = await enter();
    current = fresh;
    await nudgeB(screen);
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('Placement saved'));
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
    expect(client.PUT).toHaveBeenCalledTimes(1);
  });
  it('409 STAIR_OVERLAP is not a stale base: the draft stays and the user is told', async () => {
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'STAIR_OVERLAP', { otherId: 'x' }));
    const screen = await enter();
    await nudgeB(screen);
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('A staircase would overlap another one. Nothing was saved.'));
    expect(screen.getByTestId('placement-panel')).toBeTruthy();
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(false);
  });
  it('422 STAIR_PARAMS keeps the draft too', async () => {
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(422, 'STAIR_PARAMS', { connectionId: 'c' }));
    const screen = await enter();
    await nudgeB(screen);
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('A staircase would leave the valid range. Nothing was saved.'));
    expect(screen.getByTestId('placement-panel')).toBeTruthy();
  });
});

describe('Taramadaki yere don', () => {
  const scanned = placementHome({}, base.spaces.map((s) => (s.id === 's-b' ? { ...s, scanPose: { x: 4.25, z: 0, rotationY: 0 } } : s)));
  it('shows hand-placed rooms, restores the scan pose, and saves it', async () => {
    const screen = await enter(scanned);
    await tap([5.5, 1.5]);
    expect(screen.getByTestId('placement-hand-placed')).toBeTruthy();
    expect(screen.getByTestId('placement-rescan-note').props.children).toBe('If you scan this room again you will have to place it by hand.');
    await fireEvent.press(screen.getByTestId('placement-restore'));
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 8 cm up');
    expect(screen.queryByTestId('placement-restore')).toBeNull();
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    expect((jest.mocked(client.PUT).mock.calls[0] as unknown as [string, { body: { spaces: unknown[] } }])[1].body.spaces).toEqual([{ id: 's-b', x: 4.25, z: 0, rotationY: 0 }]);
  });
  it('has no restore button for a room without a scan pose, or one that already sits there', async () => {
    const screen = await enter();
    await tap([5.5, 1.5]);
    expect(screen.queryByTestId('placement-restore')).toBeNull();
    expect(screen.queryByTestId('placement-hand-placed')).toBeNull();
  });
});

describe('leaving the screen and the starting level', () => {
  type Listener = (event: { preventDefault: () => void; data: { action: unknown } }) => void;
  const listener = (): Listener | undefined => {
    const calls = mockNavigation.addListener.mock.calls as unknown as [string, Listener][];
    return calls.filter(([name]) => name === 'beforeRemove').at(-1)?.[1];
  };
  it('registers no leave prompt until the draft moves a room', async () => {
    const screen = await enter();
    expect(listener()).toBeUndefined();
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    expect(listener()).toBeDefined();
  });
  it('back with unsaved changes asks; keep stays, discard leaves and dispatches the original action', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    const action = { type: 'GO_BACK' };
    const preventDefault = jest.fn();
    answerAlerts('cancel');
    await act(() => { listener()!({ preventDefault, data: { action } }); });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith('Discard your changes?', undefined, expect.any(Array));
    expect(mockNavigation.dispatch).not.toHaveBeenCalled();
    expect(screen.getByTestId('placement-panel')).toBeTruthy();
    answerAlerts('confirm');
    await act(() => { listener()!({ preventDefault, data: { action } }); });
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(action);
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
  });
  it('a leave that did not remove the screen is asked again the next time', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    const action = { type: 'GO_BACK' };
    answerAlerts('confirm');
    await act(() => { listener()!({ preventDefault: jest.fn(), data: { action } }); });
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(action);
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
    // The (mocked) dispatch left us on the screen: a new change and a new leave must prompt again.
    await fireEvent.press(screen.getByTestId('home-placement-enter'));
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    const preventDefault = jest.fn();
    answerAlerts('cancel');
    await act(() => { listener()!({ preventDefault, data: { action } }); });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith('Discard your changes?', undefined, expect.any(Array));
  });
  it('Android back inside the layout mode is Cancel: it exits a clean mode, and asks first when there are changes', async () => {
    const spy = jest.spyOn(BackHandler, 'addEventListener');
    const screen = await enter();
    const handler = () => (spy.mock.calls.filter(([name]) => name === 'hardwareBackPress').at(-1)![1] as () => boolean);
    let handled = false;
    await act(() => { handled = handler()(); });
    expect(handled).toBe(true);
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
    expect(Alert.alert).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('home-placement-enter'));
    await tap([2, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    answerAlerts('cancel');
    await act(() => { handler()(); });
    expect(Alert.alert).toHaveBeenCalledWith('Discard your changes?', undefined, expect.any(Array), expect.anything());
    expect(screen.getByTestId('placement-panel')).toBeTruthy();
    answerAlerts('confirm');
    await act(() => { handler()(); });
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
  });
  it('leaving the mode keeps the floor that was edited', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-placement-enter'));
    await fireEvent.press(screen.getByTestId('placement-level-l2'));
    await fireEvent.press(screen.getByTestId('placement-cancel'));
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
    expect(screen.getByTestId('home-plan-level-l2').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('home-plan-level-l1').props.accessibilityState.selected).toBe(false);
  });
  it('opens on the level tab that was selected before', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-plan-level-l2'));
    await fireEvent.press(screen.getByTestId('home-placement-enter'));
    await waitFor(() => expect(screen.getByTestId('placement-level-l2').props.accessibilityState.selected).toBe(true));
    expect(screen.getByTestId('placement-level-l1').props.accessibilityState.selected).toBe(false);
  });
});

describe('taps and drags on the plan (review)', () => {
  it('a tap on the selected room, still or with finger jitter, selects it again and leaves no draft change or undo step', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    const a = toScreen([2, 1.5]);
    const still = await playTouch(pan(), tapHandlers(), a);
    expect(still.outcome).toBe('tap');
    const jitter = await playTouch(pan(), tapHandlers(), a, [[a[0] + 3, a[1] + 2], [a[0] - 2, a[1] + 4]]);
    expect(jitter.outcome).toBe('tap');
    expect(screen.getByText('Selected: Salon')).toBeTruthy();
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: none');
    expect(screen.getByTestId('placement-undo').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByTestId('home-plan-readout')).toBeNull();
  });
  it('a tap on the shared wall or on the next room is a tap too: the wall opens, the next room is selected', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    expect((await touch([4.125, 1.5])).outcome).toBe('tap');
    expect(screen.getByTestId(/^placement-wall-thickness-/)).toBeTruthy();
    expect(screen.getByText('Selected: Salon')).toBeTruthy();
    expect((await touch([5.5, 1.5])).outcome).toBe('tap');
    expect(screen.getByText('Selected: Mutfak')).toBeTruthy();
    expect(screen.getByTestId('placement-undo').props.accessibilityState.disabled).toBe(true);
  });
  it('past the slop the same touch is a drag', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    const a = toScreen([2, 1.5]), b = toScreen([1.8, 1.5]);
    const result = await playTouch(pan(), tapHandlers(), a, [[a[0] - 8, a[1]], b], b);
    expect(result.outcome).toBe('drag');
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 20 cm left');
    expect(screen.getByTestId('placement-undo').props.accessibilityState.disabled).toBe(false);
  });
});

describe('Kaydet in flight and open prompts (review)', () => {
  it('while the request is in flight nothing edits the draft: controls are disabled and a drag, undo or cancel does nothing', async () => {
    let release!: (value: unknown) => void;
    (client.PUT as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const screen = await enter();
    await tap([5.5, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    for (const id of ['placement-nudge-left', 'placement-undo', 'placement-cancel', 'placement-rotate-left']) expect(screen.getByTestId(id).props.accessibilityState.disabled).toBe(true);
    const a = toScreen([5.5, 1.5]);
    expect((await playTouch(pan(), tapHandlers(), a, [[a[0] + 10, a[1]], [a[0] + 40, a[1]]])).outcome).toBe('drag');
    expect(screen.queryByTestId('home-plan-readout')).toBeNull();
    await fireEvent.press(screen.getByTestId('placement-cancel'));
    expect(Alert.alert).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('placement-save'));
    expect(client.PUT).toHaveBeenCalledTimes(1);
    await act(async () => { release(fail(409, 'STAIR_OVERLAP', { otherId: 'x' })); });
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('A staircase would overlap another one. Nothing was saved.'));
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 1 cm right');
  });
  it('taps on Kaydet while its prompt is open do not stack alerts or requests', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    await drag([2, 1.5], [2.3, 1.5]);
    alertSpy().mockImplementation(() => undefined);
    await fireEvent.press(screen.getByTestId('placement-save'));
    await fireEvent.press(screen.getByTestId('placement-save'));
    await fireEvent.press(screen.getByTestId('placement-save'));
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(client.PUT).not.toHaveBeenCalled();
  });
  it('says so when the overlap check itself failed, instead of saving as if there were no warnings', async () => {
    const screen = await enter();
    await tap([5.5, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    jest.mocked(sharedWalls).mockImplementation(() => { throw new Error('boom'); });
    try {
      answerAlerts('cancel');
      await fireEvent.press(screen.getByTestId('placement-save'));
      await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('The rooms could not be checked for overlaps. Save anyway?', undefined, expect.any(Array), expect.anything()));
      expect(client.PUT).not.toHaveBeenCalled();
    } finally {
      jest.mocked(sharedWalls).mockImplementation(jest.requireActual('@keyif/scene-engine').sharedWalls);
    }
  });
  it('unmounting during a drag clears the session and its timer', async () => {
    jest.useFakeTimers();
    try {
      const scheduled = jest.spyOn(globalThis, 'setTimeout'), cleared = jest.spyOn(globalThis, 'clearTimeout');
      const { result, unmount } = await renderHook(() => useHomePlacement(base, 0));
      await act(() => { result.current.enter('l1'); });
      await act(() => { result.current.view!.onSelect('s-a', null); });
      await act(() => { result.current.view!.onDrag([2, 1.5], 'start', 30); });
      await act(() => { result.current.view!.onDrag([2.2, 1.5], 'move', 30); });
      // The trailing throttle of the drag (LIVE_THROTTLE_MS) is armed ...
      const index = scheduled.mock.calls.findIndex(([, delay]) => delay === LIVE_THROTTLE_MS);
      expect(index).toBeGreaterThanOrEqual(0);
      const timer = scheduled.mock.results[index]!.value;
      expect(cleared).not.toHaveBeenCalledWith(timer);
      await unmount();
      // ... and cleared with the screen.
      expect(cleared).toHaveBeenCalledWith(timer);
    } finally {
      // The spies sit on the fake `setTimeout`: restore them while the fake timers are still installed, then take the real ones back (the other order leaves a stale timer function for the tests after this one).
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });
});

describe('5 cm without a long press (review)', () => {
  it('has a visible 1 / 5 cm step and a screen reader action for the other step', async () => {
    const screen = await enter();
    await tap([2, 1.5]);
    const right = () => screen.getByTestId('placement-nudge-right');
    expect(right().props.accessibilityLabel).toBe('Move 1 cm right');
    expect(right().props.accessibilityActions).toEqual([{ name: 'nudgeOther', label: 'Move 5 cm right' }]);
    await fireEvent.press(screen.getByTestId('placement-step-5'));
    expect(screen.getByTestId('placement-step-5').props.accessibilityState.selected).toBe(true);
    expect(right().props.accessibilityLabel).toBe('Move 5 cm right');
    await fireEvent.press(right());
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 5 cm right');
    await fireEvent.press(screen.getByTestId('placement-step-1'));
    await fireEvent(screen.getByTestId('placement-nudge-up'), 'accessibilityAction', { nativeEvent: { actionName: 'nudgeOther' } });
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 5 cm right, 5 cm up');
    await fireEvent.press(screen.getByTestId('placement-nudge-down'));
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 5 cm right, 4 cm up');
  });
});

describe('409 with the selection or the floor gone (review)', () => {
  const sleepRoom = (home: HomeDetail) => home.spaces.filter((s) => s.id !== 's-u');
  it('clears the selection, repoints the floor and names the dropped rooms', async () => {
    const fresh = placementHome({ updatedAt: '2026-11-10T08:00:00Z' }, sleepRoom(base));
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    const screen = await enter();
    await fireEvent.press(screen.getByTestId('placement-level-l2'));
    await tap([2, 1.5], 'l2');
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    current = fresh;
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('The home changed elsewhere, and so did the rooms you adjusted: Yatak. Place them again.'));
    expect(screen.queryByTestId('placement-selected')).toBeNull();
    expect(screen.queryByTestId('placement-level-l2')).toBeNull();
    expect(screen.getByTestId('home-plan-room-s-a')).toBeTruthy();
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(true);
  });
  it('keeps what survived and names only what was dropped', async () => {
    const fresh = placementHome({ updatedAt: '2026-11-10T08:00:00Z' }, base.spaces.map((s) => (s.id === 's-u' ? { ...s, x: 9 } : s)));
    (client.PUT as jest.Mock).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    const screen = await enter();
    await tap([5.5, 1.5]);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    await fireEvent.press(screen.getByTestId('placement-level-l2'));
    await tap([2, 1.5], 'l2');
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    current = fresh;
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith('The home changed elsewhere. Your adjustments to Yatak were dropped; the others were kept. Check them and save again.'));
    expect(screen.getByTestId('placement-level-l2').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(false);
  });
});

describe('Kaymaları düzelt', () => {
  /** Salon 4 x 3 at the origin, Mutfak 3 x 3 at (x, 0) (no door link), Yatak upstairs, Banyo upstairs at (x, 0) beside Yatak. */
  const crossing = (x: number, upstairs = false) => placementHome({ connections: [] }, [
    space('s-a', 'l1', 'Salon', 4, 3), space('s-b', 'l1', 'Mutfak', 3, 3, { x }),
    space('s-u', 'l2', 'Yatak', 4, 3), ...(upstairs ? [space('s-v', 'l2', 'Banyo', 3, 3, { x })] : []),
  ]);
  const run = async (screen: Awaited<ReturnType<typeof enter>>, id = 'placement-align-level') => {
    await fireEvent.press(screen.getByTestId(id));
    await waitFor(() => { expect(screen.queryByTestId('placement-align-computing')).toBeNull(); expect(screen.getByTestId('placement-align-summary')).toBeTruthy(); });
  };
  const proposeSpy = () => jest.mocked(proposeAlignment);
  // `restoreAllMocks` (afterEach above) empties a `jest.fn(impl)`: give the real engine back before every test.
  beforeEach(() => { proposeSpy().mockImplementation(jest.requireActual('@keyif/scene-engine').proposeAlignment); });
  const hookCards = async (angle: number, home = crossing(3.9)) => {
    const hook = await renderHook(() => useHomePlacement(home, angle));
    await act(() => { hook.result.current.enter('l1'); });
    return hook;
  };

  it('proposes after the press ("Calculating…" first), applies it as ONE undo step and shows the summary card', async () => {
    const home3 = crossing(3.9);
    const screen = await enter(home3);
    expect(screen.queryByTestId('placement-align-summary')).toBeNull();
    await fireEvent.press(screen.getByTestId('placement-align-level'));
    expect(screen.getByTestId('placement-align-computing').props.children).toBe('Calculating…');
    expect(screen.getByTestId('placement-align-level').props.accessibilityState.disabled).toBe(true);
    expect(proposeSpy()).not.toHaveBeenCalled(); // not in the press itself
    await waitFor(() => expect(screen.getByTestId('placement-align-summary')).toBeTruthy());
    expect(proposeSpy()).toHaveBeenCalledTimes(1);
    expect(proposeSpy().mock.calls[0]![2]).toMatchObject({ levelIds: ['l1'], pinned: [] });
    expect(screen.queryByTestId('placement-align-computing')).toBeNull();
    const textOf = (id: string) => screen.getByTestId(id).props.children;
    expect(screen.getByText('Mutfak: 21 cm right')).toBeTruthy();
    expect(screen.getByTestId('placement-align-big-s-b').props.children).toBe('Large proposal: please check');
    expect(textOf('placement-align-fixed')).toBe('Stayed in place: Salon');
    expect(textOf('placement-align-count-crossings')).toBe('Crossings 1 → 0');
    // The draft is the proposal: Mutfak is the moved room, Salon stayed.
    await tap([5.5, 1.5], 'l1', home3);
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 21 cm right');
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(false);
    // One undo step takes the whole proposal back; the card goes with it.
    await fireEvent.press(screen.getByTestId('placement-undo'));
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: none');
    expect(screen.getByTestId('placement-undo').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByTestId('placement-align-summary')).toBeNull();
  });
  it('saves the proposal like any draft (nothing was written before Kaydet)', async () => {
    const screen = await enter(crossing(3.9));
    await run(screen);
    expect(client.PUT).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    const body = (jest.mocked(client.PUT).mock.calls[0] as unknown as [string, { body: { spaces: { id: string; x: number }[] } }])[1].body;
    expect(body.spaces).toHaveLength(1);
    expect(body.spaces[0]!.id).toBe('s-b');
    expect(body.spaces[0]!.x).toBeCloseTo(4.11, 3);
  });
  it('a small move carries no "large proposal" mark; pressing again finds nothing, and after a nudge it solves around the nudge', async () => {
    const home4 = crossing(4.0);
    const screen = await enter(home4);
    await run(screen);
    expect(screen.getByText('Mutfak: 11 cm right')).toBeTruthy();
    expect(screen.queryByTestId('placement-align-big-s-b')).toBeNull();
    // A second press: the walls are in the band, nothing is left to correct.
    await fireEvent.press(screen.getByTestId('placement-align-level'));
    await waitFor(() => expect(screen.getByTestId('placement-align-empty')).toBeTruthy());
    expect(screen.getByTestId('placement-align-empty').props.children).toBe('No shift to correct was found');
    // The user tweaks the moved room (3 cm back toward Salon: the gap is too narrow again). The room is NOT frozen by having been moved:
    // the next press solves around the tweak (Salon is the anchor) and puts the room back into the band.
    await tap([5.5, 1.5], 'l1', home4);
    for (let i = 0; i < 3; i++) await fireEvent.press(screen.getByTestId('placement-nudge-left'));
    expect(screen.queryByTestId('placement-align-summary')).toBeNull();
    await run(screen);
    expect(screen.getByText('Mutfak: 3 cm right')).toBeTruthy();
    expect(screen.getByTestId('placement-align-fixed').props.children).toBe('Stayed in place: Salon');
    await tap([5.5, 1.5], 'l1', home4);
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: 11 cm right');
  });
  it('says "No shift to correct was found" and makes no undo step when the walls are already in the band', async () => {
    const screen = await enter();
    await run(screen);
    expect(screen.getByTestId('placement-align-empty').props.children).toBe('No shift to correct was found');
    expect(screen.queryByTestId('placement-align-fixed')).toBeNull();
    expect(screen.getByTestId('placement-undo').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(true);
  });
  it('a pinned room never moves: the proposal moves the other room instead (and the pin is passed to the engine)', async () => {
    const home3 = crossing(3.9);
    const screen = await enter(home3);
    await tap([5.5, 1.5], 'l1', home3);
    expect(screen.getByTestId('placement-pin').props.value).toBe(false);
    await fireEvent(screen.getByTestId('placement-pin'), 'valueChange', true);
    expect(screen.getByTestId('placement-pin').props.value).toBe(true);
    await run(screen);
    expect(proposeSpy().mock.calls[0]![2]).toMatchObject({ pinned: ['s-b'] });
    expect(screen.getByText('Salon: 21 cm left')).toBeTruthy();
    expect(screen.queryByText(/^Mutfak: /)).toBeNull();
    expect(screen.getByTestId('placement-align-fixed').props.children).toBe('Stayed in place: Mutfak');
    // Mutfak is still where it was; unpinning is a plain toggle.
    expect(screen.getByTestId('placement-shift').props.children).toBe('Shift: none');
    await fireEvent(screen.getByTestId('placement-pin'), 'valueChange', false);
    expect(screen.getByTestId('placement-pin').props.value).toBe(false);
  });
  it('"Whole home" is a second choice on a home with two floors; "this level" leaves the other floor alone', async () => {
    const screen = await enter(crossing(3.9, true));
    await run(screen);
    expect(proposeSpy().mock.calls[0]![2]).toMatchObject({ levelIds: ['l1'] });
    expect(screen.getByText('Mutfak: 21 cm right')).toBeTruthy();
    expect(screen.queryByText(/^Banyo: /)).toBeNull();
    await run(screen, 'placement-align-home');
    expect(proposeSpy()).toHaveBeenCalledTimes(2);
    expect(proposeSpy().mock.calls[1]![2]).not.toHaveProperty('levelIds');
    expect(screen.getByText('Banyo: 21 cm right')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('placement-undo'));
    await fireEvent.press(screen.getByTestId('placement-undo'));
    expect(screen.getByTestId('placement-save').props.accessibilityState.disabled).toBe(true);
  });
  it('has no "Whole home" choice on a one-floor home', async () => {
    const screen = await enter(placementHome({ connections: [], levels: [{ id: 'l1', name: 'Zemin', elevation: 0, sortOrder: 0 }] }, [space('s-a', 'l1', 'Salon', 4, 3), space('s-b', 'l1', 'Mutfak', 3, 3, { x: 3.9 })]));
    expect(screen.getByTestId('placement-align-level')).toBeTruthy();
    expect(screen.queryByTestId('placement-align-home')).toBeNull();
  });
  it('names the directions through the view angle (a quarter turn makes "right" in the home "down" on screen)', async () => {
    const { result } = await hookCards(Math.PI / 2);
    await act(() => { result.current.panel!.align.onRun('level'); });
    await waitFor(() => expect(result.current.panel!.align.summary).not.toBeNull());
    expect(result.current.panel!.align.summary!.moves[0]).toMatchObject({ id: 's-b', text: 'Mutfak: 21 cm down', big: true });
  });
  it('writes the move, kept rooms, counts and every residual in plain words (Turkish, comma decimals)', async () => {
    await i18n.changeLanguage('tr');
    const home = crossing(3.9);
    const { result } = await hookCards(0, home);
    proposeSpy().mockReturnValueOnce({
      draft: {}, // the card reads the move list below
      moves: [{ spaceId: 's-b', dx: 0.06, dz: -0.09, dRotationDeg: 0.1 }, { spaceId: 's-a', dx: 0.16, dz: 0, dRotationDeg: 0 }, { spaceId: 's-u', dx: 0, dz: 0, dRotationDeg: 1.5 }],
      fixedSpaceIds: ['s-a', 's-u'], before: { crossings: 6, flagged: 0, overlaps: 1 }, after: { crossings: 1, flagged: 0, overlaps: 1 },
      residual: [
        { pairKey: 's-a|s-b', spaceIds: ['s-a', 's-b'], wallIndexes: null, d: null, reason: 'NESTED' },
        { pairKey: 's-a:1|s-b:3', spaceIds: ['s-a', 's-b'], wallIndexes: [1, 3], d: -0.02, reason: 'UNSOLVABLE' },
        { pairKey: 's-a:2|s-u:0', spaceIds: ['s-a', 's-u'], wallIndexes: [2, 0], d: 0.345, reason: 'THICK' },
        { pairKey: 'door:c-ab', spaceIds: ['s-a', 's-b'], wallIndexes: null, d: 0.034, reason: 'DOOR_OFFSET' },
        { pairKey: 's-a:0|s-u:2', spaceIds: ['s-a', 's-u'], wallIndexes: [0, 2], d: 0.02, reason: 'BOTH_FIXED' },
        { pairKey: 's-b:0|s-u:2', spaceIds: ['s-b', 's-u'], wallIndexes: [0, 2], d: 0.02, reason: 'LIMIT' },
      ],
      blocked: [{ spaceId: 's-u', connectionId: 'c-x' }],
    } as unknown as ReturnType<typeof proposeAlignment>);
    await act(() => { result.current.panel!.align.onRun('level'); });
    await waitFor(() => expect(result.current.panel!.align.summary).not.toBeNull());
    const summary = result.current.panel!.align.summary!;
    expect(summary.moves.map((m) => m.text)).toEqual(['Mutfak: 6 cm sağa, 9 cm yukarı · 0,1° döndü', 'Salon: 16 cm sağa', 'Yatak: 1,5° döndü']);
    expect(summary.moves.map((m) => m.big)).toEqual([false, true, true]);
    expect(summary.fixedText).toBe('Yerinde kalan: Salon, Yatak');
    expect(summary.counts.map((c) => c.text)).toEqual(['Çakışan duvar 6 → 1']);
    expect(summary.residual.map((r) => r.text)).toEqual([
      'Salon ile Mutfak iç içe taranmış: oda düzenleyicide düzeltin',
      'Salon ile Mutfak arasındaki çakışma kaydırmayla düzelmiyor (oda şekli)',
      'Salon ile Yatak arası 35 cm: kalın duvar ya da boşluk olabilir',
      'Salon ile Mutfak arasındaki kapı 3 cm kayık kaldı',
      'Salon ile Yatak sabit olduğu için aradaki çakışma kalıyor',
      'Mutfak ile Yatak için gereken kayma sınırı aşıyor',
      'Yatak merdiven çakışacağı için kaydırılmadı',
    ]);
  });
  it('does nothing during a drag, while saving, or twice at once', async () => {
    const { result } = await hookCards(0);
    await act(() => { result.current.view!.onSelect('s-b', null); });
    await act(() => { result.current.view!.onDrag([5.5, 1.5], 'start', 30); });
    await act(() => { result.current.panel!.align.onRun('level'); });
    await sleep(120);
    expect(proposeSpy()).not.toHaveBeenCalled();
    expect(result.current.panel!.align.disabled).toBe(true);
    await act(() => { result.current.view!.onDrag([5.5, 1.5], 'cancel', 30); });
    // Two presses in a row: one proposal.
    await act(() => { result.current.panel!.align.onRun('level'); result.current.panel!.align.onRun('level'); });
    expect(result.current.panel!.align.computing).toBe(true);
    await waitFor(() => expect(result.current.panel!.align.summary).not.toBeNull());
    expect(proposeSpy()).toHaveBeenCalledTimes(1);
  });
  it('leaving the mode or the screen while a proposal is pending: it never runs and nothing is said', async () => {
    const { result, unmount } = await hookCards(0);
    await act(() => { result.current.panel!.align.onRun('level'); });
    expect(result.current.panel!.align.computing).toBe(true);
    await act(() => { result.current.discard(); });
    await sleep(120);
    expect(proposeSpy()).not.toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
    expect(result.current.panel).toBeNull();
    await act(() => { result.current.enter('l1'); });
    await act(() => { result.current.panel!.align.onRun('level'); });
    await unmount();
    await sleep(120);
    expect(proposeSpy()).not.toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
  });
  it('a proposal whose floor changed while it waited is cancelled and the user is told', async () => {
    const { result } = await hookCards(0, crossing(3.9, true));
    await act(() => { result.current.panel!.align.onRun('level'); });
    await act(() => { result.current.panel!.onLevel('l2'); });
    await sleep(120);
    expect(proposeSpy()).not.toHaveBeenCalled();
    expect(toast.show).toHaveBeenCalledWith('The calculation was cancelled because the plan changed meanwhile. Press Fix the shifts again.');
    expect(result.current.panel!.align.computing).toBe(false);
    expect(result.current.panel!.align.summary).toBeNull();
    // A new press on the new floor works.
    await act(() => { result.current.panel!.align.onRun('level'); });
    await waitFor(() => expect(proposeSpy()).toHaveBeenCalledTimes(1));
  });
  it('hands the engine the hand-placed flag of every room (a room placed by hand earlier is heavy, not frozen)', async () => {
    const home = placementHome({ connections: [] }, [space('s-a', 'l1', 'Salon', 4, 3), space('s-b', 'l1', 'Mutfak', 3, 3, { x: 3.9, captureManaged: false })]);
    const { result } = await hookCards(0, home);
    await act(() => { result.current.panel!.align.onRun('level'); });
    await waitFor(() => expect(result.current.panel!.align.summary).not.toBeNull());
    const input = proposeSpy().mock.calls[0]![0];
    expect(input.spaces.map((x) => [x.id, x.captureManaged])).toEqual([['s-a', true], ['s-b', false]]);
    // Salon (the larger room) is the anchor; the hand-placed Mutfak is not fixed and still has to move.
    expect(result.current.panel!.align.summary!.moves.map((m) => m.id)).toEqual(['s-b']);
    expect(result.current.panel!.align.summary!.fixedText).toBe('Stayed in place: Salon');
  });
  it('is disabled while Kaydet is in flight, and the drag and undo stay blocked while it calculates', async () => {
    let release!: (value: unknown) => void;
    (client.PUT as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const home3 = crossing(3.9, true);
    const screen = await enter(home3);
    await tap([5.5, 1.5], 'l1', home3);
    await fireEvent.press(screen.getByTestId('placement-nudge-right'));
    await fireEvent.press(screen.getByTestId('placement-save'));
    await waitFor(() => expect(client.PUT).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('placement-align-level').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('placement-pin').props.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('placement-align-level'));
    await sleep(120);
    expect(proposeSpy()).not.toHaveBeenCalled();
    await act(async () => { release(fail(409, 'STAIR_OVERLAP', { otherId: 'x' })); });
    await waitFor(() => expect(screen.getByTestId('placement-align-level').props.accessibilityState.disabled).toBe(false));
  });
  it('leaving the mode drops the card, the pins and a pending proposal', async () => {
    const home3 = crossing(3.9);
    const screen = await enter(home3);
    await tap([5.5, 1.5], 'l1', home3);
    await fireEvent(screen.getByTestId('placement-pin'), 'valueChange', true);
    // The calculation runs on a `setTimeout(0)` (`runAlign`). With real timers a slow runner fires it between the two presses, the
    // calculation ends, and the cancel then rightly asks to discard: hold the timer so the cancel lands while it is still calculating.
    jest.useFakeTimers();
    try {
      await fireEvent.press(screen.getByTestId('placement-align-level'));
      expect(screen.getByTestId('placement-cancel').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByTestId('placement-cancel')); // refused while calculating; no prompt
      expect(Alert.alert).not.toHaveBeenCalled();
      await act(async () => { jest.runOnlyPendingTimers(); });
    } finally {
      jest.useRealTimers();
    }
    await waitFor(() => expect(screen.getByTestId('placement-align-summary')).toBeTruthy());
    answerAlerts('confirm');
    await fireEvent.press(screen.getByTestId('placement-cancel'));
    await waitFor(() => expect(screen.queryByTestId('placement-panel')).toBeNull());
    await fireEvent.press(screen.getByTestId('home-placement-enter'));
    await waitFor(() => expect(screen.getByTestId('placement-panel')).toBeTruthy());
    expect(screen.queryByTestId('placement-align-summary')).toBeNull();
    await tap([5.5, 1.5], 'l1', home3);
    expect(screen.getByTestId('placement-pin').props.value).toBe(false);
  });
});
