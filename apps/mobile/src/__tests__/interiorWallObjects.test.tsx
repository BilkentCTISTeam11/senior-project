import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ensureCounterClockwise, footprintCorners, structureCorners, validateStructureOpenings, validateStructures, wallsOf } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomStructure, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import { isWallCandidate, newInteriorWallReasons, wallFromObject, wallOnObject, WALL_CANDIDATE_CATEGORIES } from '../capture/interiorWallEdits';
import salon from '../capture/__fixtures__/field/salon-interior-walls-2026-11-01.json';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { rectangle } from '../rooms/configurator';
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

interface FixtureObject { id: string; category: string; width: number; depth: number; height: number; position: { x: number; y: number; z: number }; rotationY: number }
const fixture = salon as unknown as {
  floorPolygon: Vec2[]; ceilingHeight: number; openings: { id: string }[]; structures: RoomStructure[]; structureOpenings: StructureOpening[];
  capturedObjects: FixtureObject[];
};
/** The salon's tall cabinet: built-in shelves on both sides of what is really a wall (§1). */
const cabinet = fixture.capturedObjects[0]!;
const room43 = rectangle(4, 3);
const object = (patch: Partial<FixtureObject> = {}): FixtureObject => ({
  id: 'o', category: 'storage.shelf', width: 1, depth: 0.3, height: 2, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0, ...patch,
});
/** A door on the 4 × 3 room's z = 0 wall, from x = 1.5 to 2.4. */
const bottomDoor = {
  id: 'door', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'NONE',
  wallIndex: wallsOf(ensureCounterClockwise(room43)).find((w) => Math.abs(w.start[1]) < 1e-9 && Math.abs(w.end[1]) < 1e-9)!.index,
};
const sameCorners = (a: Vec2[], b: Vec2[]) => {
  expect(a).toHaveLength(b.length);
  for (const point of b) expect(a.some((corner) => Math.hypot(corner[0] - point[0], corner[1] - point[1]) < 1e-9)).toBe(true);
};

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

describe('P3-2g-f part C: candidates and the wall on an object', () => {
  it('candidates: the listed categories, or ≥ 0.6 m long, ≤ 0.8 m deep and ≥ 1.8 m tall', () => {
    expect(WALL_CANDIDATE_CATEGORIES).toEqual(['kitchen.tall_cabinet', 'storage.cabinet', 'storage.wardrobe', 'storage.shelf', 'storage.bookcase',
      'storage.built_in_wardrobe', 'storage.wall_unit']);
    expect(isWallCandidate(cabinet)).toBe(true);
    // The category route needs ≥ 1.5 m: a 0.9 m base cabinet is not a wall; a 1.6 m one may be.
    expect(isWallCandidate(object({ category: 'storage.cabinet', width: 1.2, depth: 0.6, height: 0.9 }))).toBe(false);
    expect(isWallCandidate(object({ category: 'storage.cabinet', width: 1.2, depth: 0.6, height: 1.6 }))).toBe(true);
    expect(isWallCandidate(object({ category: 'unknown', width: 0.4, depth: 1, height: 2 }))).toBe(true);
    expect(isWallCandidate(object({ category: 'unknown', width: 0.5, depth: 0.5, height: 2 }))).toBe(false);
    expect(isWallCandidate(object({ category: 'unknown', width: 1.2, depth: 0.9, height: 2 }))).toBe(false);
    expect(isWallCandidate(object({ category: 'seating.sofa', width: 2.4, depth: 0.7, height: 0.8 }))).toBe(false);
  });
  it('the wall covers the footprint: centre, longer side as length, a deeper-than-wide object turned by +π/2', () => {
    const plain = object({ rotationY: 0.3 });
    const wall = wallOnObject(room43, plain, 'w');
    expect(wall).toMatchObject({ kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 1, depth: 0.3, rotationY: 0.3 });
    sameCorners(structureCorners(wall), footprintCorners({ cx: 2, cz: 1.5, width: 1, depth: 0.3, rotationY: 0.3 }));
    const deep = object({ width: 0.3, depth: 1.2, rotationY: 0.3 });
    const turned = wallOnObject(room43, deep, 'w');
    expect(turned).toMatchObject({ width: 1.2, depth: 0.3 });
    expect(turned.rotationY).toBeCloseTo(0.3 + Math.PI / 2, 12);
    sameCorners(structureCorners(turned), footprintCorners({ cx: 2, cz: 1.5, width: 0.3, depth: 1.2, rotationY: 0.3 }));
  });
  it('depth clamps to [0.10, 0.50]; the yaw snaps to the room walls within 3°', () => {
    expect(wallOnObject(room43, object({ depth: 0.04 }), 'w').depth).toBe(0.1);
    expect(wallOnObject(room43, object({ depth: 0.7 }), 'w').depth).toBe(0.5);
    expect(wallOnObject(room43, object({ rotationY: 0.04 }), 'w').rotationY).toBeCloseTo(0, 12);
    expect(wallOnObject(room43, object({ rotationY: Math.PI / 2 - 0.04 }), 'w').rotationY).toBeCloseTo(Math.PI / 2, 12);
    expect(wallOnObject(room43, object({ rotationY: 0.1 }), 'w').rotationY).toBe(0.1);
  });
  it('a footprint 2 cm through a room wall is moved inward (≤ 5 cm); 10 cm is refused with the reason', () => {
    const r = { floorPolygon: room43, ceilingHeight: 2.7 };
    const near = wallFromObject(r, [], [], [], object({ width: 1, depth: 0.2, position: { x: 2, y: 0, z: 0.08 } }), 'w');
    expect(near.ok).toBe(true);
    if (!near.ok) return;
    expect(near.shifted).toBeGreaterThan(0);
    expect(near.shifted).toBeLessThanOrEqual(0.05);
    expect(validateStructures({ floorPolygon: room43, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], openings: [], structures: [near.structure] })).toEqual([]);
    const far = wallFromObject(r, [], [], [], object({ width: 1, depth: 0.2, position: { x: 2, y: 0, z: 0 } }), 'w');
    expect(far).toEqual({ ok: false, reasons: ['OUTSIDE'] });
    // The part B checks decide after the shift: through an interior wall's middle is refused.
    const host: RoomStructure = { id: 'h', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
    expect(wallFromObject(r, [], [host], [], object({ width: 1.2, depth: 0.2, rotationY: Math.PI / 2 }), 'w')).toEqual({ ok: false, reasons: ['CROSSING'] });
  });
  it('a footprint 2 cm over an outer door (BLOCKS_OPENING) is moved 2 cm off it', () => {
    const r = { floorPolygon: room43, ceilingHeight: 2.7 };
    const wardrobe = object({ category: 'storage.wardrobe', width: 1, depth: 0.3, position: { x: 1.02, y: 0, z: 0.15 } });
    expect(newInteriorWallReasons(r, [bottomDoor] as never, [], [], wallOnObject(room43, wardrobe, 'w'))).toEqual(['BLOCKS_OPENING']);
    const result = wallFromObject(r, [bottomDoor] as never, [], [], wardrobe, 'w');
    expect(result).toMatchObject({ ok: true, shifted: 0.02 });
    if (result.ok) expect(result.structure.x).toBeCloseTo(1, 9);
  });
  it('field room: the salon\'s tall cabinet becomes a valid wall, square to the room', () => {
    const r = { floorPolygon: fixture.floorPolygon, ceilingHeight: fixture.ceilingHeight };
    const result = wallFromObject(r, fixture.openings as never, fixture.structures, fixture.structureOpenings, cabinet, 'new-wall');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.structure).toMatchObject({ x: cabinet.position.x, z: cabinet.position.z, width: cabinet.width, depth: cabinet.depth });
    expect(result.structure.rotationY).toBeCloseTo(0, 12);
    expect(result.shifted).toBe(0);
    const document = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...fixture,
      capturedObjects: [{ ...cabinet, visible: false }], structures: [...fixture.structures, result.structure],
    });
    expect(validateStructures(document)).toEqual([]);
    expect(validateStructureOpenings(document)).toEqual([]);
  });
});

describe('P3-2g-f part C: "Duvar olabilecek eşyalar" in the openings sheet', () => {
  const sofa = { id: 'sofa', category: 'seating.sofa', width: 2.4, depth: 1.2, height: 0.74, position: { x: 7, y: 0, z: 0.8 }, rotationY: 0, visible: true, userCorrected: false };
  const detail = (objects: unknown[] = [{ ...cabinet, visible: true, userCorrected: false }, sofa]) => ({
    id: 'r-salon', name: 'Salon', updatedAt: '2026-11-01T10:00:00.000Z',
    document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...fixture, capturedObjects: objects },
  });
  const open = async (room = detail()) => {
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

  it('lists the tall cabinet only; a row highlights its object; "İç duvar yap" adds İ3, hides it, and Save sends both in one PATCH', async () => {
    const screen = await open();
    expect(screen.getByText('Duvar olabilecek eşyalar')).toBeTruthy();
    expect(screen.queryByTestId('capture-wall-object-sofa')).toBeNull();
    expect(screen.getByTestId(`capture-wall-object-row-${cabinet.id}`).props.accessibilityLabel).toBe('Boy dolabı · 0,80 × 0,23 m, 2,15 m yüksek');
    await fireEvent.press(screen.getByTestId(`capture-wall-object-row-${cabinet.id}`));
    expect(plan().highlightObjectId).toBe(cabinet.id);
    await fireEvent.press(screen.getByTestId(`capture-wall-object-convert-${cabinet.id}`));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('Boy dolabı iç duvar 3 yapıldı ve gizlendi. Kaydetmeyi unutma.');
    expect(screen.getByText('İ3 · 0,80 m · 23 cm · açıklık yok')).toBeTruthy();
    expect(plan().objects!.map((o: { id: string }) => o.id)).toEqual(['sofa']);
    expect(plan().highlightStructureId).toBe(plan().structures!.at(-1)!.id);
    expect(screen.getByText('Gizli')).toBeTruthy();
    const call = await save(screen);
    const extra = call[4]!;
    expect(extra.capturedObjectVisibility).toEqual([{ id: cabinet.id, visible: false }]);
    expect(extra.structures).toHaveLength(3);
    expect(extra.structures![2]).toMatchObject({ kind: 'WALL', width: cabinet.width, depth: cabinet.depth });
    expect(extra.structureOpenings).toHaveLength(4);
  });
  it('"Eşyayı geri getir" only shows the object again: the wall stays, and nothing about visibility is sent', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId(`capture-wall-object-row-${cabinet.id}`));
    await fireEvent.press(screen.getByTestId(`capture-wall-object-convert-${cabinet.id}`));
    await fireEvent.press(screen.getByTestId(`capture-wall-object-row-${cabinet.id}`));
    await fireEvent.press(screen.getByTestId(`capture-wall-object-show-${cabinet.id}`));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('Boy dolabı yeniden gösteriliyor. Ondan yapılan duvar kalır.');
    expect(screen.getByText('İ3 · 0,80 m · 23 cm · açıklık yok')).toBeTruthy();
    const extra = (await save(screen))[4]!;
    expect(extra).not.toHaveProperty('capturedObjectVisibility');
    expect(extra.structures).toHaveLength(3);
  });
  it('a stored hidden candidate shown again sends only its visibility; a selected hidden one is drawn on the plan', async () => {
    const screen = await open(detail([{ ...cabinet, visible: false, userCorrected: false }]));
    await fireEvent.press(screen.getByTestId(`capture-wall-object-row-${cabinet.id}`));
    expect(plan().objects!.map((o: { id: string; visible: boolean }) => [o.id, o.visible])).toEqual([[cabinet.id, false]]);
    await fireEvent.press(screen.getByTestId(`capture-wall-object-show-${cabinet.id}`));
    const call = await save(screen);
    expect(call[4]).toEqual({ capturedObjectVisibility: [{ id: cabinet.id, visible: true }] });
  });
  it('a refused conversion shows the reasons under its row and changes nothing', async () => {
    const outside = { ...cabinet, id: 'out', position: { x: 0.02, y: 0, z: 4 }, rotationY: Math.PI / 2 };
    const screen = await open(detail([{ ...outside, visible: true, userCorrected: false }]));
    await fireEvent.press(screen.getByTestId('capture-wall-object-row-out'));
    await fireEvent.press(screen.getByTestId('capture-wall-object-convert-out'));
    expect(screen.getByTestId('capture-wall-object-reason-0').props.children).toBe(i18n.t('capture.openings.addWall.reasons.OUTSIDE'));
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    expect(plan().objects!.map((o: { id: string }) => o.id)).toEqual(['out']);
  });
  it('removing a wall made from an object in this sheet shows the object again (and the draft is clean)', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId(`capture-wall-object-row-${cabinet.id}`));
    await fireEvent.press(screen.getByTestId(`capture-wall-object-convert-${cabinet.id}`));
    // The new wall is selected after "İç duvar yap", so its remove action is at hand.
    expect(screen.getByTestId('capture-interior-wall-row-3').props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-3'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 3 kaldırıldı; Boy dolabı yeniden gösteriliyor.');
    expect(plan().objects!.map((o: { id: string }) => o.id)).toEqual([cabinet.id, 'sofa']);
    expect(screen.queryByText('Gizli')).toBeNull();
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    // A wall that was not made from an object keeps the plain text.
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-2'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-2'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 2 ve 1 açıklığı kaldırıldı');
  });
  it('a shifted conversion says how far the wall moved', async () => {
    const wardrobe = { ...object({ id: 'wr', category: 'storage.wardrobe', width: 1, depth: 0.3, position: { x: 1.02, y: 0, z: 0.15 } }), visible: true, userCorrected: false };
    const room = { id: 'r-box', name: 'Oda', updatedAt: '2026-11-01T10:00:00.000Z',
      document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: room43, ceilingHeight: 2.7, openings: [bottomDoor], capturedObjects: [wardrobe] } };
    const screen = await open(room as never);
    await fireEvent.press(screen.getByTestId('capture-wall-object-row-wr'));
    await fireEvent.press(screen.getByTestId('capture-wall-object-convert-wr'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('Gardırop iç duvar 1 yapıldı ve gizlendi; duvar 2 cm kaydırıldı. Kaydetmeyi unutma.');
    expect(i18n.getFixedT('en')('capture.openings.wallObjects.convertedShifted', { name: 'Wardrobe', n: 1, cm: 2 }))
      .toBe('Wardrobe became interior wall 1 and is hidden; the wall moved 2 cm. Remember to save.');
  });
  it('EN texts', () => {
    const en = i18n.getFixedT('en');
    expect(en('capture.openings.wallObjects.unconverted', { n: 3, name: 'Tall cabinet' })).toBe('Interior wall 3 removed; Tall cabinet is shown again.');
    expect(en('capture.openings.wallObjects.title')).toBe('Objects that may be walls');
    expect(en('capture.openings.wallObjects.convert')).toBe('Make it an interior wall');
    expect(en('capture.openings.wallObjects.show')).toBe('Show the object again');
    expect(en('capture.openings.wallObjects.converted', { name: 'Tall cabinet', n: 3 })).toBe('Tall cabinet became interior wall 3 and is hidden. Remember to save.');
  });
});
