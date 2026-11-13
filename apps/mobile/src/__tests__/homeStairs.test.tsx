import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActionSheetIOS } from 'react-native';
import type { ReactNode } from 'react';
import { useLocalSearchParams } from 'expo-router';
import HomeScreen from '../app/homes/[id]';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { toast } from '../ui';
import i18n from '../i18n';
import { stairFootprintCentre, type HomePlanInput } from '@keyif/scene-engine';
import { fitProjection } from '../rooms/HomeFloorPlan';
import { editorFitExtent, stairFootprintOn } from '../capture/stairEditor/fitExtent';
import { lastGestureWith, resetGestures } from '../test-utils/gestureMocks';
import { placementsWriteError, stairWriteError } from '../capture/homeCapture.api';
import { ApiError } from '@keyif/api-client';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, Redirect: () => null, useLocalSearchParams: jest.fn(),
  useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), dispatch: jest.fn() })),
  useFocusEffect: jest.fn((callback: () => void) => jest.requireActual('react').useEffect(callback, [callback])),
}));
jest.mock('../capture/HomeRoomOpenings', () => ({ HomeRoomOpenings: jest.fn(() => null) }));
jest.mock('../rooms/openRoom', () => ({ openRoom: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const fail = (status: number, code: string, details?: unknown) => ({ error: { statusCode: status, code, message: code, details }, response: { ok: false, status } });

const square = [[0, 0], [12, 0], [12, 6], [0, 6]];
const space = (id: string, levelId: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name, invalid: false, floorPolygon: square, openings: [], structures: [], structureOpenings: [], hasCapturedStairs: true }, ...extra,
});
const stairParams = { version: 1, type: 'STRAIGHT', origin: [0.2, 0.5], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27 };
const baseHome = () => ({
  id: 'h1', name: 'My flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: [{ id: 'l2', name: 'Upstairs', elevation: 2.8, sortOrder: 1 }, { id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [space('s-a', 'l1', 'Atelier'), space('s-b', 'l2', 'Bedroom'), space('s-c', 'l1', 'Hall', { kind: 'STAIR_HALL' }), space('s-d', 'l2', 'Landing')],
  connections: [
    { id: 'cs1', kind: 'STAIR', openingAId: null, openingBId: null, params: stairParams, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false },
    { id: 'cs2', kind: 'STAIR', openingAId: null, openingBId: null, params: null, source: 'CAPTURE', spaceAId: 's-c', spaceBId: 's-d', stale: false },
  ],
});
let current = baseHome();
function mockGet() {
  (client.GET as jest.Mock).mockImplementation(async (path: string) => (path === '/api/v1/homes/{id}' ? ok(current) : ok([])));
}
async function chooseAction(label: string) {
  const [options, select] = jest.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.calls.at(-1)!;
  expect(options.options).toContain(label);
  await act(() => select(options.options.indexOf(label)));
}
async function open() {
  const screen = await render(<HomeScreen />, { wrapper });
  await waitFor(() => expect(screen.getByTestId('home-plan-card')).toBeTruthy());
  return screen;
}
async function openEditorFor(screen: Awaited<ReturnType<typeof open>>, id: string) {
  await fireEvent.press(screen.getByTestId(`home-stair-row-${id}`));
  await chooseAction('Edit');
  await waitFor(() => expect(screen.getByTestId('stair-editor')).toBeTruthy());
}

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  current = baseHome(); resetGestures();
  jest.spyOn(ActionSheetIOS, 'showActionSheetWithOptions').mockImplementation(() => {});
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('en');
  useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 't@example.com' } });
  (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', onboardingSeenMobile: true, entitlements: {} } });
  (client.PATCH as jest.Mock).mockResolvedValue(ok({}));
  (client.POST as jest.Mock).mockResolvedValue(ok({}));
  (client.DELETE as jest.Mock).mockResolvedValue(ok({}));
  (useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'h1' });
  mockGet();
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });

describe('staircase card', () => {
  it('is hidden for a one-level home without stairs', async () => {
    current = { ...baseHome(), levels: [baseHome().levels[1]!], spaces: [space('s-a', 'l1', 'Atelier')], connections: [] };
    const screen = await open();
    expect(screen.queryByTestId('home-stairs-card')).toBeNull();
  });
  it('shows rows with the type, steps, width and a null-params row with its action', async () => {
    const screen = await open();
    expect(screen.getByRole('header', { name: 'Staircases' })).toBeTruthy();
    expect(screen.getByText('Atelier → Bedroom')).toBeTruthy();
    expect(screen.getByTestId('home-stair-detail-cs1').props.children).toBe('Straight · 16 steps · 90 cm');
    expect(screen.getByText('Hall → Landing')).toBeTruthy();
    expect(screen.getByTestId('home-stair-detail-cs2').props.children).toBe('Measurements not entered');
    expect(screen.getByTestId('home-stair-enter-cs2')).toBeTruthy();
    expect(screen.queryByTestId('home-stair-enter-cs1')).toBeNull();
  });
  it('counts comfort warnings in the row', async () => {
    current.connections[0]!.params = { ...stairParams, width: 0.7 } as never;
    const screen = await open();
    expect(screen.getByTestId('home-stair-detail-cs1').props.children).toBe('Straight · 16 steps · 70 cm · 1 warning');
  });
  it('disables "Add staircase" with a reason when fewer than two levels have placed rooms', async () => {
    current.spaces = current.spaces.map((s) => (s.levelId === 'l2' ? { ...s, placed: false } : s));
    const screen = await open();
    expect(screen.getByTestId('home-stairs-add').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('home-stairs-add-reason').props.children).toBe('Place rooms on at least two floors to add a staircase.');
  });
  it('shows the Turkish texts', async () => {
    await i18n.changeLanguage('tr');
    const screen = await open();
    expect(screen.getByRole('header', { name: 'Merdivenler' })).toBeTruthy();
    expect(screen.getByTestId('home-stair-detail-cs1').props.children).toBe('Düz · 16 basamak · 90 cm');
    expect(screen.getByTestId('home-stair-detail-cs2').props.children).toBe('Ölçüler girilmedi');
    expect(screen.getByText('Ölçüleri gir')).toBeTruthy();
    expect(screen.getByText('Merdiven ekle')).toBeTruthy();
  });
});

describe('staircase editor', () => {
  it('opens on defaults for a row without params and shows the riser height', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-stair-enter-cs2'));
    await waitFor(() => expect(screen.getByTestId('stair-editor')).toBeTruthy());
    expect(screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text).toBe('16');
    expect(screen.getByTestId('stair-width-value').props.accessibilityValue.text).toBe('90 cm');
    expect(screen.getByTestId('stair-treadDepth-value').props.accessibilityValue.text).toBe('27 cm');
    expect(screen.getByTestId('stair-riser-height').props.children).toBe('Riser height: 17.5 cm');
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(false);
  });
  it('keeps Save inactive until something changes on an existing stair', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('stair-width-dec'));
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true);
  });
  it('changes values with the steppers and updates the warnings', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    expect(screen.getByTestId('stair-no-warnings')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    expect(screen.getByTestId('stair-width-value').props.accessibilityValue.text).toBe('95 cm');
    await fireEvent.press(screen.getByTestId('stair-riserCount-dec'));
    expect(screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text).toBe('15');
    await fireEvent.press(screen.getByTestId('stair-treadDepth-dec'));
    expect(screen.getByTestId('stair-treadDepth-value').props.accessibilityValue.text).toBe('26 cm');
    for (let i = 0; i < 6; i++) await fireEvent.press(screen.getByTestId('stair-riserCount-dec'));
    expect(screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text).toBe('9');
    expect(screen.getByTestId('stair-warning-RISER_HIGH').props.children).toBe('Riser height is 31.1 cm; above 20 cm is tiring.');
    expect(screen.queryByTestId('stair-no-warnings')).toBeNull();
    expect(screen.getByTestId('stair-warnings').props.accessibilityLiveRegion).toBe('polite');
    for (let i = 0; i < 4; i++) await fireEvent.press(screen.getByTestId('stair-width-dec'));
    expect(screen.getByTestId('stair-warning-WIDTH_NARROW')).toBeTruthy();
  });
  it('shows the riser-limit error when 40 risers are not enough', async () => {
    current.levels[0]!.elevation = 10.5; // 10.5 m / 40 = 26 cm
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-stair-enter-cs2'));
    await waitFor(() => expect(screen.getByTestId('stair-editor')).toBeTruthy());
    expect(screen.getByTestId('stair-riserCount-value').props.accessibilityValue.text).toBe('40');
    expect(screen.getByTestId('stair-issue-RISER_LIMIT').props.children).toBe('Even 40 risers are not enough for this height.');
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true);
  });
  it('switches the type and shows the L/U controls', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    expect(screen.queryByTestId('stair-flightSplit-value')).toBeNull();
    expect(screen.getByTestId('stair-type').props.accessibilityRole).toBe('radiogroup');
    expect(screen.getByTestId('stair-type-STRAIGHT').props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByTestId('stair-type-U'));
    expect(screen.getByTestId('stair-type-U').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('stair-flightSplit-value').props.accessibilityValue.text).toBe('8');
    expect(screen.getByTestId('stair-landingDepth-value').props.accessibilityValue.text).toBe('90 cm');
    expect(screen.getByTestId('stair-turn-LEFT').props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByTestId('stair-turn-RIGHT'));
    expect(screen.getByTestId('stair-turn-RIGHT').props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByTestId('stair-type-STRAIGHT'));
    expect(screen.queryByTestId('stair-flightSplit-value')).toBeNull();
  });
  it('exposes increment and decrement accessibility actions and labelled buttons', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    const value = screen.getByTestId('stair-width-value');
    expect(value.props.accessibilityRole).toBe('adjustable');
    expect(value.props.accessibilityActions).toEqual([{ name: 'increment' }, { name: 'decrement' }]);
    expect(screen.getByTestId('stair-width-inc').props.accessibilityLabel).toBe('Increase Width');
    await fireEvent(value, 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    expect(screen.getByTestId('stair-width-value').props.accessibilityValue.text).toBe('95 cm');
    await fireEvent(screen.getByTestId('stair-width-value'), 'accessibilityAction', { nativeEvent: { actionName: 'decrement' } });
    expect(screen.getByTestId('stair-width-value').props.accessibilityValue.text).toBe('90 cm');
  });
  it('lists unplaced spaces in a note, and disables a same-height pair with its reason', async () => {
    current.spaces.push(space('s-e', 'l1', 'Garage', { placed: false }) as never);
    current.spaces.push(space('s-f', 'l2', 'Attic', { room: { ...space('x', 'l2', 'Attic').room, invalid: true, floorPolygon: [] } }) as never);
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    expect(screen.getByTestId('stair-excluded-note').props.children).toBe('2 spaces are not listed because they are not placed or can\'t be opened.');
    expect(screen.queryByTestId('stair-lower-space-s-e')).toBeNull();
    // the upper pick is s-b (upstairs): an upstairs room cannot be the lower pick
    expect(screen.getByTestId('stair-lower-space-s-d').props.accessibilityState.disabled).toBe(true);
    expect(screen.getAllByText('Same floor height as the other space').length).toBeGreaterThan(0);
    expect(screen.getByTestId('stair-lower-space-s-c').props.accessibilityState.disabled).toBe(false);
    expect(screen.getByTestId('stair-lower-space-s-a').props.accessibilityState.checked).toBe(true);
  });
  it('warns about a second stair between the same pair', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    expect(screen.queryByTestId('stair-duplicate')).toBeNull();
    await fireEvent.press(screen.getByTestId('stair-lower-space-s-c'));
    await fireEvent.press(screen.getByTestId('stair-upper-space-s-d'));
    expect(screen.getByTestId('stair-duplicate')).toBeTruthy();
  });
});

describe('staircase saves', () => {
  it('POSTs a new stair with the payload and the home updatedAt, then reloads the home', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-stairs-add'));
    await waitFor(() => expect(screen.getByTestId('stair-editor')).toBeTruthy());
    expect(screen.getByRole('header', { name: 'Add staircase' })).toBeTruthy();
    // defaults: the STAIR_HALL on the lowest level and the first space of the next one
    await fireEvent.press(screen.getByTestId('stair-riserCount-dec'));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.POST).toHaveBeenCalled());
    const [path, init] = jest.mocked(client.POST).mock.calls[0] as unknown as [string, { params: unknown; body: Record<string, unknown> }];
    expect(path).toBe('/api/v1/homes/{id}/connections');
    expect(init.params).toEqual({ path: { id: 'h1' } });
    expect(init.body).toMatchObject({ kind: 'STAIR', spaceAId: 's-c', spaceBId: 's-b', baseUpdatedAt: '2026-11-08T10:00:00Z' });
    expect(init.body.params).toMatchObject({ version: 1, type: 'STRAIGHT', riserCount: 15, width: 0.9 });
    await waitFor(() => expect(screen.queryByTestId('stair-editor')).toBeNull());
    expect((client.GET as jest.Mock).mock.calls.filter(([p]) => p === '/api/v1/homes/{id}').length).toBeGreaterThan(1);
  });
  it('PATCHes an existing stair with the changed params', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    const [path, init] = jest.mocked(client.PATCH).mock.calls[0] as unknown as [string, { params: unknown; body: Record<string, unknown> }];
    expect(path).toBe('/api/v1/homes/{id}/connections/{connectionId}');
    expect(init.params).toEqual({ path: { id: 'h1', connectionId: 'cs1' } });
    expect(init.body).toMatchObject({ spaceAId: 's-a', spaceBId: 's-b', baseUpdatedAt: '2026-11-08T10:00:00Z' });
    expect((init.body.params as { width: number }).width).toBe(0.95);
    await waitFor(() => expect(screen.queryByTestId('stair-editor')).toBeNull());
  });
  it('keeps the draft on 409, reloads the home and saves again with the new updatedAt', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    current = { ...baseHome(), updatedAt: '2026-11-09T09:00:00Z' };
    (client.PATCH as jest.Mock).mockResolvedValueOnce(fail(409, 'HOME_CHANGED'));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(screen.getByTestId('stair-error')).toBeTruthy());
    expect(screen.getByTestId('stair-error').props.children).toMatch(/changed elsewhere.*your changes are kept/);
    expect(screen.getByTestId('stair-editor')).toBeTruthy();
    expect(screen.getByTestId('stair-width-value').props.accessibilityValue.text).toBe('95 cm');
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(2));
    expect((jest.mocked(client.PATCH).mock.calls[1] as unknown as [string, { body: Record<string, unknown> }])[1].body.baseUpdatedAt).toBe('2026-11-09T09:00:00Z');
  });
  it('shows the field of a 422 STAIR_PARAMS and keeps the editor open', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    (client.PATCH as jest.Mock).mockResolvedValueOnce(fail(422, 'STAIR_PARAMS', { path: 'width' }));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(screen.getByTestId('stair-error')).toBeTruthy());
    expect(screen.getByTestId('stair-error').props.children).toBe('The server refused the width. Change it and save again.');
    expect(screen.getByTestId('stair-editor')).toBeTruthy();
  });
  it('maps 422 STAIR_FLOOR_HEIGHT and 400 to messages', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    (client.PATCH as jest.Mock).mockResolvedValueOnce(fail(422, 'STAIR_FLOOR_HEIGHT'));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(screen.getByTestId('stair-error').props.children).toBe('The two spaces need floor heights at least 10 cm apart.'));
    (client.PATCH as jest.Mock).mockResolvedValueOnce(fail(400, 'CONNECTION_INVALID'));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(screen.getByTestId('stair-error').props.children).toBe('This staircase can\'t be saved with these values.'));
  });
  it('closes the editor and reloads on 404', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    (client.PATCH as jest.Mock).mockResolvedValueOnce(fail(404, 'NOT_FOUND'));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(screen.queryByTestId('stair-editor')).toBeNull());
    expect(toast.show).toHaveBeenCalledWith('This staircase was removed elsewhere. The home was reloaded.');
  });
});

describe('staircase delete', () => {
  it('deletes from the editor after a confirm', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-delete'));
    expect(screen.getByText('Delete this staircase?')).toBeTruthy();
    expect(client.DELETE).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(client.DELETE).toHaveBeenCalledWith('/api/v1/homes/{id}/connections/{connectionId}', { params: { path: { id: 'h1', connectionId: 'cs1' } } }));
    await waitFor(() => expect(screen.queryByTestId('stair-editor')).toBeNull());
  });
  it('deletes from the row actions after a confirm, and cancel deletes nothing', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-stair-row-cs1'));
    await chooseAction('Delete');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(client.DELETE).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('home-stair-row-cs1'));
    await chooseAction('Delete');
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(client.DELETE).toHaveBeenCalledTimes(1));
  });
});

const tapPlan = async (point: [number, number]) => {
  const handlers = lastGestureWith('Tap', 'maxDistance')!.handlers as Record<string, (...args: unknown[]) => void>;
  await act(() => { handlers.onEnd!({ x: point[0], y: point[1] }, true); });
};
const lastBody = (mock: unknown) => {
  const calls = (mock as jest.Mock).mock.calls;
  return (calls.at(-1) as [string, { body: { params: { origin: [number, number]; direction: number; turn?: string; steps?: { rise: number; going?: number; flatAfter?: number }[] } } }])[1].body;
};

describe('staircase placement preview', () => {
  it('draws the draft stair on the plan and switches to the upper floor', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-stairs-add'));
    await waitFor(() => expect(screen.getByTestId('stair-editor')).toBeTruthy());
    expect(screen.getByTestId('home-plan-stair-stair-draft')).toBeTruthy();
    expect(screen.getByTestId('stair-plan-view-lower').props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByTestId('stair-plan-view-upper'));
    expect(screen.getByTestId('stair-plan-view-upper').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('home-plan-stair-stair-draft')).toBeTruthy();
    const label = screen.getByTestId('home-plan-stair-label-stair-draft').props.children as { props?: { children?: unknown } } | string;
    expect(typeof label === 'object' ? label.props?.children : label).toBe('Down');
  });
  it('replaces the stored stair with the draft when editing', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    expect(screen.getAllByTestId('home-plan-stair-cs1').length).toBe(2); // the home screen's plan and the editor's preview
  });
  // The editor's plan is framed by the frozen extent (both levels + the stair's footprint at open + 1 m), not by the level alone.
  const editorProjection = () => {
    const input = current as unknown as HomePlanInput;
    return fitProjection(editorFitExtent(input, ['l1', 'l2'], stairFootprintOn(input, 'l1', 'cs1'))!, 340, 272);
  };
  const savedCentre = async (screen: Awaited<ReturnType<typeof open>>) => {
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    return stairFootprintCentre(lastBody(client.PATCH).params as unknown as Parameters<typeof stairFootprintCentre>[0], 0, 2.8);
  };
  it('moves the stair centre to the tapped plan point', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    // The tap maps through the frozen projection of the plan as drawn before the move (340 x 272 points, zoom 1).
    const p = editorProjection();
    const tap: [number, number] = [170, 136]; // the room centre: the stair footprint must stay inside its room (P3-6n)
    const expected: [number, number] = [(tap[0] - p.origin[0]) / p.pixelsPerMetre, (tap[1] - p.origin[1]) / p.pixelsPerMetre];
    await tapPlan(tap);
    const centre = await savedCentre(screen);
    expect(centre[0]).toBeCloseTo(expected[0], 3);
    expect(centre[1]).toBeCloseTo(expected[1], 3);
  });
  it('places the stair from a tap on the upper floor view too (the same home frame)', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-plan-view-upper'));
    const p = editorProjection();
    const tap: [number, number] = [170, 136]; // the room centre: the stair footprint must stay inside its room (P3-6n)
    await tapPlan(tap);
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(false);
    const centre = await savedCentre(screen);
    expect(centre[0]).toBeCloseTo((tap[0] - p.origin[0]) / p.pixelsPerMetre, 3);
    expect(centre[1]).toBeCloseTo((tap[1] - p.origin[1]) / p.pixelsPerMetre, 3);
  });
  it('nudges, rotates and flips with the buttons', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    expect(screen.getByTestId('stair-nudge-left').props.accessibilityLabel).toBe('Move left 10 cm');
    expect(screen.queryByTestId('stair-flip')).toBeNull();
    await fireEvent.press(screen.getByTestId('stair-nudge-right'));
    await fireEvent.press(screen.getByTestId('stair-nudge-down'));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    const o = lastBody(client.PATCH).params.origin;
    expect(o[0]).toBeCloseTo(0.3); expect(o[1]).toBeCloseTo(0.6);
  });
  it('rotates a quarter turn and flips the turn of an L stair', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-type-L'));
    await fireEvent.press(screen.getByTestId('stair-rotate'));
    await fireEvent.press(screen.getByTestId('stair-flip'));
    expect(screen.getByTestId('stair-turn-RIGHT').props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    const params = lastBody(client.PATCH).params;
    expect(params.direction).toBeCloseTo(Math.PI / 2);
    expect(params.turn).toBe('RIGHT');
  });
  it('fits the stair to the space', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-fit'));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    expect(lastBody(client.PATCH).params.origin).not.toEqual([0.2, 0.5]);
  });
  it('warns when the stair does not fit the lower space', async () => {
    current.spaces[2]!.room.floorPolygon = [[0, 0], [2, 0], [2, 2], [0, 2]];
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-stair-enter-cs2'));
    await waitFor(() => expect(screen.getByTestId('stair-editor')).toBeTruthy());
    expect(screen.getByTestId('stair-warning-NO_FIT').props.children).toBe('The staircase does not fit in this space.');
    expect(screen.queryByTestId('stair-no-warnings')).toBeNull();
  });
  it('warns when the top of the stair ends outside the upper space', async () => {
    current.spaces[1]!.room.floorPolygon = [[10, 10], [12, 10], [12, 12], [10, 12]];
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    expect(screen.getByTestId('stair-warning-TOP_OUTSIDE')).toBeTruthy();
    expect(screen.queryByTestId('stair-warning-NO_FIT')).toBeNull();
  });
});

describe('staircase steps mode', () => {
  const rows = (screen: Awaited<ReturnType<typeof open>>) => screen.queryAllByTestId(/^stair-step-\d+$/);
  it('lists the steps collapsed, edits, adds, removes and shows the sum', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    expect(screen.queryByTestId('stair-step-0')).toBeNull();
    await fireEvent.press(screen.getByTestId('stair-steps-toggle'));
    expect(rows(screen)).toHaveLength(4);
    expect(screen.queryByTestId('stair-riserCount-value')).toBeNull();
    expect(screen.getByTestId('stair-steps-sum').props.children).toBe('Risers add up to 280 cm; floor difference is 280 cm.');
    await fireEvent.press(screen.getByTestId('stair-steps-expand'));
    expect(rows(screen)).toHaveLength(16);
    expect(screen.getByTestId('stair-step-0-rise-value').props.accessibilityValue.text).toBe('17.5 cm');
    await fireEvent.press(screen.getByTestId('stair-step-0-rise-inc'));
    expect(screen.getByTestId('stair-step-0-rise-value').props.accessibilityValue.text).toBe('18 cm');
    expect(screen.getByTestId('stair-steps-sum').props.children).toBe('Risers add up to 280.5 cm; floor difference is 280 cm.');
    await fireEvent.press(screen.getByTestId('stair-step-0-flat-inc'));
    expect(screen.getByTestId('stair-step-0-flat-value').props.accessibilityValue.text).toBe('5 cm');
    await fireEvent.press(screen.getByTestId('stair-step-0-flat-dec'));
    expect(screen.getByTestId('stair-step-0-flat-value').props.accessibilityValue.text).toBe('none');
    await fireEvent.press(screen.getByTestId('stair-step-add'));
    expect(rows(screen)).toHaveLength(17);
    await fireEvent.press(screen.getByTestId('stair-step-16-remove'));
    expect(rows(screen)).toHaveLength(16);
    await fireEvent.press(screen.getByTestId('stair-step-15-going-clear'));
    expect(screen.getByTestId('stair-step-15-going-add')).toBeTruthy();
    expect(screen.queryByTestId('stair-step-14-going-clear')).toBeNull();
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    const steps = lastBody(client.PATCH).params.steps!;
    expect(steps).toHaveLength(16);
    expect(steps[0]!.rise).toBeCloseTo(0.18);
    expect(steps[15]!.going).toBeUndefined();
  });
  it('caps the list at 40 rows and returns to even steps', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-steps-toggle'));
    await fireEvent.press(screen.getByTestId('stair-steps-expand'));
    for (let i = 0; i < 30; i++) await fireEvent.press(screen.getByTestId('stair-step-add'));
    expect(rows(screen)).toHaveLength(40);
    expect(screen.getByTestId('stair-step-add').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('stair-steps-toggle'));
    expect(screen.queryByTestId('stair-step-0')).toBeNull();
    expect(screen.getByTestId('stair-riserCount-value')).toBeTruthy();
  });
  it('is offered for straight stairs only', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-type-U'));
    expect(screen.queryByTestId('stair-steps-toggle')).toBeNull();
  });
});

describe('leaving the editor', () => {
  it('closes at once without changes', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-cancel'));
    expect(screen.queryByTestId('stair-editor')).toBeNull();
  });
  it('asks before discarding changes; keep editing stays, discard closes without saving', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    await fireEvent.press(screen.getByTestId('stair-cancel'));
    expect(screen.getByTestId('stair-discard-dialog')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('stair-discard-keep'));
    expect(screen.queryByTestId('stair-discard-dialog')).toBeNull();
    expect(screen.getByTestId('stair-width-value').props.accessibilityValue.text).toBe('95 cm');
    await fireEvent.press(screen.getAllByRole('button', { name: 'Back' }).at(-1)!);
    await fireEvent.press(screen.getByTestId('stair-discard-confirm'));
    expect(screen.queryByTestId('stair-editor')).toBeNull();
    expect(client.PATCH).not.toHaveBeenCalled();
  });
});

describe('E22d geometry errors', () => {
  it('map to their own kinds and never to a reload', () => {
    expect(stairWriteError(new ApiError(409, 'STAIR_GEOMETRY_CONFLICT', 'x'))).toEqual({ kind: 'solid' });
    expect(stairWriteError(new ApiError(422, 'STAIR_GEOMETRY_UNRESOLVED', 'x'))).toEqual({ kind: 'solidUnresolved' });
    expect(stairWriteError(new ApiError(422, 'STAIR_FOOTPRINT_OUTSIDE_ROOM', 'x'))).toEqual({ kind: 'footprintOutside' });
    expect(placementsWriteError(new ApiError(409, 'STAIR_GEOMETRY_CONFLICT', 'x'))).toBe('stairSolid');
    expect(placementsWriteError(new ApiError(422, 'STAIR_GEOMETRY_UNRESOLVED', 'x'))).toBe('stairSolidUnresolved');
    expect(placementsWriteError(new ApiError(409, 'HOME_CHANGED', 'x'))).toBe('changed');
  });
});

describe('stairWriteError', () => {
  it('splits a dotted STAIR_PARAMS path into parts and accepts arrays', () => {
    expect(stairWriteError(new ApiError(422, 'STAIR_PARAMS', 'x', { path: 'steps.2.rise' }))).toEqual({ kind: 'params', path: ['steps', 2, 'rise'] });
    expect(stairWriteError(new ApiError(422, 'STAIR_PARAMS', 'x', { path: ['width'] }))).toEqual({ kind: 'params', path: ['width'] });
    expect(stairWriteError(new ApiError(422, 'STAIR_PARAMS', 'x', { path: '' }))).toEqual({ kind: 'params', path: [] });
    expect(stairWriteError(new ApiError(422, 'STAIR_PARAMS', 'x'))).toEqual({ kind: 'params', path: [] });
  });
  it('shows the first part of a dotted path as the field', async () => {
    const screen = await open();
    await openEditorFor(screen, 'cs1');
    await fireEvent.press(screen.getByTestId('stair-width-inc'));
    (client.PATCH as jest.Mock).mockResolvedValueOnce(fail(422, 'STAIR_PARAMS', { path: 'steps.2.rise' }));
    await fireEvent.press(screen.getByTestId('stair-save'));
    await waitFor(() => expect(screen.getByTestId('stair-error').props.children).toBe('The server refused the steps. Change it and save again.'));
  });
});
