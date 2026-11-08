import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Dimensions, Keyboard } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { interiorWallAxis, validateStructureOpenings, validateStructures } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomStructure, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import salon from '../capture/__fixtures__/field/salon-interior-walls-2026-11-01.json';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import i18n from '../i18n';
import * as announcer from '../ui/announce';

jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn(), GET: jest.fn(), DELETE: jest.fn(), PATCH: jest.fn() } }));
jest.mock('../api/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn(), setQueryData: jest.fn(), fetchQuery: jest.fn(), getQueryData: jest.fn() },
}));
jest.mock('../capture/homeCapture.api', () => ({
  ...jest.requireActual('../capture/homeCapture.api'),
  fetchReviewRoom: jest.fn(),
  saveRoomOpenings: jest.fn(),
}));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

const fixture = salon as unknown as {
  floorPolygon: Vec2[]; ceilingHeight: number; openings: { id: string }[]; structures: RoomStructure[]; structureOpenings: StructureOpening[];
};
const S1_START = interiorWallAxis(fixture.structures[0]!).start;
const WC_CORNER: Vec2 = [2.926, 1.014];
const detail = { id: 'r-salon', name: 'Salon', updatedAt: '2026-11-01T10:00:00.000Z',
  document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...fixture, capturedObjects: [] } };

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

const open = async () => {
  jest.mocked(fetchReviewRoom).mockResolvedValue(detail as never);
  jest.mocked(saveRoomOpenings).mockResolvedValue(detail as never);
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    <HomeRoomOpenings homeId="home-1" roomId={detail.id} roomName="Salon" connectedIds={[]} disabled={false} onClose={jest.fn()} />
  </SafeAreaProvider>);
  await waitFor(() => expect(screen.getByTestId('home-openings-add-interior-wall')).toBeTruthy());
  return screen;
};
/** The adder's plan: the canvas that takes free points. */
const adderPlan = () => jest.mocked(FloorPlanCanvas).mock.calls.filter((call) => call[0].onFreePoint).at(-1)![0];
const tapPlan = (point: Vec2, metresPerPoint = 0.01) => act(() => { adderPlan().onFreePoint!(point, metresPerPoint); });
const marks = () => adderPlan().freeMarks!.map((mark) => mark.point);
/** The home sheet's own plan (not the adder's, not an opening editor's). */
const homePlan = () => jest.mocked(FloorPlanCanvas).mock.calls.filter((call) => !call[0].onFreePoint && !('offsetDimension' in call[0])).at(-1)![0];

describe('P3-2g-f part B: "İç duvar ekle" in the openings sheet', () => {
  it('marks two ends on the zoomable plan; the field case is refused with the junction reason in place', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
    expect(screen.getByTestId('interior-wall-add-sheet')).toBeTruthy();
    expect(screen.getByTestId('interior-wall-add-help').props.children).toBe('Duvarın iki ucuna dokun');
    expect(adderPlan()).toMatchObject({ zoomable: true, freeMarks: [] });
    expect(screen.getByTestId('interior-wall-add-apply').props.accessibilityState.disabled).toBe(true);
    await tapPlan([WC_CORNER[0] + 0.02, WC_CORNER[1] + 0.01]);
    expect(marks()).toEqual([WC_CORNER]);
    expect(screen.getByTestId('interior-wall-add-status').props.children).toBe('Başlangıç işaretlendi. Şimdi diğer uca dokun.');
    await tapPlan([S1_START[0] + 0.02, S1_START[1] - 0.02]);
    expect(marks()).toEqual([WC_CORNER, S1_START]);
    // The candidate is drawn highlighted with the room's walls.
    const plan = adderPlan();
    expect(plan.structures).toHaveLength(3);
    expect(plan.highlightStructureId).toBe(plan.structures![2]!.id);
    expect(screen.getByTestId('interior-wall-add-length').props.children).toBe('Uzunluk: 0,43 m');
    // One length: the built wall's, in the line and the summary.
    expect(screen.getByTestId('interior-wall-add-status').props.children).toBe('İç duvar: 0,43 m');
    expect(screen.getByTestId('interior-wall-add-reason-JUNCTION').props.children)
      .toBe('Bu uç, bir iç duvardaki açıklığa denk geliyor. Önce o açıklığı ya da duvarı kaldır.');
    expect(screen.getByTestId('interior-wall-add-apply').props.accessibilityState.disabled).toBe(true);
    // Steppers: the length moves the active end (end 2 by default); the nudge moves the wall across.
    await fireEvent.press(screen.getByTestId('interior-wall-add-length-plus'));
    expect(screen.getByTestId('interior-wall-add-length').props.children).toBe('Uzunluk: 0,48 m');
    expect(marks()[0]).toEqual(WC_CORNER);
    await fireEvent.press(screen.getByTestId('interior-wall-add-nudge-plus'));
    expect(screen.getByTestId('interior-wall-add-nudge').props.children).toBe('Yana kaydırma: 5 cm');
    // A third tap away from both ends moves the active end only.
    await tapPlan([4, 2.5]);
    expect(marks()[1]).toEqual([4, 2.5]);
    expect(screen.getByTestId('interior-wall-add-nudge').props.children).toBe('Yana kaydırma: 0 cm');
    await fireEvent.press(screen.getByTestId('interior-wall-add-cancel'));
    expect(screen.queryByTestId('interior-wall-add-sheet')).toBeNull();
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
  });
  it('after removing S1 and S2 the same wall is added, numbered İ3, and Save sends a valid body with its new id', async () => {
    const screen = await open();
    for (const n of [1, 2]) {
      await fireEvent.press(screen.getByTestId(`capture-interior-wall-row-${n}`));
      await fireEvent.press(screen.getByTestId(`capture-interior-wall-remove-${n}`));
    }
    await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
    await tapPlan([WC_CORNER[0] + 0.02, WC_CORNER[1] + 0.01]);
    await tapPlan(S1_START);
    expect(screen.queryByTestId(/^interior-wall-add-reason-/)).toBeNull();
    expect(screen.getByTestId('interior-wall-add-apply').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('interior-wall-add-apply'));
    expect(screen.queryByTestId('interior-wall-add-sheet')).toBeNull();
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 3 eklendi. Kaydetmeyi unutma.');
    expect(screen.getByText('İ3 · 0,43 m · 10 cm · açıklık yok')).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const [, , openings, , interior] = jest.mocked(saveRoomOpenings).mock.calls[0]!;
    expect(interior!.structureOpenings).toEqual([]);
    expect(interior!.structures).toHaveLength(1);
    const wall = interior!.structures![0]!;
    expect(wall.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(wall).toMatchObject({ kind: 'WALL', shape: 'RECT', depth: 0.1 });
    const document = RoomDocumentSchema.parse({ ...detail.document, openings, ...interior });
    expect(validateStructures(document)).toEqual([]);
    expect(validateStructureOpenings(document)).toEqual([]);
  });
  it('an added wall keeps the number it got while the sheet is open', async () => {
    const screen = await open();
    const addAt = async (a: Vec2, b: Vec2) => {
      await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
      await tapPlan(a, 0.001);
      await tapPlan(b, 0.001);
      expect(screen.queryByTestId(/^interior-wall-add-reason-/)).toBeNull();
      await fireEvent.press(screen.getByTestId('interior-wall-add-apply'));
    };
    await addAt([8, 3], [8, 4.5]);
    await addAt([7, 3], [7, 4.5]);
    expect(screen.getByText('İ3 · 1,50 m · 10 cm · açıklık yok')).toBeTruthy();
    expect(screen.getByTestId('capture-interior-wall-row-4')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-3'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-3'));
    // İ4 stays İ4; the next one is İ5, never a reused 3 or 4.
    expect(screen.getByTestId('capture-interior-wall-row-4')).toBeTruthy();
    await addAt([6, 3], [6, 4.5]);
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 5 eklendi. Kaydetmeyi unutma.');
    expect(screen.getByTestId('capture-interior-wall-row-5')).toBeTruthy();
    expect(screen.queryByTestId('capture-interior-wall-row-3')).toBeNull();
  });
  it('the add button is disabled at 20 structures, with the reason', async () => {
    const many = Array.from({ length: 20 }, (_, i): RoomStructure => ({ id: `c${i}`, kind: 'COLUMN', shape: 'RECT', x: 9, z: 0.3 + i * 0.25, width: 0.1, depth: 0.1, rotationY: 0 }));
    jest.mocked(fetchReviewRoom).mockResolvedValue({ ...detail, document: { ...detail.document, structures: many, structureOpenings: [] } } as never);
    const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <HomeRoomOpenings homeId="home-1" roomId={detail.id} roomName="Salon" connectedIds={[]} disabled={false} onClose={jest.fn()} />
    </SafeAreaProvider>);
    await waitFor(() => expect(screen.getByTestId('home-openings-add-interior-wall')).toBeTruthy());
    expect(screen.getByTestId('home-openings-add-interior-wall').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('home-openings-add-interior-wall-full').props.children).toBe(i18n.t('capture.openings.addWall.reasons.COUNT'));
  });
  it('P3-2g-g D1–D4: numbered ends, the snap line, the live length; a tap on an end selects it and the length moves only that end', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
    expect(screen.queryByTestId('interior-wall-add-snaps')).toBeNull();
    expect(screen.getByTestId('interior-wall-add-end-2').props.accessibilityState).toMatchObject({ selected: true, disabled: true });
    await tapPlan([WC_CORNER[0] + 0.02, WC_CORNER[1] + 0.01]);
    expect(adderPlan().freeMarks).toEqual([{ point: WC_CORNER, snapped: true, label: '1' }]);
    expect(screen.getByTestId('interior-wall-add-snaps').props.children).toBe('Uç 1: köşeye yapıştı');
    await tapPlan([S1_START[0] + 0.02, S1_START[1] - 0.02]);
    expect(screen.getByTestId('interior-wall-add-snaps').props.children).toBe('Uç 1: köşeye yapıştı · Uç 2: köşeye yapıştı');
    expect(adderPlan()).toMatchObject({ activeFreeMark: 1, freeLength: { text: '0,43 m', halfThickness: 0.05 } });
    expect(adderPlan().freeMarks!.map((mark) => mark.label)).toEqual(['1', '2']);
    // 0.2 m from end 1 at 0.01 m per point is inside its 22 pt: it is selected, nothing moves.
    await tapPlan([WC_CORNER[0] + 0.2, WC_CORNER[1]]);
    expect(marks()).toEqual([WC_CORNER, S1_START]);
    expect(adderPlan().activeFreeMark).toBe(0);
    expect(screen.getByTestId('interior-wall-add-end-1').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('interior-wall-add-end-2').props.accessibilityState).toMatchObject({ selected: false });
    // The length now moves end 1 (5 cm shorter, along the wall); end 2 stays, and the stepped end is free.
    const run = () => Math.hypot(marks()[1]![0] - marks()[0]![0], marks()[1]![1] - marks()[0]![1]);
    const before = run();
    await fireEvent.press(screen.getByTestId('interior-wall-add-length-minus'));
    expect(marks()[1]).toEqual(S1_START);
    expect(run()).toBeCloseTo(before - 0.05, 3);
    expect(screen.getByTestId('interior-wall-add-snaps').props.children).toBe('Uç 1: serbest · Uç 2: köşeye yapıştı');
    expect(adderPlan().freeMarks![0]!.snapped).toBe(false);
    expect(screen.getByTestId('interior-wall-add-length').props.children).toBe(`Uzunluk: ${adderPlan().freeLength!.text}`);
    // A tap away from both ends moves the active end (end 1) only.
    await tapPlan([2, 2.5]);
    expect(marks()[0]).toEqual([2, 2.5]);
    expect(marks()[1]).toEqual(S1_START);
    // The control sets the active end back to 2.
    await fireEvent.press(screen.getByTestId('interior-wall-add-end-2'));
    expect(adderPlan().activeFreeMark).toBe(1);
    await fireEvent.press(screen.getByTestId('interior-wall-add-length-plus'));
    expect(marks()[0]).toEqual([2, 2.5]);
    expect(marks()[1]).not.toEqual(S1_START);
  });
  it('P3-2g-g D5: the thickness stepper (±1 cm, 5–50 cm) sets the new wall\'s depth in the payload', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
    expect(screen.getByTestId('interior-wall-add-thickness').props.children).toBe('Kalınlık: 10 cm');
    for (let i = 0; i < 5; i++) await fireEvent.press(screen.getByTestId('interior-wall-add-thickness-minus'));
    expect(screen.getByTestId('interior-wall-add-thickness').props.children).toBe('Kalınlık: 5 cm');
    expect(screen.getByTestId('interior-wall-add-thickness-minus').props.accessibilityState.disabled).toBe(true);
    for (let i = 0; i < 7; i++) await fireEvent.press(screen.getByTestId('interior-wall-add-thickness-plus'));
    expect(screen.getByTestId('interior-wall-add-thickness').props.children).toBe('Kalınlık: 12 cm');
    expect(screen.getByTestId('interior-wall-add-thickness-plus').props.accessibilityLabel).toBe('Kalınlığı 1 cm artır');
    await tapPlan([8, 3], 0.001);
    await tapPlan([8, 4.5], 0.001);
    expect(adderPlan().freeLength!.halfThickness).toBeCloseTo(0.06, 9);
    expect(screen.queryByTestId(/^interior-wall-add-reason-/)).toBeNull();
    await fireEvent.press(screen.getByTestId('interior-wall-add-apply'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const [, , , , interior] = jest.mocked(saveRoomOpenings).mock.calls[0]!;
    expect(interior!.structures!.at(-1)).toMatchObject({ kind: 'WALL', depth: 0.12, width: 1.5 });
  });
  it('P3-2l F2 (R3): in portrait both plans are pinned outside their scroll view, zoomable, with no scroll lock', async () => {
    const screen = await open();
    expect(homePlan()).toMatchObject({ zoomable: true, onMultiTouch: undefined });
    expect(screen.getByTestId('home-openings-plan-panel')).toBeTruthy();
    expect(within(screen.getByTestId('home-openings-scroll')).queryByTestId('home-openings-plan-panel')).toBeNull();
    expect(screen.getByTestId('home-openings-scroll').props.scrollEnabled).toBeUndefined();
    // R4: the help is the first thing in the scroll content.
    expect(within(screen.getByTestId('home-openings-scroll')).getByTestId('capture-openings-plan-help')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
    expect(adderPlan()).toMatchObject({ zoomable: true, onMultiTouch: undefined });
    expect(screen.getByTestId('interior-wall-add-plan-panel')).toBeTruthy();
    expect(within(screen.getByTestId('interior-wall-add-scroll')).queryByTestId('interior-wall-add-plan-panel')).toBeNull();
    expect(screen.getByTestId('interior-wall-add-scroll').props.scrollEnabled).toBeUndefined();
    expect(within(screen.getByTestId('interior-wall-add-scroll')).getByTestId('interior-wall-add-help')).toBeTruthy();
  });
  it('P3-2l F2: selecting an interior wall row still highlights it on the pinned plan', async () => {
    const screen = await open();
    expect(screen.getByTestId('home-openings-plan-panel')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-2'));
    expect(homePlan().highlightStructureId).toBe(fixture.structures[1]!.id);
  });
  it('P3-2l F2: the pinned panels are hidden while the keyboard is shown and come back after it hides', async () => {
    const handlers: Record<string, (() => void)[]> = {};
    const listen = jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, handler: () => void) => {
      (handlers[event] ??= []).push(handler);
      return { remove: jest.fn() };
    }) as never);
    const emit = (event: string) => act(() => { handlers[event]!.forEach((handler) => handler()); });
    const screen = await open();
    expect(screen.getByTestId('home-openings-plan-panel')).toBeTruthy();
    await emit('keyboardWillShow');
    expect(screen.queryByTestId('home-openings-plan-panel')).toBeNull();
    await emit('keyboardDidHide');
    expect(screen.getByTestId('home-openings-plan-panel')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
    expect(screen.getByTestId('interior-wall-add-plan-panel')).toBeTruthy();
    await emit('keyboardWillShow');
    expect(screen.queryByTestId('interior-wall-add-plan-panel')).toBeNull();
    await emit('keyboardDidHide');
    expect(screen.getByTestId('interior-wall-add-plan-panel')).toBeTruthy();
    listen.mockRestore();
  });
  it('P3-2l F2 (R1): the width cap is 40% of the window height, 30% under 700 pt', async () => {
    const maxWidthOf = (screen: Awaited<ReturnType<typeof open>>) => {
      const style = screen.getByTestId('home-openings-plan-panel').children[0] as unknown as { props: { style: { maxWidth: number } } };
      return style.props.style.maxWidth;
    };
    const tall = jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
    expect(maxWidthOf(await open())).toBeCloseTo(0.4 * 844 * 1.25, 6);
    tall.mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 1 });
    try { expect(maxWidthOf(await open())).toBeCloseTo(0.3 * 667 * 1.25, 6); } finally { tall.mockRestore(); }
  });
  it('P3-2g-g C3/R10 + P3-2l F2 (R1/R3): in landscape the plans stay in the scroll and two fingers stop its scroll', async () => {
    const spy = jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 844, height: 390, scale: 3, fontScale: 1 });
    try {
      const screen = await open();
      expect(screen.queryByTestId('home-openings-plan-panel')).toBeNull();
      expect(homePlan()).toMatchObject({ zoomable: true });
      expect(screen.getByTestId('home-openings-scroll').props.scrollEnabled).toBe(true);
      await act(() => { homePlan().onMultiTouch!(true); });
      expect(screen.getByTestId('home-openings-scroll').props.scrollEnabled).toBe(false);
      await act(() => { homePlan().onMultiTouch!(false); });
      expect(screen.getByTestId('home-openings-scroll').props.scrollEnabled).toBe(true);
      await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
      expect(screen.queryByTestId('interior-wall-add-plan-panel')).toBeNull();
      expect(screen.getByTestId('interior-wall-add-scroll').props.scrollEnabled).toBe(true);
      await act(() => { adderPlan().onMultiTouch!(true); });
      expect(screen.getByTestId('interior-wall-add-scroll').props.scrollEnabled).toBe(false);
      await act(() => { adderPlan().onMultiTouch!(false); });
      expect(screen.getByTestId('interior-wall-add-scroll').props.scrollEnabled).toBe(true);
    } finally { spy.mockRestore(); }
  });
  it('EN texts', () => {
    const en = i18n.getFixedT('en');
    expect(en('capture.openings.addWall.title')).toBe('Add interior wall');
    expect(en('capture.openings.addWall.help')).toBe('Tap both ends of the wall');
    expect(en('capture.openings.addWall.reasons.JUNCTION')).toBe('This end meets an opening in an interior wall. Remove that opening or wall first.');
    expect(en('capture.openings.addWall.added', { n: 3 })).toBe('Interior wall 3 added. Remember to save.');
    expect(en('capture.openings.addWall.endSnap', { n: 1, state: en('capture.openings.addWall.snap.wall') })).toBe('End 1: on a wall');
    expect(en('capture.openings.addWall.endSnap', { n: 2, state: en('capture.openings.addWall.snap.corner') })).toBe('End 2: on a corner');
    expect(en('capture.openings.addWall.extend')).toBe('Extend:');
    expect(en('capture.openings.addWall.extendEnd', { n: 1 })).toBe('end 1');
    expect(en('capture.openings.addWall.thickness', { value: 10 })).toBe('Thickness: 10 cm');
    expect(i18n.t('capture.openings.addWall.extendEnd', { n: 2 })).toBe('2. uç');
  });
});
