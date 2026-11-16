import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { Vec2 } from '@keyif/scene-schema';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { rectangle } from '../rooms/configurator';
import i18n from '../i18n';
import * as announcer from '../ui/announce';

/** P3-2g-i i3: the "İç duvar ekle" sheet's hanging-wall switch and drop stepper, in the home openings sheet. */
let mockSupported = true;
jest.mock('../api/serverCapabilities', () => ({
  ...jest.requireActual('../api/serverCapabilities'),
  useServerCapability: () => mockSupported,
}));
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

// A 4 × 3 m room, 2.5 m high, with a 20 cm raised floor over x 0–2.
const detail = { id: 'r1', name: 'Oda', updatedAt: '2026-11-08T10:00:00.000Z',
  document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: rectangle(4, 3), ceilingHeight: 2.5, openings: [],
    capturedObjects: [], structures: [], structureOpenings: [], ceilingAreas: [],
    raisedAreas: [{ id: 'ra', x: 0, z: 0, width: 2, depth: 3, elevation: 0.2 }] } };

beforeEach(async () => {
  jest.clearAllMocks();
  mockSupported = true;
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

const open = async () => {
  jest.mocked(fetchReviewRoom).mockResolvedValue(detail as never);
  jest.mocked(saveRoomOpenings).mockResolvedValue(detail as never);
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    <HomeRoomOpenings homeId="home-1" roomId={detail.id} roomName="Oda" connectedIds={[]} disabled={false} onClose={jest.fn()} />
  </SafeAreaProvider>);
  await waitFor(() => expect(screen.getByTestId('home-openings-add-interior-wall')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
  return screen;
};
const adderPlan = () => jest.mocked(FloorPlanCanvas).mock.calls.filter((call) => call[0].onFreePoint).at(-1)![0];
const tapPlan = (point: Vec2) => act(() => { adderPlan().onFreePoint!(point, 0.001); });
const switchOn = (screen: Awaited<ReturnType<typeof open>>, value = true) => fireEvent(screen.getByTestId('interior-wall-add-hangs'), 'valueChange', value);

describe('P3-2g-i i3: the hanging-wall switch', () => {
  it('is hidden without the structure-drop@1 capability, and the wall then has no drop', async () => {
    mockSupported = false;
    const screen = await open();
    expect(screen.queryByTestId('interior-wall-add-hangs')).toBeNull();
    await tapPlan([2.5, 1.5]); await tapPlan([3.5, 1.5]);
    expect(adderPlan().structures!.at(-1)).not.toHaveProperty('drop');
  });

  it('shows the switch with the capability; the stepper starts at 40 cm and the live wall carries the drop', async () => {
    const screen = await open();
    expect(screen.getByTestId('interior-wall-add-hangs').props.accessibilityLabel).toBe('Tavandan sarkan duvar');
    expect(screen.queryByTestId('interior-wall-add-drop')).toBeNull();
    await tapPlan([2.5, 1.5]); await tapPlan([3.5, 1.5]);
    expect(adderPlan().structures!.at(-1)).not.toHaveProperty('drop');
    await switchOn(screen);
    expect(screen.getByTestId('interior-wall-add-drop').props.children).toBe('Tavandan sarkma: 40 cm');
    expect(adderPlan().structures!.at(-1)).toMatchObject({ kind: 'WALL', drop: 0.4 });
  });

  it('steps 5 cm within 10–70 cm in the room (h 2.5 m)', async () => {
    const screen = await open();
    await tapPlan([2.5, 1.5]); await tapPlan([3.5, 1.5]);
    await switchOn(screen);
    const text = () => screen.getByTestId('interior-wall-add-drop').props.children;
    for (let i = 0; i < 8; i++) await fireEvent.press(screen.getByTestId('interior-wall-add-drop-plus'));
    expect(text()).toBe('Tavandan sarkma: 70 cm');
    expect(screen.getByTestId('interior-wall-add-drop-plus').props.accessibilityState.disabled).toBe(true);
    for (let i = 0; i < 12; i++) await fireEvent.press(screen.getByTestId('interior-wall-add-drop-minus'));
    expect(text()).toBe('Tavandan sarkma: 10 cm');
    expect(screen.getByTestId('interior-wall-add-drop-minus').props.accessibilityState.disabled).toBe(true);
  });

  it('clamps the chosen drop live when the wall moves over the raised floor', async () => {
    const screen = await open();
    await tapPlan([2.5, 1.5]); await tapPlan([3.5, 1.5]);
    await switchOn(screen);
    for (let i = 0; i < 6; i++) await fireEvent.press(screen.getByTestId('interior-wall-add-drop-plus'));
    expect(screen.getByTestId('interior-wall-add-drop').props.children).toBe('Tavandan sarkma: 70 cm');
    // Move the active end (end 2) and then end 1 onto the raised area.
    await tapPlan([1.5, 1.5]);
    await fireEvent.press(screen.getByTestId('interior-wall-add-end-1'));
    await tapPlan([0.5, 1.5]);
    expect(screen.getByTestId('interior-wall-add-drop').props.children).toBe('Tavandan sarkma: 50 cm');
    expect(screen.getByTestId('interior-wall-add-drop-plus').props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByTestId(/^interior-wall-add-reason-/)).toBeNull();
  });

  it('the payload carries drop; switching off removes it', async () => {
    const screen = await open();
    await tapPlan([2.5, 1.5]); await tapPlan([3.5, 1.5]);
    await switchOn(screen);
    await fireEvent.press(screen.getByTestId('interior-wall-add-drop-minus'));
    await fireEvent.press(screen.getByTestId('interior-wall-add-apply'));
    expect(screen.getByTestId('capture-interior-wall-row-1')).toBeTruthy();
    expect(screen.getByText('İ1 · 1,00 m · 10 cm · açıklık yok · tavandan 35 cm')).toBeTruthy();
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const [, , , , interior] = jest.mocked(saveRoomOpenings).mock.calls[0]!;
    expect(interior!.structures!.at(-1)).toMatchObject({ kind: 'WALL', width: 1 });
    expect((interior!.structures!.at(-1) as { drop?: number }).drop).toBeCloseTo(0.35, 9);
  });

  it('switching off drops the key from the payload', async () => {
    const screen = await open();
    await tapPlan([2.5, 1.5]); await tapPlan([3.5, 1.5]);
    await switchOn(screen);
    await switchOn(screen, false);
    expect(screen.queryByTestId('interior-wall-add-drop')).toBeNull();
    await fireEvent.press(screen.getByTestId('interior-wall-add-apply'));
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const [, , , , interior] = jest.mocked(saveRoomOpenings).mock.calls[0]!;
    expect(interior!.structures!.at(-1)).toMatchObject({ kind: 'WALL' });
    expect('drop' in interior!.structures!.at(-1)!).toBe(false);
  });

  it('a hanging wall may cross a full wall; two full walls may not (R7)', async () => {
    const screen = await open();
    // A full wall first.
    await tapPlan([2.5, 0.5]); await tapPlan([2.5, 2.5]);
    await fireEvent.press(screen.getByTestId('interior-wall-add-apply'));
    await fireEvent.press(screen.getByTestId('home-openings-add-interior-wall'));
    await tapPlan([2, 1.5]); await tapPlan([3.5, 1.5]);
    expect(screen.getByTestId('interior-wall-add-reason-CROSSING')).toBeTruthy();
    await switchOn(screen);
    expect(screen.queryByTestId('interior-wall-add-reason-CROSSING')).toBeNull();
    expect(screen.getByTestId('interior-wall-add-apply').props.accessibilityState.disabled).toBe(false);
  });
});

test('EN texts', async () => {
  await i18n.changeLanguage('en');
  expect(i18n.t('capture.openings.addWall.hangs')).toBe('Hangs from the ceiling');
  expect(i18n.t('capture.openings.interiorWallHangs', { drop: 40 })).toBe('hangs 40 cm');
  await i18n.changeLanguage('tr');
  expect(i18n.t('capture.openings.interiorWallHangs', { drop: 40 })).toBe('tavandan 40 cm');
});
