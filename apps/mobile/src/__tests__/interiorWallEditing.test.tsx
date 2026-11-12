import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ReactElement } from 'react';
import { validateStructureOpenings, validateStructures } from '@keyif/scene-engine';
import { RoomDocumentSchema, type RoomStructure, type StructureOpening } from '@keyif/scene-schema';
import { ApiError } from '@keyif/api-client';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import { InteriorWallList } from '../capture/InteriorOpeningList';
import {
  interiorDraftIssues, interiorOpeningsToCheck, interiorWallNumbers, removeInteriorWall, removeStructureOpening, structureOpeningsPatchBody,
  structureOpeningWithKind, structuresPatchBody,
} from '../capture/interiorWallEdits';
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

/** The "Yeşiltepe salon" room (owner consent Q7, geometry only): S1 2.73 m with 3 openings, S2 1.03 m with 1. */
const fixture = salon as unknown as {
  floorPolygon: [number, number][]; ceilingHeight: number; openings: unknown[]; structures: RoomStructure[]; structureOpenings: StructureOpening[];
};
const [S1, S2] = fixture.structures as [RoomStructure, RoomStructure];

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

describe('P3-2g-f part A: interior-wall helpers', () => {
  const opening = (patch: Partial<StructureOpening> = {}): StructureOpening => ({
    id: 'so', structureId: 'w', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 0.4, swing: 'INWARD_LEFT', ...patch,
  });

  it('numbers WALL structures in order, 1-based; columns get none', () => {
    const numbers = interiorWallNumbers([{ id: 'a', kind: 'WALL' }, { id: 'c', kind: 'COLUMN' }, { id: 'b', kind: 'WALL' }]);
    expect([...numbers]).toEqual([['a', 1], ['b', 2]]);
    expect(interiorWallNumbers(fixture.structures).get(S2.id)).toBe(2);
  });
  it('removing a wall drops its openings and counts them; an unknown id is refused', () => {
    const result = removeInteriorWall(fixture.structures, fixture.structureOpenings, S1.id)!;
    expect(result.structures.map((s) => s.id)).toEqual([S2.id]);
    expect(result.removedOpenings).toBe(3);
    expect(result.structureOpenings.map((o) => o.structureId)).toEqual([S2.id]);
    expect(removeInteriorWall(fixture.structures, fixture.structureOpenings, 'nope')).toBeNull();
  });
  it('removing one opening keeps the others; an unknown id is refused', () => {
    const id = fixture.structureOpenings[1]!.id;
    const next = removeStructureOpening(fixture.structureOpenings, id)!;
    expect(next).toHaveLength(3);
    expect(next.some((o) => o.id === id)).toBe(false);
    expect(removeStructureOpening(fixture.structureOpenings, 'nope')).toBeNull();
  });
  it('kind: the type follows kindType; sill and swing follow the outer rules; width, offset and id stay', () => {
    expect(structureOpeningWithKind(opening(), 'SLIDING_DOOR')).toMatchObject({ id: 'so', type: 'DOOR', kind: 'SLIDING_DOOR', swing: 'NONE', width: 0.8, offset: 0.4 });
    expect(structureOpeningWithKind(opening(), 'DOOR')).toMatchObject({ type: 'DOOR', kind: 'DOOR', swing: 'INWARD_LEFT' });
    expect(structureOpeningWithKind(opening(), 'PASSAGE')).toMatchObject({ type: 'OPENING', kind: 'PASSAGE', swing: 'NONE', sillHeight: 0 });
    expect(structureOpeningWithKind(opening(), 'WINDOW')).toMatchObject({ type: 'WINDOW', kind: 'WINDOW', swing: 'NONE', sillHeight: 0 });
    expect(structureOpeningWithKind(opening({ type: 'OPENING', swing: 'NONE' }), 'DOOR')).toMatchObject({ type: 'DOOR', sillHeight: 0, swing: 'NONE' });
    // Folding glazing: a floor-level door stays a DOOR at sill 0; a window on a parapet keeps its sill.
    expect(structureOpeningWithKind(opening(), 'FOLDING_GLAZING')).toMatchObject({ type: 'DOOR', sillHeight: 0, swing: 'NONE' });
    const parapet = opening({ type: 'WINDOW', sillHeight: 0.6, height: 1.2, swing: 'NONE' });
    expect(structureOpeningWithKind(parapet, 'FOLDING_GLAZING')).toMatchObject({ type: 'WINDOW', kind: 'FOLDING_GLAZING', sillHeight: 0.6 });
    expect(structureOpeningWithKind(parapet, 'FOLDING_GLAZING', 'floor')).toMatchObject({ type: 'DOOR', sillHeight: 0 });
    expect(structureOpeningWithKind(opening(), 'FOLDING_GLAZING', 'parapet')).toMatchObject({ type: 'WINDOW', sillHeight: 0.9 });
  });
  it('"to check": low or medium confidence without an explicit kind; low first, then the widest', () => {
    const list = [
      opening({ id: 'm-narrow', width: 0.6, captureConfidence: 'medium' }),
      opening({ id: 'high', captureConfidence: 'high' }),
      opening({ id: 'm-wide', width: 1.2, captureConfidence: 'medium' }),
      opening({ id: 'low', width: 0.5, captureConfidence: 'low' }),
      opening({ id: 'kind', captureConfidence: 'low', kind: 'DOOR' }),
      opening({ id: 'mismatch', captureConfidence: 'low', kind: 'WINDOW' }),
      opening({ id: 'none' }),
    ];
    expect(interiorOpeningsToCheck(list)).toEqual([
      { id: 'mismatch', level: 'low' }, { id: 'low', level: 'low' }, { id: 'm-wide', level: 'medium' }, { id: 'm-narrow', level: 'medium' },
    ]);
    // The field room: S1's two medium-confidence doors.
    expect(interiorOpeningsToCheck(fixture.structureOpenings).map(({ id }) => id))
      .toEqual([fixture.structureOpenings[1]!.id, fixture.structureOpenings[0]!.id]);
  });
  it('the PATCH bodies keep ids, drop the confidence and a kind that does not fit', () => {
    const [body] = structureOpeningsPatchBody([opening({ captureConfidence: 'low', kind: 'WINDOW' })]);
    expect(body).toEqual({ id: 'so', structureId: 'w', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 0.4, swing: 'INWARD_LEFT' });
    expect(structureOpeningsPatchBody([opening({ kind: 'SLIDING_DOOR' })])[0]).toMatchObject({ kind: 'SLIDING_DOOR' });
    // P3-2g-i R3/I4: the stored structure is spread, not rebuilt from a key list (a future field survives a save).
    expect(structuresPatchBody([{ ...S1, extra: 1 } as RoomStructure])).toEqual([{ ...S1, extra: 1 }]);
  });
  it('field room: the stored walls pass the Save checks; without S1 and S2 the room is still valid', () => {
    const room = { floorPolygon: fixture.floorPolygon, ceilingHeight: fixture.ceilingHeight };
    const openings = fixture.openings as Parameters<typeof interiorDraftIssues>[1];
    expect(interiorDraftIssues(room, openings, fixture.structures, fixture.structureOpenings)).toEqual({ structures: [], openings: [] });
    let draft = removeInteriorWall(fixture.structures, fixture.structureOpenings, S1.id)!;
    expect(interiorDraftIssues(room, openings, draft.structures, draft.structureOpenings)).toEqual({ structures: [], openings: [] });
    draft = removeInteriorWall(draft.structures, draft.structureOpenings, S2.id)!;
    expect(draft).toEqual({ structures: [], structureOpenings: [], removedOpenings: 1 });
    expect(interiorDraftIssues(room, openings, draft.structures, draft.structureOpenings)).toEqual({ structures: [], openings: [] });
  });
});

describe('P3-2g-f part A: the "İç duvarlar" list of the openings sheet', () => {
  const detail = (document: Partial<typeof fixture> = {}) => ({
    id: 'r-salon', name: 'Salon', updatedAt: '2026-11-01T10:00:00.000Z',
    document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...fixture, capturedObjects: [], ...document },
  });
  const open = async ({ disabled = false, room = detail() }: { disabled?: boolean; room?: ReturnType<typeof detail> } = {}) => {
    jest.mocked(fetchReviewRoom).mockResolvedValue(room as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(room as never);
    const wrap = (element: ReactElement) => render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{element}</SafeAreaProvider>,
    );
    const screen = await wrap(<HomeRoomOpenings homeId="home-1" roomId={room.id} roomName="Salon" connectedIds={[]} disabled={disabled} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('capture-interior-walls')).toBeTruthy());
    return screen;
  };
  const canvas = () => jest.requireMock('../rooms/FloorPlanCanvas').FloorPlanCanvas as jest.Mock;
  const plan = () => canvas().mock.calls.filter((call) => !('offsetDimension' in (call[0] ?? {}))).at(-1)![0];
  const save = async (screen: Awaited<ReturnType<typeof open>>) => {
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(false);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
  };

  it('f1: one row per wall with its openings, labels on the plan, and a tapped row highlights its wall', async () => {
    const screen = await open();
    expect(screen.getByText('İ1 · 2,73 m · 10 cm · 3 açıklık')).toBeTruthy();
    expect(screen.getByText('İ2 · 1,03 m · 10 cm · 1 açıklık')).toBeTruthy();
    expect(screen.getByTestId('capture-interior-wall-row-1').props.accessibilityLabel).toBe('İç duvar 1, 2,73 metre, 10 santimetre kalınlıkta, 3 açıklık');
    expect(plan().structureLabels).toEqual({ [S1.id]: 'İ1', [S2.id]: 'İ2' });
    expect(plan().highlightStructureId).toBeUndefined();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-2'));
    expect(plan().highlightStructureId).toBe(S2.id);
    // P3-2g-g C1: an opening row selects that opening on the plan (the plan lightly highlights its host itself).
    await fireEvent.press(screen.getByTestId(`capture-interior-wall-opening-${fixture.structureOpenings[2]!.id}`));
    expect(plan().highlightStructureId).toBeUndefined();
    expect(plan().highlightStructureOpeningId).toBe(fixture.structureOpenings[2]!.id);
    expect(screen.queryByTestId('capture-interior-wall-remove-2')).toBeNull();
    // S1's two medium-confidence doors are to check, keyed by id; a row opens that opening.
    expect(screen.getByText('Kontrol edilecek açıklıklar (2)')).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`capture-opening-check-interior-button-${fixture.structureOpenings[0]!.id}`));
    expect(screen.getByTestId(`capture-interior-wall-opening-${fixture.structureOpenings[0]!.id}`).props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('capture-interior-opening-kind-DOOR').props.accessibilityState.selected).toBe(true);
  });
  it('f2 field case: removing S1 and S2 sends structures and structureOpenings empty, with the outer openings unchanged', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-1'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 1 ve 3 açıklığı kaldırıldı');
    // The numbers stay while the sheet is open.
    expect(screen.queryByTestId('capture-interior-wall-row-1')).toBeNull();
    expect(screen.getByText('İ2 · 1,03 m · 10 cm · 1 açıklık')).toBeTruthy();
    expect(plan().structures.map((s: RoomStructure) => s.id)).toEqual([S2.id]);
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-2'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-2'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 2 ve 1 açıklığı kaldırıldı');
    // The removed doors leave "to check" too.
    expect(screen.queryByTestId('capture-openings-check')).toBeNull();
    await save(screen);
    const [homeId, roomId, openings, base, interior] = jest.mocked(saveRoomOpenings).mock.calls[0]!;
    expect([homeId, roomId, base]).toEqual(['home-1', 'r-salon', '2026-11-01T10:00:00.000Z']);
    expect(openings.map((o) => o.id)).toEqual((fixture.openings as { id: string }[]).map((o) => o.id));
    expect(interior).toEqual({ structures: [], structureOpenings: [] });
    // A valid PATCH: the resulting document parses and passes the API's structure checks.
    const document = RoomDocumentSchema.parse({ ...detail().document, openings, ...interior });
    expect(validateStructures(document)).toEqual([]);
    expect(validateStructureOpenings(document)).toEqual([]);
    expect(screen.getByText(i18n.t('capture.home.review.openingsSaved'))).toBeTruthy();
  });
  it('f2: removing one opening and changing a kind re-send both lists with their ids', async () => {
    const screen = await open();
    const [first, second, , fourth] = fixture.structureOpenings as [StructureOpening, StructureOpening, StructureOpening, StructureOpening];
    await fireEvent.press(screen.getByTestId(`capture-interior-wall-opening-${second.id}`));
    await fireEvent.press(screen.getByTestId('capture-interior-opening-remove'));
    expect(screen.getByTestId('capture-interior-status').props.children).toBe('İç duvar 1 üzerindeki açıklık kaldırıldı');
    expect(screen.getByText('İ1 · 2,73 m · 10 cm · 2 açıklık')).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`capture-interior-wall-opening-${first.id}`));
    await fireEvent.press(screen.getByTestId('capture-interior-opening-kind-SLIDING_DOOR'));
    expect(screen.getByTestId('capture-interior-opening-kind-SLIDING_DOOR').props.accessibilityState.selected).toBe(true);
    // A kind is "checked": no interior row is left to check.
    expect(screen.queryByTestId('capture-openings-check')).toBeNull();
    await save(screen);
    const interior = jest.mocked(saveRoomOpenings).mock.calls[0]![4]!;
    expect(interior.structures).toEqual(fixture.structures.map((s) => ({ ...s })));
    expect(interior.structureOpenings!.map((o) => o.id)).toEqual([first.id, fixture.structureOpenings[2]!.id, fourth.id]);
    expect(interior.structureOpenings![0]).toEqual({
      id: first.id, structureId: S1.id, type: 'DOOR', kind: 'SLIDING_DOOR', width: first.width, height: first.height, sillHeight: 0, offset: first.offset, swing: 'NONE',
    });
    expect(interior.structureOpenings!.every((o) => !('captureConfidence' in o))).toBe(true);
  });
  it('an outer-only edit sends no structures (the body stays as before)', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    await fireEvent.press(screen.getByTestId('capture-opening-kind'));
    await fireEvent.press(screen.getByTestId('capture-opening-kind-option-SLIDING_DOOR'));
    await fireEvent.press(screen.getByTestId('capture-opening-done'));
    await save(screen);
    expect(jest.mocked(saveRoomOpenings).mock.calls[0]).toHaveLength(4);
  });
  it('sent interior walls are checked first: an overlap blocks Save with its reason until that opening is removed', async () => {
    // A stored copy of S1's passage over its second door: the API would answer STRUCTURE_OPENING_INVALID.
    const passage = fixture.structureOpenings[2]!;
    const overlap = { ...passage, id: 'overlap', offset: 0.8, width: 0.5 };
    const screen = await open({ room: detail({ structureOpenings: [...fixture.structureOpenings, overlap] }) });
    // Nothing interior is sent yet, so nothing interior is checked.
    expect(screen.queryByTestId('capture-interior-opening-issue-overlap-STRUCTURE_OPENING_OVERLAP')).toBeNull();
    const last = fixture.structureOpenings[3]!;
    await fireEvent.press(screen.getByTestId(`capture-interior-wall-opening-${last.id}`));
    await fireEvent.press(screen.getByTestId('capture-interior-opening-kind-PASSAGE'));
    expect(screen.getByTestId('capture-interior-opening-issue-overlap-STRUCTURE_OPENING_OVERLAP').props.children)
      .toBe(i18n.t('capture.openings.structureOpeningReasons.STRUCTURE_OPENING_OVERLAP'));
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-interior-wall-opening-overlap'));
    await fireEvent.press(screen.getByTestId('capture-interior-opening-remove'));
    expect(screen.queryByTestId('capture-interior-opening-issue-overlap-STRUCTURE_OPENING_OVERLAP')).toBeNull();
    await save(screen);
    expect(jest.mocked(saveRoomOpenings).mock.calls[0]![4]!.structureOpenings!.map((o) => o.id)).toEqual(fixture.structureOpenings.map((o) => o.id));
  });
  it('a 400 STRUCTURE_OPENING_INVALID shows its text (TR, EN)', async () => {
    const screen = await open();
    jest.mocked(saveRoomOpenings).mockRejectedValueOnce(new ApiError(400, 'STRUCTURE_OPENING_INVALID', 'bad'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-2'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-2'));
    await save(screen);
    expect(screen.getByTestId('home-openings-error').props.children).toBe('İç duvardaki bir açıklık kaydedilemedi. İç duvarları kontrol et.');
    expect(i18n.getFixedT('en')('capture.openings.reasons.STRUCTURE_OPENING')).toBe('An opening in an interior wall could not be saved. Check the interior walls.');
  });
  it('read-only: rows can be read, but nothing can be removed or retyped', async () => {
    const screen = await open({ disabled: true });
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    expect(screen.getByTestId('capture-interior-wall-remove-1').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId(`capture-interior-wall-opening-${fixture.structureOpenings[0]!.id}`));
    expect(screen.getByTestId('capture-interior-opening-remove').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('capture-interior-opening-kind-WINDOW').props.accessibilityState.disabled).toBe(true);
  });
  it('a room without interior walls shows no list', async () => {
    const room = detail({ structures: [], structureOpenings: [] });
    jest.mocked(fetchReviewRoom).mockResolvedValue(room as never);
    const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <HomeRoomOpenings homeId="home-1" roomId={room.id} roomName="Salon" connectedIds={[]} disabled={false} onClose={jest.fn()} />
    </SafeAreaProvider>);
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    expect(screen.queryByTestId('capture-interior-walls')).toBeNull();
  });
  it('a 409 with an interior draft reloads the room: the draft is reset and the next Save starts clean', async () => {
    const screen = await open();
    jest.mocked(saveRoomOpenings).mockRejectedValueOnce(new ApiError(409, 'ROOM_CHANGED', 'changed'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-1'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-1'));
    await save(screen);
    await waitFor(() => expect(screen.getByTestId('home-openings-error').props.children).toBe(i18n.t('capture.home.review.openingsConflict')));
    expect(fetchReviewRoom).toHaveBeenCalledTimes(2);
    // S1 is back, nothing is dirty, and the status of the lost removal is gone.
    expect(screen.getByText('İ1 · 2,73 m · 10 cm · 3 açıklık')).toBeTruthy();
    expect(screen.queryByTestId('capture-interior-status')).toBeNull();
    expect(plan().structures.map((s: RoomStructure) => s.id)).toEqual([S1.id, S2.id]);
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    // The next Save sends only what is edited after the reload.
    await fireEvent.press(screen.getByTestId(`capture-interior-wall-opening-${fixture.structureOpenings[3]!.id}`));
    await fireEvent.press(screen.getByTestId('capture-interior-opening-kind-PASSAGE'));
    await save(screen);
    const interior = jest.mocked(saveRoomOpenings).mock.calls[1]![4]!;
    expect(interior.structures!.map((s) => s.id)).toEqual([S1.id, S2.id]);
    expect(interior.structureOpenings!.map((o) => o.id)).toEqual(fixture.structureOpenings.map((o) => o.id));
  });
  it('a remove or a kind edit makes the sheet dirty: closing asks to discard', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const onClose = jest.fn();
    jest.mocked(fetchReviewRoom).mockResolvedValue(detail() as never);
    const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
      <HomeRoomOpenings homeId="home-1" roomId="r-salon" roomName="Salon" connectedIds={[]} disabled={false} onClose={onClose} />
    </SafeAreaProvider>);
    await waitFor(() => expect(screen.getByTestId('capture-interior-walls')).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`capture-interior-wall-opening-${fixture.structureOpenings[0]!.id}`));
    await fireEvent.press(screen.getByTestId('capture-interior-opening-kind-SLIDING_DOOR'));
    await fireEvent.press(screen.getByTestId('home-openings-close'));
    expect(alert).toHaveBeenCalledWith(i18n.t('capture.home.review.openingsUnsaved'), undefined, expect.any(Array));
    expect(onClose).not.toHaveBeenCalled();
    // Discarding closes.
    await act(async () => { (alert.mock.calls[0]![2] as { onPress?: () => void }[])[1]!.onPress!(); });
    expect(onClose).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });
  it('a removed wall alone makes the sheet dirty too', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const screen = await open();
    await fireEvent.press(screen.getByTestId('capture-interior-wall-row-2'));
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-2'));
    await fireEvent.press(screen.getByTestId('home-openings-close'));
    expect(alert).toHaveBeenCalledWith(i18n.t('capture.home.review.openingsUnsaved'), undefined, expect.any(Array));
    alert.mockRestore();
  });
  it('EN texts', () => {
    const en = i18n.getFixedT('en');
    expect(en('capture.openings.interiorWallRemove')).toBe('Not a wall (remove)');
    expect(en('capture.openings.interiorWallRemovedWithOpenings', { n: 1, count: 3 })).toBe('Interior wall 1 and its 3 openings removed');
    expect(en('capture.openings.interiorWallRemoved', { n: 2 })).toBe('Interior wall 2 removed');
    expect(en('capture.openings.interiorOpeningRemoved', { n: 1 })).toBe('Opening removed from interior wall 1');
    expect(en('capture.openings.interiorWallLabel', { n: 2 })).toBe('W2');
    expect(i18n.t('capture.openings.interiorWallRemove')).toBe('Bu iç duvar değil (kaldır)');
  });
});

describe('P3-2g-f part A: InteriorWallList issues', () => {
  const props = {
    structures: fixture.structures, structureOpenings: fixture.structureOpenings, numbers: interiorWallNumbers(fixture.structures),
    selectedWallId: null, selectedOpeningId: null, disabled: false,
    onSelectWall: jest.fn(), onSelectOpening: jest.fn(), onRemoveWall: jest.fn(), onRemoveOpening: jest.fn(), onKind: jest.fn(),
  };
  it('issues without a listed row show in a general line above the list; equal codes show once per row', async () => {
    const screen = await render(<InteriorWallList {...props}
      wallIssues={[
        { code: 'TOO_MANY_STRUCTURES', message: 'x' },
        { code: 'STRUCTURE_OUTSIDE', message: 'x', structureId: 'column-1' },
        { code: 'STRUCTURE_BLOCKS_OPENING', message: 'x', structureId: S1.id },
        { code: 'STRUCTURE_BLOCKS_OPENING', message: 'x', structureId: S1.id },
      ]}
      openingIssues={[
        { code: 'STRUCTURE_OPENING_HOST', message: 'x', openingId: 'orphan' },
        { code: 'STRUCTURE_OPENING_OVERLAP', message: 'x', openingId: fixture.structureOpenings[3]!.id },
        { code: 'STRUCTURE_OPENING_OVERLAP', message: 'x', openingId: fixture.structureOpenings[3]!.id },
      ]} />);
    expect(screen.getByTestId('capture-interior-walls-issue-0').props.children).toBe(i18n.t('capture.openings.structureReasons.TOO_MANY_STRUCTURES'));
    expect(screen.getByTestId('capture-interior-walls-issue-1').props.children).toBe(i18n.t('capture.openings.structureReasons.STRUCTURE_OUTSIDE'));
    expect(screen.getByTestId('capture-interior-walls-issue-2').props.children).toBe(i18n.t('capture.openings.structureOpeningReasons.STRUCTURE_OPENING_HOST'));
    expect(screen.queryByTestId('capture-interior-walls-issue-3')).toBeNull();
    expect(screen.getAllByTestId('capture-interior-wall-issue-1-STRUCTURE_BLOCKS_OPENING')).toHaveLength(1);
    expect(screen.getAllByTestId(`capture-interior-opening-issue-${fixture.structureOpenings[3]!.id}-STRUCTURE_OPENING_OVERLAP`)).toHaveLength(1);
  });
  it('with every wall removed, a remaining issue still shows', async () => {
    const screen = await render(<InteriorWallList {...props} structures={[]} structureOpenings={[]}
      wallIssues={[{ code: 'STRUCTURE_OUTSIDE', message: 'x', structureId: 'column-1' }]} />);
    expect(screen.getByTestId('capture-interior-walls-issue-0')).toBeTruthy();
  });
});
