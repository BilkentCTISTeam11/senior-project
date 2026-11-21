import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { axisPoint, interiorWallAxis, validateStructureOpenings, validateStructures } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomStructure, type StructureOpening, type Vec2 } from '@keyif/scene-schema';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import {
  defaultFixedFace, polygonCentroid, retrimmedTees, steppedThicknessCm, wallFaceLine, wallThicknessStep, withThickness,
} from '../capture/wallThickness';
import { rectangle } from '../rooms/configurator';
import salon from '../capture/__fixtures__/field/salon-interior-walls-2026-11-01.json';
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

/** The "Yeşiltepe salon" room (owner consent Q7, geometry only): S1 2.73 m along x, S2 1.03 m meeting S1's end in an L. */
const fixture = salon as unknown as {
  floorPolygon: [number, number][]; ceilingHeight: number; openings: unknown[]; structures: RoomStructure[]; structureOpenings: StructureOpening[];
};
const [S1, S2] = fixture.structures as [RoomStructure, RoomStructure];
const room = { floorPolygon: fixture.floorPolygon, ceilingHeight: fixture.ceilingHeight };
const outer = fixture.openings as Parameters<typeof wallThicknessStep>[1];

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

const wall = (patch: Partial<RoomStructure> = {}): RoomStructure => ({ id: 'a', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: 0, ...patch });
const close = (a: Vec2, b: Vec2) => { expect(a[0]).toBeCloseTo(b[0], 9); expect(a[1]).toBeCloseTo(b[1], 9); };

describe('P3-2g-h B4: thickness helpers', () => {
  it('steps whole centimetres by ±1 and ±5 within 5–50 cm; a step that changes nothing is null', () => {
    expect(steppedThicknessCm(0.1, 1)).toBe(11);
    expect(steppedThicknessCm(0.1, -1)).toBe(9);
    expect(steppedThicknessCm(0.1, 5)).toBe(15);
    expect(steppedThicknessCm(0.1, -5)).toBe(5);
    expect(steppedThicknessCm(0.07, -5)).toBe(5);
    expect(steppedThicknessCm(0.48, 5)).toBe(50);
    expect(steppedThicknessCm(0.05, -1)).toBeNull();
    expect(steppedThicknessCm(0.5, 1)).toBeNull();
    // A scanned 32.36 cm wall rounds first.
    expect(steppedThicknessCm(0.3236, 1)).toBe(33);
    expect(steppedThicknessCm(0.3236, -5)).toBe(27);
  });
  it('the fixed face stays put: face 1 keeps the +Z face, face 2 the other; length, direction and openings stay', () => {
    for (const rotationY of [0, 0.4, -Math.PI / 2]) {
      const before = wall({ rotationY });
      for (const face of [1, 2] as const) {
        const after = withThickness(before, 0.25, face);
        expect(after).toMatchObject({ depth: 0.25, width: before.width, rotationY });
        wallFaceLine(after, face).forEach((point, i) => close(point, wallFaceLine(before, face)[i]!));
        // The centre moves away from the fixed face by half the change.
        const { normal } = interiorWallAxis(before);
        const moved = (after.x - before.x) * normal[0] + (after.z - before.z) * normal[1];
        expect(moved).toBeCloseTo((face === 1 ? -1 : 1) * 0.075, 9);
      }
    }
    // Face 1 of a rotationY 0 wall is the +z face.
    expect(wallFaceLine(wall(), 1)).toEqual([[0.5, 1.55], [3.5, 1.55]]);
    expect(withThickness(wall(), 0.2, 1)).toMatchObject({ x: 2, z: 1.5 - 0.05 });
    expect(withThickness(wall(), 0.2, 2)).toMatchObject({ x: 2, z: 1.5 + 0.05 });
  });
  it('the default fixed face looks toward the room centroid', () => {
    const polygon = rectangle(4, 3);
    expect(polygonCentroid(polygon)).toEqual([2, 1.5]);
    expect(defaultFixedFace(polygon, wall({ z: 1 }))).toBe(1);
    expect(defaultFixedFace(polygon, wall({ z: 2 }))).toBe(2);
    expect(defaultFixedFace(polygon, wall({ z: 1, rotationY: Math.PI }))).toBe(2);
    // The field room: both walls' face 1 looks into the room.
    expect(defaultFixedFace(fixture.floorPolygon, S1)).toBe(1);
    expect(defaultFixedFace(fixture.floorPolygon, S2)).toBe(1);
  });
  it('a T into the moved face follows it; its openings keep their place; a T on the fixed face stays', () => {
    const a = wall();
    // b runs +z from a's face 1 (z 1.55) to z 3: its local −X end (the start) is the T end.
    const b = wall({ id: 'b', x: 2, z: 2.275, width: 1.45, rotationY: -Math.PI / 2 });
    // c comes from −z and ends on a's face 2 (z 1.45).
    const c = wall({ id: 'c', x: 1, z: 0.725, width: 1.45, rotationY: -Math.PI / 2 });
    const door: StructureOpening = { id: 'd', structureId: 'b', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' };
    const doorAt = (structures: readonly RoomStructure[], openings: readonly StructureOpening[]) =>
      axisPoint(interiorWallAxis(structures.find((s) => s.id === 'b')!), openings[0]!.offset);
    const after = withThickness(a, 0.15, 2);
    const result = retrimmedTees([after, b, c], [door], a, after, 2);
    expect(result.retrimmed).toEqual(['b']);
    const [, b2, c2] = result.structures as [RoomStructure, RoomStructure, RoomStructure];
    expect(interiorWallAxis(b2).start[1]).toBeCloseTo(1.6, 9);
    expect(b2.width).toBeCloseTo(1.4, 9);
    expect(interiorWallAxis(b2).start[1] + b2.width).toBeCloseTo(3, 9);
    expect(c2).toBe(c);
    expect(result.structureOpenings[0]!.offset).toBeCloseTo(0.45, 9);
    close(doorAt(result.structures, result.structureOpenings), doorAt([b], [door]));
    // Thinner with face 1 fixed: c follows face 2 up, b stays.
    const thin = withThickness(a, 0.06, 1);
    const back = retrimmedTees([thin, b, c], [door], a, thin, 1);
    expect(back.retrimmed).toEqual(['c']);
    expect(back.structures[1]).toBe(b);
    const c3 = back.structures[2]!;
    expect(interiorWallAxis(c3).start[1] + c3.width).toBeCloseTo(1.49, 9);
  });
  it('a +X end on the moved face follows it with its offsets unchanged; a centre-line join from the fixed side is pulled back', () => {
    const a = wall({ depth: 0.2 });
    // b runs −z from z 3 to a's face 1 (z 1.6): its local +X end is the join.
    const b = wall({ id: 'b', x: 2, z: 2.3, width: 1.4, rotationY: Math.PI / 2 });
    // c runs +z from z 0.5 to a's centre line (z 1.5), from the fixed side (face 2).
    const c = wall({ id: 'c', x: 1, z: 1, width: 1, rotationY: -Math.PI / 2 });
    const door: StructureOpening = { id: 'd', structureId: 'b', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.3, swing: 'NONE' };
    const thicker = withThickness(a, 0.25, 2);
    const grown = retrimmedTees([thicker, b, c], [door], a, thicker, 2);
    expect(grown.retrimmed).toEqual(['b']);
    const b2 = grown.structures[1]!;
    expect(interiorWallAxis(b2).start[1]).toBeCloseTo(3, 9);
    expect(b2.width).toBeCloseTo(1.35, 9);
    expect(grown.structureOpenings[0]).toBe(door);
    expect(grown.structures[2]).toBe(c);
    // 20 → 8 cm with face 2 (z 1.4) fixed: the moved face goes to z 1.48, c's end at 1.50 would poke out; b follows.
    const thinner = withThickness(a, 0.08, 2);
    const shrunk = retrimmedTees([thinner, b, c], [door], a, thinner, 2);
    expect(shrunk.retrimmed).toEqual(['b', 'c']);
    const c2 = shrunk.structures[2]!;
    expect(interiorWallAxis(c2).start[1]).toBeCloseTo(0.5, 9);
    expect(interiorWallAxis(c2).start[1] + c2.width).toBeCloseTo(1.48, 9);
    expect(interiorWallAxis(shrunk.structures[1]!).start[1] - shrunk.structures[1]!.width).toBeCloseTo(1.48, 9);
  });
  it('a wall 4° off square follows along itself: the hand-computed end', () => {
    const a = wall();
    const tilt = (4 * Math.PI) / 180;
    // Starts on face 1 (2, 1.55) and runs 1.2 m into +z, 4° toward +x.
    const dir: Vec2 = [Math.sin(tilt), Math.cos(tilt)];
    const b = wall({ id: 'b', x: 2 + dir[0] * 0.6, z: 1.55 + dir[1] * 0.6, width: 1.2, rotationY: -Math.PI / 2 + tilt });
    close(interiorWallAxis(b).start, [2, 1.55]);
    const after = withThickness(a, 0.15, 2);
    const result = retrimmedTees([after, b], [], a, after, 2);
    const b2 = result.structures[1]!;
    // The start slides 5 cm / cos 4° along b: onto z 1.60, 5 cm · tan 4° toward +x; the far end stays.
    close(interiorWallAxis(b2).start, [2 + 0.05 * Math.tan(tilt), 1.6]);
    expect(b2.width).toBeCloseTo(1.2 - 0.05 / Math.cos(tilt), 9);
    close(axisPoint(interiorWallAxis(b2), b2.width), axisPoint(interiorWallAxis(b), 1.2));
  });
  it('a step is refused when a re-trimmed wall’s opening would leave it', () => {
    const b = wall({ id: 'b', x: 2, z: 2.275, width: 1.45, rotationY: -Math.PI / 2 });
    const door: StructureOpening = { id: 'd', structureId: 'b', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.02, swing: 'NONE' };
    const square = { floorPolygon: rectangle(4, 3), ceilingHeight: 2.7 };
    expect(validateStructureOpenings({ ceilingHeight: 2.7, structures: [wall(), b], structureOpenings: [door] })).toEqual([]);
    expect(wallThicknessStep(square, [], [wall(), b], [door], 'a', 5, 2))
      .toEqual({ ok: false, reason: { group: 'structureOpeningReasons', code: 'STRUCTURE_OPENING_FIT' } });
  });
  it('stepping back to the stored rounded thickness gives the stored walls and openings exactly', () => {
    const scanned = wall({ depth: 0.3236 });
    const b = wall({ id: 'b', x: 2, z: 2.33, width: 1.34, rotationY: -Math.PI / 2 });
    const door: StructureOpening = { id: 'd', structureId: 'b', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.3, swing: 'NONE' };
    const square = { floorPolygon: rectangle(4, 3), ceilingHeight: 2.7 };
    const stored = { structures: [scanned, b], structureOpenings: [door] };
    const up = wallThicknessStep(square, [], stored.structures, stored.structureOpenings, 'a', 1, 2, stored);
    if (!up?.ok) throw new Error('refused');
    expect(up.depth).toBe(0.33);
    expect(up.retrimmed).toEqual(['b']);
    const down = wallThicknessStep(square, [], up.structures, up.structureOpenings, 'a', -1, 2, stored);
    if (!down?.ok) throw new Error('refused');
    expect(down.depth).toBe(0.3236);
    expect(down.structures[0]).toBe(scanned);
    expect(down.structures[1]).toBe(b);
    expect(down.structureOpenings[0]).toBe(door);
    // With the other face fixed on the way back, the wall is not where it was: no snap.
    const other = wallThicknessStep(square, [], up.structures, up.structureOpenings, 'a', -1, 1, stored);
    expect(other).toMatchObject({ ok: true, depth: 0.32 });
  });
  it('field room: S1 thinner keeps the L, S2 follows; the result passes the API checks', () => {
    const result = wallThicknessStep(room, outer, fixture.structures, fixture.structureOpenings, S1.id, -1, 1);
    if (!result?.ok) throw new Error('refused');
    expect(result.depth).toBe(0.09);
    expect(result.retrimmed).toEqual([S2.id]);
    const [s1, s2] = result.structures as [RoomStructure, RoomStructure];
    expect(s1).toMatchObject({ width: S1.width, rotationY: S1.rotationY, depth: 0.09 });
    expect(s1.x).toBeCloseTo(S1.x, 9);
    expect(s1.z).toBeCloseTo(S1.z + 0.005, 9);
    expect(s2.width).toBeCloseTo(S2.width - 0.01, 3);
    expect(result.structureOpenings).toEqual(fixture.structureOpenings);
    const document = { floorPolygon: room.floorPolygon, ceilingHeight: room.ceilingHeight, raisedAreas: [], ceilingAreas: [], openings: outer as never, structures: result.structures, structureOpenings: result.structureOpenings };
    expect(validateStructures(document)).toEqual([]);
    expect(validateStructureOpenings(document)).toEqual([]);
  });
  it('a refused step names the first new issue; issues the room already had do not refuse', () => {
    // S1 thicker with face 1 fixed: S2 follows and its passage now meets S1.
    expect(wallThicknessStep(room, outer, fixture.structures, fixture.structureOpenings, S1.id, 1, 1))
      .toEqual({ ok: false, reason: { group: 'structureOpeningReasons', code: 'STRUCTURE_OPENING_JUNCTION' } });
    // Outside the room: a wall on the outline.
    const edge = wall({ z: 0.06 });
    expect(wallThicknessStep({ floorPolygon: rectangle(4, 3), ceilingHeight: 2.7 }, [], [edge], [], 'a', 5, 1))
      .toEqual({ ok: false, reason: { group: 'structureReasons', code: 'STRUCTURE_OUTSIDE' } });
    // Already outside: still editable the other way.
    const outside = wall({ z: 0.02 });
    expect(wallThicknessStep({ floorPolygon: rectangle(4, 3), ceilingHeight: 2.7 }, [], [outside], [], 'a', 1, 2)).toMatchObject({ ok: true, depth: 0.11 });
    // Onto a parallel wall, or over a column.
    const twin = wall({ id: 't', z: 1.62 });
    expect(wallThicknessStep({ floorPolygon: rectangle(4, 3), ceilingHeight: 2.7 }, [], [wall(), twin], [], 'a', 5, 2))
      .toEqual({ ok: false, reason: { group: 'addWall.reasons', code: 'ON_WALL' } });
    const column: RoomStructure = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2, z: 1.68, width: 0.2, depth: 0.2, rotationY: 0 };
    expect(wallThicknessStep({ floorPolygon: rectangle(4, 3), ceilingHeight: 2.7 }, [], [wall(), column], [], 'a', 5, 2))
      .toEqual({ ok: false, reason: { group: 'addWall.reasons', code: 'COLUMN' } });
    // At a limit, or an unknown id: nothing to do.
    expect(wallThicknessStep(room, outer, fixture.structures, fixture.structureOpenings, 'nope', 1, 1)).toBeNull();
    expect(wallThicknessStep(room, outer, [{ ...S1, depth: 0.5 }], [], S1.id, 1, 1)).toBeNull();
  });
});

describe('P3-2g-h B4: the thickness control in the home openings sheet', () => {
  const detail = (document: Partial<typeof fixture> = {}) => ({
    id: 'r-salon', name: 'Salon', updatedAt: '2026-11-01T10:00:00.000Z',
    document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...fixture, capturedObjects: [], ...document },
  });
  const open = async ({ disabled = false, room: stored = detail() }: { disabled?: boolean; room?: ReturnType<typeof detail> } = {}) => {
    jest.mocked(fetchReviewRoom).mockResolvedValue(stored as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(stored as never);
    const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <HomeRoomOpenings homeId="home-1" roomId={stored.id} roomName="Salon" connectedIds={[]} disabled={disabled} onClose={jest.fn()} />
    </SafeAreaProvider>);
    await waitFor(() => expect(screen.getByTestId('capture-interior-walls')).toBeTruthy());
    return screen;
  };
  const canvas = () => jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  const plan = () => canvas().mock.calls.filter((call) => !('offsetDimension' in (call[0] ?? {}))).at(-1)![0];

  it('a selected wall shows the steps and the fixed face; the plan draws that face; a step changes the draft and Save sends it', async () => {
    const screen = await open();
    expect(screen.queryByTestId('capture-interior-wall-thickness-1')).toBeNull();
    expect(plan().fixedFace).toBeUndefined();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(screen.getByTestId('capture-interior-wall-thickness-value-1').props.children).toBe('Kalınlık: 10 cm');
    expect(screen.getByTestId('capture-interior-wall-thickness-minus1').props.accessibilityLabel).toBe('İç duvar 1: 1 cm incelt, şu an 10 cm');
    expect(screen.getByTestId('capture-interior-wall-thickness-plus5').props.accessibilityLabel).toBe('İç duvar 1: 5 cm kalınlaştır, şu an 10 cm');
    expect(screen.getByTestId('capture-interior-wall-fixed-face-1').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('capture-interior-wall-fixed-face-2').props.accessibilityLabel).toBe('Sabit yüz 2');
    expect(plan().fixedFace).toEqual({ structureId: S1.id, face: 1 });
    await fireEvent.press(screen.getByTestId('capture-interior-wall-thickness-minus1'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 1 artık 9 cm kalınlıkta; ona bağlı duvarlar da uyarlandı: İ2. Kaydetmeyi unutma.');
    expect(screen.getByText('İ1 · 2,73 m · 9 cm · 3 açıklık')).toBeTruthy();
    expect(screen.getByTestId('capture-interior-wall-thickness-minus1').props.accessibilityLabel).toBe('İç duvar 1: 1 cm incelt, şu an 9 cm');
    // Face 2 fixed: the next step moves face 1 instead.
    await fireEvent.press(screen.getByTestId('capture-interior-wall-fixed-face-2'));
    expect(screen.getByTestId('capture-interior-wall-fixed-face-2').props.accessibilityState.selected).toBe(true);
    expect(plan().fixedFace).toEqual({ structureId: S1.id, face: 2 });
    await fireEvent.press(screen.getByTestId('capture-interior-wall-thickness-minus1'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 1 artık 8 cm kalınlıkta. Kaydetmeyi unutma.');
    const drawn = plan().structures as RoomStructure[];
    expect(drawn[0]!.z).toBeCloseTo(S1.z + 0.005 - 0.005, 9);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const interior = jest.mocked(saveRoomOpenings).mock.calls[0]![4]!;
    expect(interior.structures![0]).toEqual({ id: S1.id, kind: 'WALL', shape: 'RECT', x: S1.x, z: drawn[0]!.z, width: S1.width, depth: 0.08, rotationY: S1.rotationY });
    expect(interior.structures![1]!.width).toBeCloseTo(S2.width - 0.01, 3);
    expect(interior.structureOpenings!.map((o) => [o.id, o.offset])).toEqual(fixture.structureOpenings.map((o) => [o.id, o.offset]));
    const document = RoomDocumentSchema.parse({ ...detail().document, ...interior });
    expect(validateStructures(document)).toEqual([]);
    expect(validateStructureOpenings(document)).toEqual([]);
  });
  it('a refused step keeps the value and says why', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-thickness-plus1'));
    expect(screen.getByTestId('capture-interior-status').props.children)
      .toBe(`Kalınlık değişmedi, 10 cm kaldı. ${i18n.t('capture.openings.structureOpeningReasons.STRUCTURE_OPENING_JUNCTION')}`);
    expect(screen.getByTestId('capture-interior-status').props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByTestId('capture-interior-wall-thickness-value-1').props.children).toBe('Kalınlık: 10 cm');
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    // The same refusal again is spoken again (the unchanged live region would stay quiet).
    const said = () => jest.mocked(announcer.announce).mock.calls.filter(([text]) => text === screen.getByTestId('capture-interior-status').props.children).length;
    const once = said();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-thickness-plus1'));
    expect(said()).toBe(once + 1);
  });
  it('a step and its undo give the loaded room back: nothing to save', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-thickness-minus1'));
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-interior-wall-thickness-plus1'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 1 artık 10 cm kalınlıkta; ona bağlı duvarlar da uyarlandı: İ2. Kaydetmeyi unutma.');
    expect(plan().structures).toEqual(fixture.structures);
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
  });
  it('steps that would leave 5–50 cm are disabled', async () => {
    const screen = await open({ room: detail({ structures: [{ ...S1, depth: 0.05 }, S2] }) });
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(screen.getByTestId('capture-interior-wall-thickness-minus1').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('capture-interior-wall-thickness-minus5').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('capture-interior-wall-thickness-plus1').props.accessibilityState.disabled).toBe(false);
  });
  it('read-only: the control shows, disabled, and the plan still draws the fixed face', async () => {
    const screen = await open({ disabled: true });
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-2'));
    expect(screen.getByTestId('capture-interior-wall-remove-2')).toBeTruthy();
    expect(screen.getByTestId('capture-interior-wall-thickness-plus1').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('capture-interior-wall-fixed-face-2').props.accessibilityState.disabled).toBe(true);
    expect(plan().fixedFace).toEqual({ structureId: S2.id, face: 1 });
  });
  it('EN texts', () => {
    const en = i18n.getFixedT('en');
    expect(en('capture.openings.wallThickness.value', { cm: 12 })).toBe('Thickness: 12 cm');
    expect(en('capture.openings.wallThickness.fixedFace')).toBe('Fixed face:');
    expect(en('capture.openings.wallThickness.thickerLabel', { n: 1, step: 5, cm: 10 })).toBe('Interior wall 1: 5 cm thicker, currently 10 cm');
    expect(en('capture.openings.wallThickness.refused', { cm: 10, reason: 'x' })).toBe('Thickness not changed, still 10 cm. x');
    expect(en('capture.openings.wallThickness.changedJoined', { n: 1, cm: 9, walls: 'W2' })).toBe('Interior wall 1 is now 9 cm thick; the walls joined to it followed too: W2. Remember to save.');
  });
});
