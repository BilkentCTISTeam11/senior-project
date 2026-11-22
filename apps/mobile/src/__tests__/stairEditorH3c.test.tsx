import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { ScrollView } from 'react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode, Ref } from 'react';
import { homePlan, homeStairs, levelFloorReference, stairFootprintCentre, type HomePlanInput, type HomeStairsInput } from '@keyif/scene-engine';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { toast } from '../ui/Toast';
import { StairEditor } from '../capture/StairEditor';
import { homeKey, type HomeDetail } from '../capture/homeCapture.api';
import { stairRows } from '../capture/homeStairList';
import { editorFitExtent, stairFootprintOn } from '../capture/stairEditor/fitExtent';
import type { PanelHandle } from '../panel/handle';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import webEn from '../../../web/src/i18n/locales/en.json';
import webTr from '../../../web/src/i18n/locales/tr.json';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), PATCH: jest.fn(), POST: jest.fn(), DELETE: jest.fn() }, useMe: jest.fn() }));
jest.mock('../ui/Toast', () => ({ ...jest.requireActual('../ui/Toast'), toast: { show: jest.fn() } }));
const mockLayout = { pinned: true };
jest.mock('../rooms/pinnedPlan', () => ({ usePinnedPlan: () => ({ pinned: mockLayout.pinned, showPanel: mockLayout.pinned, maxWidth: 400 }) }));
// The plan is a stub that records its props: the gestures themselves are tested with HomeFloorPlan (homeFloorPlanStairDrag.test).
type PlanProps = Record<string, unknown> & {
  home: HomeDetail; levelId?: string; fitExtent?: unknown; dragStairId?: string; onStairDrag?: (p: [number, number], phase: string) => void;
  onPlanPress?: (p: [number, number]) => void; onScrollLock?: (locked: boolean) => void; onMultiTouch?: unknown;
};
const mockPlan: { props: PlanProps | null } = { props: null };
jest.mock('../rooms/HomeFloorPlan', () => ({ HomeFloorPlan: (props: PlanProps) => { mockPlan.props = props; return null; } }));
const mockSend = jest.fn();
const mockWeb: { props: Record<string, unknown> | null; mounts: number } = { props: null, mounts: 0 };
jest.mock('../panel/PanelWebView', () => {
  const React = jest.requireActual('react');
  return {
    PanelWebView: (props: { handleRef?: Ref<PanelHandle> }) => {
      mockWeb.props = props as Record<string, unknown>;
      React.useEffect(() => { mockWeb.mounts += 1; }, []);
      React.useImperativeHandle(props.handleRef, () => ({ sendToPage: mockSend }), []);
      return null;
    },
  };
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}><SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>{children}</SafeAreaProvider></QueryClientProvider>;
}
const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const square = (n = 6) => [[0, 0], [n, 0], [n, n], [0, n]];
const space = (id: string, levelId: string, extra: Record<string, unknown> = {}, poly = square()) => ({
  id, levelId, kind: 'ROOM', roomType: null, elevation: 0, rotationY: 0, x: 0, z: 0, placed: true,
  room: { id: `r-${id}`, name: id, invalid: false, floorPolygon: poly, openings: [], structures: [], structureOpenings: [], hasCapturedStairs: true }, ...extra,
});
const uParams = { version: 1, type: 'U', origin: [1, 2], direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27, turn: 'LEFT', flightSplit: 8, landingDepth: 0.9, flightGap: 0.3 };
const stairRow = (id: string, a: string, b: string, params: unknown = uParams) => ({ id, kind: 'STAIR', openingAId: null, openingBId: null, params, source: 'USER', spaceAId: a, spaceBId: b, stale: false });
const levels3 = [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }, { id: 'l3', name: 'Second', elevation: 5.6, sortOrder: 2 }];
const homeOf = (over: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '2026-11-08T10:00:00Z', updatedAt: '2026-11-08T10:00:00Z',
  levels: levels3.slice(0, 2), spaces: [space('s-a', 'l1'), space('s-b', 'l2')], connections: [stairRow('cs1', 's-a', 's-b')], ...over,
}) as unknown as HomeDetail;
/** Three levels; the stair runs from the ground level to the second one (an intermediate level in between). */
const tall = () => homeOf({
  levels: levels3, spaces: [space('s-a', 'l1'), space('s-m', 'l2'), space('s-b', 'l3')],
  connections: [stairRow('cs1', 's-a', 's-b', { ...uParams, riserCount: 32 })],
});
const open = (home: HomeDetail, connectionId: string | null = 'cs1', onClose = jest.fn()) => render(<StairEditor home={home} connectionId={connectionId} onClose={onClose} />, { wrapper });
type Screen = Awaited<ReturnType<typeof open>>;
const press = (screen: Screen, id: string) => fireEvent.press(screen.getByTestId(id));
const drafts = () => mockSend.mock.calls.map((c) => c[0] as { type: string }).filter((m) => m.type === 'homeStair/draft');
const views = () => mockSend.mock.calls.map((c) => c[0] as { type: string; levelId: string | null; mode: string; focus: string }).filter((m) => m.type === 'homeStair/view');
const lastView = () => { const { type: _t, ...rest } = views().at(-1)!; return rest; };
type SavedParams = Record<string, unknown> & { railings: { inner: { style?: string }; outer: { style?: string }; guard: { style?: string } } };
const savedParams = () => (jest.mocked(client.PATCH).mock.calls.at(-1) as unknown as [string, { body: { params: SavedParams } }])[1].body.params;
const save = async (screen: Screen) => { await press(screen, 'stair-save'); await waitFor(() => expect(client.PATCH).toHaveBeenCalled()); return savedParams(); };
const planDrag = (point: [number, number], phase: string) => act(async () => { mockPlan.props!.onStairDrag!(point, phase); });
const centreOf = (params: Record<string, unknown>, upperY = 2.8) => stairFootprintCentre(params as never, 0, upperY);

beforeEach(async () => {
  await AsyncStorage.clear(); queryClient.clear(); jest.clearAllMocks();
  mockLayout.pinned = true; mockPlan.props = null; mockWeb.props = null; mockWeb.mounts = 0;
  (client.PATCH as jest.Mock).mockResolvedValue(ok({}));
  (client.GET as jest.Mock).mockResolvedValue(ok([]));
  await i18n.changeLanguage('tr');
});
afterEach(async () => { await cleanup(); await i18n.changeLanguage('tr'); queryClient.clear(); jest.restoreAllMocks(); });

describe('h3.1 3B level chips', () => {
  const to3d = async (screen: Screen) => { await press(screen, 'stair-preview-3d'); await waitFor(() => expect(mockWeb.mounts).toBe(1)); };

  it('lists Tümü and every level from the lower to the upper one; the default is the lower level alone, focused on the lower room', async () => {
    const screen = await open(tall());
    expect(screen.queryByTestId('stair-level-chips')).toBeNull(); // only in 3B
    await to3d(screen);
    for (const id of ['all', 'l1', 'l2', 'l3']) expect(screen.getByTestId(`stair-level-chip-${id}`)).toBeTruthy();
    expect(screen.getByText('Tümü')).toBeTruthy();
    expect(screen.getByTestId('stair-level-chip-l1').props.accessibilityState.checked).toBe(true);
    // The page is not ready yet when the WebView mounts (the first send finds no handle); `ready` delivers the default view.
    await act(async () => { (mockWeb.props!.onReady as () => void)(); });
    expect(views()).toHaveLength(1);
    expect(lastView()).toEqual({ levelId: 'l1', mode: 'only', focus: 'lower' });
  });

  it('sends homeStair/view on every chip change: Tümü = upTo + pair, lower / upper room = only + that focus, a level in between = only + pair', async () => {
    const screen = await open(tall());
    await to3d(screen);
    await press(screen, 'stair-level-chip-all');
    expect(lastView()).toEqual({ levelId: 'l3', mode: 'upTo', focus: 'pair' });
    expect(screen.getByTestId('stair-level-chip-all').props.accessibilityState.checked).toBe(true);
    await press(screen, 'stair-level-chip-l3');
    expect(lastView()).toEqual({ levelId: 'l3', mode: 'only', focus: 'upper' });
    await press(screen, 'stair-level-chip-l2');
    expect(lastView()).toEqual({ levelId: 'l2', mode: 'only', focus: 'pair' });
    await press(screen, 'stair-level-chip-l1');
    expect(lastView()).toEqual({ levelId: 'l1', mode: 'only', focus: 'lower' });
    expect(views()).toHaveLength(5);
  });

  it('re-sends the current view after every ready (a reloaded page keeps nothing)', async () => {
    const screen = await open(tall());
    await to3d(screen);
    await press(screen, 'stair-level-chip-l3');
    await waitFor(() => expect(drafts()).toHaveLength(1)); // let the debounced draft of entering 3B go out first, so it cannot land after the clear
    mockSend.mockClear();
    await act(async () => { (mockWeb.props!.onReady as () => void)(); });
    expect(views()).toHaveLength(1);
    expect(lastView()).toEqual({ levelId: 'l3', mode: 'only', focus: 'upper' });
    expect(drafts()).toHaveLength(1); // the draft goes out again too
    await act(async () => { (mockWeb.props!.onReady as () => void)(); });
    expect(views()).toHaveLength(2);
  });

  it('sends the view once on switching back to 3B and nothing while Plan is showing', async () => {
    const screen = await open(tall());
    await to3d(screen);
    await press(screen, 'stair-preview-plan');
    mockSend.mockClear();
    expect(screen.queryByTestId('stair-level-chips')).toBeNull();
    await press(screen, 'stair-preview-3d');
    expect(views()).toHaveLength(1);
  });

  it('choosing the lower or upper room in the form switches the chip and the focus', async () => {
    const screen = await open(tall());
    await to3d(screen);
    await press(screen, 'stair-upper-space-s-m'); // a room of the intermediate level
    expect(screen.getByTestId('stair-level-chip-l2').props.accessibilityState.checked).toBe(true);
    expect(lastView()).toEqual({ levelId: 'l2', mode: 'only', focus: 'upper' });
    await press(screen, 'stair-lower-space-s-a');
    expect(lastView()).toEqual({ levelId: 'l1', mode: 'only', focus: 'lower' });
    expect(screen.getByTestId('stair-level-chip-l1').props.accessibilityState.checked).toBe(true);
  });

  it('a new stair starts on its lower level too', async () => {
    const screen = await open(homeOf({ connections: [] }), null);
    await to3d(screen);
    await act(async () => { (mockWeb.props!.onReady as () => void)(); });
    expect(lastView()).toEqual({ levelId: 'l1', mode: 'only', focus: 'lower' });
  });
});

describe('h3.2 plan: frozen fit, drag, scroll lock, hint', () => {
  it('passes the frozen fitExtent (both levels + the footprint at open + 1 m); it does not change while the stair moves', async () => {
    const home = homeOf();
    const screen = await open(home);
    const input = home as unknown as HomePlanInput;
    const expected = editorFitExtent(input, ['l1', 'l2'], stairFootprintOn(input, 'l1', 'cs1'));
    expect(expected).toBeTruthy();
    const first = mockPlan.props!.fitExtent;
    expect(first).toEqual(expected);
    await planDrag([1, 1], 'start');
    await planDrag([5, 5], 'move');
    await press(screen, 'stair-nudge-right');
    await press(screen, 'stair-rotate');
    await press(screen, 'stair-plan-view-upper');
    expect(mockPlan.props!.fitExtent).toBe(first);
  });

  it('recomputes the frozen extent only when the lower or upper level changes', async () => {
    const screen = await open(tall());
    const first = mockPlan.props!.fitExtent;
    await press(screen, 'stair-upper-space-s-m'); // upper level l3 -> l2
    expect(mockPlan.props!.fitExtent).not.toBe(first);
    const second = mockPlan.props!.fitExtent;
    await press(screen, 'stair-nudge-up');
    expect(mockPlan.props!.fitExtent).toBe(second);
  });

  it('a rebase (409 reload) re-keys the frozen extent so the re-placed rooms are not clipped', async () => {
    const home = homeOf();
    const screen = await open(home);
    const first = mockPlan.props!.fitExtent as { maxX: number };
    expect(first.maxX).toBeLessThan(10);
    await press(screen, 'stair-width-inc');
    const fresh = homeOf({ updatedAt: '2026-11-08T11:00:00Z', spaces: [space('s-a', 'l1', { x: 20 }), space('s-b', 'l2')] });
    (client.PATCH as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 409, code: 'HOME_CHANGED', message: 'x' }, response: { ok: false, status: 409 } });
    (client.GET as jest.Mock).mockResolvedValue(ok(fresh));
    await press(screen, 'stair-save');
    await waitFor(() => expect(screen.getByTestId('stair-error').props.children).toBe(tr.homes.stairs.editor.errors.conflict));
    // the rebase alone (the parent has not passed the new home yet) already drops the old extent ...
    expect(mockPlan.props!.fitExtent).not.toBe(first);
    // ... and once the parent passes the reloaded home the extent covers the moved room
    await screen.rerender(<StairEditor home={fresh} connectionId="cs1" onClose={jest.fn()} />);
    expect((mockPlan.props!.fitExtent as { maxX: number }).maxX).toBeGreaterThanOrEqual(26);
  });

  it('dragStairId is the connection id of an edited stair and "stair-draft" for a new one, and the plan has a footprint under that id', async () => {
    const screen = await open(homeOf());
    expect(mockPlan.props!.dragStairId).toBe('cs1');
    await cleanup();
    await open(homeOf({ connections: [] }), null);
    expect(mockPlan.props!.dragStairId).toBe('stair-draft');
    const p = mockPlan.props!;
    const plan = homePlan(p.home as unknown as HomePlanInput, 'l1');
    expect(plan.stairs.some((s) => s.connectionId === 'stair-draft')).toBe(true);
    expect(screen).toBeTruthy();
  });

  it('start, move and end move the stair by the finger offset (no jump to the finger) and leave ONE undo entry', async () => {
    const screen = await open(homeOf());
    const before = centreOf(uParams);
    const grab: [number, number] = [before[0] + 0.2, before[1] + 0.1]; // the finger is not on the centre
    expect(screen.getByTestId('stair-undo').props.accessibilityState.disabled).toBe(true);
    await planDrag(grab, 'start');
    await planDrag([grab[0] + 1, grab[1] + 0.5], 'move');
    await planDrag([grab[0] + 1.2, grab[1] + 0.5], 'move');
    await planDrag([grab[0] + 1.5, grab[1] + 0.5], 'end');
    const params = await save(screen);
    const c = centreOf(params);
    expect(c[0]).toBeCloseTo(before[0] + 1.5, 3);
    expect(c[1]).toBeCloseTo(before[1] + 0.5, 3);
    await cleanup();
    // the same drag, then Geri al: one step back to where it began
    const again = await open(homeOf());
    await planDrag(grab, 'start');
    await planDrag([grab[0] + 1, grab[1] + 0.5], 'move');
    await planDrag([grab[0] + 1.2, grab[1] + 0.5], 'move');
    await planDrag([grab[0] + 1.5, grab[1] + 0.5], 'end');
    expect(again.getByTestId('stair-undo').props.accessibilityState.disabled).toBe(false);
    await press(again, 'stair-undo');
    expect(again.getByTestId('stair-undo').props.accessibilityState.disabled).toBe(true);
    expect(again.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true); // back to the stored stair
  });

  it('a click on the stair that moves nothing leaves no undo entry and the stair is not dirty', async () => {
    const screen = await open(homeOf());
    const c = centreOf(uParams);
    await planDrag(c, 'start');
    await planDrag(c, 'end');
    expect(screen.getByTestId('stair-undo').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('stair-save').props.accessibilityState.disabled).toBe(true);
  });

  it('a cancel (second finger or system) keeps the last position and only drops the pending undo snapshot', async () => {
    const screen = await open(homeOf());
    const before = centreOf(uParams);
    await planDrag(before, 'start');
    await planDrag([before[0] + 2, before[1] + 1], 'move');
    await planDrag([before[0] + 2.4, before[1] + 1], 'cancel');
    const params = await save(screen);
    const c = centreOf(params);
    expect(c[0]).toBeCloseTo(before[0] + 2, 3); // the cancel point itself is not applied
    expect(c[1]).toBeCloseTo(before[1] + 1, 3);
    expect(screen.getByTestId('stair-undo').props.accessibilityState.disabled).toBe(false); // the first real move recorded one entry
  });

  it('dragEnd goes through while a save is in flight, so a pending drag snapshot does not leak into undo', async () => {
    const screen = await open(homeOf());
    await press(screen, 'stair-width-inc');
    const c = centreOf({ ...uParams, width: 0.95 });
    await planDrag(c, 'start'); // pending snapshot (nothing moved yet)
    let fail!: (v: unknown) => void;
    (client.PATCH as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { fail = resolve; }));
    await press(screen, 'stair-save'); // busy
    await planDrag(c, 'end'); // the finger lifts while the save is running
    await act(async () => { fail({ error: { statusCode: 500, message: 'x' }, response: { ok: false, status: 500 } }); });
    await waitFor(() => expect(screen.getByTestId('stair-error')).toBeTruthy());
    await act(async () => { mockPlan.props!.onPlanPress!([c[0] + 1, c[1] + 1]); });
    // a plain tap is not a drag: with the snapshot dropped it records no undo entry
    expect(screen.getByTestId('stair-undo').props.accessibilityState.disabled).toBe(true);
  });

  it('a tap places the stair centre on either level view', async () => {
    const screen = await open(homeOf());
    await act(async () => { mockPlan.props!.onPlanPress!([3, 2]); });
    let c = centreOf(await save(screen));
    expect([c[0], c[1]]).toEqual([expect.closeTo(3, 3), expect.closeTo(2, 3)]);
    await cleanup();
    jest.mocked(client.PATCH).mockClear();
    const upper = await open(homeOf());
    await press(upper, 'stair-plan-view-upper');
    expect(mockPlan.props!.levelId).toBe('l2');
    expect(mockPlan.props!.onPlanPress).toBeDefined();
    await act(async () => { mockPlan.props!.onPlanPress!([4, 1.5]); });
    c = centreOf(await save(upper));
    expect([c[0], c[1]]).toEqual([expect.closeTo(4, 3), expect.closeTo(1.5, 3)]);
  });

  it('locks the parent ScrollView through onScrollLock when the plan sits inside it (landscape), and not when the plan is pinned', async () => {
    mockLayout.pinned = false;
    const screen = await open(homeOf());
    expect(screen.getByTestId('stair-editor-scroll').props.scrollEnabled).toBe(true);
    await act(async () => { mockPlan.props!.onScrollLock!(true); });
    expect(screen.getByTestId('stair-editor-scroll').props.scrollEnabled).toBe(false);
    await act(async () => { mockPlan.props!.onScrollLock!(false); });
    expect(screen.getByTestId('stair-editor-scroll').props.scrollEnabled).toBe(true);
    await cleanup();
    mockLayout.pinned = true;
    await open(homeOf());
    expect(mockPlan.props!.onScrollLock).toBeUndefined();
  });

  it('shows "Merdiveni parmağınla sürükle" under the plan, hides it in 3B and when the stair is read-only (no drag then)', async () => {
    const screen = await open(homeOf());
    expect(screen.getByTestId('stair-drag-hint').props.children).toBe('Merdiveni parmağınla sürükle');
    expect(mockPlan.props!.onStairDrag).toBeDefined();
    await press(screen, 'stair-preview-3d');
    expect(screen.queryByTestId('stair-drag-hint')).toBeNull();
    await cleanup();
    const ro = await open(homeOf({ connections: [stairRow('cs1', 's-a', 's-b', { ...uParams, version: 9 })] }));
    expect(ro.queryByTestId('stair-drag-hint')).toBeNull();
    expect(mockPlan.props!.dragStairId).toBeUndefined();
    expect(mockPlan.props!.onStairDrag).toBeUndefined();
  });

  it('the hint reads in English too', async () => {
    await act(async () => { await i18n.changeLanguage('en'); });
    const screen = await open(homeOf());
    expect(screen.getByTestId('stair-drag-hint').props.children).toBe('Drag the stair with your finger');
  });
});

describe('h3.3 warnings and info', () => {
  const lowHome = (elev = -1.0) => homeOf({
    spaces: [space('s-a', 'l1', { kind: 'STAIR_HALL', elevation: elev }), space('s-b', 'l2'), space('s-k', 'l1', { elevation: 0.02 }), space('s-n', 'l1', { elevation: 0.04 })],
    connections: [stairRow('c9', 's-a', 's-b'), stairRow('c8', 's-a', 's-b', { ...uParams, origin: [3, 3] })],
  });

  it('two stairs that overlap show the overlap warning on both and count it in the rows; a lone stair shows none', async () => {
    const two = homeOf({ connections: [stairRow('c1', 's-a', 's-b'), stairRow('c2', 's-a', 's-b')] });
    const screen = await open(two, 'c1');
    // P3-6k: an error now, naming the other stair by its rooms.
    expect(screen.getByTestId('stair-warning-STAIR_OVERLAP').props.children).toBe('Bu merdiven s-a → s-b ile çakışıyor: önce taşıyın');
    expect(screen.queryByTestId('stair-no-warnings')).toBeNull();
    const derived = homeStairs(two as unknown as HomeStairsInput);
    for (const st of derived) expect(st.warnings.some((w) => w.code === 'STAIR_OVERLAP')).toBe(true);
    expect(stairRows(two).map((r) => r.warnings)).toEqual(derived.map((st) => st.warnings.filter((w) => w.severity !== 'info').length));
    await cleanup();
    const lone = await open(homeOf());
    expect(lone.queryByTestId('stair-warning-STAIR_OVERLAP')).toBeNull();
  });

  /** One free-standing stair on a hall recorded 1 m below its level: 22 risers keep the comfort checks quiet, so only the info note is left. */
  const infoHome = () => homeOf({
    spaces: [space('s-a', 'l1', { kind: 'STAIR_HALL', elevation: -1 }), space('s-b', 'l2'), space('s-k', 'l1', { elevation: 0.02 })],
    connections: [stairRow('c9', 's-a', 's-b', { ...uParams, origin: [3, 3], riserCount: 22 })],
  });
  it('a room recorded below its floor is an info row (not a warning, not counted) with "Zemine hizala"', async () => {
    const home = infoHome();
    const screen = await open(home, 'c9');
    expect(screen.getByTestId('stair-info-STAIR_FLOOR_MISMATCH')).toBeTruthy();
    expect(within(screen.getByTestId('stair-info-STAIR_FLOOR_MISMATCH')).getByText('Alt oda katın zemininden 1,02 m aşağıda kayıtlı.')).toBeTruthy();
    expect(screen.queryByTestId('stair-warning-STAIR_FLOOR_MISMATCH')).toBeNull();
    expect(screen.getByTestId('stair-align-lower')).toBeTruthy();
    expect(screen.getByTestId('stair-no-warnings')).toBeTruthy(); // the info row is not a comfort warning
  });

  it('only the info note: the list and the card count no warning', () => {
    const home = infoHome();
    expect(homeStairs(home as unknown as HomeStairsInput)[0]!.warnings.map((w) => w.code)).toEqual(['STAIR_FLOOR_MISMATCH']);
    expect(stairRows(home)[0]!.warnings).toBe(0);
  });

  it('Zemine hizala: the confirm names the room and the other stairs that use it and says scanning stops updating it; confirming PATCHes {elevation, baseUpdatedAt} and invalidates the home', async () => {
    const home = lowHome();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const screen = await open(home, 'c9');
    expect(screen.queryByTestId('stair-align-dialog')).toBeNull();
    await press(screen, 'stair-align-lower');
    expect(screen.getByTestId('stair-align-dialog')).toBeTruthy();
    expect(screen.getByText('Oda zemine hizalansın mı?')).toBeTruthy();
    expect(screen.getByTestId('stair-align-body').props.children).toBe('"s-a" odasının tamamı katın zemin seviyesine taşınır ve artık taramayla güncellenmez.');
    expect(within(screen.getByTestId('stair-align-others')).getByText(/s-a → s-b/)).toBeTruthy(); // the other stair (c8) uses this room too
    expect(client.PATCH).not.toHaveBeenCalled();
    await press(screen, 'stair-align-confirm');
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledTimes(1));
    const [path, init] = jest.mocked(client.PATCH).mock.calls[0] as unknown as [string, { params: { path: { id: string; spaceId: string } }; body: Record<string, unknown> }];
    expect(path).toBe('/api/v1/homes/{id}/spaces/{spaceId}');
    expect(init.params.path).toEqual({ id: 'h1', spaceId: 's-a' });
    expect(init.body).toEqual({ elevation: levelFloorReference(home as unknown as HomePlanInput, 'l1', 's-a'), baseUpdatedAt: '2026-11-08T10:00:00Z' });
    expect(init.body.elevation).toBeCloseTo(0.03, 9);
    await waitFor(() => expect(screen.queryByTestId('stair-align-dialog')).toBeNull());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: homeKey('h1') });
    expect(screen.getByTestId('stair-announce').props.children).toBe('Oda zemine hizalandı; rıht yüksekliği güncellendi.');
  });

  it('Zemine hizala: Vazgeç does nothing; a 409 reloads the home, keeps the draft and shows the changed message', async () => {
    const home = lowHome();
    const screen = await open(home, 'c9');
    await press(screen, 'stair-align-lower');
    await press(screen, 'stair-align-cancel');
    expect(screen.queryByTestId('stair-align-dialog')).toBeNull();
    expect(client.PATCH).not.toHaveBeenCalled();
    await press(screen, 'stair-width-inc'); // a draft change that must survive the reload
    (client.PATCH as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 409, code: 'HOME_CHANGED', message: 'x' }, response: { ok: false, status: 409 } });
    (client.GET as jest.Mock).mockResolvedValue(ok({ ...home, updatedAt: '2026-11-08T11:00:00Z' }));
    await press(screen, 'stair-align-lower');
    await press(screen, 'stair-align-confirm');
    await waitFor(() => expect(screen.getByTestId('stair-error')).toBeTruthy());
    expect(screen.getByTestId('stair-error').props.children).toBe(tr.homes.stairs.editor.errors.conflict);
    expect(client.GET).toHaveBeenCalledWith('/api/v1/homes/{id}', { params: { path: { id: 'h1' } } });
    expect(screen.queryByTestId('stair-align-dialog')).toBeNull();
    expect(screen.getByTestId('stair-width-value').props.accessibilityValue.text).toBe('95 cm'); // the draft is kept
  });

  it('Zemine hizala: a 404 on the space PATCH shows the generic error toast and keeps the editor open', async () => {
    const onClose = jest.fn();
    const screen = await open(lowHome(), 'c9', onClose);
    (client.PATCH as jest.Mock).mockResolvedValueOnce({ error: { statusCode: 404, code: 'NOT_FOUND', message: 'x' }, response: { ok: false, status: 404 } });
    await press(screen, 'stair-align-lower');
    await press(screen, 'stair-align-confirm');
    await waitFor(() => expect(toast.show).toHaveBeenCalledWith(tr.common.error));
    expect(toast.show).not.toHaveBeenCalledWith(tr.homes.stairs.gone);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('stair-editor')).toBeTruthy();
    expect(screen.queryByTestId('stair-align-dialog')).toBeNull();
  });

  it('Zemine hizala: confirming when the reference floor has gone closes the dialog without a request', async () => {
    const home = lowHome();
    const screen = await open(home, 'c9');
    await press(screen, 'stair-align-lower');
    expect(screen.getByTestId('stair-align-dialog')).toBeTruthy();
    // the other rooms of the level vanish (e.g. a reload) while the confirm is open: no reference floor any more
    const alone = homeOf({ spaces: [space('s-a', 'l1', { kind: 'STAIR_HALL', elevation: -1 }), space('s-b', 'l2')], connections: home.connections });
    expect(levelFloorReference(alone as unknown as HomePlanInput, 'l1', 's-a')).toBeNull();
    await screen.rerender(<StairEditor home={alone} connectionId="c9" onClose={jest.fn()} />);
    await press(screen, 'stair-align-confirm');
    expect(screen.queryByTestId('stair-align-dialog')).toBeNull();
    expect(client.PATCH).not.toHaveBeenCalled();
  });

  it('a hall that is the only room of its level has no reference floor: no info row and no Zemine hizala', async () => {
    const home = homeOf({ spaces: [space('s-a', 'l1', { kind: 'STAIR_HALL', elevation: -1.0 }), space('s-b', 'l2')], connections: [stairRow('c9', 's-a', 's-b')] });
    expect(levelFloorReference(home as unknown as HomePlanInput, 'l1', 's-a')).toBeNull();
    const screen = await open(home, 'c9');
    expect(screen.queryByTestId('stair-info-STAIR_FLOOR_MISMATCH')).toBeNull();
    expect(screen.queryByTestId('stair-align-lower')).toBeNull();
  });

  it('the auto-wall info row appears for a stair against a wall and not for a free-standing one', async () => {
    const rails = { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } };
    const straight = (origin: [number, number]) => ({ version: 2, type: 'STRAIGHT', origin, direction: 0, width: 1, riserCount: 16, treadDepth: 0.27, railings: rails });
    const screen = await open(homeOf({ connections: [stairRow('cs1', 's-a', 's-b', straight([1, 0.5]))] })); // the left edge is the wall z = 0
    expect(screen.getByTestId('stair-info-autoWall').props.children).toBe('Duvar algılandı: dış tarafa korkuluk yerine duvar tutamağı konuldu.');
    await cleanup();
    const free = await open(homeOf({ connections: [stairRow('cs1', 's-a', 's-b', straight([2, 3]))] }));
    expect(free.queryByTestId('stair-info-autoWall')).toBeNull();
  });

  it('the info rows read in English', async () => {
    await act(async () => { await i18n.changeLanguage('en'); });
    const screen = await open(lowHome(), 'c9');
    expect(within(screen.getByTestId('stair-info-STAIR_FLOOR_MISMATCH')).getByText('The lower room is recorded 1.03 m below the floor of its storey.')).toBeTruthy();
    expect(screen.getByText('Align to floor')).toBeTruthy();
  });
});

describe('h3.4 diagrams and controls', () => {
  const rails = { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } };
  const v2 = (type: string, extra: Record<string, unknown> = {}) => ({ ...uParams, version: 2, type, railings: rails, ...extra });
  const homeWith = (params: unknown) => homeOf({ connections: [stairRow('cs1', 's-a', 's-b', params)] });

  it('the railing anatomy shows for STRAIGHT, L and U and is hidden for the curved stairs', async () => {
    const screen = await open(homeWith(v2('U')));
    expect(screen.getByTestId('railing-anatomy', { includeHiddenElements: true })).toBeTruthy();
    await press(screen, 'stair-type-L');
    expect(screen.getByTestId('railing-anatomy', { includeHiddenElements: true })).toBeTruthy();
    await press(screen, 'stair-type-STRAIGHT');
    expect(screen.getByTestId('railing-anatomy', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId('railing-part-well', { includeHiddenElements: true })).toBeNull();
    await press(screen, 'stair-type-SPIRAL');
    expect(screen.queryByTestId('railing-anatomy', { includeHiddenElements: true })).toBeNull();
    await press(screen, 'stair-type-HELICAL');
    expect(screen.queryByTestId('railing-anatomy', { includeHiddenElements: true })).toBeNull();
  });

  it('option cards use the railing and well pictures', async () => {
    const screen = await open(homeWith(v2('U')));
    const inner = screen.getByTestId('stair-rail-inner');
    for (const k of ['NONE', 'BALUSTER', 'GLASS', 'BAR']) expect(within(inner).getAllByTestId(`railing-option-${k}`, { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(within(inner).getAllByTestId('railing-option-TURNED', { includeHiddenElements: true }).length).toBeGreaterThan(0); // the baluster style cards
    expect(screen.getByTestId('railing-option-WALL', { includeHiddenElements: true })).toBeTruthy();
    for (const m of ['OPEN', 'COLUMN', 'LOW_WALL', 'FULL']) expect(screen.getByTestId(`well-option-${m}`, { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('stair-rail-inner-kind-BALUSTER').props.accessibilityRole).toBe('radio');
  });

  it('side labels: İç / Dış for U and L, Sol / Sağ for STRAIGHT (English too)', async () => {
    const screen = await open(homeWith(v2('U')));
    expect(within(screen.getByTestId('stair-rail-inner')).getByText('İç (boşluk tarafı)')).toBeTruthy();
    expect(within(screen.getByTestId('stair-rail-outer')).getByText('Dış (duvar/oda tarafı)')).toBeTruthy();
    await press(screen, 'stair-type-STRAIGHT');
    expect(within(screen.getByTestId('stair-rail-inner')).getByText('Sol')).toBeTruthy();
    expect(within(screen.getByTestId('stair-rail-outer')).getByText('Sağ')).toBeTruthy();
    await act(async () => { await i18n.changeLanguage('en'); });
    const en_ = await open(homeWith(v2('L')));
    expect(within(en_.getAllByTestId('stair-rail-inner').at(-1)!).getByText('Inner (well side)')).toBeTruthy();
  });

  it('"Dikme tipi" Düz / Torna shows for BALUSTER sides only and dispatches setBalusterStyle', async () => {
    const screen = await open(homeWith(v2('U', { railings: { inner: { kind: 'BALUSTER' }, outer: { kind: 'GLASS' } } })));
    expect(screen.getByText('Dikme tipi')).toBeTruthy();
    expect(screen.getByTestId('stair-rail-inner-style-SQUARE').props.accessibilityState.checked).toBe(true);
    expect(screen.queryByTestId('stair-rail-outer-style-TURNED')).toBeNull(); // GLASS: no baluster style
    expect(within(screen.getByTestId('stair-rail-inner-style-SQUARE')).getByText('Düz')).toBeTruthy();
    expect(within(screen.getByTestId('stair-rail-inner-style-TURNED')).getByText('Torna')).toBeTruthy();
    await press(screen, 'stair-rail-inner-style-TURNED');
    expect(screen.getByTestId('stair-rail-inner-style-TURNED').props.accessibilityState.checked).toBe(true);
    const params = await save(screen);
    expect(params.railings.inner.style).toBe('TURNED');
    expect(params.railings.outer.style).not.toBe('TURNED');
  });

  it('the stairwell guard style control shows while the guard is on and dispatches setGuardStyle', async () => {
    const screen = await open(homeWith(v2('U')));
    expect(screen.getByText('Kat boşluğu korkuluğu dikmesi')).toBeTruthy();
    await press(screen, 'stair-guard-style-TURNED');
    expect(screen.getByTestId('stair-guard-style-TURNED').props.accessibilityState.checked).toBe(true);
    const params = await save(screen);
    expect(params.railings.guard).toEqual({ style: 'TURNED' });
    await cleanup();
    const off = await open(homeWith(v2('U', { railings: { ...rails, stairwellGuard: false } })));
    expect(off.queryByTestId('stair-guard-style-TURNED')).toBeNull();
  });

  it('the "?" help texts are the plain ones, in Turkish and English', async () => {
    const screen = await open(homeWith(v2('U')));
    await press(screen, 'stair-help-riserCount');
    expect(screen.getByTestId('stair-help-text-riserCount').props.children).toBe('Basamak sayısı arttıkça her basamağın yüksekliği (rıht) azalır. İki kat arasındaki fark bu sayıya bölünür.');
    await act(async () => { await i18n.changeLanguage('en'); });
    const e = await open(homeWith(v2('U')));
    await press(e, 'stair-help-flightGap');
    expect(e.getByTestId('stair-help-text-flightGap').props.children).toBe('On a U stair, the empty space between the up flight and the return flight.');
  });

  it('presets: "Bizim merdiven 1–2" and "2–3" are listed with their names, and apply', async () => {
    const screen = await open(homeWith(v2('STRAIGHT')));
    for (const id of ['ours-1-2', 'ours-2-3']) expect(screen.getByTestId(`stair-preset-${id}`).props.accessibilityState.disabled).toBe(false);
    expect(screen.getByTestId('stair-preset-ours-1-2').props.accessibilityLabel).toContain('Bizim merdiven 1–2');
    expect(screen.getByTestId('stair-preset-ours-2-3').props.accessibilityLabel).toContain('Bizim merdiven 2–3');
    await press(screen, 'stair-preset-ours-2-3');
    expect(screen.getByTestId('stair-type-U').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('stair-announce').props.children).toBe('Örnek uygulandı: Bizim merdiven 2–3');
    const params = await save(screen);
    expect(params.railings.inner.style).toBe('TURNED');
    expect(params.railings.guard.style).toBe('TURNED');
  });
});

describe('TR / EN key parity (h3.6)', () => {
  const flat = (o: unknown, p = ''): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'object' && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]));
  const get = (o: unknown, path: string) => path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], o);
  const placeholders = (s: string) => [...s.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();
  const keys = [
    'levelsLabel', 'levelAll', 'placement.dragHint', 'placement.help', 'alignButton', 'alignTitle', 'alignBody', 'alignOthers', 'alignConfirm', 'aligned',
    'warn.STAIR_OVERLAP', 'warn.STAIR_FLOOR_MISMATCH', 'info.autoWall', 'info.floorMismatch.lowerBelow', 'info.floorMismatch.lowerAbove', 'info.floorMismatch.upperBelow', 'info.floorMismatch.upperAbove',
    'v2.korkuluk.innerSide', 'v2.korkuluk.outerSide', 'v2.korkuluk.leftSide', 'v2.korkuluk.rightSide', 'v2.korkuluk.balusterStyle', 'v2.korkuluk.styleSQUARE', 'v2.korkuluk.styleTURNED',
    'v2.korkuluk.guardStyle', 'v2.korkuluk.wallHandrailNote', 'preset.ours-1-2.name', 'preset.ours-1-2.hint', 'preset.ours-2-3.name', 'preset.ours-2-3.hint',
    'help.riserCount', 'help.treadDepth', 'help.width', 'help.innerRadius', 'help.flightGap', 'help.edgeHeight', 'help.railSpacing',
  ];
  const ed = (o: unknown) => (o as { homes: { stairs: { editor: unknown } } }).homes.stairs.editor;
  it.each(keys)('%s exists in TR and EN with the same placeholders', (k) => {
    const a = get(ed(tr), k), b = get(ed(en), k);
    expect(typeof a).toBe('string');
    expect(typeof b).toBe('string');
    expect(placeholders(a as string)).toEqual(placeholders(b as string));
  });
  it('the editor key sets of TR and EN are identical', () => {
    expect(flat(ed(tr)).sort()).toEqual(flat(ed(en)).sort());
  });
  it('the shared wording matches the web editor (help, info, align, presets)', () => {
    const webEd = (o: unknown) => (o as { homes: { stairs: { editor: unknown; info: unknown; warnings: unknown } } }).homes.stairs;
    for (const [mobile, web] of [[tr, webTr], [en, webEn]] as const) {
      for (const k of ['help.riserCount', 'help.treadDepth', 'help.width', 'help.innerRadius', 'help.flightGap', 'help.edgeHeight', 'help.railSpacing', 'alignButton', 'alignTitle', 'alignBody', 'alignOthers', 'alignConfirm', 'aligned',
        'preset.ours-1-2.name', 'preset.ours-1-2.hint', 'preset.ours-2-3.name', 'preset.ours-2-3.hint'])
        expect(get(ed(mobile), k)).toBe(get(webEd(web).editor, k));
      for (const k of ['floorMismatch.lowerBelow', 'floorMismatch.upperAbove', 'autoWall']) expect(get(ed(mobile), `info.${k}`)).toBe(get(webEd(web).info, k));
      expect(get(ed(mobile), 'warn.STAIR_OVERLAP')).toBe(get(webEd(web).warnings, 'STAIR_OVERLAP'));
    }
  });
});

describe('notes summary under the plan and inline placement notes', () => {
  const scrollTo = () => jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  /** A stair that does not fit a small hall recorded 1 m below its level (another room on the level gives the reference floor). */
  const badHome = () => homeOf({
    spaces: [space('s-a', 'l1', { kind: 'STAIR_HALL', elevation: -1 }, square(2)), space('s-b', 'l2'), space('s-k', 'l1', { elevation: 0.02 })],
    connections: [stairRow('c9', 's-a', 's-b', { ...uParams, origin: [0.5, 0.5], riserCount: 22 })],
  });
  /** Only the floor-mismatch info row (the same home the info-row tests use). */
  const infoOnly = () => homeOf({
    spaces: [space('s-a', 'l1', { kind: 'STAIR_HALL', elevation: -1 }), space('s-b', 'l2'), space('s-k', 'l1', { elevation: 0.02 })],
    connections: [stairRow('c9', 's-a', 's-b', { ...uParams, origin: [3, 3], riserCount: 22 })],
  });
  const quiet = () => homeOf({ connections: [stairRow('cs1', 's-a', 's-b', { ...uParams, origin: [3, 3] })] });
  const textOf = (screen: Screen, id: string) => (screen.getByTestId(id).props.children as string);

  it('shows the count with the not-fit note first, in TR and EN', async () => {
    const screen = await open(badHome(), 'c9');
    const text = textOf(screen, 'stair-summary-text');
    expect(text).toMatch(/^⚠ [2-9] not · Merdiven bu alana sığmıyor$/);
    const bottom = within(screen.getByTestId('stair-warnings'));
    const count = 1 + (screen.queryByTestId('stair-warning-TOP_OUTSIDE') ? 1 : 0) + screen.queryAllByTestId(/^stair-warning-(?!NO_FIT|TOP_OUTSIDE)/).length + screen.queryAllByTestId(/^stair-info-STAIR/).length;
    expect(text).toContain(`${count} not`);
    expect(bottom.getByTestId('stair-warning-NO_FIT')).toBeTruthy();
    const summary = screen.getByTestId('stair-summary');
    expect(summary.props.accessibilityRole).toBe('button');
    expect(summary.props.accessibilityLabel).toBe(`Bu merdiven için ${count} not. İlki: Merdiven bu alana sığmıyor.`);
    await cleanup();
    await act(async () => { await i18n.changeLanguage('en'); });
    const en = await open(badHome(), 'c9');
    expect(textOf(en, 'stair-summary-text')).toBe(`⚠ ${count} notes · The staircase does not fit in this space`);
    expect(en.getByTestId('stair-summary').props.accessibilityLabel).toBe(`${count} notes about this staircase. First: The staircase does not fit in this space.`);
  });

  it('a single floor-mismatch info row is counted and named; it is also the first note when nothing else is wrong', async () => {
    const screen = await open(infoOnly(), 'c9');
    expect(textOf(screen, 'stair-summary-text')).toBe('⚠ 1 not · Alt oda katın zemininden 1,02 m aşağıda kayıtlı');
  });

  it('sits under the pinned plan panel, before the scroll content; in landscape it is the first scroll item', async () => {
    const screen = await open(badHome(), 'c9');
    expect(within(screen.getByTestId('stair-editor-scroll')).queryByTestId('stair-summary')).toBeNull();
    await cleanup();
    mockLayout.pinned = false;
    const landscape = await open(badHome(), 'c9');
    expect(within(landscape.getByTestId('stair-editor-scroll')).getByTestId('stair-summary')).toBeTruthy();
  });

  it('tapping it scrolls the ScrollView to the notes box', async () => {
    const spy = scrollTo();
    const screen = await open(badHome(), 'c9');
    await fireEvent(screen.getByTestId('stair-warnings'), 'layout', { nativeEvent: { layout: { y: 1234, x: 0, width: 300, height: 100 } } });
    await press(screen, 'stair-summary');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith({ y: 1234 - 8, animated: true });
  });

  it('is hidden when there are no warnings and no info rows', async () => {
    const screen = await open(quiet());
    expect(screen.getByTestId('stair-no-warnings')).toBeTruthy();
    expect(screen.queryByTestId('stair-summary')).toBeNull();
    expect(screen.queryByTestId('stair-placement-notes')).toBeNull();
  });

  it('shows the not-fit, top-outside and floor-mismatch lines inline in the placement section, with the Zemine hizala button', async () => {
    const screen = await open(badHome(), 'c9');
    const placement = within(screen.getByTestId('stair-placement'));
    expect(placement.getByTestId('stair-place-NO_FIT').props.children).toBe('⚠ Merdiven bu alana sığmıyor.');
    expect(within(placement.getByTestId('stair-place-info-STAIR_FLOOR_MISMATCH')).getByText('Alt oda katın zemininden 1,02 m aşağıda kayıtlı.')).toBeTruthy();
    expect(placement.getByTestId('stair-align-lower')).toBeTruthy();
    await press(screen, 'stair-align-lower'); // the same handler as before: opens the confirm
    expect(screen.getByTestId('stair-align-dialog')).toBeTruthy();
  });

  it('shows the top-outside line inline too', async () => {
    const home = homeOf({ spaces: [space('s-a', 'l1'), space('s-b', 'l2', {}, [[20, 20], [22, 20], [22, 22], [20, 22]])], connections: [stairRow('cs1', 's-a', 's-b', { ...uParams, riserCount: 22 })] });
    const screen = await open(home);
    expect(within(screen.getByTestId('stair-placement')).getByTestId('stair-place-TOP_OUTSIDE')).toBeTruthy();
    expect(screen.getByTestId('stair-warning-TOP_OUTSIDE')).toBeTruthy(); // the bottom box keeps it
  });

  it('keeps the bottom notes box and the info text, but renders the Align button only once (in placement)', async () => {
    const screen = await open(badHome(), 'c9');
    expect(screen.getAllByTestId('stair-align-lower')).toHaveLength(1);
    expect(screen.getAllByText('Zemine hizala')).toHaveLength(1);
    expect(within(screen.getByTestId('stair-placement')).getAllByTestId('stair-align-lower')).toHaveLength(1);
    expect(within(screen.getByTestId('stair-info')).queryByTestId('stair-align-lower')).toBeNull();
    expect(within(screen.getByTestId('stair-info-STAIR_FLOOR_MISMATCH')).getByText('Alt oda katın zemininden 1,02 m aşağıda kayıtlı.')).toBeTruthy();
    expect(within(screen.getByTestId('stair-warnings')).getByTestId('stair-warning-NO_FIT')).toBeTruthy();
  });

  it('the summary keys exist in TR and EN with the same placeholders and plural forms', () => {
    const ed = (o: unknown) => (o as { homes: { stairs: { editor: Record<string, string> } } }).homes.stairs.editor;
    const ph = (s: string) => [...s.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();
    for (const k of ['summary_one', 'summary_other', 'summaryLabel_one', 'summaryLabel_other', 'summaryHint']) {
      expect(typeof ed(tr)[k]).toBe('string');
      expect(typeof ed(en)[k]).toBe('string');
      expect(ph(ed(tr)[k]!)).toEqual(ph(ed(en)[k]!));
    }
  });
});

describe('railing in a wall (RAILING_IN_WALL)', () => {
  // Saved before the auto wall existed: explicit wallHandrail RIGHT and an explicit outer BALUSTER; the right edge sits 8 cm
  // beyond the wall z = 6, so the stair does not quite fit its room either.
  const rails = { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' }, wallHandrail: 'RIGHT' };
  const straight = (origin: number[]) => ({ version: 2, type: 'STRAIGHT', origin, direction: 0, width: 0.9, riserCount: 16, treadDepth: 0.27, railings: rails });
  const evim = () => homeOf({ connections: [stairRow('cs1', 's-a', 's-b', straight([1, 5.63]))] });

  it('shows the warning in Placement next to NO_FIT and in the notes, counts it in the summary, and the button turns the auto wall on', async () => {
    const screen = await open(evim());
    const placement = within(screen.getByTestId('stair-placement'));
    expect(placement.getByTestId('stair-place-NO_FIT')).toBeTruthy();
    expect(within(placement.getByTestId('stair-place-RAILING_IN_WALL')).getByText('⚠ Korkuluk duvarın içine ya da arkasına taşıyor.')).toBeTruthy();
    expect(screen.getByTestId('stair-warning-RAILING_IN_WALL').props.children).toBe('Korkuluk duvarın içine ya da arkasına taşıyor.');
    const noteCount = screen.queryAllByTestId(/^stair-warning-/).length + screen.queryAllByTestId(/^stair-info-STAIR/).length;
    expect(noteCount).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('stair-summary-text').props.children).toContain(`${noteCount} not`);
    expect(screen.getByText('Duvarı otomatik algıla', { exact: true })).toBeTruthy();
    await press(screen, 'stair-use-auto-wall');
    expect(screen.queryByTestId('stair-place-RAILING_IN_WALL')).toBeNull();
    expect(screen.queryByTestId('stair-warning-RAILING_IN_WALL')).toBeNull();
    expect(screen.queryByTestId('stair-use-auto-wall')).toBeNull();
    const saved = await save(screen);
    expect((saved as { railings: Record<string, unknown> }).railings).toEqual({ inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' } });
  });

  it('English texts; the button is rendered once, in Placement', async () => {
    await act(async () => { await i18n.changeLanguage('en'); });
    const screen = await open(evim());
    expect(screen.getByTestId('stair-warning-RAILING_IN_WALL').props.children).toBe('The railing runs into or behind a wall.');
    expect(screen.getAllByText('Detect walls automatically')).toHaveLength(1);
    await press(screen, 'stair-use-auto-wall');
    expect(screen.queryByTestId('stair-warning-RAILING_IN_WALL')).toBeNull();
  });

  it('a free-standing stair shows neither the warning nor the button', async () => {
    const screen = await open(homeOf({ connections: [stairRow('cs1', 's-a', 's-b', straight([1, 3]))] }));
    expect(screen.queryByTestId('stair-warning-RAILING_IN_WALL')).toBeNull();
    expect(screen.queryByTestId('stair-use-auto-wall')).toBeNull();
  });
});
