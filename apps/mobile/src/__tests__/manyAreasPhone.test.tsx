import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { RoomStructure, StructureOpening, Vec2 } from '@keyif/scene-schema';
import { fetchReviewRoom, saveRoomOpenings } from '../capture/homeCapture.api';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { changeCapturedObjectType } from '../rooms/rooms.api';
import salon from '../capture/__fixtures__/field/salon-interior-walls-2026-11-01.json';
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
jest.mock('../rooms/FloorPlanCanvas', () => ({ ...jest.requireActual('../rooms/FloorPlanCanvas'), FloorPlanCanvas: jest.fn(() => null) }));
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});

const fixture = salon as unknown as {
  floorPolygon: Vec2[]; ceilingHeight: number; openings: { id: string }[]; structures: RoomStructure[]; structureOpenings: StructureOpening[];
};
const hidden = { id: 'bh', category: 'structure.bulkhead', rawCategory: 'storage', width: 1, depth: 0.4, height: 0.3,
  position: { x: 7, y: fixture.ceilingHeight - 0.3, z: 1 }, rotationY: 0, visible: false, userCorrected: false };
const linked = { id: 'c1', x: 6.5, z: 0.8, width: 1, depth: 0.4, elevation: 0.3, groupId: 'g1', preset: { kind: 'ring', params: { n: 2 } } };
const ring = { id: 'c2', x: 1, z: 1, width: 3, depth: 3, elevation: 0.2, polygon: [[1, 1], [4, 1], [4, 4], [1, 4]], holes: [[[2, 2], [3, 2], [3, 3], [2, 3]]],
  transition: { kind: 'CHAMFER', run: 0.1 } };
const band = { id: 'c3', x: 0, z: 5, width: 4, depth: 1, elevation: 0.15, polygon: [[0, 5], [4, 5], [4, 6], [0, 6]],
  bandSplit: { first: { a: [0, 5], b: [4, 5], side: -1 }, second: { a: [0, 6], b: [4, 6], side: 1 } }, groupId: 'g2' };
const raised = [
  { id: 'r1', x: 0, z: 0, width: 1, depth: 1, elevation: 0.1 },
  { id: 'r2', x: 2, z: 0, width: 2, depth: 2, elevation: 0.2, polygon: [[2, 0], [4, 0], [4, 2], [2, 2]], holes: [[[2.5, 0.5], [3, 0.5], [3, 1], [2.5, 1]]] },
];
const detail = (ceilingAreas: unknown[], updatedAt = '2026-11-14T10:00:00.000Z') => ({
  id: 'r-salon', name: 'Salon', updatedAt,
  document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ...fixture, capturedObjects: [hidden], ceilingAreas, raisedAreas: raised },
});
const open = async (room: { id: string; name: string; updatedAt: string; document: unknown } = detail([linked, ring, band])) => {
  jest.mocked(fetchReviewRoom).mockResolvedValue(room as never);
  jest.mocked(saveRoomOpenings).mockResolvedValue(room as never);
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    <HomeRoomOpenings homeId="home-1" roomId={room.id} roomName="Salon" connectedIds={[]} disabled={false} onClose={jest.fn()} />
  </SafeAreaProvider>);
  await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
  return screen;
};
const plan = () => jest.mocked(FloorPlanCanvas).mock.calls.filter((call) => !('offsetDimension' in call[0]) && !call[0].onFreePoint).at(-1)![0];

describe('LV-8a step 4: the openings sheet works per ceiling area', () => {
  it('three areas: a count line, a cabinet button only on the area linked to a hidden bulkhead', async () => {
    const screen = await open();
    expect(screen.getByTestId('home-openings-ceiling-area-count').props.children).toBe('Tavan: 3 alçak alan');
    expect(screen.getByTestId('home-openings-ceiling-area-cabinet-c1')).toBeTruthy();
    expect(screen.queryByTestId('home-openings-ceiling-area-cabinet-c2')).toBeNull();
    expect(screen.queryByTestId('home-openings-ceiling-area-cabinet-c3')).toBeNull();
    expect(screen.getByTestId('home-openings-ceiling-area-row-c2')).toBeTruthy();
    // Every area reaches the plan; a selected row highlights only its own area.
    expect(plan().ceilingAreas!.map((a) => a.id)).toEqual(['c1', 'c2', 'c3']);
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-row-c3'));
    expect(plan().highlightCeilingAreaId).toBe('c3');
    expect(plan().document.raisedAreas).toEqual(raised);
  });

  it('"Bu bir dolap" removes only its area; the PATCH carries the full rest unchanged with shapes 2 and the base', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-cabinet-c1'));
    expect(plan().ceilingAreas!.map((a) => a.id)).toEqual(['c2', 'c3']);
    jest.mocked(changeCapturedObjectType).mockResolvedValue(detail([ring, band], '2026-11-14T10:02:00.000Z') as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(detail([ring, band], '2026-11-14T10:01:00.000Z') as never);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const call = jest.mocked(saveRoomOpenings).mock.calls.at(-1)!;
    expect(call[3]).toBe('2026-11-14T10:00:00.000Z');
    // Full round trip: ring (holes, transition) and band (bandSplit, groupId) arrive exactly as stored.
    expect(call[4]).toEqual({ ceilingAreas: [ring, band], capturedObjectVisibility: [{ id: 'bh', visible: true }], shapes: 2 });
    expect(changeCapturedObjectType).toHaveBeenCalledWith('r-salon', 'bh', 'kitchen.wall_cabinet');
  });

  it('removing one of several areas never sends []; undo makes nothing to save', async () => {
    const screen = await open();
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-cabinet-c1'));
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-undo-c1'));
    expect(plan().ceilingAreas).toHaveLength(3);
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
  });

  it('a room with one area sends exactly as before: no marker', async () => {
    const screen = await open(detail([{ id: 'c1', x: 6.5, z: 0.8, width: 1, depth: 0.4, elevation: 0.3 }]));
    await fireEvent.press(screen.getByTestId('home-openings-ceiling-area-cabinet'));
    jest.mocked(changeCapturedObjectType).mockResolvedValue(detail([]) as never);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const extra = jest.mocked(saveRoomOpenings).mock.calls.at(-1)![4];
    expect(extra).toEqual({ ceilingAreas: [], capturedObjectVisibility: [{ id: 'bh', visible: true }] });
    expect(extra).not.toHaveProperty('shapes');
  });
});

describe('LV-8a step 4: shared and several linked objects', () => {
  const twin = { ...linked, id: 'c1b', groupId: undefined, preset: undefined };
  const hidden2 = { ...hidden, id: 'bh2', position: { x: 2, y: fixture.ceilingHeight - 0.3, z: 3 } };
  const second = { id: 'c4', x: 1.5, z: 2.8, width: 1, depth: 0.4, elevation: 0.3 };
  const withObjects = (areas: unknown[], objects: unknown[], updatedAt = '2026-11-14T10:00:00.000Z') => {
    const room = detail(areas, updatedAt);
    return { ...room, document: { ...room.document, capturedObjects: objects } };
  };
  const press = (screen: Awaited<ReturnType<typeof open>>, id: string) => fireEvent.press(screen.getByTestId(id));
  const objectIds = () => plan().objects!.map((o: { id: string }) => o.id);

  it('removing ALL areas of a multi-area room sends [] WITH the marker; two areas of one object retype it once', async () => {
    const screen = await open(withObjects([linked, twin], [hidden]));
    await press(screen, 'home-openings-ceiling-area-cabinet-c1');
    await press(screen, 'home-openings-ceiling-area-cabinet-c1b');
    expect(plan().ceilingAreas).toEqual([]);
    // The object stays shown while any removed area links to it, so undoing one area does not hide it.
    await press(screen, 'home-openings-ceiling-area-undo-c1');
    expect(objectIds()).toContain('bh');
    await press(screen, 'home-openings-ceiling-area-cabinet-c1');
    // The status names the area it speaks about.
    expect(screen.getByTestId('home-openings-ceiling-area-status').props.children).toContain('1,00 × 0,40 m');
    jest.mocked(changeCapturedObjectType).mockResolvedValue(detail([]) as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(detail([], '2026-11-14T10:01:00.000Z') as never);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(jest.mocked(saveRoomOpenings).mock.calls.at(-1)![4]).toEqual({ ceilingAreas: [], capturedObjectVisibility: [{ id: 'bh', visible: true }], shapes: 2 });
    expect(changeCapturedObjectType).toHaveBeenCalledTimes(1);
  });

  it('undoing the only removed area of a shared object hides it again', async () => {
    const screen = await open(withObjects([linked, twin], [hidden]));
    await press(screen, 'home-openings-ceiling-area-cabinet-c1');
    await press(screen, 'home-openings-ceiling-area-undo-c1');
    expect(objectIds()).not.toContain('bh');
  });

  it('several objects are retyped in turn; a failure midway reloads the room (the earlier retype moved updatedAt)', async () => {
    const room = withObjects([linked, second], [hidden, hidden2]);
    const screen = await open(room);
    await press(screen, 'home-openings-ceiling-area-cabinet-c1');
    await press(screen, 'home-openings-ceiling-area-cabinet-c4');
    jest.mocked(saveRoomOpenings).mockResolvedValue(withObjects([], [hidden, hidden2], '2026-11-14T10:01:00.000Z') as never);
    jest.mocked(changeCapturedObjectType).mockResolvedValueOnce(withObjects([], [hidden, hidden2], '2026-11-14T10:02:00.000Z') as never)
      .mockRejectedValueOnce(new Error('offline'));
    jest.mocked(fetchReviewRoom).mockResolvedValue(withObjects([], [hidden, hidden2], '2026-11-14T10:03:00.000Z') as never);
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(changeCapturedObjectType).toHaveBeenCalledTimes(2);
    expect(fetchReviewRoom).toHaveBeenCalledTimes(2); // the initial load and the reload after the failure
    expect(screen.getByTestId('capture-openings-status').props.children).toContain('Eşya geri geldi ama türü değiştirilemedi');
  });
});

describe('LV-8a step 4: the plan draws rings', () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- jest.requireActual / lazy require after the module mocks
  const real = jest.requireActual('../rooms/FloorPlanCanvas') as typeof import('../rooms/FloorPlanCanvas');
  const subpaths = (d: string) => (d.match(/M/g) ?? []).length;
  it('raised and ceiling areas with holes are even-odd paths with two rings; areas without holes stay polygons', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.requireActual / lazy require after the module mocks
    const { roomDocument, rectangle } = require('../rooms/configurator');
    const document = roomDocument(rectangle(6, 7), 2.7, []);
    const screen = await render(<real.FloorPlanCanvas document={document} raisedAreas={raised as never} ceilingAreas={[ring, band] as never} />);
    const r2 = screen.getByTestId('raised-footprint-r2');
    expect(r2.props.fillRule).toBe(0); // react-native-svg maps 'evenodd' to 0 ('nonzero' is 1)
    expect(subpaths(r2.props.d)).toBe(2);
    expect(screen.getByTestId('raised-footprint-r1').props.d).toBeDefined();
    const c2 = screen.getByTestId('ceiling-footprint-c2');
    expect(c2.props.fillRule).toBe(0);
    expect(subpaths(c2.props.d)).toBe(2);
    expect(subpaths(screen.getByTestId('ceiling-footprint-c3').props.d)).toBe(1);
  });
  it('the label of a ring stays outside its hole', () => {
    const outline: Vec2[] = [[0, 0], [4, 0], [4, 4], [0, 4]];
    const hole: Vec2[] = [[1, 1], [3, 1], [3, 3], [1, 3]];
    const [x, z] = real.regionLabelPoint(outline, [hole]);
    expect(x > 1 && x < 3 && z > 1 && z < 3).toBe(false);
  });
  it('a 64-area plan renders every ceiling and raised area', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.requireActual / lazy require after the module mocks
    const { roomDocument, rectangle } = require('../rooms/configurator');
    const document = roomDocument(rectangle(20, 20), 2.7, []);
    const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => {
      const x = (i % 8) * 2, z = Math.floor(i / 8) * 2;
      return { id: `${prefix}${i}`, x, z, width: 1, depth: 1, elevation: 0.1, polygon: [[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]],
        holes: [[[x + 0.3, z + 0.3], [x + 0.6, z + 0.3], [x + 0.6, z + 0.6], [x + 0.3, z + 0.6]]] };
    });
    const screen = await render(<real.FloorPlanCanvas document={document} raisedAreas={many(32, 'r') as never} ceilingAreas={many(64, 'c') as never} />);
    expect(screen.getByTestId('ceiling-footprint-c63')).toBeTruthy();
    expect(screen.getByTestId('raised-footprint-r31')).toBeTruthy();
  });
});
