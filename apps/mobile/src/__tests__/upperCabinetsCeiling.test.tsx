import { ApiError } from '@keyif/api-client';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { RoomStructure, StructureOpening, Vec2 } from '@keyif/scene-schema';
import { buildCapturePayload, CaptureOpeningConflictError } from '../capture/flow';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings, linkedBulkheadObject } from '../capture/HomeRoomOpenings';
import { normalizeCapture } from '../capture/normalizeCapture';
import { scanHints } from '../capture/scanHints';
import { deriveRoomStructure, wallPenetration } from '../capture/structures';
import type { CaptureResultV2, CaptureRoomInput } from '../capture/types';
import openPlan from '../capture/__fixtures__/field/open-plan-2026-10-09.json';
import groundFloor from '../capture/__fixtures__/field/ground-floor-2026-10-09.json';
import salonRoom from '../capture/__fixtures__/field/salon-room-2026-11-03.json';
import salon from '../capture/__fixtures__/field/salon-interior-walls-2026-11-01.json';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { changeCapturedObjectType } from '../rooms/rooms.api';
import i18n from '../i18n';
import * as announcer from '../ui/announce';

jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn(), GET: jest.fn(), DELETE: jest.fn(), PATCH: jest.fn() } }));
jest.mock('../api/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn(), setQueryData: jest.fn(), fetchQuery: jest.fn(), getQueryData: jest.fn() },
}));
jest.mock('../rooms/rooms.api', () => ({ createDesign: jest.fn(), refreshRooms: jest.fn().mockResolvedValue(undefined), changeCapturedObjectType: jest.fn() }));
jest.mock('../capture/homeCapture.api', () => ({
  ...jest.requireActual('../capture/homeCapture.api'),
  fetchReviewRoom: jest.fn(),
  saveRoomOpenings: jest.fn(),
}));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

describe('P3-2g-h A1: upper kitchen cabinets in the field scans', () => {
  const classes = (raw: unknown) => normalizeCapture(raw as CaptureResultV2).meta.objects.map((object) => object.classification);
  it('2026-11-03 salon: the peninsula, oven and fridge uppers are wall cabinets, and nothing becomes a ceiling area', () => {
    const result = classes(salonRoom);
    // 20: peninsula upper (2.66 × 0.55, bottom 2.20, was S15); 19: over the oven (was S2); 37: over the fridge (was S2).
    for (const index of [19, 20, 37]) expect(result[index]).toEqual({ key: 'kitchen.wall_cabinet', ruleId: 'S7', confidence: 'high' });
    const { input, meta } = normalizeCapture(salonRoom as unknown as CaptureResultV2);
    expect(input.capturedObjects.filter((object) => object.category === 'structure.bulkhead')).toEqual([]);
    const derived = deriveRoomStructure(input, meta);
    expect(derived.ceilingAreas).toEqual([]);
    expect(derived.candidates).toEqual([]);
    // E22c: the scanned passage and door of one interior wall overlap by 2 cm; the narrower one's edge is trimmed, so the payload builds.
    expect(buildCapturePayload({ input, meta, level: null, saveColors: false }).payload).not.toHaveProperty('ceilingAreas');
    // A real conflict (the passage widened by 20 cm over the door) is still refused until the user fixes it.
    const conflicting = { ...input, structureOpenings: input.structureOpenings!.map((o) => o.id === 'so-0' ? { ...o, width: o.width + 0.2 } : o) };
    expect(() => buildCapturePayload({ input: conflicting, meta, level: null, saveColors: false })).toThrow(CaptureOpeningConflictError);
  });
  it('2026-10-09 open plan: the same three uppers (17, 23, 32; 17 and 32 were S2) no longer raise POSSIBLE_BULKHEAD', () => {
    const result = classes(openPlan);
    for (const index of [17, 23, 32]) expect(result[index]).toEqual({ key: 'kitchen.wall_cabinet', ruleId: 'S7', confidence: 'high' });
    const raw = openPlan as unknown as CaptureResultV2;
    expect(scanHints(raw, normalizeCapture(raw)).map((hint) => hint.code)).not.toContain('POSSIBLE_BULKHEAD');
  });
  it('2026-10-09 ground floor: the bathroom cabinet over the washer (basin and toilet nearby) stays storage', () => {
    expect(classes(groundFloor)[9]).toEqual({ key: 'storage.cabinet', ruleId: 'S15', confidence: 'high' });
  });
});

type ObjectInput = CaptureRoomInput['capturedObjects'][number];
const bulkhead = (patch: Partial<ObjectInput> = {}): ObjectInput => ({ category: 'structure.bulkhead', width: 2, depth: 0.5, height: 0.3,
  position: { x: 4, y: 2.4, z: 2.3 }, rotationY: 0, visible: true, userCorrected: true, ...patch });
const host: RoomStructure = { id: 'w-0', kind: 'WALL', shape: 'RECT', x: 4, z: 2, width: 3, depth: 0.1, rotationY: 0 };
const room = (objects: ObjectInput[], structures: RoomStructure[] = []): CaptureRoomInput => ({
  floorPolygon: [[0, 0], [8, 0], [8, 8], [0, 8]], ceilingHeight: 2.7, openings: [], capturedObjects: objects, ...(structures.length ? { structures } : {}),
});

describe('P3-2g-h A2: no dropped ceiling across an interior wall', () => {
  it('measures the reach into a wall across its thickness', () => {
    const area = (z: number) => ({ id: 'c', x: 3, z, width: 2, depth: 0.5, elevation: 0.3 });
    expect(wallPenetration(area(1.45), host)).toBe(0); // z 1.45–1.95 ends on the wall's face
    expect(wallPenetration(area(2.03), host)).toBeCloseTo(0.02, 9);
    expect(wallPenetration(area(1.8), host)).toBeCloseTo(0.1, 9);
    expect(wallPenetration(area(1.8), { ...host, rotationY: Math.PI / 2, x: 3.5, z: 2 })).toBeCloseTo(0.1, 9);
  });
  it('an area reaching more than 2 cm into a scanned wall stays an object with the reason "wall"', () => {
    const crossing = deriveRoomStructure(room([bulkhead({ position: { x: 4, y: 2.4, z: 2.27 } })], [host]), null, [true]);
    expect(crossing.ceilingAreas).toEqual([]);
    expect(crossing.candidates).toEqual([{ index: 0, enabled: true, converted: false, reason: 'wall' }]);
    const touching = deriveRoomStructure(room([bulkhead({ position: { x: 4, y: 2.4, z: 2.285 } })], [host]), null, [true]);
    expect(touching.ceilingAreas).toHaveLength(1);
    expect(touching.bulkheadIds).toEqual([0]);
  });
  it('the wall check runs before the largest is picked, and covers walls made from objects', () => {
    const smaller = bulkhead({ width: 1, position: { x: 4, y: 2.4, z: 5 } });
    const result = deriveRoomStructure(room([bulkhead({ position: { x: 4, y: 2.4, z: 2.1 } }), smaller], [host]), null, [true, true]);
    expect(result.candidates.map((candidate) => candidate.reason)).toEqual(['wall', undefined]);
    expect(result.ceilingAreas).toMatchObject([{ width: 1, depth: 0.5 }]);
    const wallObject: ObjectInput = { category: 'structure.wall', width: 3, depth: 0.1, height: 2.7, position: { x: 4, y: 0, z: 2 }, rotationY: 0, visible: true, userCorrected: true };
    const fromObject = deriveRoomStructure(room([wallObject, bulkhead({ position: { x: 4, y: 2.4, z: 2.1 } })]), null, [true, true]);
    expect(fromObject.convertedIds).toEqual([0]);
    expect(fromObject.candidates[1]?.reason).toBe('wall');
  });
});

describe('P3-2g-h A3: a converted bulkhead is kept as a hidden object', () => {
  it('the ceiling area is sent and its object stays hidden; a converted column is still removed', () => {
    const column: ObjectInput = { category: 'structure.column', width: 0.4, depth: 0.4, height: 2.7, position: { x: 6, y: 0, z: 6 }, rotationY: 0, visible: true, userCorrected: true };
    const input = room([bulkhead(), column]);
    const built = buildCapturePayload({ input, meta: null, level: null, typeConfirmed: [true, true], saveColors: false });
    expect(built.convertedIds.sort()).toEqual([0, 1]);
    expect(built.payload.ceilingAreas).toHaveLength(1);
    expect(built.payload.structures).toMatchObject([{ kind: 'COLUMN' }]);
    expect(built.payload.capturedObjects).toEqual([{ ...bulkhead(), visible: false }]);
  });
});

interface FixtureObject { id: string; category: string; width: number; depth: number; height: number; position: { x: number; y: number; z: number }; rotationY: number }
const fixture = salon as unknown as {
  floorPolygon: Vec2[]; ceilingHeight: number; openings: { id: string }[]; structures: RoomStructure[]; structureOpenings: StructureOpening[];
  capturedObjects: FixtureObject[];
};

describe('P3-2g-h A4: "Bu bir dolap" in the openings sheet', () => {
  const sofa = { id: 'sofa', category: 'seating.sofa', width: 2.4, depth: 1.2, height: 0.74, position: { x: 7, y: 0, z: 0.8 }, rotationY: 0, visible: true, userCorrected: false };
  /** A 1.00 × 0.40 m box, 30 cm below the ceiling, saved hidden (A3), and the ceiling area made from it. */
  const hidden = { id: 'bh', category: 'structure.bulkhead', rawCategory: 'storage', width: 1, depth: 0.4, height: 0.3,
    position: { x: 7, y: fixture.ceilingHeight - 0.3, z: 1 }, rotationY: 0, visible: false, userCorrected: false };
  const area = { id: 'c1', x: 6.5, z: 0.8, width: 1, depth: 0.4, elevation: 0.3 };
  const detail = (objects: unknown[], ceilingAreas: unknown[] = [area], updatedAt = '2026-11-01T10:00:00.000Z') => ({
    id: 'r-salon', name: 'Salon', updatedAt,
    document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...fixture, capturedObjects: objects, ceilingAreas },
  });
  const open = async (room = detail([sofa, hidden])) => {
    jest.mocked(fetchReviewRoom).mockResolvedValue(room as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(room as never);
    const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <HomeRoomOpenings homeId="home-1" roomId={room.id} roomName="Salon" connectedIds={[]} disabled={false} onClose={jest.fn()} />
    </SafeAreaProvider>);
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    return screen;
  };
  const plan = () => jest.mocked(FloorPlanCanvas).mock.calls.filter((call) => !('offsetDimension' in call[0]) && !call[0].onFreePoint).at(-1)![0];
  const save = async (screen: Awaited<ReturnType<typeof open>>) => {
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(false);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    return jest.mocked(saveRoomOpenings).mock.calls.at(-1)!;
  };

  const removeWallAndSave = async (screen: Awaited<ReturnType<typeof open>>) => {
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-1'));
    return save(screen);
  };

  it('links the hidden bulkhead whose footprint and drop match within 3 cm', () => {
    expect(linkedBulkheadObject([hidden], area, fixture.ceilingHeight)?.id).toBe('bh');
    expect(linkedBulkheadObject([{ ...hidden, position: { ...hidden.position, x: 7.03 } }], area, fixture.ceilingHeight)?.id).toBe('bh');
    expect(linkedBulkheadObject([{ ...hidden, position: { ...hidden.position, x: 7.031 } }], area, fixture.ceilingHeight)).toBeUndefined();
    expect(linkedBulkheadObject([{ ...hidden, position: { ...hidden.position, y: hidden.position.y - 0.031 } }], area, fixture.ceilingHeight)).toBeUndefined();
    expect(linkedBulkheadObject([{ ...hidden, visible: true }], area, fixture.ceilingHeight)).toBeUndefined();
    expect(linkedBulkheadObject([{ ...hidden, category: 'kitchen.wall_cabinet' }], area, fixture.ceilingHeight)).toBeUndefined();
    // A quarter turn swaps width and depth.
    expect(linkedBulkheadObject([{ ...hidden, width: 0.4, depth: 1, rotationY: Math.PI / 2 }], area, fixture.ceilingHeight)?.id).toBe('bh');
  });
  it('links by the true outline: a rectangular polygon links, a diagonal or split area with the same bounding box does not', () => {
    const box: Vec2[] = [[6.5, 0.8], [7.5, 0.8], [7.5, 1.2], [6.5, 1.2]];
    const link = (a: Record<string, unknown>) => linkedBulkheadObject([hidden], { ...area, ...a } as never, fixture.ceilingHeight)?.id;
    expect(link({})).toBe('bh');
    expect(link({ polygon: box })).toBe('bh');
    // A triangle and a trapezoid share the box 6.5..7.5 x 0.8..1.2 but are not the object's footprint.
    expect(link({ polygon: [[6.5, 0.8], [7.5, 0.8], [6.5, 1.2]] })).toBeUndefined();
    expect(link({ polygon: [[6.5, 0.8], [7.5, 0.8], [7.5, 1.2], [6.8, 1.2]] })).toBeUndefined();
    expect(link({ polygon: [[6.5, 0.8], [7.5, 0.8], [7.5, 1.2], [6.5, 1.2], [7, 1]] })).toBeUndefined();
    // A split region: the box is only its bounding box, with or without the derived polygon.
    const split = { a: [6.5, 1.2] as Vec2, b: [7.5, 0.8] as Vec2, side: 1 as const };
    expect(link({ split })).toBeUndefined();
    expect(link({ split, polygon: [[6.5, 0.8], [7.5, 0.8], [6.5, 1.2]] })).toBeUndefined();
  });
  it('shows the row, outlines the area when selected, and Save removes it and shows the object in one PATCH', async () => {
    const screen = await open();
    expect(screen.getByTestId('home-openings-ceiling-area-text').props.children).toBe('Tavan basamağı · 1,00 × 0,40 m · 30 cm');
    expect(screen.getByTestId('home-openings-ceiling-area-note').props.children)
      .toBe('Aslında dolapsa: tavan basamağı kaldırılır, taranan eşya yeniden gösterilir.');
    expect(plan().ceilingAreas).toEqual([area]);
    expect(plan().highlightCeilingAreaId).toBeUndefined();
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-row'));
    expect(plan().highlightCeilingAreaId).toBe('c1');
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-cabinet'));
    expect(screen.getByTestId('home-openings-ceiling-area-status').props.children)
      .toBe('Tavan basamağı kaldırılacak, eşya yeniden gösterilecek. Kaydetmeyi unutma.');
    expect(plan().ceilingAreas).toEqual([]);
    expect(plan().objects!.map((o: { id: string }) => o.id)).toEqual(['sofa', 'bh']);
    // The room PATCH answers with the area gone and the object shown; the retype answers with it a wall cabinet.
    const patched = detail([sofa, { ...hidden, visible: true }], [], '2026-11-01T10:01:00.000Z');
    const retyped = detail([sofa, { ...hidden, category: 'kitchen.wall_cabinet', userCorrected: true, visible: true }], [], '2026-11-01T10:02:00.000Z');
    jest.mocked(saveRoomOpenings).mockResolvedValue(patched as never);
    jest.mocked(changeCapturedObjectType).mockResolvedValue(retyped as never);
    const [, , , , extra] = await save(screen);
    expect(extra).toEqual({ ceilingAreas: [], capturedObjectVisibility: [{ id: 'bh', visible: true }] });
    // R5: retyped after the room PATCH; its answer (the new updatedAt) is the sheet's state, with no second GET.
    expect(changeCapturedObjectType).toHaveBeenCalledWith('r-salon', 'bh', 'kitchen.wall_cabinet');
    expect(jest.mocked(saveRoomOpenings).mock.invocationCallOrder[0]!).toBeLessThan(jest.mocked(changeCapturedObjectType).mock.invocationCallOrder[0]!);
    expect(fetchReviewRoom).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('capture-openings-status').props.children).toBe('Açıklıklar kaydedildi');
    expect(screen.queryByTestId('home-openings-ceiling-area')).toBeNull();
    expect(plan().objects!.find((o: { id: string }) => o.id === 'bh')).toMatchObject({ category: 'kitchen.wall_cabinet' });
    // The next Save is guarded by the retype's updatedAt, so it is not refused with 409.
    const next = await removeWallAndSave(screen);
    expect(next[3]).toBe('2026-11-01T10:02:00.000Z');
    expect(changeCapturedObjectType).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['a network error', new Error('offline')],
    ['a 409 (the room changed)', new ApiError(409, 'ROOM_CHANGED', 'changed')],
  ])('a retype failing with %s keeps the save, says so, and the next Save uses the PATCH answer', async (_label, failure) => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-cabinet'));
    const patched = detail([sofa, { ...hidden, visible: true }], [], '2026-11-01T10:01:00.000Z');
    jest.mocked(saveRoomOpenings).mockResolvedValue(patched as never);
    jest.mocked(changeCapturedObjectType).mockRejectedValue(failure);
    await save(screen);
    expect(saveRoomOpenings).toHaveBeenCalledTimes(1);
    expect(changeCapturedObjectType).toHaveBeenCalledTimes(1);
    expect(fetchReviewRoom).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('capture-openings-status').props.children)
      .toBe('Açıklıklar kaydedildi. Eşya geri geldi ama türü değiştirilemedi');
    expect(screen.queryByTestId('home-openings-error')).toBeNull();
    expect(screen.queryByTestId('home-openings-load-error')).toBeNull();
    expect(plan().ceilingAreas).toEqual([]);
    expect(plan().objects!.map((o: { id: string }) => o.id)).toEqual(['sofa', 'bh']);
    // Unaffected: a later edit saves against the PATCH answer's updatedAt, with no retype (nothing pending).
    const next = await removeWallAndSave(screen);
    expect(next[3]).toBe('2026-11-01T10:01:00.000Z');
    expect(next[4]).not.toHaveProperty('ceilingAreas');
    expect(changeCapturedObjectType).toHaveBeenCalledTimes(1);
  });
  it('a failed room PATCH sends no retype and keeps the draft', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-cabinet'));
    jest.mocked(saveRoomOpenings).mockRejectedValue(new ApiError(500, 'INTERNAL', 'boom'));
    await save(screen);
    expect(changeCapturedObjectType).not.toHaveBeenCalled();
    expect(screen.getByTestId('home-openings-error').props.children).toBe(i18n.t('common.error'));
    expect(screen.getByTestId('home-openings-ceiling-area-undo')).toBeTruthy();
    expect(plan().ceilingAreas).toEqual([]);
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(false);
  });
  it('the ceiling row has a hint', async () => {
    const screen = await open();
    expect(screen.getByTestId('home-openings-ceiling-area-row').props.accessibilityHint).toBe('Plandaki yerini gösterir');
  });
  it('"Geri al" restores the draft, so there is nothing to save', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-cabinet'));
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-undo'));
    expect(plan().ceilingAreas).toEqual([area]);
    expect(plan().objects!.map((o: { id: string }) => o.id)).toEqual(['sofa']);
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
  });
  it('a saved room with no linked object (01a1a369): the action only removes the area, and the copy says so', async () => {
    const screen = await open(detail([sofa]));
    expect(screen.getByTestId('home-openings-ceiling-area-note').props.children)
      .toBe('Aslında dolapsa: yalnızca tavan basamağı kaldırılır; bu odada ondan kalan bir eşya yok.');
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-cabinet'));
    expect(screen.getByTestId('home-openings-ceiling-area-status').props.children).toBe('Tavan basamağı kaldırılacak. Kaydetmeyi unutma.');
    const [, , , , extra] = await save(screen);
    expect(extra).toEqual({ ceilingAreas: [] });
    expect(changeCapturedObjectType).not.toHaveBeenCalled();
  });
  it('a room without a ceiling area has no row', async () => {
    const room = detail([sofa]);
    const screen = await open({ ...room, document: { ...room.document, ceilingAreas: [] } });
    expect(screen.queryByTestId('home-openings-ceiling-area')).toBeNull();
  });
});
