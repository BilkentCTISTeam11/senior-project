import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { StairEditor } from '../capture/StairEditor';
import { stairWriteError, type HomeDetail } from '../capture/homeCapture.api';
import { defaultStairSpaces, isStairRoom } from '../capture/homeStairList';
import { ApiError } from '@keyif/api-client';
import i18n from '../i18n';

/** P3-6k: no overlap, only in a stair room (phone editor). */
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));
jest.mock('../rooms/pinnedPlan', () => ({ usePinnedPlan: () => ({ pinned: true, showPanel: true, maxWidth: 400 }) }));
jest.mock('../rooms/HomeFloorPlan', () => ({ HomeFloorPlan: () => null }));
jest.mock('../panel/PanelWebView', () => ({ PanelWebView: () => null }));

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const square = (n = 6) => [[0, 0], [n, 0], [n, n], [0, n]];
const space = (id: string, levelId: string, name: string, extra: Record<string, unknown> = {}, roomExtra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name, invalid: false, ceilingHeight: 2.6, floorPolygon: square(), openings: [], structures: [], structureOpenings: [], ...roomExtra }, ...extra,
});
const straight = (origin: [number, number], over: Record<string, unknown> = {}) => ({ version: 1, type: 'STRAIGHT', origin, direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25, ...over });
const stairRow = (id: string, params: unknown, a = 's-a', b = 's-b') => ({ id, kind: 'STAIR', openingAId: null, openingBId: null, params, source: 'USER', spaceAId: a, spaceBId: b, stale: false });
const levels = [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }];
const homeOf = (over: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels, spaces: [space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }), space('s-b', 'l2', 'Bedroom')], connections: [], ...over,
}) as unknown as HomeDetail;
const open = (home: HomeDetail, connectionId: string | null = null, onClose = jest.fn()) => render(<StairEditor home={home} connectionId={connectionId} onClose={onClose} />, { wrapper });
type Screen = Awaited<ReturnType<typeof open>>;
const press = (screen: Screen, id: string) => fireEvent.press(screen.getByTestId(id));
const saveDisabled = (screen: Screen) => screen.getByTestId('stair-save').props.accessibilityState?.disabled === true || screen.getByTestId('stair-save').props.disabled === true;

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  (client.PATCH as jest.Mock).mockResolvedValue(ok({}));
  (client.POST as jest.Mock).mockResolvedValue(ok({}));
  (client.GET as jest.Mock).mockResolvedValue(ok([]));
  await i18n.changeLanguage('tr');
});
afterEach(async () => { await cleanup(); queryClient.clear(); jest.restoreAllMocks(); });

describe('overlap is an error', () => {
  const overlapping = () => homeOf({ connections: [stairRow('c1', straight([1, 1])), stairRow('c2', straight([1.4, 1.3]))] });
  it('shows it as an error naming the other stair, in the summary row too, and keeps Kaydet off with the reason', async () => {
    const screen = await open(overlapping(), 'c2');
    expect(screen.getByTestId('stair-warning-STAIR_OVERLAP').props.children).toBe('Bu merdiven Hall → Bedroom ile çakışıyor: önce taşıyın');
    expect(screen.getByTestId('stair-issue-STAIR_OVERLAP').props.children).toBe('Başka bir merdivenle çakışıyor: önce taşıyın.');
    expect(screen.getByTestId('stair-summary-text').props.children).toEqual(expect.stringContaining('çakışıyor'));
    expect(saveDisabled(screen)).toBe(true);
    // Moving the stair away (the drag / nudge path: the editor state) enables Save again.
    for (let i = 0; i < 40 && screen.queryByTestId('stair-issue-STAIR_OVERLAP'); i++) await press(screen, 'stair-nudge-down');
    expect(screen.queryByTestId('stair-issue-STAIR_OVERLAP')).toBeNull();
    expect(saveDisabled(screen)).toBe(false);
  });
  it('Merdiven ekle avoids the existing stair', async () => {
    const home = homeOf({ spaces: [space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }, { floorPolygon: square(8) }), space('s-b', 'l2', 'Bedroom')], connections: [stairRow('c1', straight([0.1, 4]))] });
    const screen = await open(home, null);
    expect(screen.queryByTestId('stair-issue-STAIR_OVERLAP')).toBeNull();
    expect(screen.queryByTestId('stair-warning-STAIR_OVERLAP')).toBeNull();
  });
  it('maps the server answers: 409 STAIR_OVERLAP is not the generic reload conflict; 422 STAIR_ROOM_NOT_ELIGIBLE has its own kind', () => {
    expect(stairWriteError(new ApiError(409, 'STAIR_OVERLAP', 'x', { otherId: 'c1' }))).toEqual({ kind: 'overlap' });
    expect(stairWriteError(new ApiError(409, 'HOME_CHANGED', 'x'))).toEqual({ kind: 'conflict' });
    expect(stairWriteError(new ApiError(422, 'STAIR_ROOM_NOT_ELIGIBLE', 'x', { spaceId: 's-a' }))).toEqual({ kind: 'roomNotEligible' });
  });
  it('a 409 STAIR_OVERLAP on save shows its text and does not reload', async () => {
    const screen = await open(homeOf({ connections: [stairRow('c1', straight([1, 1]))] }), 'c1');
    await press(screen, 'stair-nudge-down');
    (client.PATCH as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 409, code: 'STAIR_OVERLAP', message: 'x', details: { otherId: 'c2' } }, response: { ok: false, status: 409 } });
    await press(screen, 'stair-save');
    await waitFor(() => expect(screen.getByTestId('stair-error').props.children).toBe('Merdiven başka bir merdivenle çakışıyor; taşıyıp yeniden kaydedin.'));
    expect(client.GET).not.toHaveBeenCalled();
  });
});

describe('only in a stair room', () => {
  const plain = () => homeOf({ spaces: [space('s-a', 'l1', 'Hall'), space('s-b', 'l2', 'Bedroom')], connections: [stairRow('c1', straight([1, 1]))] });
  it('isStairRoom: STAIR_HALL or a captured stair', () => {
    const h = homeOf({ spaces: [space('a', 'l1', 'A', { kind: 'STAIR_HALL' }), space('b', 'l1', 'B', {}, { hasCapturedStairs: true }), space('c', 'l1', 'C')] });
    expect(h.spaces.map((s) => isStairRoom(s))).toEqual([true, true, false]);
  });
  it('an existing stair in a plain room is an error with a reason; Merdiven odası yap asks first, then sets the kind (space PATCH)', async () => {
    const screen = await open(plain(), 'c1');
    expect(screen.getByTestId('stair-issue-STAIR_ROOM_NOT_ELIGIBLE').props.children).toEqual(expect.stringContaining('merdiveni olmayan bir odada'));
    expect(screen.getByTestId('stair-warning-STAIR_ROOM_NOT_ELIGIBLE').props.children).toBe('Merdiven, merdiveni olmayan bir odada');
    expect(saveDisabled(screen)).toBe(true);
    await press(screen, 'stair-make-hall');
    expect(screen.getByTestId('stair-hall-title').props.children).toBe('"Hall" merdiven odası olarak işaretlensin mi?');
    expect(client.PATCH).not.toHaveBeenCalled();
    await press(screen, 'stair-hall-cancel');
    expect(screen.queryByTestId('stair-hall-dialog')).toBeNull();
    expect(client.PATCH).not.toHaveBeenCalled();
    await press(screen, 'stair-make-hall');
    await press(screen, 'stair-hall-confirm');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledWith('/api/v1/homes/{id}/spaces/{spaceId}', { params: { path: { id: 'h1', spaceId: 's-a' } }, body: { kind: 'STAIR_HALL', baseUpdatedAt: '2026-11-08T10:00:00Z' } }));
  });
  it('the lower picker lists stair rooms first and shows the others disabled with the hint and the button; the upper picker is unrestricted', async () => {
    const home = homeOf({ spaces: [space('s-p', 'l1', 'Aaa plain'), space('s-h', 'l1', 'Zzz hall', { kind: 'STAIR_HALL' }), space('s-b', 'l2', 'Bedroom')] });
    const screen = await open(home, null);
    const radios = screen.getAllByTestId(/^stair-lower-space-/).map((n) => n.props.testID as string);
    expect([...new Set(radios)]).toEqual(['stair-lower-space-s-h', 'stair-lower-space-s-p', 'stair-lower-space-s-b']); // level 1: the stair room first; level 2 follows
    expect(screen.getByTestId('stair-lower-space-s-h').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('stair-lower-hall-s-p')).toBeTruthy();
    expect(screen.queryByTestId('stair-lower-hall-s-h')).toBeNull();
    expect(screen.queryByTestId('stair-upper-hall-s-b')).toBeNull();
    expect(screen.getAllByText('Bu odada merdiven yok').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('stair-no-stair-room')).toBeNull();
  });
  it('Merdiven ekle with no stair room in the home says so and offers the button for the room it starts in', async () => {
    const home = homeOf({ spaces: [space('s-a', 'l1', 'Hall'), space('s-b', 'l2', 'Bedroom')], connections: [] });
    expect(defaultStairSpaces(home)).toEqual({ lowerSpaceId: 's-a', upperSpaceId: 's-b' });
    const screen = await open(home, null);
    expect(screen.getByTestId('stair-no-stair-room')).toBeTruthy();
    expect(screen.getByTestId('stair-issue-STAIR_ROOM_NOT_ELIGIBLE')).toBeTruthy();
    expect(saveDisabled(screen)).toBe(true);
    await press(screen, 'stair-lower-hall-s-a');
    expect(screen.getByTestId('stair-hall-dialog')).toBeTruthy();
  });
  it('Merdiven ekle starts in the first stair room', () => {
    const home = homeOf({ spaces: [space('s-p', 'l1', 'Plain'), space('s-h', 'l1', 'Hall', { kind: 'STAIR_HALL' }), space('s-b', 'l2', 'Bedroom')], connections: [] });
    expect(defaultStairSpaces(home)).toEqual({ lowerSpaceId: 's-h', upperSpaceId: 's-b' });
  });
  it('a 422 STAIR_ROOM_NOT_ELIGIBLE on save shows its text', async () => {
    const screen = await open(homeOf({ connections: [stairRow('c1', straight([1, 1]))] }), 'c1');
    await press(screen, 'stair-nudge-down');
    (client.PATCH as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 422, code: 'STAIR_ROOM_NOT_ELIGIBLE', message: 'x' }, response: { ok: false, status: 422 } });
    await press(screen, 'stair-save');
    await waitFor(() => expect(screen.getByTestId('stair-error').props.children).toBe('Merdiven yalnızca merdiven odasında başlayabilir; odayı merdiven odası yapın.'));
  });
});
