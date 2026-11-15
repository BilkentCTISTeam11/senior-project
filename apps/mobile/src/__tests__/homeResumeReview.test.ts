import { buildReviewModel, neighbourDoorHints, placedSpaceIds } from '../capture/homeReview';
import type { HomeSessionView } from '../capture/homeUploader';

jest.mock('../api/client', () => ({ client: { GET: jest.fn(), DELETE: jest.fn() } }));
jest.mock('../api/queryClient', () => ({
  queryClient: { fetchQuery: jest.fn(), getQueryData: jest.fn(), invalidateQueries: jest.fn().mockResolvedValue(undefined), setQueryData: jest.fn() },
}));
jest.mock('../rooms/rooms.api', () => ({ refreshRooms: jest.fn().mockResolvedValue(undefined) }));

/** P3-5a: the review of a session that adds rooms to an existing home (no group): its rooms are stored unplaced at the origin. */
const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
const door = (id: string) => ({ id, type: 'DOOR', wallIndex: 3, offset: 1.05, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' });
const space = (id: string, name: string, poly: number[][], placed: boolean, x: number, openings: unknown[] = []) => ({
  id, kind: 'ROOM', roomType: null, levelId: 'level-0', x, z: 0, rotationY: 0, elevation: 0, placed, scanPose: null, captureManaged: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.7, floorPolygon: poly, openings, structureOpenings: [], structures: [], raisedAreas: [], invalid: false, hasCapturedStairs: false, stairObjects: [] },
});
const frame = { rotation: 0, minX: 0, minZ: 0 };
const home = (overrides: { s1Poly?: number[][]; s2Poly?: number[][] } = {}) => ({
  id: 'home-1', name: 'Evim', levels: [{ id: 'level-0', name: 'Zemin kat', elevation: 0, sortOrder: 0 }, { id: 'level-1', name: '1. kat', elevation: 2.8, sortOrder: 1 }],
  spaces: [
    space('old', 'Salon', rect(5, 4), true, 20),
    space('s1', 'Yatak odası', overrides.s1Poly ?? rect(4, 3), false, 0),
    space('s2', 'Banyo', overrides.s2Poly ?? rect(3, 2.5), false, 0, [door('d2')]),
  ],
  connections: [],
});
function view(options: { x1?: number; withFrame?: boolean; resume?: object | null } = {}): HomeSessionView {
  const { x1 = 6, withFrame = true, resume = { homeId: 'home-1', levels: [0, 2.8], baseElevation: 2.8 } } = options;
  const extra = withFrame ? { frame, origin: [0, 0] } : {};
  return {
    ownerKey: 'o', sessionId: 's', paused: null, retrying: false, running: false, skipped: 0,
    entry: { sessionId: 's', startedAt: null, homeName: 'Evim', end: { reason: 'finished', at: '' }, rooms: 2, pendingRooms: 0, removedRooms: 0, uploadedRooms: 2, layoutRevision: 2, hasLedger: true, active: false },
    session: { version: 1, sessionId: 's', startedAt: '', homeName: 'Evim', end: { reason: 'finished', at: '' } },
    layout: { version: 1, revision: 2, ok: true, datumY: 0, anchor: 0, stories: [{ story: 0, floorY: 0 }], rooms: [
      { index: 0, placement: { yaw: 0, x: 0, z: 0, floorY: 0 }, story: 0, rms: 0, estimated: false },
      { index: 1, placement: { yaw: 0, x: x1, z: 0, floorY: 0 }, story: 0, rms: 0, estimated: false },
    ] },
    ledger: {
      version: 1, sessionId: 's', homeId: 'home-1', homeName: 'Evim', ...(resume ? { resume } : {}),
      layout: { sentRevision: 2, anchor: 0, dirty: false },
      rooms: { 0: { captureKey: 'k0', state: 'saved', roomId: 'room-s1', spaceId: 's1', ...extra }, 1: { captureKey: 'k1', state: 'saved', roomId: 'room-s2', spaceId: 's2', ...extra } },
    },
  } as never;
}
const rooms = (model: ReturnType<typeof buildReviewModel>) => model.levels.flatMap((level) => level.rooms);
const unnamed = (i: number) => `Oda ${i + 1}`;

describe('review of a resumed session (no group)', () => {
  it.each([[true], [false]])('two rooms 6 m apart in the session frame (frame in the ledger: %s): unplaced, no duplicate, no neighbour-door hint', (withFrame) => {
    const model = buildReviewModel(view({ withFrame }), home() as never, unnamed);
    expect(rooms(model).map((room) => room.badges)).toEqual([['unplaced'], ['unplaced']]);
    expect(rooms(model).map((room) => room.neighbourDoors)).toEqual([0, 0]);
    expect(rooms(model).map((room) => room.resumed)).toEqual([true, true]);
  });
  it('the unplaced set holds every ledger space of the session, whatever layout.json says', () => {
    const set = placedSpaceIds(view(), home() as never);
    expect([...set]).toEqual(['old']);
  });
  it('a space the server holds unplaced (placed: false) is never counted as placed, whatever the ledger says (earlier resumed sessions too)', () => {
    const set = placedSpaceIds(view({ resume: null }), home() as never);
    expect([...set]).toEqual(['old']);
    expect(neighbourDoorHints(home() as never, 's1', [], set)).toEqual([]);
  });
  it('rooms that overlap in the session frame are still flagged as duplicates (own frame from layout.json, not the server pose)', () => {
    const model = buildReviewModel(view({ x1: 0.5 }), home() as never, unnamed);
    expect(rooms(model).map((room) => room.badges)).toEqual([['unplaced', 'duplicate'], ['unplaced', 'duplicate']]);
  });
  it('a session without resume keeps its old review: placed rooms 6 m apart are not duplicates, overlapping ones are', () => {
    const apart = buildReviewModel(view({ resume: null }), {
      ...home(), spaces: [space('old', 'Salon', rect(5, 4), true, 20), space('s1', 'A', rect(4, 3), true, 0), space('s2', 'B', rect(3, 2.5), true, 6)],
    } as never, unnamed);
    expect(rooms(apart).map((room) => room.badges)).toEqual([[], []]);
    expect(rooms(apart).map((room) => room.resumed)).toEqual([false, false]);
    const overlap = buildReviewModel(view({ resume: null }), {
      ...home(), spaces: [space('old', 'Salon', rect(5, 4), true, 20), space('s1', 'A', rect(4, 3), true, 0), space('s2', 'B', rect(3, 2.5), true, 0.5)],
    } as never, unnamed);
    expect(rooms(overlap).map((room) => room.badges)).toEqual([['duplicate'], ['duplicate']]);
  });
  it('homeGone is surfaced in the model', () => {
    expect(buildReviewModel(view(), home() as never, unnamed).homeGone).toBe(false);
    const gone = view({ resume: { homeId: 'home-1', baseElevation: 2.8, homeGone: true } });
    expect(buildReviewModel(gone, home() as never, unnamed).homeGone).toBe(true);
    expect(buildReviewModel(view({ resume: null }), home() as never, unnamed).homeGone).toBe(false);
  });
});
