import { fireEvent, render, waitFor, act } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { validateStructureOpenings, validateStructures } from '@keyif/scene-engine';
import type { RoomStructure, StructureOpening } from '@keyif/scene-schema';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import { newInteriorWall, structuresPatchBody, withDrop } from '../capture/interiorWallEdits';
import { dropRangeCm, wallHeightStep } from '../capture/wallThickness';
import { rectangle } from '../rooms/configurator';
import i18n from '../i18n';
import * as announcer from '../ui/announce';

/** P3-2e e2: a saved interior wall's height (drop stepper, "Tam boy yap", "Tavandan sarkan yap") in the room sheet. */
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

// A 4 × 3 m room, 2.5 m high, with a 20 cm raised floor over x 0–2: drops up to 50 cm there, 70 cm elsewhere.
const polygon = rectangle(4, 3);
const raised = [{ id: 'ra', x: 0, z: 0, width: 2, depth: 3, elevation: 0.2 }];
const room = { floorPolygon: polygon, ceilingHeight: 2.5, raisedAreas: raised };
const wallOf = (id: string, from: [number, number], to: [number, number], drop?: number): RoomStructure => {
  const wall = newInteriorWall(polygon, from, to, id)!;
  return drop === undefined ? wall : withDrop(wall, drop);
};
const onRaised = wallOf('h1', [0.5, 1.5], [1.5, 1.5], 45);
const offRaised = wallOf('h2', [2.5, 1.5], [3.5, 1.5], 40);
const full = wallOf('f1', [2.5, 1], [3.5, 1]);
const door = { id: 'd', type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.6, swing: 'NONE' };

beforeEach(async () => {
  jest.clearAllMocks();
  mockSupported = true;
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

describe('P3-2e e2: wallHeightStep', () => {
  const step = (structures: RoomStructure[], id: string, change: Parameters<typeof wallHeightStep>[5], openings: unknown[] = [], structureOpenings: StructureOpening[] = []) =>
    wallHeightStep(room, openings as never, structures, structureOpenings, id, change, { structures, structureOpenings });

  it('steps 5 cm and clamps to the headroom over the raised floor (50 cm) and elsewhere (70 cm)', () => {
    expect(dropRangeCm(room, onRaised)).toEqual({ min: 10, max: 50 });
    expect(dropRangeCm(room, offRaised)).toEqual({ min: 10, max: 70 });
    const up = step([onRaised], 'h1', { stepCm: 5 });
    expect(up).toMatchObject({ ok: true, dropCm: 50 });
    const stepped = (up as { structures: RoomStructure[] }).structures;
    expect(stepped[0]!.drop).toBeCloseTo(0.5, 9);
    // At the limit: no step.
    expect(wallHeightStep(room, [], stepped, [], 'h1', { stepCm: 5 })).toBeNull();
    expect(step([offRaised], 'h2', { stepCm: -5 })).toMatchObject({ ok: true, dropCm: 35 });
    expect(step([wallOf('x', [2.5, 1.5], [3.5, 1.5], 10)], 'x', { stepCm: -5 })).toBeNull();
    // A full wall has no drop to step.
    expect(step([full], 'f1', { stepCm: 5 })).toBeNull();
  });
  it('a step back gives the stored wall itself', () => {
    const up = step([onRaised], 'h1', { stepCm: -5 }) as { structures: RoomStructure[] };
    const back = wallHeightStep(room, [], up.structures, [], 'h1', { stepCm: 5 }, { structures: [onRaised], structureOpenings: [] }) as { structures: RoomStructure[] };
    expect(back.structures[0]).toBe(onRaised);
  });
  it('make full height is allowed in the open and refused over a passage with its reason; it deletes drop', () => {
    const open = step([offRaised], 'h2', { dropCm: null });
    expect(open).toMatchObject({ ok: true, dropCm: null });
    const body = structuresPatchBody((open as { structures: RoomStructure[] }).structures);
    expect('drop' in body[0]!).toBe(false);
    // A wall over the door on the wall at z = 0 (door spans x 0.6–1.5), hanging above it.
    const above = wallOf('o', [1, 0.05], [1, 1.5], 10);
    expect(validateStructures({ ...room, ceilingAreas: [], openings: [door] as never, structures: [above] })).toEqual([]);
    const refused = step([above], 'o', { dropCm: null }, [door]);
    expect(refused).toMatchObject({ ok: false });
    expect(['BLOCKS_OPENING', 'DOOR_SWING']).toContain((refused as { reason: { code: string } }).reason.code);
    expect(i18n.t(`capture.openings.addWall.reasons.${(refused as { reason: { code: string } }).reason.code}`)).not.toMatch(/^capture\./);
  });
  it('make hanging defaults to 40 cm, is clamped, and refuses a wall with openings', () => {
    expect(step([full], 'f1', { dropCm: 40 })).toMatchObject({ ok: true, dropCm: 40 });
    const under = wallOf('u', [0.5, 1.5], [1.5, 1.5]);
    expect(step([under], 'u', { dropCm: 60 })).toMatchObject({ ok: true, dropCm: 50 });
    const opening = { id: 'so', structureId: 'f1', type: 'DOOR', width: 0.5, height: 2.1, sillHeight: 0, offset: 0.25, swing: 'NONE' } as StructureOpening;
    expect(step([full], 'f1', { dropCm: 40 }, [], [opening])).toMatchObject({ ok: false, reason: { code: 'OPENING' } });
  });
  it('a same-code reason caused by the change still refuses (crossing a different wall)', () => {
    const w = wallOf('w', [1, 1.5], [3, 1.5], 40);
    const x = wallOf('x', [1.5, 0.5], [1.5, 2.5], 40);
    const y = wallOf('y', [2.5, 0.5], [2.5, 2.5]);
    // Hanging W crosses hanging X already; full Y crossing hanging W is allowed.
    const result = step([w, x, y], 'w', { dropCm: null });
    expect(result).toMatchObject({ ok: false, reason: { group: 'addWall.reasons', code: 'CROSSING' } });
    // Without Y the change only drops the old crossing: allowed.
    expect(step([w, x], 'w', { dropCm: null })).toMatchObject({ ok: true });
  });
  it('no headroom: make hanging is refused with the headroom reason', () => {
    const tall = { floorPolygon: polygon, ceilingHeight: 2.5, raisedAreas: [{ ...raised[0]!, width: 4, elevation: 0.65 }] };
    expect(dropRangeCm(tall, full).max).toBeLessThan(10);
    expect(wallHeightStep(tall, [], [full], [], 'f1', { dropCm: 40 })).toMatchObject({ ok: false, reason: { code: 'HEADROOM' } });
  });
});

describe('P3-2e e2: the height control in the room sheet', () => {
  const detail = (structures: RoomStructure[], structureOpenings: StructureOpening[] = [], extra: Record<string, unknown> = {}) => ({
    id: 'r1', name: 'Oda', updatedAt: '2026-11-09T10:00:00.000Z',
    document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: polygon, ceilingHeight: 2.5, openings: [], capturedObjects: [],
      structures, structureOpenings, ceilingAreas: [], raisedAreas: raised, ...extra },
  });
  const open = async (stored: ReturnType<typeof detail>) => {
    jest.mocked(fetchReviewRoom).mockResolvedValue(stored as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(stored as never);
    const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <HomeRoomOpenings homeId="home-1" roomId={stored.id} roomName="Oda" connectedIds={[]} disabled={false} onClose={jest.fn()} />
    </SafeAreaProvider>);
    await waitFor(() => expect(screen.getByTestId('capture-interior-walls')).toBeTruthy());
    return screen;
  };
  const save = async (screen: Awaited<ReturnType<typeof open>>) => {
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    return jest.mocked(saveRoomOpenings).mock.calls[0]![4]!;
  };
  const disabled = (screen: Awaited<ReturnType<typeof open>>, id: string) => screen.getByTestId(id).props.accessibilityState.disabled;

  it('a hanging wall steps its drop, clamps over the raised floor, and Save sends the new drop', async () => {
    const screen = await open(detail([onRaised]));
    expect(screen.queryByTestId('capture-interior-wall-height-1')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(screen.getByTestId('capture-interior-wall-drop-value-1').props.children).toBe('Tavandan sarkma: 45 cm');
    expect(screen.getByTestId('capture-interior-wall-drop-plus-1').props.accessibilityLabel).toBe('İç duvar 1: 5 cm daha fazla sarksın, şu an 45 cm');
    expect(disabled(screen, 'capture-interior-wall-drop-plus-1')).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-interior-wall-drop-plus-1'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 1 artık tavandan 50 cm sarkıyor. Kaydetmeyi unutma.');
    expect(disabled(screen, 'capture-interior-wall-drop-plus-1')).toBe(true);
    expect(screen.getByTestId('capture-interior-wall-drop-reason-1').props.children).toBe('Burada en fazla 50 cm sarkabilir: altında en az 1,80 m geçiş yüksekliği kalmalı.');
    const interior = await save(screen);
    expect(interior.structures![0]!.drop).toBeCloseTo(0.5, 9);
    const document = { ...detail([onRaised]).document, ...interior };
    expect(validateStructures(document as never)).toEqual([]);
    expect(validateStructureOpenings(document as never)).toEqual([]);
  });
  it('stepping back to the stored drop makes Save inactive again', async () => {
    const screen = await open(detail([onRaised]));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(disabled(screen, 'home-openings-save')).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-interior-wall-drop-minus-1'));
    expect(disabled(screen, 'home-openings-save')).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-interior-wall-drop-plus-1'));
    expect(screen.getByTestId('capture-interior-wall-drop-value-1').props.children).toBe('Tavandan sarkma: 45 cm');
    expect(disabled(screen, 'home-openings-save')).toBe(true);
  });
  it('"Tam boy yap" removes drop from the PATCH body', async () => {
    const screen = await open(detail([offRaised]));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(screen.queryByTestId('capture-interior-wall-hang-1')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-full-1'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 1 artık tam boy. Kaydetmeyi unutma.');
    expect(screen.queryByTestId('capture-interior-wall-drop-value-1')).toBeNull();
    expect(screen.getByText('Tavandan sarkan yap')).toBeTruthy();
    const interior = await save(screen);
    expect('drop' in interior.structures![0]!).toBe(false);
    expect(interior.structures![0]).toMatchObject({ id: 'h2', kind: 'WALL' });
  });
  it('"Tavandan sarkan yap" adds a 40 cm drop to the PATCH body', async () => {
    const screen = await open(detail([full]));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-hang-1'));
    expect(screen.getByTestId('capture-interior-wall-drop-value-1').props.children).toBe('Tavandan sarkma: 40 cm');
    expect((await save(screen)).structures![0]!.drop).toBeCloseTo(0.4, 9);
  });
  it('a drop left alone is sent unchanged when something else is edited', async () => {
    const screen = await open(detail([offRaised]));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-thickness-plus1'));
    const interior = await save(screen);
    expect(interior.structures![0]).toMatchObject({ id: 'h2', drop: 0.4, depth: 0.11 });
  });
  it('"Tam boy yap" over a passage is refused with its reason and keeps the drop', async () => {
    const above = wallOf('o', [1, 0.05], [1, 1.5], 10);
    const screen = await open(detail([above], [], { openings: [door] }));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-full-1'));
    expect(screen.getByTestId('capture-interior-status').props.children).toMatch(/^Duvar yüksekliği değişmedi\. /);
    expect(screen.getByTestId('capture-interior-wall-drop-value-1').props.children).toBe('Tavandan sarkma: 10 cm');
    expect(disabled(screen, 'home-openings-save')).toBe(true);
  });
  it('"Tavandan sarkan yap" is hidden without the capability', async () => {
    mockSupported = false;
    const screen = await open(detail([full]));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(screen.queryByTestId('capture-interior-wall-hang-1')).toBeNull();
    expect(screen.queryByTestId('capture-interior-wall-hang-reason-1')).toBeNull();
  });
  it('"Tavandan sarkan yap" is hidden on a wall with openings', async () => {
    const opening = { id: 'so', structureId: 'f1', type: 'DOOR', width: 0.5, height: 2.1, sillHeight: 0, offset: 0.25, swing: 'NONE' } as StructureOpening;
    const screen = await open(detail([full], [opening]));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(screen.queryByTestId('capture-interior-wall-hang-1')).toBeNull();
    expect(screen.getByTestId('capture-interior-wall-hang-reason-1').props.children).toBe('Kapısı ya da geçişi olan duvar tavandan sarkan yapılamaz.');
  });
  it('the stepper of an existing hanging wall is not gated by the capability', async () => {
    mockSupported = false;
    const screen = await open(detail([offRaised]));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(disabled(screen, 'capture-interior-wall-drop-plus-1')).toBe(false);
    expect(screen.getByTestId('capture-interior-wall-full-1')).toBeTruthy();
  });
  it('with no headroom the steps are disabled and the reason is shown', async () => {
    const screen = await open(detail([onRaised], [], { raisedAreas: [{ ...raised[0]!, width: 4, elevation: 0.65 }] }));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(disabled(screen, 'capture-interior-wall-drop-plus-1')).toBe(true);
    expect(disabled(screen, 'capture-interior-wall-drop-minus-1')).toBe(true);
    expect(screen.getByTestId('capture-interior-wall-drop-reason-1').props.children).toMatch(/^Bu duvarı sarkıtmak için yer yok/);
  });
  it('EN texts', () => {
    const en = i18n.getFixedT('en');
    expect(en('capture.openings.wallHeight.value', { cm: 40 })).toBe('Drop: 40 cm');
    expect(en('capture.openings.wallHeight.full')).toBe('Make full height');
    expect(en('capture.openings.wallHeight.hang')).toBe('Make hanging');
    expect(en('capture.openings.wallHeight.changed', { n: 1, cm: 50 })).toBe('Interior wall 1 now hangs 50 cm from the ceiling. Remember to save.');
  });
});
