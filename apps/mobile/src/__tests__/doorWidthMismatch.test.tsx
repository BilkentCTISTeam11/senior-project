import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import { homeToSpace, rotateY } from '@keyif/scene-schema';
import HomeReview from '../app/rooms/home-review';
import { client, useMe } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { fetchReviewRoom, homeKey, saveRoomOpenings, useHome } from '../capture/homeCapture.api';
import type * as HomeCaptureApi from '../capture/homeCapture.api';
import { captureConnections, WIDTH_MISMATCH, type DoorSpace } from '../capture/homeDoors';
import { buildReviewModel, widthMismatches } from '../capture/homeReview';
import { SavedRoomOpenings } from '../capture/SavedRoomOpenings';
import { HomeRoomOpenings } from '../capture/HomeRoomOpenings';
import { useHomeCaptureStore, type HomeSessionView } from '../capture/homeUploader';
import { reconcileToSpan, type CapturedOpening } from '../capture/openingEdits';
import { openingReviewReasons } from '../capture/openingReview';
import { MAX_OPENINGS, rectangle } from '../rooms/configurator';
import i18n, { CAPTURE_CONSENT_TEXT_VERSION } from '../i18n';
import * as announcer from '../ui/announce';

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  Redirect: () => null,
  useLocalSearchParams: jest.fn(() => ({})),
}));
jest.mock('../api/client', () => ({ useMe: jest.fn(), client: { POST: jest.fn(), GET: jest.fn(), DELETE: jest.fn() } }));
jest.mock('../api/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn().mockResolvedValue(undefined), clear: jest.fn(), setQueryData: jest.fn(), fetchQuery: jest.fn(), getQueryData: jest.fn() },
}));
jest.mock('../rooms/rooms.api', () => ({ refreshRooms: jest.fn().mockResolvedValue(undefined), deleteRoom: jest.fn().mockResolvedValue(undefined), createDesign: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../capture/homeCapture.api', () => ({
  ...jest.requireActual('../capture/homeCapture.api'),
  useHome: jest.fn(() => ({ data: undefined })),
  fetchReviewRoom: jest.fn(),
  saveRoomOpenings: jest.fn(),
}));
jest.mock('../rooms/FloorPlanCanvas', () => ({ FloorPlanCanvas: jest.fn(() => null) }));
jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());
jest.mock('../capture/homeUploader', () => ({
  ...jest.requireActual('../capture/homeUploader'),
  scheduleHomeUpload: jest.fn().mockResolvedValue(undefined),
  updateHomeLedger: jest.fn().mockResolvedValue(undefined),
}));

let announceSpy: jest.SpyInstance;
beforeEach(async () => {
  jest.clearAllMocks();
  await i18n.changeLanguage('tr');
  useSession.setState({ status: 'authenticated', principal: { id: 'owner-1', email: 'o@test.local', role: 'END_USER' } });
  (useMe as jest.Mock).mockReturnValue({
    data: { role: 'END_USER', entitlements: { captureEnabled: true }, consents: [{ type: 'CAPTURE', grantedAt: '2026-10-08', withdrawnAt: null, textVersion: CAPTURE_CONSENT_TEXT_VERSION }] },
    isPending: false, isError: false, refetch: jest.fn(),
  });
  useHomeCaptureStore.setState({ sessions: {}, consent: {} });
  announceSpy = jest.spyOn(announcer, 'announce').mockImplementation(() => () => {});
});
afterEach(() => announceSpy.mockRestore());
afterAll(async () => { await i18n.changeLanguage('en'); });

/*
 * The field case of P3-2h §1 (home "yeşiltepe zemin", dev database, 2026-11-01): one doorway measured as a 1.37 m
 * OPENING from the living room and a 0.87 m DOOR from the corridor, linked as one DOOR connection.
 */
const LIVING_OPENING = { id: '2be0af68-03f0-468f-9517-0011aebcba72', type: 'OPENING', swing: 'NONE', width: 1.3678289651870728, height: 2.180000066757202,
  offset: 0.6943801388766255, wallIndex: 3, sillHeight: 0, captureConfidence: 'high' } as const;
const LIVING_DOOR = { id: 'd91e70e2-1436-4c73-b8bb-b27282304a25', type: 'DOOR', swing: 'NONE', width: 0.799318253993988, height: 2.3417270183563232,
  offset: 2.0491785352677474, wallIndex: 2, sillHeight: 0, captureConfidence: 'high' } as const;
const HALL_DOOR = { id: '20b8891b-18d8-4066-9f94-fce102a1b7d2', type: 'DOOR', swing: 'NONE', width: 0.869610071182251, height: 2.2172300815582275,
  offset: 0.8262671011894702, wallIndex: 1, sillHeight: 0, captureConfidence: 'medium' } as const;
const HALL_OTHERS = [
  { id: '9a5ad293-21c6-410e-bb91-875dbcbf1d32', type: 'DOOR', swing: 'NONE', width: 0.6877796649932861, height: 2.2623941898345947, offset: 1.6221989604340072, wallIndex: 0, sillHeight: 0, captureConfidence: 'medium' },
  { id: 'a2487a3c-aedb-48fe-b365-bd31f0a3d847', type: 'DOOR', swing: 'NONE', width: 0.6768887639045715, height: 2.275298595428467, offset: 0.17343078491309205, wallIndex: 2, sillHeight: 0, captureConfidence: 'high' },
] as const;
const LIVING_POLYGON: [number, number][] = [[0, 2.923], [0, 0], [6.564, 0], [6.564, 2.923]];
const HALL_POLYGON: [number, number][] = [[0, 2.464], [0, 0], [2.669, 0], [2.669, 2.464]];
const LIVING_PLACE = { x: -2.24563816865279, z: -5.405185855533111, rotationY: -0.6406182459324072, elevation: 0 };
const HALL_PLACE = { x: -0.9762349946862848, z: -0.6797742289755806, rotationY: -0.6301721581648607, elevation: -0.078 };

type Opening = { id: string; type: string; wallIndex: number; offset: number; width: number; height: number; sillHeight: number; swing: string; kind?: string; captureConfidence?: string };
const fieldHome = ({ living = [LIVING_OPENING, LIVING_DOOR] as readonly Opening[], hall = [HALL_DOOR, ...HALL_OTHERS] as readonly Opening[], stale = false } = {}) => ({
  id: 'home-1', name: 'yeşiltepe zemin', customName: null, createdAt: '', updatedAt: '',
  levels: [{ id: 'ground', name: 'Zemin kat', elevation: 0, sortOrder: 0 }],
  spaces: [
    { id: 'living', kind: 'ROOM', roomType: 'LIVING', levelId: 'ground', ...LIVING_PLACE,
      room: { id: 'r-living', name: 'Living room', ceilingHeight: 2.7225, floorPolygon: LIVING_POLYGON, openings: [...living], structureOpenings: [], structures: [], invalid: false } },
    { id: 'hall', kind: 'ROOM', roomType: 'HALL', levelId: 'ground', ...HALL_PLACE,
      room: { id: 'r-hall', name: 'Corridor / Hall 2', ceilingHeight: 3, floorPolygon: HALL_POLYGON, openings: [...hall], structureOpenings: [], structures: [], invalid: false } },
  ],
  connections: [{ id: 'c-door', kind: 'DOOR', source: 'CAPTURE', spaceAId: 'living', spaceBId: 'hall',
    openingAId: LIVING_OPENING.id, openingBId: HALL_DOOR.id, params: null, stale }],
});

/** Independent check: the hall door's ends taken to the living room's local frame, along wall 3 ((6.564, 2.923) → (0, 2.923)). */
function projectedHallDoor() {
  const ends = [HALL_DOOR.offset, HALL_DOOR.offset + HALL_DOOR.width].map((x) => {
    const [hx, hz] = rotateY([x, 0], HALL_PLACE.rotationY);
    const [lx] = homeToSpace(LIVING_PLACE, [hx + HALL_PLACE.x, hz + HALL_PLACE.z]);
    return 6.564 - lx;
  });
  return { offset: Math.min(...ends), width: Math.abs(ends[1]! - ends[0]!) };
}

describe('widthMismatches (P3-2h §3, §10 R4)', () => {
  it('the field case gives one mismatch on each side, with the side and the projected span', () => {
    const home = fieldHome();
    const fromLiving = widthMismatches(home as never, 'living', home.spaces[0]!.room.openings as never, new Set(['living', 'hall']));
    expect(fromLiving).toHaveLength(1);
    const expected = projectedHallDoor();
    expect(fromLiving[0]).toMatchObject({ connectionId: 'c-door', openingId: LIVING_OPENING.id, otherRoomName: 'Corridor / Hall 2', side: 'wide',
      mineWidth: LIVING_OPENING.width, otherWidth: HALL_DOOR.width, other: { type: 'DOOR', height: HALL_DOOR.height } });
    expect(Math.abs(fromLiving[0]!.otherSpan.offset - expected.offset)).toBeLessThan(0.01);
    expect(Math.abs(fromLiving[0]!.otherSpan.width - expected.width)).toBeLessThan(0.01);
    // The door lies inside the 1.37 m span. §1 estimated ≈ 0.13 / 0.37 m; the exact projection gives 0.17 / 0.33 m.
    const left = fromLiving[0]!.otherSpan.offset - LIVING_OPENING.offset;
    const right = LIVING_OPENING.offset + LIVING_OPENING.width - (fromLiving[0]!.otherSpan.offset + fromLiving[0]!.otherSpan.width);
    expect([left, right].map((value) => Math.round(value * 100) / 100).sort()).toEqual([0.17, 0.33]);

    const fromHall = widthMismatches(home as never, 'hall', home.spaces[1]!.room.openings as never);
    expect(fromHall).toHaveLength(1);
    expect(fromHall[0]).toMatchObject({ openingId: HALL_DOOR.id, otherRoomName: 'Living room', side: 'narrow', other: { type: 'OPENING' } });
    expect(Math.abs(fromHall[0]!.otherSpan.width - LIVING_OPENING.width)).toBeLessThan(0.01);
    // Millimetres.
    expect(fromHall[0]!.otherSpan.offset).toBe(Math.round(fromHall[0]!.otherSpan.offset * 1000) / 1000);
  });
  it('a 0.10 m difference, a stale link, an unplaced room and an edited draft give none', () => {
    const near = fieldHome({ hall: [{ ...HALL_DOOR, width: LIVING_OPENING.width - 0.1 }, ...HALL_OTHERS] });
    expect(WIDTH_MISMATCH).toBe(0.15);
    expect(widthMismatches(near as never, 'living', near.spaces[0]!.room.openings as never)).toEqual([]);
    const stale = fieldHome({ stale: true });
    expect(widthMismatches(stale as never, 'living', stale.spaces[0]!.room.openings as never)).toEqual([]);
    const home = fieldHome();
    expect(widthMismatches(home as never, 'living', home.spaces[0]!.room.openings as never, new Set(['living']))).toEqual([]);
    expect(widthMismatches(home as never, 'living', home.spaces[0]!.room.openings as never, new Set(['hall']))).toEqual([]);
    // The live draft: a narrowed opening clears it at once; an opening missing from the draft gives none.
    expect(widthMismatches(home as never, 'living', [{ ...LIVING_OPENING, width: 0.9 }] as never)).toEqual([]);
    expect(widthMismatches(home as never, 'living', [LIVING_DOOR] as never)).toEqual([]);
  });
  it('R4: an opening moved to a perpendicular wall, or to the far parallel wall, gives none', () => {
    const home = fieldHome();
    expect(widthMismatches(home as never, 'living', [{ ...LIVING_OPENING, wallIndex: 0, offset: 0.5 }] as never)).toEqual([]);
    expect(widthMismatches(home as never, 'living', [{ ...LIVING_OPENING, wallIndex: 1 }] as never)).toEqual([]);
  });
  it('buildReviewModel counts the mismatches on both rows; the row shows the text', async () => {
    const home = fieldHome();
    const SESSION = '6f1c2a10-1111-4222-8333-444455556666';
    const KEYS = ['0a6c1a3e-0000-4000-8000-000000000000', '1b6c1a3e-0000-4000-8000-000000000001'];
    const view: HomeSessionView = {
      ownerKey: 'owner-1', sessionId: SESSION, paused: null, retrying: false, running: false, skipped: 0,
      entry: { sessionId: SESSION, startedAt: '', homeName: 'Evim', end: { reason: 'finished', at: '' }, rooms: 2, pendingRooms: 0, removedRooms: 0, uploadedRooms: 2, layoutRevision: 1, hasLedger: true, active: false },
      session: { version: 1, sessionId: SESSION, startedAt: '', homeName: 'Evim', end: { reason: 'finished', at: '' } },
      layout: { version: 1, revision: 1, ok: true, datumY: 0, anchor: 0, stories: [{ story: 0, floorY: 0 }], rooms: [
        { index: 0, placement: { yaw: 0, x: 0, z: 0, floorY: 0 }, story: 0, rms: 0, estimated: false },
        { index: 1, placement: { yaw: 0, x: 0, z: 0, floorY: 0 }, story: 0, rms: 0, estimated: false },
      ] },
      ledger: { version: 1, sessionId: SESSION, homeId: 'home-1', homeName: 'Evim', layout: { sentRevision: 1, dirty: false }, rooms: {
        0: { captureKey: KEYS[0]!, state: 'saved', roomId: 'r-living', spaceId: 'living', chip: 'living' },
        1: { captureKey: KEYS[1]!, state: 'saved', roomId: 'r-hall', spaceId: 'hall', chip: null },
      } },
    } as never;
    const model = buildReviewModel(view, home as never, String);
    expect(model.levels[0]!.rooms.map((room) => [room.spaceId, room.widthMismatches])).toEqual([['living', 1], ['hall', 1]]);
    jest.mocked(useLocalSearchParams).mockReturnValue({ session: SESSION });
    jest.mocked(useHome).mockReturnValue({ data: home } as never);
    useHomeCaptureStore.setState({ sessions: { [SESSION]: view } });
    const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><HomeReview /></SafeAreaProvider>);
    expect(screen.getByTestId('home-review-width-mismatches-0').props.children).toBe('1 kapı iki odadan farklı genişlikte ölçüldü');
    const en = i18n.getFixedT('en');
    expect(en('capture.home.review.widthMismatches', { count: 1 })).toBe('1 door measured at different widths from the two rooms');
    expect(en('capture.home.review.widthMismatches', { count: 2 })).toBe('2 doors measured at different widths from the two rooms');
    jest.mocked(useHome).mockReset().mockReturnValue({ data: undefined } as never);
  });
});

describe('reconcileToSpan (P3-2h §5, §10 R1–R6)', () => {
  const polygon = rectangle(5, 4);
  const input = { floorPolygon: polygon, ceilingHeight: 2.7 };
  const opening = (patch: Partial<CapturedOpening & { id: string }> = {}): CapturedOpening & { id?: string } => ({
    id: 'x', type: 'OPENING', wallIndex: 0, offset: 1, width: 1.37, height: 2.18, sillHeight: 0, swing: 'NONE', captureConfidence: 'high', ...patch,
  });
  const door = { type: 'DOOR' as const, height: 2.22 };
  const ok = <T,>(result: T) => {
    if (!(result as { ok: boolean }).ok) throw new Error(`refused: ${JSON.stringify(result)}`);
    return result as Extract<T, { ok: true }>;
  };
  it('two remainders over 0.30 m become fixed glazing on both sides, in wall order', () => {
    const result = ok(reconcileToSpan(input, [opening({ width: 2 })], 0, { ...door, span: { offset: 1.5, width: 0.9 } }, 'glazing'));
    expect(result.openings.map((part) => [part.type, part.kind, part.offset, Number(part.width.toFixed(6))])).toEqual([
      ['WINDOW', 'FIXED_GLAZING', 1, 0.5], ['DOOR', 'DOOR', 1.5, 0.9], ['WINDOW', 'FIXED_GLAZING', 2.4, 0.6],
    ]);
    expect(result).toMatchObject({ from: 0, count: 3, glazing: 2, wallPieces: [], moved: false, countFallback: false });
    expect(result.openings[0]).toMatchObject({ height: 2.18, sillHeight: 0, swing: 'NONE' });
    expect(result.openings[0]).not.toHaveProperty('id');
    expect(result.openings[0]).not.toHaveProperty('captureConfidence');
  });
  it('the field case: 0.13 m becomes wall, 0.37 m fixed glazing; the parts tile the old span exactly', () => {
    const result = ok(reconcileToSpan(input, [opening()], 0, { ...door, span: { offset: 1.13, width: 0.87 } }, 'glazing'));
    expect(result.openings.map((part) => part.type)).toEqual(['DOOR', 'WINDOW']);
    expect(result.wallPieces).toEqual([0.13]);
    const [d, glass] = result.openings;
    expect(d).toMatchObject({ offset: 1.13, width: 0.87 });
    expect(glass!.offset).toBe(d!.offset + d!.width);
    expect(glass!.offset + glass!.width).toBeCloseTo(2.37, 12);
    // "Wall on the sides": no glazing, both pieces are wall; only the one under 0.30 m is named.
    const wall = ok(reconcileToSpan(input, [opening()], 0, { ...door, span: { offset: 1.13, width: 0.87 } }, 'wall'));
    expect(wall.openings).toHaveLength(1);
    expect(wall).toMatchObject({ glazing: 0, wallPieces: [0.13] });
  });
  it('an exact span adds nothing; a span reaching the wall end leaves one remainder', () => {
    expect(ok(reconcileToSpan(input, [opening()], 0, { ...door, span: { offset: 1, width: 1.37 } }, 'glazing'))).toMatchObject({ count: 1, glazing: 0, wallPieces: [] });
    const end = ok(reconcileToSpan(input, [opening({ offset: 3.5, width: 1.5 })], 0, { ...door, span: { offset: 4.1, width: 0.9 } }, 'glazing'));
    expect(end.openings.map((part) => [part.type, part.offset, Number(part.width.toFixed(6))])).toEqual([['WINDOW', 3.5, 0.6], ['DOOR', 4.1, 0.9]]);
  });
  it('R1/R2/R6: the id is kept, the type follows a DOOR, the kind is set explicitly, height from the other side', () => {
    const result = ok(reconcileToSpan(input, [opening({ kind: 'PASSAGE' })], 0, { ...door, span: { offset: 1.13, width: 0.87 } }, 'glazing'));
    expect(result.opening).toMatchObject({ id: 'x', type: 'DOOR', kind: 'DOOR', height: 2.22, sillHeight: 0, captureConfidence: 'high' });
    // A sliding door on the other side keeps its kind, and a hinged door here loses its swing (openingWithKind).
    expect(ok(reconcileToSpan(input, [opening({ type: 'DOOR', swing: 'INWARD_LEFT' })], 0, { ...door, kind: 'SLIDING_DOOR', span: { offset: 1.13, width: 0.87 } }, 'wall')).opening)
      .toMatchObject({ kind: 'SLIDING_DOOR', swing: 'NONE', type: 'DOOR' });
    // DOOR wide / OPENING narrow: never becomes OPENING (breaksConnection).
    const kept = ok(reconcileToSpan(input, [opening({ type: 'DOOR', swing: 'INWARD_LEFT' })], 0,
      { type: 'OPENING', kind: 'PASSAGE', height: 2.5, span: { offset: 1.13, width: 0.87 } }, 'glazing'));
    expect(kept.opening).toMatchObject({ id: 'x', type: 'DOOR', kind: 'DOOR', swing: 'INWARD_LEFT', height: 2.5 });
    // The reconciled door needs no review (explicit kind), even next to its glazing.
    expect(openingReviewReasons(result.openings)[result.openings.indexOf(result.opening)]).toEqual([]);
  });
  it('R2 (owner decision): an OPENING / PASSAGE on the other side keeps this side\'s own kind; a DOOR there sets it', () => {
    const sliding = opening({ type: 'DOOR', kind: 'SLIDING_DOOR', width: 0.87 });
    const passage = { type: 'OPENING' as const, kind: 'PASSAGE' as const, height: 2.18, span: { offset: 0.8, width: 1.37 } };
    expect(ok(reconcileToSpan(input, [sliding], 0, passage)).opening).toMatchObject({ type: 'DOOR', kind: 'SLIDING_DOOR', swing: 'NONE' });
    expect(ok(reconcileToSpan(input, [sliding], 0, { ...passage, type: 'DOOR', kind: null })).opening).toMatchObject({ type: 'DOOR', kind: 'DOOR' });
  });
  it('millimetres: a raw 0.2996 m remainder is judged and stored as rounded; the parts tile exactly', () => {
    // Old outer edges rounded inwards (1.0004 → 1.001, 2.4004 → 2.4): 0.299 m and 0.2 m are wall, no RANGE refusal.
    const off = ok(reconcileToSpan(input, [opening({ offset: 1.0004, width: 1.4 })], 0, { ...door, span: { offset: 1.3, width: 0.9 } }, 'glazing'));
    expect(off).toMatchObject({ glazing: 0, wallPieces: [0.299, 0.2] });
    // The door edge rounds 1.2996 → 1.3: the 0.30 m piece is glazing, stored as exactly 0.3.
    const on = ok(reconcileToSpan(input, [opening({ offset: 1, width: 1.4 })], 0, { ...door, span: { offset: 1.2996, width: 0.9 } }, 'glazing'));
    expect(on.openings.map((part) => [part.type, part.offset, part.width])).toEqual([['WINDOW', 1, 0.3], ['DOOR', 1.3, 0.9]]);
    expect(on.wallPieces).toEqual([0.2]);
    for (const part of on.openings) for (const value of [part.offset, part.width]) expect(value).toBe(Math.round(value * 1000) / 1000);
  });
  it('R3: a projection sticking out of the old span is shifted inside it', () => {
    const result = ok(reconcileToSpan(input, [opening()], 0, { ...door, span: { offset: 0.9, width: 0.87 } }, 'glazing'));
    expect(result.opening).toMatchObject({ offset: 1, width: 0.87 });
    expect(result).toMatchObject({ moved: true, glazing: 1, wallPieces: [] });
    // The narrow side takes the other span as is.
    const narrow = ok(reconcileToSpan(input, [opening({ type: 'DOOR', width: 0.87 })], 0, { type: 'OPENING', height: 2.18, span: { offset: 0.8, width: 1.37 } }));
    expect(narrow.opening).toMatchObject({ id: 'x', type: 'DOOR', kind: 'DOOR', offset: 0.8, width: 1.37 });
    expect(narrow).toMatchObject({ count: 1, moved: false });
  });
  it('R5: glazing past MAX_OPENINGS falls back to wall; FIT and OVERLAP are refused', () => {
    // 18 small windows on walls 1–3, plus the opening: 19. Two glazing parts would make 21, one makes 20.
    const others = Array.from({ length: MAX_OPENINGS - 2 }, (_, i): CapturedOpening => ({
      type: 'WINDOW', wallIndex: 1 + (i % 3), offset: 0.1 + Math.floor(i / 3) * 0.5, width: 0.3, height: 1, sillHeight: 1, swing: 'NONE',
    }));
    const full = ok(reconcileToSpan(input, [opening({ width: 2 }), ...others], 0, { ...door, span: { offset: 1.5, width: 0.9 } }, 'glazing'));
    expect(full).toMatchObject({ countFallback: true, glazing: 0, count: 1, wallPieces: [] });
    expect(full.openings).toHaveLength(MAX_OPENINGS - 1);
    const one = ok(reconcileToSpan(input, [opening(), ...others], 0, { ...door, span: { offset: 1.13, width: 0.87 } }, 'glazing'));
    expect(one).toMatchObject({ countFallback: false, glazing: 1 });
    const neighbour: CapturedOpening = { type: 'WINDOW', wallIndex: 0, offset: 2.5, width: 1, height: 1, sillHeight: 1, swing: 'NONE' };
    expect(reconcileToSpan(input, [opening({ type: 'DOOR', width: 0.87 }), neighbour], 0, { type: 'OPENING', height: 2.18, span: { offset: 1.5, width: 1.37 } }))
      .toEqual({ ok: false, reason: 'OVERLAP' });
    expect(reconcileToSpan(input, [opening({ type: 'DOOR', width: 0.87 })], 0, { type: 'OPENING', height: 2.18, span: { offset: 0, width: 5.5 } }))
      .toEqual({ ok: false, reason: 'FIT' });
  });
  it('R7: the reconciled pair still links the same ids (server-shaped spaces) and the glazing is never paired', () => {
    const home = fieldHome();
    const mismatch = widthMismatches(home as never, 'living', home.spaces[0]!.room.openings as never)[0]!;
    const living = [...home.spaces[0]!.room.openings] as (CapturedOpening & { id?: string })[];
    const result = ok(reconcileToSpan({ floorPolygon: LIVING_POLYGON, ceilingHeight: 2.7225 }, living, 0, { span: mismatch.otherSpan, ...mismatch.other }, 'glazing'));
    expect(result.glazing).toBe(1);
    const spaces: DoorSpace[] = [
      { captureKey: 'living', kind: 'ROOM', levelElevation: 0, floorY: 0, placement: LIVING_PLACE, polygon: LIVING_POLYGON,
        openings: result.openings.map((part, i) => ({ id: part.id ?? `new-${i}`, type: part.type, wallIndex: part.wallIndex, offset: part.offset, width: part.width })) },
      { captureKey: 'hall', kind: 'ROOM', levelElevation: 0, floorY: HALL_PLACE.elevation, placement: HALL_PLACE, polygon: HALL_POLYGON,
        openings: [HALL_DOOR, ...HALL_OTHERS].map(({ id, type, wallIndex, offset, width }) => ({ id, type, wallIndex, offset, width })) },
    ];
    expect(captureConnections(spaces)).toEqual([
      { kind: 'DOOR', a: { captureKey: 'living', openingId: LIVING_OPENING.id }, b: { captureKey: 'hall', openingId: HALL_DOOR.id } },
    ]);
  });
});

describe('P3-2h §7 step 3: the other room after Save', () => {
  it('saveRoomOpenings invalidates the home query (afterHomeEdit), so the sheet gets the saved home', async () => {
    const actual = jest.requireActual<typeof HomeCaptureApi>('../capture/homeCapture.api');
    const patch = jest.fn().mockResolvedValue({ data: { id: 'r-living' }, response: { ok: true, status: 200 } });
    Object.assign(client, { PATCH: patch });
    await actual.saveRoomOpenings('home-1', 'r-living', [], '2026-11-01T10:00:00.000Z');
    expect(patch).toHaveBeenCalled();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: homeKey('home-1') });
  });
  it('with the living room saved reconciled, the corridor has no mismatch and both rows count 0', () => {
    const home = fieldHome();
    const mismatch = widthMismatches(home as never, 'living', home.spaces[0]!.room.openings as never)[0]!;
    const result = reconcileToSpan({ floorPolygon: LIVING_POLYGON, ceilingHeight: 2.7225 }, [...home.spaces[0]!.room.openings] as CapturedOpening[], 0,
      { span: mismatch.otherSpan, ...mismatch.other }, 'glazing');
    if (!result.ok) throw new Error('refused');
    const saved = fieldHome({ living: result.openings.map((part, i) => ({ ...part, id: (part as { id?: string }).id ?? `new-${i}`, sillHeight: part.sillHeight ?? 0, swing: part.swing ?? 'NONE' })) as Opening[] });
    expect(widthMismatches(saved as never, 'hall', saved.spaces[1]!.room.openings as never)).toEqual([]);
    expect(widthMismatches(saved as never, 'living', saved.spaces[0]!.room.openings as never)).toEqual([]);
  });
});

describe('the "Açıklıklar" sheet: width mismatch cards (P3-2h §4)', () => {
  const wrapSheet = (element: ReactElement) => render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{element}</SafeAreaProvider>,
  );
  const roomDetail = (id: string, polygon: [number, number][], ceilingHeight: number, openings: readonly unknown[]) => ({
    id, name: id, updatedAt: '2026-11-01T10:00:00.000Z',
    document: { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: polygon, ceilingHeight, openings, capturedObjects: [] },
  });
  const open = async (space: 'living' | 'hall', disabled = false, hallExtra: readonly Opening[] = []) => {
    const home = fieldHome();
    const detail = space === 'living' ? roomDetail('r-living', LIVING_POLYGON, 2.7225, [LIVING_OPENING, LIVING_DOOR])
      : roomDetail('r-hall', HALL_POLYGON, 3, [HALL_DOOR, ...HALL_OTHERS, ...hallExtra]);
    jest.mocked(fetchReviewRoom).mockResolvedValue(detail as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(detail as never);
    const screen = await wrapSheet(<HomeRoomOpenings homeId="home-1" roomId={detail.id} roomName={space} home={home as never} spaceId={space}
      placedSpaceIds={new Set(['living', 'hall'])} connectedIds={[space === 'living' ? LIVING_OPENING.id : HALL_DOOR.id]} disabled={disabled} onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    return screen;
  };
  const openSaved = async (width: number, otherWidth: number, placed = true, otherPlaced = true) => {
    const living = [{ ...LIVING_OPENING, width }, LIVING_DOOR];
    const home = fieldHome({ living, hall: [{ ...HALL_DOOR, width: otherWidth }, ...HALL_OTHERS] });
    jest.mocked(useHome).mockReturnValue({ data: {
      ...home, spaces: home.spaces.map(s => ({ ...s, placed: s.id === 'living' ? placed : otherPlaced })),
    } } as never);
    const detail = roomDetail('r-living', LIVING_POLYGON, 2.7225, living);
    jest.mocked(fetchReviewRoom).mockResolvedValue(detail as never);
    jest.mocked(saveRoomOpenings).mockResolvedValue(detail as never);
    const screen = await wrapSheet(<SavedRoomOpenings homeId="home-1" roomId="r-living" roomName="Living room" spaceId="living" onClose={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('capture-openings')).toBeTruthy());
    return screen;
  };

  it('asks in My Rooms and saves the linked width on the existing door', async () => {
    const screen = await openSaved(LIVING_OPENING.width, HALL_DOOR.width);
    expect(screen.getByText(/Hangisi doğru/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-openings-width-mismatch-wall-0'));
    await fireEvent.press(screen.getByTestId('home-openings-save'));
    expect(saveRoomOpenings).toHaveBeenCalledWith('home-1', 'r-living',
      expect.arrayContaining([expect.objectContaining({ id: LIVING_OPENING.id, width: expect.closeTo(HALL_DOOR.width, 2) })]),
      expect.any(String));
  });

  it.each([
    [1.05, 0.9, true, true], [1, 0.9, true, true], [1.3, 0.9, false, true], [1.3, 0.9, true, false],
  ] as const)('skips small differences or unplaced rooms (%s, %s, %s, %s)', async (width, other, placed, otherPlaced) => {
    const screen = await openSaved(width, other, placed, otherPlaced);
    expect(screen.queryByTestId('home-openings-width-mismatch-0')).toBeNull();
  });

  const disabledOf = (screen: Awaited<ReturnType<typeof open>>, testID: string) => screen.getByTestId(testID).props.accessibilityState.disabled;

  it('wide side: the card, "Dar olan doğru, yanları cam", the status, and Save with the kept id and new glazing', async () => {
    const screen = await open('living');
    expect(screen.getByTestId('home-openings-width-mismatch-0')).toBeTruthy();
    expect(screen.getByTestId('home-openings-width-mismatch-text-0').props.children).toBe('Bu kapı Corridor / Hall 2 tarafında 0,87 m, burada 1,37 m ölçüldü. Hangisi doğru?');
    expect(screen.getByTestId('home-openings-width-mismatch-note-0').props.children).toBe('Genişi doğruysa Corridor / Hall 2 odasını aç ve orada genişlet');
    expect(screen.queryByTestId('home-openings-width-mismatch-wide-0')).toBeNull();
    expect(announceSpy.mock.calls.some(([text]) => String(text).includes('Hangisi doğru?'))).toBe(true);
    await fireEvent.press(screen.getByTestId('home-openings-width-mismatch-glazing-0'));
    expect(screen.queryByTestId('home-openings-width-mismatch-0')).toBeNull();
    expect(screen.getByTestId('capture-openings-status').props.children).toBe("Kapı 0,87 m yapıldı, 1 sabit cam eklendi. 17 cm'lik parça duvar sayıldı.");
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const body = jest.mocked(saveRoomOpenings).mock.calls.at(-1)![2];
    expect(body).toHaveLength(3);
    const doorPart = body.find((part) => part.id === LIVING_OPENING.id)!;
    expect(doorPart).toMatchObject({ type: 'DOOR', kind: 'DOOR', wallIndex: 3, sillHeight: 0, height: 2.217 });
    expect(Math.abs(doorPart.width - HALL_DOOR.width)).toBeLessThan(0.002);
    const glass = body.find((part) => !part.id)!;
    expect(glass).toMatchObject({ type: 'WINDOW', kind: 'FIXED_GLAZING', wallIndex: 3, sillHeight: 0, height: LIVING_OPENING.height });
    expect(Math.round(glass.width * 100) / 100).toBe(0.33);
    expect(body.find((part) => part.id === LIVING_DOOR.id)).toMatchObject({ width: LIVING_DOOR.width });
    expect(body.some((part) => 'captureConfidence' in part)).toBe(false);
  });
  it('wide side: "yanları duvar" adds no glazing', async () => {
    const screen = await open('living');
    await fireEvent.press(screen.getByTestId('home-openings-width-mismatch-wall-0'));
    expect(screen.queryByTestId('home-openings-width-mismatch-0')).toBeNull();
    expect(screen.getByTestId('capture-openings-status').props.children).toBe("Kapı 0,87 m yapıldı. 17 cm'lik parça duvar sayıldı.");
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    expect(jest.mocked(saveRoomOpenings).mock.calls.at(-1)![2]).toHaveLength(2);
  });
  it('narrow side: "Geniş olan doğru" takes the wide span, keeping the id and type', async () => {
    const screen = await open('hall');
    expect(screen.getByTestId('home-openings-width-mismatch-text-0').props.children).toBe('Bu kapı Living room tarafında 1,37 m, burada 0,87 m ölçüldü. Hangisi doğru?');
    expect(screen.getByTestId('home-openings-width-mismatch-note-0').props.children).toBe('Dar olan doğruysa Living room odasını aç ve orada daralt');
    expect(screen.queryByTestId('home-openings-width-mismatch-glazing-0')).toBeNull();
    await fireEvent.press(screen.getByTestId('home-openings-width-mismatch-wide-0'));
    expect(screen.queryByTestId('home-openings-width-mismatch-0')).toBeNull();
    expect(screen.getByTestId('capture-openings-status').props.children).toBe('Kapı 1,37 m yapıldı.');
    await act(async () => { await fireEvent.press(screen.getByTestId('home-openings-save')); });
    const body = jest.mocked(saveRoomOpenings).mock.calls.at(-1)![2];
    expect(body).toHaveLength(3);
    expect(body[0]).toMatchObject({ id: HALL_DOOR.id, type: 'DOOR', kind: 'DOOR', wallIndex: 1 });
    expect(Math.abs(body[0]!.width - LIVING_OPENING.width)).toBeLessThan(0.002);
  });
  it('R5: a blocking result is refused with the reason; the draft and the card stay', async () => {
    const window = { id: 'w-hall', type: 'WINDOW', wallIndex: 1, offset: 1.75, width: 0.5, height: 1, sillHeight: 1, swing: 'NONE' };
    const screen = await open('hall', false, [window]);
    await fireEvent.press(screen.getByTestId('home-openings-width-mismatch-wide-0'));
    expect(screen.getByTestId('capture-openings-status').props.children).toBe(`Uygulanamadı. ${i18n.t('capture.openings.reasons.OVERLAP')}`);
    expect(screen.getByTestId('home-openings-width-mismatch-0')).toBeTruthy();
    expect(screen.getByTestId('home-openings-save').props.accessibilityState.disabled).toBe(true);
  });
  it('the buttons are disabled while the sheet is locked', async () => {
    const locked = await open('living', true);
    expect(disabledOf(locked, 'home-openings-width-mismatch-glazing-0')).toBe(true);
    expect(disabledOf(locked, 'home-openings-width-mismatch-wall-0')).toBe(true);
  });
  it('the buttons are disabled while an opening is selected', async () => {
    const screen = await open('living');
    expect(disabledOf(screen, 'home-openings-width-mismatch-glazing-0')).toBe(false);
    await fireEvent.press(screen.getByTestId('capture-opening-0'));
    expect(screen.getByTestId('capture-opening-done')).toBeTruthy();
    expect(disabledOf(screen, 'home-openings-width-mismatch-glazing-0')).toBe(true);
  });
});
