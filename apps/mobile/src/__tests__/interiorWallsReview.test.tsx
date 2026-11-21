import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ReactElement } from 'react';
import { ensureCounterClockwise, interiorWallAxis, wallsOf } from '@keyif/scene-engine';
import type { RoomStructure, StructureOpening, Vec2 } from '@keyif/scene-schema';
import CaptureReview from '../app/rooms/capture-review';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import { InteriorOpeningList, InteriorWallList } from '../capture/InteriorOpeningList';
import { interiorWallNumbers, isBuiltIntoWall, isWallCandidate, wallFromObject } from '../capture/interiorWallEdits';
import { normalizeCapture } from '../capture/normalizeCapture';
import { discardCapture, reviewCapture, useCaptureStore } from '../capture/store';
import type { CaptureResultV2, CaptureRoomInput } from '../capture/types';
import salonRoom from '../capture/__fixtures__/field/salon-room-2026-11-03.json';
import salon from '../capture/__fixtures__/field/salon-interior-walls-2026-11-01.json';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { rectangle, validateOpeningsAgainstStructures } from '../rooms/configurator';
import { on, scan, wallFrom } from '../test-utils/interiorWallScan';
import i18n from '../i18n';
import * as announcer from '../ui/announce';

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  Redirect: () => null,
  useLocalSearchParams: jest.fn(() => ({})),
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
jest.mock('../rooms/rooms.api', () => ({ createDesign: jest.fn(), refreshRooms: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));

interface FixtureObject { id: string; category: string; width: number; depth: number; height: number; position: { x: number; y: number; z: number }; rotationY: number }
const fixture = salon as unknown as {
  floorPolygon: Vec2[]; ceilingHeight: number; openings: { id: string }[]; structures: RoomStructure[]; structureOpenings: StructureOpening[];
  capturedObjects: FixtureObject[];
};
const cabinet = fixture.capturedObjects[0]!;
const room43 = rectangle(4, 3);
const object = (patch: Partial<FixtureObject> = {}): FixtureObject => ({
  id: 'o', category: 'storage.shelf', width: 1, depth: 0.3, height: 2, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0, ...patch,
});
const wall = (patch: Partial<RoomStructure> = {}): RoomStructure => ({ id: 'w', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0, ...patch });
const wrap = (element: ReactElement) => render(
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{element}</SafeAreaProvider>,
);
const plans = () => jest.mocked(FloorPlanCanvas).mock.calls.map((call) => call[0]).filter((props) => !('offsetDimension' in props) && !props.onFreePoint);
const plan = () => plans().at(-1)!;

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

describe('P3-2g-g part B: wall candidates', () => {
  it('B1: appliances are never candidates; the generic route needs a short side of at most 0.50 m', () => {
    expect(isWallCandidate(object({ category: 'appliances.refrigerator', width: 0.76, depth: 0.75, height: 2.17 }))).toBe(false);
    expect(isWallCandidate(object({ category: 'appliances.washer', width: 1, depth: 0.3, height: 2 }))).toBe(false);
    expect(isWallCandidate(object({ category: 'appliances', width: 1, depth: 0.3, height: 2 }))).toBe(false);
    expect(isWallCandidate(object({ category: 'unknown', width: 1, depth: 0.5, height: 2 }))).toBe(true);
    expect(isWallCandidate(object({ category: 'unknown', width: 1, depth: 0.55, height: 2 }))).toBe(false);
    expect(isWallCandidate(object({ category: 'unknown', width: 0.76, depth: 0.75, height: 2.17 }))).toBe(false);
    // The category route keeps its 1.5 m rule, whatever the depth.
    expect(isWallCandidate(object({ category: 'storage.wardrobe', width: 1.2, depth: 0.6, height: 2 }))).toBe(true);
  });

  it('B2: an object on a wall (centre lines within (d1 + d2) / 2 + 4 cm, within 3°, > 2 cm along it) is built in', () => {
    const host = wall({ depth: 0.32 });
    // A 6 cm deep cabinet on the wall's face: 0.19 m between centre lines, under 0.23.
    const onFace = object({ depth: 0.06, position: { x: 2, y: 0, z: 1.5 + 0.19 } });
    expect(isBuiltIntoWall(onFace, [host])).toBe(true);
    expect(isWallCandidate(onFace, [host])).toBe(false);
    expect(isWallCandidate(onFace)).toBe(true);
    // 0.225 m apart is still on it (a 3.5 cm gap); 0.235 m is just off the wall.
    expect(isWallCandidate(object({ depth: 0.06, position: { x: 2, y: 0, z: 1.5 + 0.225 } }), [host])).toBe(false);
    expect(isWallCandidate(object({ depth: 0.06, position: { x: 2, y: 0, z: 1.5 + 0.235 } }), [host])).toBe(true);
    // Turned 4°: not along the wall.
    expect(isWallCandidate({ ...onFace, rotationY: (4 * Math.PI) / 180 }, [host])).toBe(true);
    // Past the wall's end (it runs x 1–3): 1 cm in common is not enough, 5 cm is.
    expect(isWallCandidate({ ...onFace, position: { x: 3.49, y: 0, z: 1.69 } }, [host])).toBe(true);
    expect(isWallCandidate({ ...onFace, position: { x: 3.45, y: 0, z: 1.69 } }, [host])).toBe(false);
    // A deeper-than-wide footprint is measured along its longer side; a column never holds an object.
    expect(isWallCandidate({ ...onFace, width: 0.06, depth: 1, rotationY: -Math.PI / 2 }, [host])).toBe(false);
    expect(isWallCandidate(onFace, [{ ...host, kind: 'COLUMN' }])).toBe(true);
    // A hidden object (turned into a wall, or hidden before) stays listed, so it can be shown again.
    expect(isWallCandidate({ ...onFace, visible: false } as never, [host])).toBe(true);
  });

  it('field scan 2026-11-03: the fridge and the cabinets built into the kept walls are no candidates; a free-standing tall cabinet still is', () => {
    const { input } = normalizeCapture(salonRoom as unknown as CaptureResultV2);
    const structures = (input.structures ?? []) as RoomStructure[];
    const objects = input.capturedObjects;
    const fridge = objects.find((candidate) => candidate.category === 'appliances.refrigerator')!;
    expect(isWallCandidate(fridge, structures)).toBe(false);
    // The 0.94 × 2.09 × 0.06 m tall cabinet on the thick wall's face (B2), offered before.
    const tall = objects.find((candidate) => candidate.category === 'kitchen.tall_cabinet')!;
    expect(tall).toMatchObject({ width: expect.closeTo(0.94, 2), depth: expect.closeTo(0.064, 3), height: expect.closeTo(2.09, 2) });
    expect(isWallCandidate(tall)).toBe(true);
    expect(isWallCandidate(tall, structures)).toBe(false);
    // Its centre line is 0.201 m from the thick wall's (w-2, 0.324 m) against a 0.234 m limit: drift shows here.
    const thick = structures[2]!;
    const axis = interiorWallAxis(thick);
    const offset: Vec2 = [tall.position.x - axis.start[0], tall.position.z - axis.start[1]];
    const apart = Math.abs(axis.dir[0] * offset[1] - axis.dir[1] * offset[0]);
    expect(apart).toBeCloseTo(0.201, 3);
    expect((thick.depth + tall.depth) / 2 + 0.04 - apart).toBeCloseTo(0.033, 3);
    // Nothing in this scan is offered: the other thin 2.4 m "storage" stands on W14 (w-0).
    expect(objects.filter((candidate) => isWallCandidate(candidate, structures))).toEqual([]);
    const freeStanding = { category: 'storage.wardrobe', width: 1, depth: 0.6, height: 2, position: { x: 7.5, y: 0, z: 3.5 }, rotationY: 0 };
    expect(isWallCandidate(freeStanding, structures)).toBe(true);
    expect(isWallCandidate({ ...freeStanding, category: 'storage', depth: 0.4, height: 2.1 }, structures)).toBe(true);
  });

  it('B3: a wall made in the sheet hides the candidates built into it; the converted (hidden) object stays listed', async () => {
    const wallOfCabinet = wallFromObject({ floorPolygon: fixture.floorPolygon, ceilingHeight: fixture.ceilingHeight }, fixture.openings as never,
      fixture.structures, fixture.structureOpenings, cabinet, 'probe');
    expect(wallOfCabinet.ok).toBe(true);
    // A thin shelf on the far face of the wall the cabinet becomes.
    const shelf = { ...object({ id: 'shelf', width: 0.79, depth: 0.04, height: 2, position: { x: cabinet.position.x, y: 0, z: cabinet.position.z + 0.137 } }),
      visible: true, userCorrected: false };
    const room = { id: 'r-salon', name: 'Salon', updatedAt: '2026-11-01T10:00:00.000Z',
      document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...fixture, capturedObjects: [{ ...cabinet, visible: true, userCorrected: false }, shelf] } };
    jest.mocked(fetchReviewRoom).mockResolvedValue(room as never);
    const screen = await wrap(<HomeRoomOpenings homeId="home-1" roomId="r-salon" roomName="Salon" connectedIds={[]} disabled={false} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    expect(screen.getByTestId('capture-wall-object-row-shelf')).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`capture-wall-object-row-${cabinet.id}`));
    await fireEvent.press(screen.getByTestId(`capture-wall-object-convert-${cabinet.id}`));
    expect(screen.queryByTestId('capture-wall-object-row-shelf')).toBeNull();
    expect(screen.getByTestId(`capture-wall-object-row-${cabinet.id}`)).toBeTruthy();
    // Removing that wall offers the shelf again.
    await fireEvent.press(screen.getByTestId('capture-interior-wall-remove-3'));
    expect(screen.getByTestId('capture-wall-object-row-shelf')).toBeTruthy();
  });
});

describe('P3-2g-g part C: interior wall rows and selection', () => {
  const plain = wall({ id: 'plain', width: 1.85, depth: 0.32 });
  const host = wall({ id: 'host', x: 2, z: 2.5, width: 2.73, depth: 0.1 });
  const column: RoomStructure = { id: 'column', kind: 'COLUMN', shape: 'RECT', x: 0.5, z: 0.5, width: 0.3, depth: 0.3, rotationY: 0 };
  const door: StructureOpening = { id: 'door', structureId: 'host', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.4, swing: 'NONE' };

  it('C2: a plain wall row reads "İ1 · 1,85 m · 32 cm · açıklık yok" (EN "W1 · 1.85 m · 32 cm · no openings"); a host gives its thickness too', async () => {
    const props = {
      structures: [plain, host], structureOpenings: [door], numbers: interiorWallNumbers([plain, host]), selectedWallId: null, selectedOpeningId: null,
      disabled: false, onSelectWall: jest.fn(), onSelectOpening: jest.fn(), onRemoveWall: jest.fn(), onRemoveOpening: jest.fn(), onKind: jest.fn(),
    };
    const screen = await render(<InteriorWallList {...props} />);
    expect(screen.getByText('İ1 · 1,85 m · 32 cm · açıklık yok')).toBeTruthy();
    expect(screen.getByTestId('capture-interior-wall-row-1').props.accessibilityLabel).toBe('İç duvar 1, 1,85 metre, 32 santimetre kalınlıkta, açıklık yok');
    expect(screen.getByText('İ2 · 2,73 m · 10 cm · 1 açıklık')).toBeTruthy();
    await act(() => i18n.changeLanguage('en'));
    await screen.rerender(<InteriorWallList {...props} />);
    expect(screen.getByText('W1 · 1.85 m · 32 cm · no openings')).toBeTruthy();
    expect(screen.getByTestId('capture-interior-wall-row-1').props.accessibilityLabel).toBe('Interior wall 1, 1.85 metres, 32 centimetres thick, no openings');
    expect(screen.getByText('W2 · 2.73 m · 10 cm · 1 opening')).toBeTruthy();
  });

  it('C4/R12: the single-room list numbers every WALL as interiorWallNumbers does, lists plain walls, and selects rows', async () => {
    const onSelect = jest.fn();
    const structures = [column, plain, host];
    const screen = await render(<InteriorOpeningList structures={structures} structureOpenings={[door]} onSelect={onSelect} />);
    expect(screen.getByTestId('capture-review-interior-wall-1').props.children).toBe('İ1 · 1,85 m · 32 cm · açıklık yok');
    expect(screen.getByTestId('capture-review-interior-wall-2').props.children).toBe('İ2 · 2,73 m · 10 cm · 1 açıklık');
    expect(screen.queryByTestId('capture-review-interior-wall-3')).toBeNull();
    // The host is İ2 in the home sheet as well, so the opening row names it.
    expect(screen.getByTestId('capture-interior-opening-0').props.children).toBe('Kapı · 0,90 m · iç duvar 2');
    await fireEvent.press(screen.getByTestId('capture-review-interior-wall-row-1'));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'wall', id: 'plain' });
    await fireEvent.press(screen.getByTestId('capture-interior-opening-row-0'));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'opening', id: 'door' });
    await screen.rerender(<InteriorOpeningList structures={structures} structureOpenings={[door]} selected={{ kind: 'opening', id: 'door' }} onSelect={onSelect} />);
    expect(screen.getByTestId('capture-interior-opening-row-0').props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByTestId('capture-interior-opening-row-0'));
    expect(onSelect).toHaveBeenLastCalledWith(null);
    // Plain walls alone still show the card; no walls, no card.
    await screen.rerender(<InteriorOpeningList structures={[plain]} structureOpenings={[]} />);
    expect(screen.getByTestId('capture-review-interior-wall-1').props.accessibilityLabel).toBe('İç duvar 1, 1,85 metre, 32 santimetre kalınlıkta, açıklık yok');
    expect(screen.queryByText(i18n.t('capture.openings.interiorTitle'))).toBeNull();
    await screen.rerender(<InteriorOpeningList structures={[column]} structureOpenings={[]} />);
    expect(screen.queryByTestId('capture-interior-openings')).toBeNull();
  });

  it('R7/R12: a plain wall the save leaves out is numbered after the saved walls and marked "kaldırılacak"', async () => {
    const screen = await render(<InteriorOpeningList structures={[column, plain, host]} structureOpenings={[door]} removedIds={new Set(['plain'])} />);
    expect(screen.getByTestId('capture-review-interior-wall-1').props.children).toBe('İ1 · 2,73 m · 10 cm · 1 açıklık');
    expect(screen.getByTestId('capture-review-interior-wall-2').props.children).toBe('İ2 · 1,85 m · 32 cm · açıklık yok · kaldırılacak');
    expect(screen.getByTestId('capture-review-interior-wall-2').props.accessibilityLabel)
      .toBe('İç duvar 2, 1,85 metre, 32 santimetre kalınlıkta, açıklık yok, kaldırılacak');
    expect(screen.getByTestId('capture-interior-opening-0').props.children).toBe('Kapı · 0,90 m · iç duvar 1');
    const en = i18n.getFixedT('en');
    expect(en('capture.openings.interiorWallToRemove', { row: 'W2 · 1.85 m · 32 cm · no openings' })).toBe('W2 · 1.85 m · 32 cm · no openings · will be removed');
    expect(en('capture.openings.interiorWallToRemoveSpoken', { row: 'Interior wall 2' })).toBe('Interior wall 2, will be removed');
  });

  describe('C4 in the capture review', () => {
    const consent = { type: 'CAPTURE', grantedAt: '2026-10-08', withdrawnAt: null, textVersion: 4 };
    beforeEach(async () => {
      await AsyncStorage.clear();
      discardCapture();
      useSession.setState({ status: 'authenticated', principal: { id: 'customer', role: 'END_USER', email: 'capture@test.local' } });
      (useMe as jest.Mock).mockReturnValue({ data: { role: 'END_USER', entitlements: { captureEnabled: true }, consents: [consent] }, isPending: false, isError: false });
    });

    it('a wall row highlights its wall and an opening row its opening on the plan; a second tap clears it', async () => {
      const partition = wallFrom('partition', [0, 2], 0, 2.5);
      reviewCapture(scan([partition, wallFrom('plain', [4, 0], -Math.PI / 2, 1.5)], [['doors', on('door', partition, 1.5)]]), true, 'Plain');
      const screen = await wrap(<CaptureReview />);
      expect(screen.getByTestId('capture-review-interior-wall-1').props.children).toMatch(/^İ1 · 2,\d\d m · 10 cm · 1 açıklık$/);
      expect(screen.getByTestId('capture-review-interior-wall-2').props.children).toMatch(/^İ2 · 1,\d\d m · 10 cm · açıklık yok$/);
      expect(plan().highlightStructureId).toBeUndefined();
      await fireEvent.press(screen.getByTestId('capture-review-interior-wall-row-2'));
      expect(plan().highlightStructureId).toBe('w-1');
      await fireEvent.press(screen.getByTestId('capture-interior-opening-row-0'));
      expect(plan().highlightStructureId).toBeUndefined();
      const openingId = plan().structureOpenings![0]!.id;
      expect(plan().highlightStructureOpeningId).toBe(openingId);
      await fireEvent.press(screen.getByTestId('capture-interior-opening-row-0'));
      expect(plan().highlightStructureOpeningId).toBeUndefined();
      useCaptureStore.setState({ input: null });
    });

    it('R7: a plain wall an outer door now runs into is marked in the list and the notice is a polite live region', async () => {
      reviewCapture(scan([wallFrom('plain', [0, 2], 0, 2.5)], []), true, 'Plain');
      const screen = await wrap(<CaptureReview />);
      expect(screen.getByTestId('capture-review-interior-wall-1').props.children).toMatch(/^İ1 · 2,\d\d m · 10 cm · açıklık yok$/);
      const input = useCaptureStore.getState().input!;
      const west = wallsOf(input.floorPolygon).find((w) => w.start[0] === 0 && w.end[0] === 0)!;
      const door: CaptureRoomInput['openings'][number] = {
        type: 'DOOR', wallIndex: west.index, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE', offset: Math.abs(2 - west.start[1]) - 0.45,
      };
      await act(() => { useCaptureStore.setState({ input: { ...input, openings: [door] }, openingEdited: [true], meta: { objects: [], openings: [{}] } }); });
      expect(screen.getByTestId('capture-review-interior-wall-1').props.children).toMatch(/ · kaldırılacak$/);
      const notice = screen.getByTestId('capture-interior-walls-removed');
      expect(notice.props.children).toBe('1 iç duvar kapı/pencere ile çakıştığı için kaldırıldı.');
      expect(notice.props.accessibilityLiveRegion).toBe('polite');
      expect(screen.getByTestId('capture-save').props.accessibilityState.disabled).toBe(false);
      useCaptureStore.setState({ input: null });
    });
  });

  describe('the home openings sheet keeps every wall (R7 is the fresh-scan gate only)', () => {
    const bottom = wallsOf(ensureCounterClockwise(room43)).find((w) => Math.abs(w.start[1]) < 1e-9 && Math.abs(w.end[1]) < 1e-9)!;
    /** A door on the 4 × 3 room's z = 0 wall, from x = 1.5 to 2.4. */
    const bottomDoor = { id: 'door', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: bottom.start[0] < bottom.end[0] ? 1.5 : 4 - 2.4, swing: 'NONE', wallIndex: bottom.index };
    /** A plain wall square to that wall, its foot at x. */
    const footAt = (x: number) => wall({ id: 'plain', x, z: 0.8, width: 1.5, depth: 0.1, rotationY: Math.PI / 2 });
    const wardrobe = { ...object({ id: 'wr', category: 'storage.wardrobe', width: 1, depth: 0.3, position: { x: 1, y: 0, z: 2 } }), visible: true, userCorrected: false };
    const open = async (structures: RoomStructure[]) => {
      const room = { id: 'r-box', name: 'Oda', updatedAt: '2026-11-01T10:00:00.000Z',
        document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: room43, ceilingHeight: 2.7, openings: [bottomDoor], structures, structureOpenings: [],
          capturedObjects: [wardrobe] } };
      jest.mocked(fetchReviewRoom).mockResolvedValue(room as never);
      jest.mocked(saveRoomOpenings).mockResolvedValue(room as never);
      const screen = await wrap(<HomeRoomOpenings homeId="home-1" roomId="r-box" roomName="Oda" connectedIds={[]} disabled={false} onClose={jest.fn()} />);
      await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
      return screen;
    };

    it('a plain wall in a door\'s way blocks Save at the opening; nothing is left out silently', async () => {
      expect(validateOpeningsAgainstStructures(room43, [bottomDoor as never], [footAt(1.95)], 2.5)).not.toEqual([]);
      const screen = await open([footAt(1.95)]);
      expect(screen.getAllByText(i18n.t('capture.openings.reasons.STRUCTURE')).length).toBeGreaterThan(0);
      expect(screen.queryByTestId('home-openings-interior-walls-removed')).toBeNull();
      // Even with another change in the draft, Save stays blocked.
      await fireEvent.press(screen.getByTestId('capture-wall-object-row-wr'));
      await fireEvent.press(screen.getByTestId('capture-wall-object-convert-wr'));
      expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
    });

    it('a plain wall clear of the door stays in the PATCH next to a new wall', async () => {
      expect(validateOpeningsAgainstStructures(room43, [bottomDoor as never], [footAt(3.2)], 2.5)).toEqual([]);
      const screen = await open([footAt(3.2)]);
      expect(screen.queryByText(i18n.t('capture.openings.reasons.STRUCTURE'))).toBeNull();
      expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByTestId('capture-wall-object-row-wr'));
      await fireEvent.press(screen.getByTestId('capture-wall-object-convert-wr'));
      expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(false);
      await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
      const extra = jest.mocked(saveRoomOpenings).mock.calls.at(-1)![4]!;
      expect(extra.structures!.map((structure) => structure.id)).toEqual(['plain', expect.any(String)]);
      expect(extra.structureOpenings).toEqual([]);
    });
  });
});
