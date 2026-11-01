import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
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

describe('P3-2g-f part B: "İç duvar ekle" in the openings sheet', () => {
  it('marks two ends on the zoomable plan; the field case is refused with the junction reason in place', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
    expect(screen.getByTestId('interior-wall-add-sheet')).toBeTruthy();
    expect(screen.getByTestId('interior-wall-add-help').props.children).toBe('Duvarın iki ucuna dokun');
    expect(adderPlan()).toMatchObject({ zoomable: true, freeMarks: [] });
    expect(screen.getByTestId('interior-wall-add-apply').props.accessibilityState.disabled).toBe(true);
    await tapPlan([WC_CORNER[0] + 0.02, WC_CORNER[1] + 0.01]);
    expect(adderPlan().freeMarks).toEqual([WC_CORNER]);
    expect(screen.getByTestId('interior-wall-add-status').props.children).toBe('Başlangıç işaretlendi. Şimdi diğer uca dokun.');
    await tapPlan([S1_START[0] + 0.02, S1_START[1] - 0.02]);
    expect(adderPlan().freeMarks).toEqual([WC_CORNER, S1_START]);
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
    // Steppers: the length grows from the start end; the nudge moves the wall across.
    await fireEvent.press(screen.getByTestId('interior-wall-add-length-plus'));
    expect(screen.getByTestId('interior-wall-add-length').props.children).toBe('Uzunluk: 0,48 m');
    expect(adderPlan().freeMarks![0]).toEqual(WC_CORNER);
    await fireEvent.press(screen.getByTestId('interior-wall-add-nudge-plus'));
    expect(screen.getByTestId('interior-wall-add-nudge').props.children).toBe('Yana kaydırma: 5 cm');
    // A third tap replaces the nearer end only.
    await tapPlan([4, 2.5]);
    expect(adderPlan().freeMarks![1]).toEqual([4, 2.5]);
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
    expect(screen.getByText('İ3 · 0,43 m · 0 açıklık')).toBeTruthy();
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
    expect(screen.getByText('İ3 · 1,50 m · 0 açıklık')).toBeTruthy();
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
  it('EN texts', () => {
    const en = i18n.getFixedT('en');
    expect(en('capture.openings.addWall.title')).toBe('Add interior wall');
    expect(en('capture.openings.addWall.help')).toBe('Tap both ends of the wall');
    expect(en('capture.openings.addWall.reasons.JUNCTION')).toBe('This end meets an opening in an interior wall. Remove that opening or wall first.');
    expect(en('capture.openings.addWall.added', { n: 3 })).toBe('Interior wall 3 added. Remember to save.');
  });
});
