import AsyncStorage from '@react-native-async-storage/async-storage';
import { ApiError } from '@keyif/api-client';
import { openingsOverlap } from '@keyif/scene-engine';
import { useSession } from '../auth/session';
import { client } from '../api/client';
import { CAPTURE_BLOCKS_CAPABILITY, fetchServerCapabilities } from '../api/serverCapabilities';
import { queryClient } from '../api/queryClient';
import * as native from '../capture/homeCapture';
import type { HomeCaptureLayoutFile, HomeCaptureRoomFile, HomeCaptureSessionEntry } from '../capture/homeCapture';
import { fetchHome, postCaptureHomeRoom, putCaptureLayout } from '../capture/homeCapture.api';
import { CAPTURE_QUALITY_CAPABILITY, postWithCaptureQuality } from '../capture/captureQuality';
import { rotateY } from '@keyif/scene-schema';
import {
  buildLayoutBody,
  doorOpenings,
  droppedItemsOf,
  roomTerminal,
  updateHomeLedger,
  consentAllows,
  finalLayoutAcknowledged,
  finalLayoutDelivered,
  LayoutUnprovable,
  purgeHomeCaptures,
  reconcileLedger,
  resetHomeUploaderForTests,
  resumeHomeUploads,
  saveResumedAsNewHome,
  scheduleHomeUpload,
  useHomeCaptureStore,
  type HomeCaptureLedger,
} from '../capture/homeUploader';
import { buildReviewModel } from '../capture/homeReview';
import { readResumeIntent, rememberResumeIntent } from '../capture/resumeIntents';
import { captureTransform, sampleScanV2 } from '../capture/sample';
import { acceptDetectedSuggestions } from '../capture/store';
import { buildCapturePayload } from '../capture/flow';
import { stripHomeDetector } from '../capture/homeCaptureControl';
import { normalizeCapture } from '../capture/normalizeCapture';
import { forgetHomeCaptureFiles } from '../capture/homeUploader';
import { withdrawalEnded, withdrawalStarted } from '../capture/detectorState';
import { CaptureNormalizationError } from '../capture/types';
import type { CaptureMark } from '../capture/types';
import i18n from '../i18n';
import { on, partitionScan, scan, wallFrom } from '../test-utils/interiorWallScan';

jest.mock('../capture/homeCapture', () => ({
  ...jest.requireActual('../capture/homeCapture'),
  listHomeCaptures: jest.fn(),
  readHomeCaptureJSON: jest.fn(),
  writeHomeCaptureLedger: jest.fn(),
  markHomeCaptureUploaded: jest.fn(),
  deleteHomeCapture: jest.fn(),
  deleteAllHomeCaptures: jest.fn(),
}));
jest.mock('../capture/homeCapture.api', () => ({
  ...jest.requireActual('../capture/homeCapture.api'),
  postCaptureHomeRoom: jest.fn(),
  putCaptureLayout: jest.fn(),
  fetchHome: jest.fn(),
}));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), DELETE: jest.fn() } }));
// P3-5b: the uploader asks the server for `capture-blocks@1` before it sends a session pose; an API without it gets the 5a body.
jest.mock('../api/serverCapabilities', () => ({ ...jest.requireActual('../api/serverCapabilities'), fetchServerCapabilities: jest.fn() }));
jest.mock('../api/queryClient', () => ({
  queryClient: { fetchQuery: jest.fn(), getQueryData: jest.fn(), invalidateQueries: jest.fn().mockResolvedValue(undefined), setQueryData: jest.fn() },
}));
jest.mock('../rooms/rooms.api', () => ({ refreshRooms: jest.fn().mockResolvedValue(undefined) }));
// M9-2 J2: the accept step is wrapped so a test can make it throw (the BUILD_ERROR fallback).
// M9-2 M1: wrapped so a test can make the normaliser raise an object-level code.
jest.mock('../capture/normalizeCapture', () => {
  const actual = jest.requireActual('../capture/normalizeCapture');
  return { ...actual, normalizeCapture: jest.fn(actual.normalizeCapture) };
});
jest.mock('../capture/store', () => {
  const actual = jest.requireActual('../capture/store');
  return { ...actual, acceptDetectedSuggestions: jest.fn(actual.acceptDetectedSuggestions) };
});

const OWNER = 'owner-1';
const SESSION = '6f1c2a10-1111-4222-8333-444455556666';
const KEYS = ['0a6c1a3e-0000-4000-8000-000000000000', '1b6c1a3e-0000-4000-8000-000000000001', '2c6c1a3e-0000-4000-8000-000000000002'];
const clone = <T,>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

interface FakeSession { files: Record<string, unknown>; active: boolean; end: { reason: string; at: string } | null }
let disk: Record<string, FakeSession>;
let calls: string[];

const room = (index: number, extra: Partial<HomeCaptureRoomFile> = {}): HomeCaptureRoomFile =>
  ({ version: 1, index, captureKey: KEYS[index]!, chip: index === 0 ? 'living' : 'bedroom', final: true, scan: sampleScanV2(), ...extra });
const layout = (revision: number, indices: number[], extra: Partial<HomeCaptureLayoutFile> = {}): HomeCaptureLayoutFile => ({
  version: 1, revision, ok: true, datumY: 0.02, anchor: 0,
  rooms: indices.map((index) => ({ index, placement: { yaw: 0.1 * index, x: 5 * index, z: 0, floorY: 0 }, story: 0, rms: 0.01, estimated: false })),
  stories: [{ story: 0, floorY: 0 }], ...extra,
});
function seed(rooms: HomeCaptureRoomFile[], options: { layout?: HomeCaptureLayoutFile | null; ledger?: unknown; active?: boolean; end?: string | null } = {}) {
  const files: Record<string, unknown> = {
    'session.json': { version: 1, sessionId: SESSION, startedAt: '2026-10-30T10:00:00Z', homeName: 'Evim', end: null },
  };
  rooms.forEach((file) => { files[`room-${file.index}.json`] = file; });
  if (options.layout !== null) files['layout.json'] = options.layout ?? layout(rooms.length, rooms.map((r) => r.index));
  if (options.ledger) files['upload.json'] = options.ledger;
  const end = options.end === undefined ? 'finished' : options.end;
  disk[SESSION] = { files, active: options.active ?? false, end: end ? { reason: end, at: '2026-10-30T10:30:00Z' } : null };
  (files['session.json'] as { end: unknown }).end = disk[SESSION]!.end;
}
const ledger = (): HomeCaptureLedger => disk[SESSION]!.files['upload.json'] as HomeCaptureLedger;
const homeDetail = (spaces: string[] = []) => ({
  id: 'home-1', name: 'Evim', customName: 'Evim', createdAt: '', updatedAt: '', levels: [{ id: 'level-0', name: 'Zemin kat', elevation: 0, sortOrder: 0 }],
  spaces: spaces.map((id) => ({ id, kind: 'ROOM', roomType: null, levelId: 'level-0', x: 0, z: 0, rotationY: 0, elevation: 0,
    room: { id: `room-${id}`, name: id, ceilingHeight: 2.7, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [], structureOpenings: [], structures: [], invalid: false } })),
  connections: [],
});
let posted = 0;
function created(homeId = 'home-1') {
  posted += 1;
  return { homeId, levelId: 'level-0', spaceId: `space-${posted}`, room: { id: `room-${posted}`, name: `Room ${posted}`, ceilingHeight: 2.7, document: { floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], openings: [] } }, home: { updatedAt: '' } };
}
const consent = { type: 'CAPTURE', grantedAt: '2026-10-01T00:00:00Z', withdrawnAt: null as string | null, textVersion: 4 };
const network = () => new ApiError(0, 'NETWORK_ERROR', 'offline');

beforeEach(async () => {
  await AsyncStorage.clear();
  resetHomeUploaderForTests();
  disk = {};
  calls = [];
  posted = 0;
  jest.clearAllMocks();
  useSession.setState({ status: 'authenticated', principal: { id: OWNER, email: 'o@test.local', role: 'END_USER' } });
  jest.mocked(native.listHomeCaptures).mockImplementation(async () => Object.entries(disk).map(([sessionId, s]) => {
    const rooms = Object.entries(s.files).filter(([name]) => name.startsWith('room-')).map(([, file]) => file as HomeCaptureRoomFile);
    return {
      sessionId, startedAt: '2026-10-30T10:00:00Z', homeName: 'Evim', end: s.end, rooms: rooms.length,
      pendingRooms: rooms.filter((r) => r.scan && !r.removed).length, removedRooms: rooms.filter((r) => r.removed).length,
      uploadedRooms: rooms.filter((r) => r.uploaded).length, layoutRevision: (s.files['layout.json'] as HomeCaptureLayoutFile | undefined)?.revision ?? null,
      hasLedger: 'upload.json' in s.files, active: s.active,
    } satisfies HomeCaptureSessionEntry;
  }));
  jest.mocked(native.readHomeCaptureJSON).mockImplementation(async (_owner, id, name) => (clone(disk[id]?.files[name]) ?? null) as never);
  jest.mocked(native.writeHomeCaptureLedger).mockImplementation(async (_owner, id, value) => {
    calls.push('ledger');
    disk[id]!.files['upload.json'] = clone(value);
  });
  jest.mocked(native.markHomeCaptureUploaded).mockImplementation(async (_owner, id, index, ids) => {
    calls.push(`mark:${index}`);
    const file = disk[id]!.files[`room-${index}.json`] as HomeCaptureRoomFile;
    disk[id]!.files[`room-${index}.json`] = { version: 1, index, captureKey: file.captureKey, uploaded: true, final: true, ...(file.removed ? { removed: true } : {}), ...ids };
  });
  jest.mocked(native.deleteHomeCapture).mockImplementation(async (_owner, id) => { delete disk[id]; });
  jest.mocked(native.deleteAllHomeCaptures).mockResolvedValue(undefined);
  jest.mocked(fetchServerCapabilities).mockResolvedValue([]);
  jest.mocked(queryClient.fetchQuery).mockResolvedValue({ consents: [consent] } as never);
  jest.mocked(postCaptureHomeRoom).mockImplementation(async (body) => { calls.push(`post:${body.captureKey}`); return created() as never; });
  jest.mocked(fetchHome).mockImplementation(async () => homeDetail(Array.from({ length: posted }, (_, i) => `space-${i + 1}`)) as never);
  jest.mocked(putCaptureLayout).mockImplementation(async (_id, body) => { calls.push(`put:${body.spaces.length}`); return { ...homeDetail(), skipped: [] } as never; });
});
afterEach(() => jest.useRealTimers());
beforeAll(async () => { await i18n.changeLanguage('tr'); });
afterAll(async () => { await i18n.changeLanguage('en'); });

it('posts rooms one at a time, writes the ledger before the mark, and sends the layout after each saved room', async () => {
  seed([room(0), room(1)]);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(calls).toEqual([
    'ledger', `post:${KEYS[0]}`, 'ledger', 'mark:0', 'put:1', 'ledger',
    `post:${KEYS[1]}`, 'ledger', 'mark:1', 'put:2', 'ledger',
  ]);
  const [first, second] = jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body);
  expect(first).toMatchObject({ captureKey: KEYS[0], homeName: 'Evim', kind: 'ROOM', roomType: 'LIVING', name: 'Salon', levelElevation: 0, levelName: 'Zemin kat', placed: true, rotationY: expect.any(Number) });
  expect(first).not.toHaveProperty('homeId');
  expect(first).not.toHaveProperty('surfaceColors');
  expect(second).toMatchObject({ captureKey: KEYS[1], homeId: 'home-1', roomType: 'BEDROOM', name: 'Yatak odası' });
  expect(second).not.toHaveProperty('homeName');
  expect(ledger()).toMatchObject({ homeId: 'home-1', rooms: { 0: { state: 'saved', roomId: 'room-1', spaceId: 'space-1' }, 1: { state: 'saved' } }, layout: { sentRevision: 2, dirty: false } });
  expect(disk[SESSION]!.files['room-0.json']).toMatchObject({ uploaded: true, roomId: 'room-1', spaceId: 'space-1', homeId: 'home-1' });
  // The layout lists the saved keys with their placement on the datum level.
  const body = jest.mocked(putCaptureLayout).mock.calls[1]![1];
  expect(body.levels).toEqual([{ elevation: 0, name: 'Zemin kat' }]);
  expect(body.spaces.map((s) => s.captureKey)).toEqual([KEYS[0], KEYS[1]]);
  expect(finalLayoutAcknowledged(useHomeCaptureStore.getState().sessions[SESSION]!)).toBe(true);
});

it('waits for final rooms while the session is active, and posts them all once it is not', async () => {
  seed([room(0), room(1, { final: false })], { active: true, end: null });
  await scheduleHomeUpload(OWNER, SESSION);
  expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
  disk[SESSION]!.active = false;
  await scheduleHomeUpload(OWNER, SESSION);
  expect(postCaptureHomeRoom).toHaveBeenCalledTimes(2);
});

it('retries a network error later with the same key', async () => {
  jest.useFakeTimers();
  seed([room(0)]);
  jest.mocked(postCaptureHomeRoom).mockRejectedValueOnce(network());
  await scheduleHomeUpload(OWNER, SESSION);
  expect(ledger().rooms[0]!.state).toBe('pending');
  expect(useHomeCaptureStore.getState().sessions[SESSION]!.retrying).toBe(true);
  await jest.advanceTimersByTimeAsync(2_000);
  await jest.runOnlyPendingTimersAsync();
  const keys = jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body.captureKey);
  expect(keys).toEqual([KEYS[0], KEYS[0]]);
  expect(ledger().rooms[0]!.state).toBe('saved');
});

it('pauses on the quota and still sends the layout over the saved keys (R5)', async () => {
  seed([room(0), room(1), room(2)]);
  jest.mocked(postCaptureHomeRoom)
    .mockImplementationOnce(async () => created() as never)
    .mockRejectedValueOnce(new ApiError(403, 'QUOTA_EXCEEDED', 'quota'));
  await scheduleHomeUpload(OWNER, SESSION);
  expect(postCaptureHomeRoom).toHaveBeenCalledTimes(2);
  expect(ledger().rooms).toMatchObject({ 0: { state: 'saved' }, 1: { state: 'pending' }, 2: { state: 'pending' } });
  expect(useHomeCaptureStore.getState().sessions[SESSION]!.paused).toBe('quota');
  const body = jest.mocked(putCaptureLayout).mock.calls.at(-1)![1];
  expect(body.spaces.map((s) => s.captureKey)).toEqual([KEYS[0]]);
});

it('pauses on HOME_LIMIT (422) as "limit"', async () => {
  seed([room(0)]);
  jest.mocked(postCaptureHomeRoom).mockRejectedValueOnce(new ApiError(422, 'HOME_LIMIT', 'limit'));
  await scheduleHomeUpload(OWNER, SESSION);
  expect(useHomeCaptureStore.getState().sessions[SESSION]!.paused).toBe('limit');
  expect(ledger().rooms[0]!.state).toBe('pending');
});

it('pauses on the per-home room cap (HOME_LIMIT what rooms) as "rooms" with the limit from the details', async () => {
  seed([room(0)]);
  jest.mocked(postCaptureHomeRoom).mockRejectedValueOnce(new ApiError(422, 'HOME_LIMIT', 'limit', { what: 'rooms', limit: 30 }));
  await scheduleHomeUpload(OWNER, SESSION);
  expect(useHomeCaptureStore.getState().sessions[SESSION]).toMatchObject({ paused: 'rooms', pausedLimit: 30 });
  expect(ledger().rooms[0]!.state).toBe('pending');
});

it.each([
  ['another kind', { what: 'levels', limit: 20 }],
  ['an older server without "what"', { limit: 200 }],
  ['no details', undefined],
])('keeps "limit" for a HOME_LIMIT with %s', async (_label, details) => {
  seed([room(0)]);
  jest.mocked(postCaptureHomeRoom).mockRejectedValueOnce(new ApiError(422, 'HOME_LIMIT', 'limit', details));
  await scheduleHomeUpload(OWNER, SESSION);
  expect(useHomeCaptureStore.getState().sessions[SESSION]).toMatchObject({ paused: 'limit', pausedLimit: null });
  expect(ledger().rooms[0]!.state).toBe('pending');
});

it('resumes from the files and the ledger into the same home', async () => {
  seed([room(0, { uploaded: true, scan: undefined, chip: undefined, homeId: 'home-1', roomId: 'room-9', spaceId: 'space-9' }), room(1)], {
    ledger: { version: 1, sessionId: SESSION, homeId: 'home-1', homeName: 'Evim', rooms: { 0: { captureKey: KEYS[0], state: 'saved', roomId: 'room-9', spaceId: 'space-9', chip: 'living' } }, layout: { sentRevision: 1, anchor: 0 } },
  });
  await scheduleHomeUpload(OWNER, SESSION);
  expect(jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body.captureKey)).toEqual([KEYS[1]]);
  expect(jest.mocked(postCaptureHomeRoom).mock.calls[0]![0]).toMatchObject({ homeId: 'home-1', name: 'Yatak odası' });
});

it('rebuilds a lost ledger from tombstones with ids, without a replay (R3)', async () => {
  seed([room(0, { uploaded: true, scan: undefined, chip: undefined, homeId: 'home-7', roomId: 'room-7', spaceId: 'space-7' }), room(1)], { ledger: { corrupt: true } });
  await scheduleHomeUpload(OWNER, SESSION);
  expect(jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body.captureKey)).toEqual([KEYS[1]]);
  expect(jest.mocked(postCaptureHomeRoom).mock.calls[0]![0]).toMatchObject({ homeId: 'home-7' });
  expect(ledger().rooms[0]).toMatchObject({ state: 'saved', roomId: 'room-7', spaceId: 'space-7' });
  // The tombstone cannot be re-placed (its frame is gone): placed: false keeps the stored placement.
  const spaces = jest.mocked(putCaptureLayout).mock.calls.at(-1)![1].spaces;
  expect(spaces[0]).toEqual({ captureKey: KEYS[0], placed: false });
});

it('reconcileLedger keeps a matching ledger and replays scans that were never marked', () => {
  const files = [room(0), room(1, { removed: true })];
  const rebuilt = reconcileLedger(null, null, SESSION, files);
  expect(rebuilt.rooms).toMatchObject({ 0: { state: 'pending', chip: 'living' }, 1: { state: 'removed' } });
});

it('404 HOME_NOT_FOUND resets the ledger and posts the rest into a new home', async () => {
  seed([room(0, { uploaded: true, scan: undefined, homeId: 'home-old', roomId: 'room-old', spaceId: 'space-old' }), room(1)], {
    ledger: { version: 1, sessionId: SESSION, homeId: 'home-old', homeName: 'Evim', rooms: { 0: { captureKey: KEYS[0], state: 'saved', roomId: 'room-old', spaceId: 'space-old' } }, layout: { sentRevision: 1, anchor: 0 } },
  });
  jest.mocked(postCaptureHomeRoom)
    .mockRejectedValueOnce(new ApiError(404, 'HOME_NOT_FOUND', 'gone'))
    .mockImplementationOnce(async () => created('home-new') as never);
  await scheduleHomeUpload(OWNER, SESSION);
  const bodies = jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body);
  expect(bodies[0]).toMatchObject({ homeId: 'home-old' });
  expect(bodies[1]).toMatchObject({ captureKey: KEYS[1], homeName: 'Evim' });
  expect(bodies[1]).not.toHaveProperty('homeId');
  expect(ledger()).toMatchObject({ homeId: 'home-new', rooms: { 0: { state: 'deleted' }, 1: { state: 'saved' } } });
});

it('a layout 404 HOME_NOT_FOUND (home moved away by moveSpace) resets as well', async () => {
  seed([room(0)]);
  jest.mocked(putCaptureLayout).mockRejectedValueOnce(new ApiError(404, 'HOME_NOT_FOUND', 'moved'));
  await scheduleHomeUpload(OWNER, SESSION);
  expect(ledger()).toMatchObject({ homeId: null, rooms: { 0: { state: 'deleted' } }, layout: { sentRevision: null } });
});

it('410 drops the room; a PUT 404 CAPTURE_SPACE_NOT_FOUND drops that key and sends again', async () => {
  seed([room(0), room(1)]);
  jest.mocked(postCaptureHomeRoom)
    .mockImplementationOnce(async () => created() as never)
    .mockRejectedValueOnce(new ApiError(410, 'CAPTURE_ROOM_DELETED', 'deleted'));
  jest.mocked(putCaptureLayout).mockRejectedValueOnce(new ApiError(404, 'CAPTURE_SPACE_NOT_FOUND', 'stale', { captureKey: KEYS[0] }));
  await scheduleHomeUpload(OWNER, SESSION);
  expect(ledger().rooms).toMatchObject({ 0: { state: 'deleted' }, 1: { state: 'deleted' } });
  // After the stale key the uploader has no saved room left, so it stops sending layouts.
  expect(putCaptureLayout).toHaveBeenCalledTimes(1);
});

it('coalesces layouts and sends none once the final revision is acknowledged (R4)', async () => {
  seed([room(0), room(1)]);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(putCaptureLayout).toHaveBeenCalledTimes(2);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(putCaptureLayout).toHaveBeenCalledTimes(2);
  // A newer native revision (e.g. the final StructureBuilder run) is sent once, then nothing.
  disk[SESSION]!.files['layout.json'] = layout(5, [0, 1]);
  await scheduleHomeUpload(OWNER, SESSION);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(putCaptureLayout).toHaveBeenCalledTimes(3);
  expect(ledger().layout.sentRevision).toBe(5);
});

it('"Son odayı sil" after an upload deletes the server room', async () => {
  // Removal happens during the scan (the host is still writing the session).
  seed([room(0), room(1)], { active: true, end: null });
  await scheduleHomeUpload(OWNER, SESSION);
  const file = disk[SESSION]!.files['room-1.json'] as HomeCaptureRoomFile;
  disk[SESSION]!.files['room-1.json'] = { ...file, removed: true };
  jest.mocked(client.DELETE).mockResolvedValue({ data: undefined, response: { ok: true, status: 204 } } as never);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(client.DELETE).toHaveBeenCalledWith('/api/v1/rooms/{id}', { params: { path: { id: 'room-2' } } });
  expect(ledger().rooms[1]!.state).toBe('deleted');
  // A pending room removed before upload is never posted.
  seed([room(0), room(1, { removed: true })]);
  jest.mocked(postCaptureHomeRoom).mockClear();
  await scheduleHomeUpload(OWNER, SESSION);
  expect(jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body.captureKey)).toEqual([KEYS[0]]);
  expect(ledger().rooms[1]!.state).toBe('removed');
});

it('resets the level mapping when the layout anchor changes', async () => {
  seed([room(0), room(1)], {
    layout: layout(4, [0, 1], { anchor: 1 }),
    ledger: { version: 1, sessionId: SESSION, homeId: null, homeName: 'Evim', rooms: {}, layout: { sentRevision: null, anchor: 0, levels: [{ elevation: 0, name: 'Eski ad' }] } },
  });
  await scheduleHomeUpload(OWNER, SESSION);
  expect(jest.mocked(postCaptureHomeRoom).mock.calls[0]![0].levelName).toBe('Zemin kat');
  expect(ledger().layout).toMatchObject({ anchor: 1, levels: [{ elevation: 0, name: 'Zemin kat' }] });
});

it('stops while capture consent is inactive, and sends an accepted consent only with the first room', async () => {
  seed([room(0)]);
  jest.mocked(queryClient.fetchQuery).mockResolvedValueOnce({ consents: [{ ...consent, withdrawnAt: '2026-10-30T10:10:00Z' }] } as never);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(postCaptureHomeRoom).not.toHaveBeenCalled();
  expect(putCaptureLayout).not.toHaveBeenCalled();
  expect(useHomeCaptureStore.getState().sessions[SESSION]!.paused).toBe('consent');

  seed([room(0), room(1)]);
  useHomeCaptureStore.setState({ consent: { [SESSION]: { version: 4, at: '2026-10-30T10:01:00Z' } } });
  jest.mocked(queryClient.fetchQuery).mockResolvedValue({ consents: [] } as never);
  await scheduleHomeUpload(OWNER, SESSION);
  const bodies = jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body);
  expect(bodies[0]).toMatchObject({ consent: true, consentVersion: 4 });
  expect(bodies[1]).not.toHaveProperty('consent');
});

it('consentAllows: active consent, or this scan’s accepted consent not withdrawn since', () => {
  expect(consentAllows([consent as never], {}, null)).toBe(true);
  expect(consentAllows([], {}, null)).toBe(false);
  expect(consentAllows([], { consentVersion: 4 }, '2026-10-30T10:00:00Z')).toBe(true);
  expect(consentAllows([{ ...consent, withdrawnAt: '2026-10-30T11:00:00Z' } as never], { consentVersion: 4 }, '2026-10-30T10:00:00Z')).toBe(false);
  expect(consentAllows([{ ...consent, withdrawnAt: '2026-10-01T11:00:00Z' } as never], { consentVersion: 4 }, '2026-10-30T10:00:00Z')).toBe(true);
  // Review fix 1: withdrawals are compared with the acceptance time, not the scan start (no 5-minute margin).
  const withdrawn = [{ ...consent, withdrawnAt: '2026-10-30T10:02:00Z' } as never];
  expect(consentAllows(withdrawn, { consentVersion: 4, consentAcceptedAt: '2026-10-30T10:05:00Z' }, '2026-10-30T10:00:00Z')).toBe(true);
  expect(consentAllows(withdrawn, { consentVersion: 4, consentAcceptedAt: '2026-10-30T10:01:00Z' }, '2026-10-30T10:00:00Z')).toBe(false);
  expect(consentAllows([{ ...consent, withdrawnAt: '2026-10-30T09:57:00Z' } as never], { consentVersion: 4 }, '2026-10-30T10:00:00Z')).toBe(true);
});

it('re-checks the principal after each await: an account switch mid-POST writes nothing', async () => {
  seed([room(0), room(1)]);
  jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async () => {
    useSession.setState({ principal: { id: 'someone-else', email: 'x@test.local', role: 'END_USER' } });
    return created() as never;
  });
  await scheduleHomeUpload(OWNER, SESSION);
  expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
  expect(native.markHomeCaptureUploaded).not.toHaveBeenCalled();
  expect(ledger().rooms[0]!.state).toBe('pending');
});

it('marks a room failed on a normalisation error and keeps going', async () => {
  const broken = { ...sampleScanV2(), floors: [] };
  seed([room(0, { scan: broken }), room(1)]);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'NO_FLOOR' });
  expect(jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body.captureKey)).toEqual([KEYS[1]]);
});

it('deletes the session folder once reviewed, every room terminal and the final layout acknowledged', async () => {
  seed([room(0)]);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(native.deleteHomeCapture).not.toHaveBeenCalled();
  disk[SESSION]!.files['upload.json'] = { ...ledger(), reviewed: true };
  await scheduleHomeUpload(OWNER, SESSION);
  expect(native.deleteHomeCapture).toHaveBeenCalledWith(OWNER, SESSION);
});

it('resumes the owner’s sessions with one toast for an unfinished scan', async () => {
  seed([room(0)], { end: null });
  const notify = jest.fn();
  await resumeHomeUploads(OWNER, notify);
  await resumeHomeUploads(OWNER, notify);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(i18n.t('capture.home.resuming'));
});

it('purgeHomeCaptures stops the queues and deletes the owner’s scans', async () => {
  jest.useFakeTimers();
  seed([room(0)]);
  jest.mocked(postCaptureHomeRoom).mockRejectedValueOnce(network());
  await scheduleHomeUpload(OWNER, SESSION);
  await purgeHomeCaptures(OWNER, 1234);
  expect(native.deleteAllHomeCaptures).toHaveBeenCalledWith(OWNER, 1234);
  expect(useHomeCaptureStore.getState().sessions[SESSION]).toBeUndefined();
  await jest.advanceTimersByTimeAsync(120_000);
  expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
});

describe('review fixes', () => {
  it('writes the accepted consent time into the ledger', async () => {
    seed([room(0)]);
    useHomeCaptureStore.setState({ consent: { [SESSION]: { version: 4, at: '2026-10-30T10:01:00Z' } } });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger()).toMatchObject({ consentVersion: 4, consentAcceptedAt: '2026-10-30T10:01:00Z', consentRecorded: true });
  });

  it('applies a review edit inside the queue: a pass in flight and a nudge cannot overwrite it', async () => {
    // An active session, so the folder is not cleaned up after the edit.
    seed([room(0), room(1)], { active: true, end: null });
    let release!: () => void;
    jest.mocked(postCaptureHomeRoom).mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(created() as never); }));
    const pass = scheduleHomeUpload(OWNER, SESSION);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const edit = updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
    void scheduleHomeUpload(OWNER, SESSION); // a native nudge during the update
    release();
    await Promise.all([pass, edit]);
    expect(ledger().reviewed).toBe(true);
    expect(ledger().rooms).toMatchObject({ 0: { state: 'saved' }, 1: { state: 'saved' } });
  });

  it('a PUT that fails for good is settled at that revision: R4 unlocks and "Bitti" cleans up', async () => {
    seed([room(0)]);
    jest.mocked(putCaptureLayout).mockRejectedValue(new ApiError(422, 'HOME_LIMIT', 'limit'));
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger().layout).toMatchObject({ errorRevision: 1, error: 'HOME_LIMIT', dirty: false });
    expect(finalLayoutAcknowledged(useHomeCaptureStore.getState().sessions[SESSION]!)).toBe(true);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(putCaptureLayout).toHaveBeenCalledTimes(1);
    await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
    expect(native.deleteHomeCapture).toHaveBeenCalledWith(OWNER, SESSION);
  });

  it('a nudge never cancels a pending backoff', async () => {
    jest.useFakeTimers();
    seed([room(0)]);
    jest.mocked(postCaptureHomeRoom).mockRejectedValueOnce(network());
    await scheduleHomeUpload(OWNER, SESSION);
    await scheduleHomeUpload(OWNER, SESSION);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(postCaptureHomeRoom).toHaveBeenCalledTimes(2);
  });

  it('caps local (non-API) failures: the room fails and is logged instead of retrying forever', async () => {
    jest.useFakeTimers();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    seed([room(0), room(1)]);
    jest.mocked(postCaptureHomeRoom).mockRejectedValueOnce(new TypeError('bug')).mockRejectedValueOnce(new TypeError('bug')).mockRejectedValueOnce(new TypeError('bug'));
    await scheduleHomeUpload(OWNER, SESSION);
    await jest.advanceTimersByTimeAsync(2_000);
    await jest.advanceTimersByTimeAsync(4_000);
    expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'LOCAL_ERROR' });
    expect(ledger().rooms[1]!.state).toBe('saved');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('publishes a copy of the ledger, never the live object', async () => {
    seed([room(0)]);
    await scheduleHomeUpload(OWNER, SESSION);
    const published = useHomeCaptureStore.getState().sessions[SESSION]!.ledger;
    published.rooms[0]!.state = 'failed';
    expect(ledger().rooms[0]!.state).toBe('saved');
  });

  it('409 CAPTURE_KEY_CONFLICT fails the room', async () => {
    seed([room(0)]);
    jest.mocked(postCaptureHomeRoom).mockRejectedValueOnce(new ApiError(409, 'CAPTURE_KEY_CONFLICT', 'conflict'));
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'CAPTURE_KEY_CONFLICT' });
  });

  it('FEATURE_NOT_IN_PLAN pauses the POSTs while layouts continue over the saved keys', async () => {
    seed([room(0), room(1)]);
    jest.mocked(postCaptureHomeRoom)
      .mockImplementationOnce(async () => created() as never)
      .mockRejectedValueOnce(new ApiError(403, 'FEATURE_NOT_IN_PLAN', 'plan'));
    await scheduleHomeUpload(OWNER, SESSION);
    expect(useHomeCaptureStore.getState().sessions[SESSION]!.paused).toBe('capture');
    expect(ledger().rooms[1]!.state).toBe('pending');
    expect(jest.mocked(putCaptureLayout).mock.calls.at(-1)![1].spaces.map((space) => space.captureKey)).toEqual([KEYS[0]]);
  });

  it('marks a saved room on the next pass when the mark failed, without a new POST', async () => {
    jest.useFakeTimers();
    seed([room(0)]);
    jest.mocked(native.markHomeCaptureUploaded).mockRejectedValueOnce(Object.assign(new Error('STORAGE_FAILED'), { code: 'STORAGE_FAILED' }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger().rooms[0]!.state).toBe('saved');
    expect(disk[SESSION]!.files['room-0.json']).toHaveProperty('scan');
    await jest.advanceTimersByTimeAsync(2_000);
    expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
    expect(disk[SESSION]!.files['room-0.json']).toMatchObject({ uploaded: true, roomId: 'room-1' });
    warn.mockRestore();
  });

  it('a refused DELETE of a removed room is retried a few times, then shown', async () => {
    jest.useFakeTimers();
    seed([room(0), room(1)], { active: true, end: null });
    await scheduleHomeUpload(OWNER, SESSION);
    disk[SESSION]!.files['room-1.json'] = { ...(disk[SESSION]!.files['room-1.json'] as HomeCaptureRoomFile), removed: true };
    jest.mocked(client.DELETE).mockResolvedValue({ error: { code: 'FORBIDDEN', message: 'no' }, response: { ok: false, status: 403 } } as never);
    await scheduleHomeUpload(OWNER, SESSION);
    await jest.advanceTimersByTimeAsync(2_000);
    await jest.advanceTimersByTimeAsync(4_000);
    expect(client.DELETE).toHaveBeenCalledTimes(3);
    expect(ledger().rooms[1]).toMatchObject({ state: 'saved', removeFailed: 'FORBIDDEN', deleteAttempts: 3 });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(client.DELETE).toHaveBeenCalledTimes(3);
  });

  it('reuses parsed room files of an ended session and needs one GET per pass', async () => {
    seed([room(0), room(1), room(2)]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(fetchHome).toHaveBeenCalledTimes(1);
    expect(putCaptureLayout).toHaveBeenCalledTimes(3);
    const reads = () => jest.mocked(native.readHomeCaptureJSON).mock.calls.filter(([, , name]) => name.startsWith('room-')).length;
    // Marked rooms are read once more as tombstones; after that an ended session reads no room file again.
    await scheduleHomeUpload(OWNER, SESSION);
    const before = reads();
    disk[SESSION]!.files['layout.json'] = layout(9, [0, 1, 2]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(reads()).toBe(before);
    expect(putCaptureLayout).toHaveBeenCalledTimes(4);
  });
});

describe('re-review fixes', () => {
  it('keeps a queued edit when the consent check fails after it was applied (saved at once)', async () => {
    seed([room(0)], { active: true, end: null });
    jest.mocked(queryClient.fetchQuery).mockRejectedValueOnce(network());
    jest.mocked(queryClient.getQueryData).mockReturnValue(undefined);
    jest.useFakeTimers();
    await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
    expect(ledger().reviewed).toBe(true);
  });

  it('puts queued edits back when saving them fails, and applies them on the next pass', async () => {
    jest.useFakeTimers();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    seed([room(0)], { active: true, end: null });
    jest.mocked(native.writeHomeCaptureLedger).mockRejectedValueOnce(Object.assign(new Error('STORAGE_FAILED'), { code: 'STORAGE_FAILED' }));
    await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
    expect(ledger()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(ledger().reviewed).toBe(true);
    warn.mockRestore();
  });

  it('a purge drops only the purged owner’s queued edits; a sign-out stop keeps them', async () => {
    seed([room(0)], { active: true, end: null });
    useSession.setState({ status: 'guest', principal: null });
    await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
    await updateHomeLedger('other-owner', SESSION, () => {});
    useSession.setState({ status: 'authenticated', principal: { id: OWNER, email: 'o@test.local', role: 'END_USER' } });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger().reviewed).toBe(true);
    useSession.setState({ status: 'guest', principal: null });
    await updateHomeLedger(OWNER, SESSION, (value) => { value.homeName = 'Kept'; });
    await purgeHomeCaptures(OWNER);
    useSession.setState({ status: 'authenticated', principal: { id: OWNER, email: 'o@test.local', role: 'END_USER' } });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger().homeName).toBe('Evim');
  });

  it('a saved room whose removal was refused is not terminal: "Bitti" keeps the folder', async () => {
    expect(roomTerminal({ captureKey: KEYS[0]!, state: 'saved', removeFailed: 'FORBIDDEN' })).toBe(false);
    expect(roomTerminal({ captureKey: KEYS[0]!, state: 'saved' })).toBe(true);
    seed([room(0), room(1, { uploaded: true, removed: true, scan: undefined, homeId: 'home-1', roomId: 'room-2', spaceId: 'space-2' })], {
      ledger: { version: 1, sessionId: SESSION, homeId: 'home-1', homeName: 'Evim', reviewed: true, layout: { sentRevision: 2, anchor: 0 },
        rooms: { 1: { captureKey: KEYS[1], state: 'saved', roomId: 'room-2', spaceId: 'space-2', removeFailed: 'FORBIDDEN', deleteAttempts: 3 } } },
    });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger().rooms[0]!.state).toBe('saved');
    expect(client.DELETE).not.toHaveBeenCalled();
    expect(native.deleteHomeCapture).not.toHaveBeenCalled();
  });

  it('a nudge during a POST does not skip the backoff; a forced run does', async () => {
    jest.useFakeTimers();
    seed([room(0)]);
    let fail!: () => void;
    jest.mocked(postCaptureHomeRoom).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = () => reject(network()); }));
    const pass = scheduleHomeUpload(OWNER, SESSION);
    await jest.advanceTimersByTimeAsync(0);
    void scheduleHomeUpload(OWNER, SESSION); // nudge
    fail();
    await pass;
    expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(postCaptureHomeRoom).toHaveBeenCalledTimes(2);

    seed([room(0)]);
    jest.mocked(postCaptureHomeRoom).mockClear();
    jest.mocked(postCaptureHomeRoom).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = () => reject(network()); }));
    const second = scheduleHomeUpload(OWNER, SESSION);
    await jest.advanceTimersByTimeAsync(0);
    void scheduleHomeUpload(OWNER, SESSION, { force: true }); // user action
    fail();
    await second;
    expect(postCaptureHomeRoom).toHaveBeenCalledTimes(2);
  });
});

it('E22c: stored exclusions are sanitised on read (out of range, fractional and non-numeric entries are ignored)', async () => {
  const scan = sampleScanV2();
  seed([room(0, { scan })]);
  await updateHomeLedger(OWNER, SESSION, (draft) => {
    (draft.rooms[0] as { excludedOpenings?: unknown }).excludedOpenings = [999, -1, 0.5, 'x', null];
  });
  await scheduleHomeUpload(OWNER, SESSION);
  expect(ledger().rooms[0]).toMatchObject({ state: 'saved' });
});

it('P3-2f0: overlapping RoomPlan doors on one wall reach the server as one door, never as an overlapping body', async () => {
  const scan = sampleScanV2();
  // Two parts of one wide door on the same wall: 0.55–1.45 m and 0.95–1.85 m.
  scan.doors.push({ ...scan.doors[0]!, identifier: 'door-part', transform: captureTransform(1.4, 1.05, 0) });
  seed([room(0, { scan })]);
  await scheduleHomeUpload(OWNER, SESSION);
  const body = jest.mocked(postCaptureHomeRoom).mock.calls[0]![0];
  const doors = body.openings.filter((opening) => opening.type === 'DOOR');
  expect(doors).toHaveLength(1);
  expect(doors[0]!.width).toBeCloseTo(1.3);
  body.openings.forEach((a, i) => body.openings.slice(i + 1).forEach((b) => {
    if (a.wallIndex === b.wallIndex) expect(openingsOverlap(a, b)).toBe(false);
  }));
  expect(ledger().rooms[0]).toMatchObject({ state: 'saved' });
});

it('E22c: overlapping scanned openings of different types hold the room back; leaving one out sends the rest', async () => {
  const scan = sampleScanV2();
  // A window sitting over the door's span on the same wall: 1.15–2.05 m door against a 1.9–3.1 m window.
  scan.doors[0]!.transform = captureTransform(1.6, 1.05, 0);
  scan.windows.push({ ...scan.windows[1]!, identifier: 'over-door', transform: captureTransform(2.5, 1.6, 0), dimensions: { x: 1.2, y: 1.2, z: 0.1 } });
  seed([room(0, { scan }), room(1)]);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'OPENING_CONFLICT', openingConflictReasons: ['OVERLAP'] });
  expect(ledger().rooms[0]).not.toHaveProperty('openingConflictsAll');
  expect(jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body.captureKey)).toEqual([KEYS[1]]);
  const conflicts = (ledger().rooms[0] as { openingConflicts?: { index: number; type: string; width: number }[] }).openingConflicts!;
  expect(conflicts.map((item) => [item.type, item.width])).toEqual(expect.arrayContaining([['DOOR', 0.9], ['WINDOW', 1.2]]));
  // The user leaves the window out (the scan entry numbers doors first, then windows).
  const window = conflicts.find((item) => item.type === 'WINDOW')!;
  await updateHomeLedger(OWNER, SESSION, (draft) => {
    const entry = draft.rooms[0]!;
    entry.excludedOpenings = [window.index];
    delete entry.openingConflicts;
    entry.state = 'pending';
    delete entry.error;
  });
  await scheduleHomeUpload(OWNER, SESSION);
  expect(ledger().rooms[0]).toMatchObject({ state: 'saved' });
  const body = jest.mocked(postCaptureHomeRoom).mock.calls.at(-1)![0];
  expect(body.captureKey).toBe(KEYS[0]);
  expect(body.openings.filter((opening) => opening.type === 'DOOR')).toHaveLength(1);
  expect(body.openings.filter((opening) => opening.type === 'WINDOW')).toHaveLength(2);
});

it('P3-2f2: a home-capture room carries RoomPlan confidence on each opening, never a kind before review', async () => {
  const scan = sampleScanV2();
  scan.doors[0]!.confidence = 'low';
  seed([room(0, { scan })]);
  await scheduleHomeUpload(OWNER, SESSION);
  const body = jest.mocked(postCaptureHomeRoom).mock.calls[0]![0];
  const door = body.openings.find((opening) => opening.type === 'DOOR')!;
  expect(door.captureConfidence).toBe('low');
  expect(body.openings.filter((opening) => opening.type === 'WINDOW').map((opening) => opening.captureConfidence)).toEqual(['high', 'high']);
  body.openings.forEach((opening) => expect(opening).not.toHaveProperty('kind'));
});

it('P3-2f6f: openings normalizeCapture dropped reach the ledger (a door wider than its wall); none leaves no count', async () => {
  const scan = sampleScanV2();
  // The east wall (x = 5) is 4 m long: a 4.5 m door cannot be placed on it.
  scan.doors.push({ ...scan.doors[0]!, identifier: 'too-wide', parentIdentifier: undefined, transform: captureTransform(5, 1.05, 2, Math.PI / 2), dimensions: { x: 4.5, y: 2.1, z: 0.1 } });
  seed([room(0, { scan }), room(1)]);
  await scheduleHomeUpload(OWNER, SESSION);
  expect(ledger().rooms[0]).toMatchObject({ state: 'saved', openingsDropped: 1 });
  expect(ledger().rooms[1]).toMatchObject({ state: 'saved' });
  expect(ledger().rooms[1]).not.toHaveProperty('openingsDropped');
});

describe('P3-2f7d: dropped-opening items in the ledger', () => {
  it('items are stored with the count and removed with it', async () => {
    const scan = sampleScanV2();
    scan.doors.push({ ...scan.doors[0]!, identifier: 'too-wide', parentIdentifier: undefined, transform: captureTransform(5, 1.05, 2, Math.PI / 2), dimensions: { x: 4.5, y: 2.1, z: 0.1 } });
    // Room 1 still has a count and items from an earlier attempt; its scan drops nothing now.
    const stale = { captureKey: KEYS[1], state: 'pending', openingsDropped: 2, openingsDroppedItems: [{ type: 'DOOR', width: 0.9, reason: 'COVERED' }] };
    seed([room(0, { scan }), room(1)], { ledger: { version: 1, sessionId: SESSION, homeId: null, homeName: 'Evim', rooms: { 1: stale }, layout: { sentRevision: null } } });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger().rooms[0]).toMatchObject({ state: 'saved', openingsDropped: 1, openingsDroppedItems: [{ type: 'DOOR', width: 4.5, reason: 'OFF_WALL' }] });
    expect(ledger().rooms[1]).toMatchObject({ state: 'saved' });
    expect(ledger().rooms[1]).not.toHaveProperty('openingsDropped');
    expect(ledger().rooms[1]).not.toHaveProperty('openingsDroppedItems');
  });
  it('droppedItemsOf drops only an unknown type or reason; a bad width becomes null, bad diagnostics are left out; max 20', () => {
    const valid = { type: 'WINDOW', width: 1.2, reason: 'NO_WALL' };
    const items = [
      { type: 'STAIRS', width: 1, reason: 'NO_WALL' }, { type: 'DOOR', width: 1, reason: 'GONE' }, null, 'x',
      { type: 'DOOR', width: '1', reason: 'LIMIT' }, { type: 'DOOR', width: 99, reason: 'LIMIT' },
      { type: 'OPENING', width: null, reason: 'INVALID_SIZE' },
      { type: 'DOOR', width: 0.8, reason: 'NO_WALL', edgeDistance: 1.25, angle: 12, onBoundary: false },
      { type: 'DOOR', width: 0.8, reason: 'OFF_WALL', edgeDistance: -1, angle: 120, onBoundary: 'yes' },
      ...Array.from({ length: 25 }, () => valid),
    ];
    const kept = droppedItemsOf({ openingsDroppedItems: items as never });
    expect(kept).toHaveLength(20);
    expect(kept.slice(0, 5)).toEqual([
      { type: 'DOOR', width: null, reason: 'LIMIT' }, { type: 'DOOR', width: null, reason: 'LIMIT' },
      { type: 'OPENING', width: null, reason: 'INVALID_SIZE' },
      { type: 'DOOR', width: 0.8, reason: 'NO_WALL', edgeDistance: 1.25, angle: 12, onBoundary: false },
      { type: 'DOOR', width: 0.8, reason: 'OFF_WALL' },
    ]);
    expect(kept.slice(5).every((item) => item.type === 'WINDOW')).toBe(true);
    expect(droppedItemsOf({ openingsDroppedItems: [{ type: 'DOOR', width: 1, reason: 'NO_WALL', onBoundary: null }] })).toEqual([
      { type: 'DOOR', width: 1, reason: 'NO_WALL', onBoundary: null }]);
    expect(droppedItemsOf({})).toEqual([]);
    expect(droppedItemsOf({ openingsDroppedItems: 'bad' as never })).toEqual([]);
  });
});

describe('P3-2g §6.4: interior walls refused by the API', () => {
  const refused = (code: string, message = 'Refused.', details?: unknown) => new ApiError(400, code, message, details);
  const bodies = () => jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body);
  it('a 400 STRUCTURE_OPENING_INVALID is recorded as API drops before one retry without hosts and openings', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    seed([room(0, { scan: partitionScan() })]);
    jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async (body) => {
      calls.push(`post:${body.captureKey}`);
      throw refused('STRUCTURE_OPENING_INVALID');
    });
    await scheduleHomeUpload(OWNER, SESSION);
    const [first, second] = bodies();
    expect(first!.structures!.map((structure) => structure.id)).toEqual(['w-0']);
    expect(first!.structureOpenings).toHaveLength(1);
    expect(second).not.toHaveProperty('structures');
    expect(second).not.toHaveProperty('structureOpenings');
    // The drops are written to the ledger before the retry.
    expect(calls.slice(0, 4)).toEqual(['ledger', `post:${KEYS[0]}`, 'ledger', `post:${KEYS[0]}`]);
    expect(ledger().rooms[0]).toMatchObject({ state: 'saved', openingsDropped: 1,
      openingsDroppedItems: [{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'API' }] });
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'STRUCTURE_OPENING_INVALID');
    warn.mockRestore();
  });
  it('an API without P3-2g (whitelist message) also retries; a non-structure 400 does not', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    seed([room(0, { scan: partitionScan() }), room(1, { scan: partitionScan() })]);
    jest.mocked(postCaptureHomeRoom)
      .mockImplementationOnce(async () => { throw refused('VALIDATION_FAILED', 'Some fields are invalid.', ['property structureOpenings should not exist']); })
      .mockImplementationOnce(async () => created() as never)
      .mockImplementationOnce(async () => { throw refused('POLYGON_INVALID'); });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(bodies()).toHaveLength(3);
    expect(bodies()[1]).not.toHaveProperty('structureOpenings');
    expect(ledger().rooms[0]).toMatchObject({ state: 'saved', openingsDroppedItems: [expect.objectContaining({ hostIssue: 'API' })] });
    expect(ledger().rooms[1]).toMatchObject({ state: 'failed', error: 'POLYGON_INVALID' });
    expect(ledger().rooms[1]).not.toHaveProperty('openingsDropped');
  });
  it('P3-2g-g R9: with a plain wall, the first retry leaves out only the plain wall; then every scanned wall', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const partition = wallFrom('partition', [0, 2], 0, 2.5);
    seed([room(0, { scan: scan([partition, wallFrom('plain', [4, 0], -Math.PI / 2, 1.5)], [['doors', on('door', partition, 1.5)]]) })]);
    jest.mocked(postCaptureHomeRoom)
      .mockImplementationOnce(async () => { throw refused('STRUCTURE_INVALID'); })
      .mockImplementationOnce(async () => { throw refused('STRUCTURE_INVALID'); });
    await scheduleHomeUpload(OWNER, SESSION);
    const [first, second, third] = bodies();
    expect(first!.structures!.map((structure) => structure.id)).toEqual(['w-0', 'w-1']);
    expect(second!.structures!.map((structure) => structure.id)).toEqual(['w-0']);
    expect(second!.structureOpenings).toHaveLength(1);
    expect(third).not.toHaveProperty('structures');
    expect(third).not.toHaveProperty('structureOpenings');
    // Only the last retry leaves an opening out.
    expect(ledger().rooms[0]).toMatchObject({ state: 'saved', openingsDropped: 1,
      openingsDroppedItems: [{ type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'API' }] });
  });
  it('retries at most once: a second refusal fails the room', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    seed([room(0, { scan: partitionScan() })]);
    jest.mocked(postCaptureHomeRoom).mockImplementation(async () => { throw refused('STRUCTURE_INVALID'); });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(bodies()).toHaveLength(2);
    expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'STRUCTURE_INVALID' });
  });
  it('a room without interior walls is not retried on a structure error', async () => {
    seed([room(0)]);
    jest.mocked(postCaptureHomeRoom).mockImplementation(async () => { throw refused('STRUCTURE_INVALID'); });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(bodies()).toHaveLength(1);
  });
  it('droppedItemsOf keeps INTERIOR_WALL; an unknown hostIssue drops only that field', () => {
    expect(droppedItemsOf({ openingsDroppedItems: [
      { type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'JUNCTION' },
      { type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'MOON' },
    ] as never })).toEqual([
      { type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL', hostIssue: 'JUNCTION' },
      { type: 'DOOR', width: 0.9, reason: 'INTERIOR_WALL' },
    ]);
  });
});

describe('P3-5a: a session that adds rooms to an existing home', () => {
  const start = () => useHomeCaptureStore.setState({ resume: { [SESSION]: { homeId: 'home-1' } } });

  it('posts every room with the chosen homeId (no homeName), unplaced, and keeps the id in the ledger', async () => {
    start();
    seed([room(0), room(1)]);
    jest.mocked(fetchHome).mockResolvedValue({ ...homeDetail(), levels: [{ id: 'level-0', name: 'Zemin kat', elevation: 0, sortOrder: 0 }, { id: 'level-1', name: '1. kat', elevation: 2.8, sortOrder: 1 }] } as never);
    await scheduleHomeUpload(OWNER, SESSION);
    const bodies = jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body);
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toMatchObject({ homeId: 'home-1', placed: false });
      expect(body).not.toHaveProperty('homeName');
      expect(body).not.toHaveProperty('x');
    }
    expect(ledger()).toMatchObject({ homeId: 'home-1', resume: { homeId: 'home-1', levels: [0, 2.8] }, rooms: { 0: { state: 'saved' }, 1: { state: 'saved' } } });
  });

  it('writes the resume intent to the ledger before the first POST and the first POST after an app restart still joins the home', async () => {
    jest.useFakeTimers();
    start();
    seed([room(0)]);
    let onDiskAtPost: unknown;
    jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async () => { onDiskAtPost = clone(ledger()); throw network(); });
    await scheduleHomeUpload(OWNER, SESSION);
    // The intent was already on disk when the first POST went out.
    expect(onDiskAtPost).toMatchObject({ homeId: 'home-1', resume: { homeId: 'home-1' } });
    // The store entry is taken over by the ledger.
    expect(useHomeCaptureStore.getState().resume).toEqual({});
    expect(ledger()).toMatchObject({ homeId: 'home-1', resume: { homeId: 'home-1' }, rooms: { 0: { state: 'pending' } } });
    // The app dies here: nothing is left in memory, the pass runs again from the files alone.
    resetHomeUploaderForTests();
    jest.mocked(postCaptureHomeRoom).mockClear();
    jest.useRealTimers();
    await scheduleHomeUpload(OWNER, SESSION, { force: true });
    expect(jest.mocked(postCaptureHomeRoom).mock.calls[0]![0]).toMatchObject({ homeId: 'home-1', placed: false });
    expect(jest.mocked(postCaptureHomeRoom).mock.calls[0]![0]).not.toHaveProperty('homeName');
  });

  it('a non-resume session writes its ledger exactly as before (no resume key, no extra write before the first POST)', async () => {
    seed([room(0)]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(calls.slice(0, 2)).toEqual(['ledger', `post:${KEYS[0]}`]);
    expect(ledger()).not.toHaveProperty('resume');
  });

  it('without a group the rooms go to the home’s lowest level, not the session’s own datum elevation', async () => {
    start();
    const file = layout(1, [0]);
    file.rooms[0]!.placement = { yaw: 0, x: 0, z: 0, floorY: 3 };
    file.stories = [{ story: 0, floorY: 3 }];
    seed([room(0)], { layout: file });
    jest.mocked(fetchHome).mockResolvedValue({ ...homeDetail(), levels: [{ id: 'l-b', name: 'Bodrum kat', elevation: -2.8, sortOrder: 0 }, { id: 'level-0', name: 'Zemin kat', elevation: 0, sortOrder: 1 }] } as never);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(jest.mocked(postCaptureHomeRoom).mock.calls[0]![0]).toMatchObject({ placed: false, levelElevation: -2.8 });
    expect(jest.mocked(putCaptureLayout).mock.calls.at(-1)![1].spaces[0]).toEqual({ captureKey: KEYS[0], placed: false });
  });

  it('a failed home fetch leaves `levels` unset (not []) and a later pass fetches again', async () => {
    jest.useFakeTimers();
    start();
    seed([room(0)]);
    jest.mocked(fetchHome).mockRejectedValueOnce(network());
    await scheduleHomeUpload(OWNER, SESSION);
    expect(ledger().resume).toEqual({ homeId: 'home-1' });
    expect(ledger().resume).not.toHaveProperty('levels');
    jest.mocked(fetchHome).mockResolvedValue({ ...homeDetail(), levels: [{ id: 'level-0', name: 'Zemin kat', elevation: 0, sortOrder: 0 }, { id: 'level-1', name: '1. kat', elevation: 2.8, sortOrder: 1 }] } as never);
    await scheduleHomeUpload(OWNER, SESSION, { force: true });
    expect(ledger().resume).toMatchObject({ levels: [0, 2.8] });
  });

  it('the layout names only this session’s rooms, unplaced and without connections', async () => {
    start();
    seed([room(0), room(1)]);
    await scheduleHomeUpload(OWNER, SESSION);
    const body = jest.mocked(putCaptureLayout).mock.calls.at(-1)![1];
    expect(body.spaces).toEqual([{ captureKey: KEYS[0], placed: false }, { captureKey: KEYS[1], placed: false }]);
    expect(body.connections).toEqual([]);
    expect(body.levels).toEqual([]);
  });

  it('a session without resume is unchanged: placed rooms, own frame', async () => {
    seed([room(0)]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(jest.mocked(postCaptureHomeRoom).mock.calls[0]![0]).toMatchObject({ placed: true, homeName: 'Evim' });
    expect(ledger()).not.toHaveProperty('resume');
  });

  it('a gone home is not replaced by a new one: the room fails with HOME_NOT_FOUND and nothing is created', async () => {
    start();
    seed([room(0)]);
    jest.mocked(postCaptureHomeRoom).mockRejectedValue(new ApiError(404, 'HOME_NOT_FOUND', 'gone'));
    await scheduleHomeUpload(OWNER, SESSION);
    expect(jest.mocked(postCaptureHomeRoom)).toHaveBeenCalledTimes(1);
    expect(ledger()).toMatchObject({ homeId: 'home-1', rooms: { 0: { state: 'failed', error: 'HOME_NOT_FOUND' } } });
  });

  it('P3-2g-d: a door kept on an interior wall is matched with an outer door of the next room; its opening id is posted', () => {
    const frame = { rotation: 0, minX: 0, minZ: 0, floorY: 0 };
    const ledgerRoom = (key: string, id: string) => ({ captureKey: key, state: 'saved', roomId: `room-${id}`, spaceId: id, chip: 'living', frame });
    const base: HomeCaptureLedger = {
      version: 1, sessionId: SESSION, homeId: 'home-1', homeName: 'Evim', layout: { sentRevision: null, anchor: 0 },
      rooms: { 0: ledgerRoom(KEYS[0]!, 's0'), 1: ledgerRoom(KEYS[1]!, 's1') },
    } as never;
    const file = layout(2, [0, 1]);
    file.rooms[0]!.placement = { yaw: 0, x: 0, z: 0, floorY: 0 };
    file.rooms[1]!.placement = { yaw: 0, x: 2, z: 0, floorY: 0 };
    // Room 0 (4 x 3) has a partition at x = 2 (start (2,0), running +z); its door spans z 1.05..1.95. Room 1's west wall is at x = 2.
    const host = { id: 'h1', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: -Math.PI / 2 };
    const hostDoor = { id: 'hd', structureId: 'h1', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.05, swing: 'NONE' };
    const outerDoor = { id: 'od', type: 'DOOR', wallIndex: 3, offset: 1.05, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' };
    const detail = homeDetail(['s0', 's1']);
    detail.spaces[0]!.room = { ...detail.spaces[0]!.room, structures: [host] as never, structureOpenings: [hostDoor] as never };
    detail.spaces[1]!.room = { ...detail.spaces[1]!.room, openings: [outerDoor] as never };
    expect(buildLayoutBody(base, file, detail as never).connections).toEqual([
      { kind: 'DOOR', a: { captureKey: KEYS[0], openingId: 'hd' }, b: { captureKey: KEYS[1], openingId: 'od' } },
    ]);
    // An API without 2g-a omits the fields: the outer doors alone, no throw.
    const old = { ...detail, spaces: detail.spaces.map((space) => ({ ...space, room: { ...space.room, structures: undefined, structureOpenings: undefined } })) };
    expect(buildLayoutBody(base, file, old as never).connections).toEqual([]);
    // A host that is not a WALL, or an unknown host id, gives no door.
    expect(doorOpenings([], [hostDoor], [{ ...host, kind: 'COLUMN' }])).toEqual([]);
    expect(doorOpenings([], [{ ...hostDoor, structureId: 'zz' }], [host])).toEqual([]);
  });

  it('buildLayoutBody composes the group (5b writes it): rotation, shift, level height, names from the home’s levels', () => {
    const frame = { rotation: 0, minX: 0, minZ: 0, floorY: 0 };
    const base: HomeCaptureLedger = {
      version: 1, sessionId: SESSION, homeId: 'home-1', homeName: 'Evim', layout: { sentRevision: null, anchor: 0 },
      rooms: { 0: { captureKey: KEYS[0], state: 'saved', roomId: 'room-1', spaceId: 'space-1', chip: 'living', frame } },
    } as never;
    const file = layout(1, [0]);
    file.rooms[0]!.placement = { yaw: 0, x: 5, z: 0, floorY: 0 };
    const plain = buildLayoutBody(base, file, homeDetail(['space-1']) as never);
    expect(plain.spaces[0]).toMatchObject({ placed: true, x: 5, z: 0, levelElevation: 0 });
    const group = { dx: 10, dz: 2, yaw: Math.PI / 2, dy: 2.8 };
    const grouped = buildLayoutBody({ ...base, resume: { homeId: 'home-1', levels: [0], group } }, file, homeDetail(['space-1']) as never);
    const [rx, rz] = rotateY([5, 0], group.yaw);
    expect(grouped.spaces[0]).toMatchObject({ placed: true, levelElevation: 2.8, rotationY: group.yaw });
    expect((grouped.spaces[0] as { x: number }).x).toBeCloseTo(rx + 10, 3);
    expect((grouped.spaces[0] as { z: number }).z).toBeCloseTo(rz + 2, 3);
    // The session's datum level is the home's first floor: named from the home's levels, not "Zemin kat".
    expect(grouped.levels).toEqual([{ elevation: 2.8, name: i18n.t('capture.home.levels.above', { n: 1 }) }]);
  });
});

describe('P3-5a fixes: base level, kill before the first pass, a deleted home', () => {
  const levelsOf = (...elevations: number[]) => elevations.map((elevation, i) => ({ id: `level-${i}`, name: `L${i}`, elevation, sortOrder: i }));
  const start = (baseElevation?: number) => useHomeCaptureStore.setState({ resume: { [SESSION]: { homeId: 'home-1', ...(baseElevation !== undefined ? { baseElevation } : {}) } } });
  const homeWith = (...elevations: number[]) => jest.mocked(fetchHome).mockResolvedValue({ ...homeDetail(), levels: levelsOf(...elevations) } as never);
  const postedBodies = () => jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body);

  describe('defect 1: the level the scan starts on', () => {
    it('a scan started on the first floor (2.8) of a home [0, 2.8] is posted at 2.8, unplaced', async () => {
      start(2.8);
      seed([room(0), room(1)]);
      homeWith(0, 2.8);
      await scheduleHomeUpload(OWNER, SESSION);
      for (const body of postedBodies()) expect(body).toMatchObject({ homeId: 'home-1', placed: false, levelElevation: 2.8, levelName: i18n.t('capture.home.levels.above', { n: 1 }) });
      expect(ledger().resume).toMatchObject({ homeId: 'home-1', baseElevation: 2.8 });
    });
    it('a session that climbs a stair (0 and +2.9 in its own datum) started on 2.8 puts its second storey at about 5.7', async () => {
      start(2.8);
      const file = layout(2, [0, 1]);
      file.rooms[1]!.placement = { yaw: 0, x: 5, z: 0, floorY: 2.9 };
      file.rooms[1]!.story = 1;
      file.stories = [{ story: 0, floorY: 0 }, { story: 1, floorY: 2.9 }];
      seed([room(0), room(1)], { layout: file });
      homeWith(0, 2.8);
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, second] = postedBodies();
      expect(first!.levelElevation).toBeCloseTo(2.8, 5);
      expect(second!.levelElevation).toBeCloseTo(5.7, 5);
      expect(second).toMatchObject({ placed: false, levelName: i18n.t('capture.home.levels.above', { n: 2 }) });
    });
    it('"Yeni üst kat" on a home [0] posts at 3.0 as "1. kat"; "Yeni alt kat" at -3.0 as the basement', async () => {
      start(3);
      seed([room(0)]);
      homeWith(0);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(postedBodies()[0]).toMatchObject({ levelElevation: 3, levelName: i18n.t('capture.home.levels.above', { n: 1 }) });
      resetHomeUploaderForTests();
      jest.mocked(postCaptureHomeRoom).mockClear();
      disk = {};
      start(-3);
      seed([room(0)]);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(postedBodies()[0]).toMatchObject({ levelElevation: -3, levelName: i18n.t('capture.home.levels.basement') });
    });
    it('an old ledger without baseElevation keeps the lowest level of the home', async () => {
      start();
      seed([room(0)]);
      homeWith(0, 2.8);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(postedBodies()[0]).toMatchObject({ placed: false, levelElevation: 0 });
      expect(ledger().resume).not.toHaveProperty('baseElevation');
    });
  });

  describe('defect 4: the intent survives a kill before the first pass', () => {
    it('with only the stored intent (memory store empty) the first POST carries homeId and the ledger gets resume', async () => {
      await rememberResumeIntent(OWNER, SESSION, { homeId: 'home-1', baseElevation: 2.8 });
      expect(useHomeCaptureStore.getState().resume).toEqual({});
      seed([room(0)]);
      homeWith(0, 2.8);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(postedBodies()[0]).toMatchObject({ homeId: 'home-1', placed: false, levelElevation: 2.8 });
      expect(postedBodies()[0]).not.toHaveProperty('homeName');
      expect(ledger()).toMatchObject({ homeId: 'home-1', resume: { homeId: 'home-1', baseElevation: 2.8 } });
    });
    it('the intent is still stored after the ledger write, and a lost upload.json restores resume from it', async () => {
      await rememberResumeIntent(OWNER, SESSION, { homeId: 'home-1', baseElevation: 2.8 });
      seed([room(0)]);
      homeWith(0, 2.8);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(await readResumeIntent(OWNER, SESSION)).toEqual({ homeId: 'home-1', baseElevation: 2.8 });
      delete disk[SESSION]!.files['upload.json'];
      resetHomeUploaderForTests();
      jest.mocked(postCaptureHomeRoom).mockClear();
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(ledger()).toMatchObject({ homeId: 'home-1', resume: { homeId: 'home-1', baseElevation: 2.8 }, rooms: { 0: { state: 'saved' } } });
    });
    it('reconcileLedger restores resume and homeId from the intent when the ledger is lost; without an intent it adds nothing', () => {
      const files = [room(0)];
      const rebuilt = reconcileLedger(null, null, SESSION, files, { homeId: 'home-1', baseElevation: 3 });
      expect(rebuilt).toMatchObject({ homeId: 'home-1', resume: { homeId: 'home-1', baseElevation: 3 } });
      expect(reconcileLedger(null, null, SESSION, files)).not.toHaveProperty('resume');
      // A stored ledger that already has resume keeps it.
      const kept = reconcileLedger({ ...rebuilt, resume: { homeId: 'home-1', baseElevation: 5 } }, null, SESSION, files, { homeId: 'home-9', baseElevation: 3 });
      expect(kept.resume).toEqual({ homeId: 'home-1', baseElevation: 5 });
    });
    it('prunes the entries of sessions that no longer exist (after the grace period); a fresh entry stays', async () => {
      const old = '11111111-1111-4111-8111-111111111111';
      const fresh = '22222222-2222-4222-8222-222222222222';
      await rememberResumeIntent(OWNER, old, { homeId: 'home-1' }, Date.now() - 3 * 86_400_000);
      await rememberResumeIntent(OWNER, fresh, { homeId: 'home-1' });
      await rememberResumeIntent(OWNER, SESSION, { homeId: 'home-1' }, Date.now() - 3 * 86_400_000);
      seed([room(0)]);
      await resumeHomeUploads(OWNER);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(await readResumeIntent(OWNER, old)).toBeNull();
      expect(await readResumeIntent(OWNER, fresh)).not.toBeNull();
      expect(await readResumeIntent(OWNER, SESSION)).not.toBeNull();
    });
    it('a failed intent read fails the pass (retried later) instead of posting without homeId', async () => {
      jest.useFakeTimers();
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      const get = jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('storage'));
      try {
        seed([room(0)]);
        await scheduleHomeUpload(OWNER, SESSION);
        expect(postCaptureHomeRoom).not.toHaveBeenCalled();
      } finally {
        get.mockRestore();
      }
    });
  });

  describe('defect 3: the home was deleted', () => {
    it('records homeGone, holds every room (files kept), posts nothing more, and a second pass posts nothing', async () => {
      start(2.8);
      seed([room(0), room(1)]);
      homeWith(0, 2.8);
      jest.mocked(postCaptureHomeRoom).mockRejectedValue(new ApiError(404, 'HOME_NOT_FOUND', 'gone'));
      await scheduleHomeUpload(OWNER, SESSION);
      expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
      expect(ledger()).toMatchObject({ homeId: 'home-1', resume: { homeId: 'home-1', homeGone: true },
        rooms: { 0: { state: 'failed', error: 'HOME_NOT_FOUND' }, 1: { state: 'failed', error: 'HOME_NOT_FOUND' } } });
      expect(disk[SESSION]!.files['room-0.json']).toMatchObject({ scan: expect.anything() });
      expect(disk[SESSION]!.files['room-1.json']).toMatchObject({ scan: expect.anything() });
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
      expect(disk[SESSION]).toBeDefined();
    });
    it('a 404 on the layout PUT of a resumed session records homeGone too (and does not retry it)', async () => {
      start(0);
      seed([room(0)]);
      homeWith(0);
      jest.mocked(putCaptureLayout).mockRejectedValue(new ApiError(404, 'HOME_NOT_FOUND', 'gone'));
      await scheduleHomeUpload(OWNER, SESSION);
      expect(ledger().resume).toMatchObject({ homeGone: true });
      expect(ledger().layout.error).toBeUndefined();
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(putCaptureLayout).toHaveBeenCalledTimes(1);
    });
    it('a 404 on the level snapshot fetch records homeGone before any room is posted', async () => {
      start(0);
      seed([room(0)]);
      jest.mocked(fetchHome).mockRejectedValue(new ApiError(404, 'HOME_NOT_FOUND', 'gone'));
      await scheduleHomeUpload(OWNER, SESSION);
      expect(postCaptureHomeRoom).not.toHaveBeenCalled();
      expect(ledger()).toMatchObject({ resume: { homeGone: true }, rooms: { 0: { state: 'failed', error: 'HOME_NOT_FOUND' } } });
    });
    it('"save as a new home" posts without homeId, placed by the session layout, and the intent does not come back', async () => {
      await rememberResumeIntent(OWNER, SESSION, { homeId: 'home-1', baseElevation: 2.8 });
      seed([room(0), room(1)]);
      homeWith(0, 2.8);
      jest.mocked(postCaptureHomeRoom).mockRejectedValue(new ApiError(404, 'HOME_NOT_FOUND', 'gone'));
      await scheduleHomeUpload(OWNER, SESSION);
      // Nothing is posted until the user taps; the one failed attempt was the old home's.
      expect(postCaptureHomeRoom).toHaveBeenCalledTimes(1);
      jest.mocked(postCaptureHomeRoom).mockClear();
      jest.mocked(postCaptureHomeRoom).mockImplementation(async (body) => { calls.push(`post:${body.captureKey}`); return created('home-2') as never; });
      await saveResumedAsNewHome(OWNER, SESSION);
      const bodies = postedBodies();
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toMatchObject({ homeName: 'Evim', placed: true, levelElevation: 0 });
      expect(bodies[0]).not.toHaveProperty('homeId');
      expect(bodies[1]).toMatchObject({ homeId: 'home-2', placed: true });
      expect(ledger()).not.toHaveProperty('resume');
      expect(ledger()).toMatchObject({ homeId: 'home-2', rooms: { 0: { state: 'saved' }, 1: { state: 'saved' } } });
      expect(await readResumeIntent(OWNER, SESSION)).toBeNull();
      // Another pass (or a lost ledger) never turns it back into a resumed session.
      delete disk[SESSION]!.files['upload.json'];
      resetHomeUploaderForTests();
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(ledger()).not.toHaveProperty('resume');
    });
  });
});

describe('P3-5b S3: a resumed session without a group sends its session poses (capture-blocks@1)', () => {
  const frame = { rotation: 0, minX: 0, minZ: 0, floorY: 0 };
  const ledgerRoom = (key: string, id: string, extra: Record<string, unknown> = {}) => ({ captureKey: key, state: 'saved', roomId: `room-${id}`, spaceId: id, chip: 'living', frame, ...extra });
  const baseLedger = (resume: HomeCaptureLedger['resume'] | undefined, rooms: Record<number, unknown>, sessionId = SESSION): HomeCaptureLedger => ({
    version: 1, sessionId, homeId: 'home-1', homeName: 'Evim', layout: { sentRevision: null, anchor: 0 }, ...(resume ? { resume } : {}), rooms,
  } as never);
  /** Room 0 (4 x 3) at the origin and room 1 (4 x 3) 0.11 m east of it, yaw 0: their doors (wall 1 of room 0, wall 3 of room 1) face each other. */
  const twoRooms = () => {
    const file = layout(2, [0, 1]);
    file.rooms[0]!.placement = { yaw: 0, x: 0, z: 0, floorY: 0 };
    file.rooms[1]!.placement = { yaw: 0, x: 4.11, z: 0, floorY: 0 };
    return file;
  };
  const doorsHome = () => {
    const detail = homeDetail(['s0', 's1']);
    detail.spaces[0]!.room = { ...detail.spaces[0]!.room, openings: [{ id: 'od', type: 'DOOR', wallIndex: 1, offset: 1.05, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] as never };
    detail.spaces[1]!.room = { ...detail.spaces[1]!.room, openings: [{ id: 'nd', type: 'DOOR', wallIndex: 3, offset: 1.05, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] as never };
    return detail as never;
  };
  const rooms2 = () => ({ 0: ledgerRoom(KEYS[0]!, 's0'), 1: ledgerRoom(KEYS[1]!, 's1') });
  const DOOR = { kind: 'DOOR', a: { captureKey: KEYS[0], openingId: 'od' }, b: { captureKey: KEYS[1], openingId: 'nd' } };

  it('sends each room as placed:false with its session pose (key = session id), level and elevation, and its level joins `levels`', () => {
    const body = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2()), twoRooms(), doorsHome(), { captureBlocks: true });
    expect(body.spaces).toEqual([
      { captureKey: KEYS[0], placed: false, levelElevation: 0, elevation: 0, sessionPose: { key: SESSION, x: 0, z: 0, rotationY: 0 } },
      { captureKey: KEYS[1], placed: false, levelElevation: 0, elevation: 0, sessionPose: { key: SESSION, x: 4.11, z: 0, rotationY: 0 } },
    ]);
    expect(body.levels).toEqual([{ elevation: 0, name: expect.any(String) }]);
  });

  it('the level is the base level plus the room’s own storey (the existing baseElevation rule), the elevation its own floor offset', () => {
    const file = twoRooms();
    file.rooms[0]!.placement = { yaw: 0, x: 0, z: 0, floorY: 0 };
    file.rooms[1]!.placement = { yaw: 0, x: 4.11, z: 0, floorY: 3.1 };
    file.rooms[1]!.story = 1;
    file.stories = [{ story: 0, floorY: 0 }, { story: 1, floorY: 3 }];
    const body = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 2.8 }, rooms2()), file, doorsHome(), { captureBlocks: true });
    const items = body.spaces as { levelElevation: number; elevation: number }[];
    expect(items[0]!.levelElevation).toBe(2.8);
    expect(items[1]!.levelElevation).toBe(5.8);
    expect(items[1]!.elevation).toBeCloseTo(0.1, 6);
    expect(body.levels.map((l) => l.elevation)).toEqual(items.map((item) => item.levelElevation));
  });

  it('the pose is the unoverridden layout pose in the submitted frame: the yaw and the frame shift of the room are in it', () => {
    const file = twoRooms();
    file.rooms[1]!.placement = { yaw: Math.PI / 2, x: 6, z: 2, floorY: 0 };
    const framed = { 0: ledgerRoom(KEYS[0]!, 's0'), 1: ledgerRoom(KEYS[1]!, 's1', { frame: { rotation: 0, minX: 1, minZ: 2 } }) };
    const withFrame = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, framed), file, doorsHome(), { captureBlocks: true });
    const unframed = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2()), file, doorsHome(), { captureBlocks: true });
    const pose = (body: typeof withFrame) => (body.spaces[1] as { sessionPose: { x: number; z: number; rotationY: number } }).sessionPose;
    expect(Math.abs(pose(unframed).rotationY)).toBeGreaterThan(1);
    expect(pose(withFrame).rotationY).toBeCloseTo(pose(unframed).rotationY, 6);
    // Same as a placed room of the same frame would carry: x and z are the placement's, compensated by the frame (not the server's origin shift).
    const placed = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0, group: { dx: 0, dz: 0, yaw: 0, dy: 0 } }, framed), file, doorsHome(), { captureBlocks: true });
    expect(pose(withFrame)).toMatchObject({ x: (placed.spaces[1] as { x: number }).x, z: (placed.spaces[1] as { z: number }).z });
  });

  it('the key is the lower-case session id (iOS writes upper-case ids, the queue compares lower case, the server groups by the exact string)', () => {
    const upper = SESSION.toUpperCase();
    const body = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2(), upper), twoRooms(), doorsHome(), { captureBlocks: true });
    for (const item of body.spaces) expect((item as { sessionPose: { key: string } }).sessionPose.key).toBe(SESSION);
  });

  it('gate: without the capability the body is the 5a body (bare placed:false items, no levels, no connections among the new rooms)', () => {
    const ledgerValue = baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2());
    const old = buildLayoutBody(ledgerValue, twoRooms(), doorsHome());
    expect(old.spaces).toEqual([{ captureKey: KEYS[0], placed: false }, { captureKey: KEYS[1], placed: false }]);
    expect(old.levels).toEqual([]);
    expect(old.connections).toEqual([]);
    expect(buildLayoutBody(ledgerValue, twoRooms(), doorsHome(), { captureBlocks: false })).toEqual(old);
  });

  it('the doors among the new rooms are matched in the session frame and sent; a repeat sends the same list', () => {
    const ledgerValue = baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2());
    const first = buildLayoutBody(ledgerValue, twoRooms(), doorsHome(), { captureBlocks: true });
    const second = buildLayoutBody(ledgerValue, twoRooms(), doorsHome(), { captureBlocks: true });
    expect(first.connections).toEqual([DOOR]);
    expect(second).toEqual(first);
    // Only this session's rooms are ever named: an earlier session's link is never in the list (the server's scoped diff leaves it alone).
    const named = new Set([...first.spaces.map((s) => s.captureKey), ...first.connections.flatMap((c) => [c.a.captureKey, c.b.captureKey])]);
    expect([...named].every((key) => KEYS.includes(key))).toBe(true);
  });

  it('the session frame does not matter: the same pair turned and shifted as a whole gives the same connection', () => {
    const file = twoRooms();
    const turn = Math.PI / 2;
    // The pair of `twoRooms` turned by a quarter turn and shifted as a whole: room 1's (4.11, 0) offset is turned by the same rotation.
    const [ox, oz] = rotateY([4.11, 0], turn);
    file.rooms[0]!.placement = { yaw: turn, x: 10, z: 10, floorY: 0 };
    file.rooms[1]!.placement = { yaw: turn, x: 10 + ox, z: 10 + oz, floorY: 0 };
    const body = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2()), file, doorsHome(), { captureBlocks: true });
    expect(body.connections).toEqual([DOOR]);
    const unturned = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2()), twoRooms(), doorsHome(), { captureBlocks: true });
    expect(unturned.connections).toHaveLength(1);
  });

  it('a stair between the new rooms (STAIR_HALL below, a room one storey up) is sent too', () => {
    const file = layout(2, [0, 1]);
    file.rooms[0]!.placement = { yaw: 0, x: 0, z: 0, floorY: 0 };
    file.rooms[1]!.placement = { yaw: 0, x: 0, z: 0, floorY: 2.8 };
    file.rooms[1]!.story = 1;
    file.stories = [{ story: 0, floorY: 0 }, { story: 1, floorY: 2.8 }];
    const detail = homeDetail(['s0', 's1']);
    (detail.spaces[0] as { kind: string }).kind = 'STAIR_HALL';
    const body = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2()), file, detail as never, { captureBlocks: true });
    expect(body.connections).toEqual([{ kind: 'STAIR', a: { captureKey: KEYS[0] }, b: { captureKey: KEYS[1] } }]);
    expect(buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2()), file, detail as never).connections).toEqual([]);
  });

  it('a room without a layout fit sends no pose and no connection, and stays a bare placed:false item', () => {
    const file = twoRooms();
    file.rooms = file.rooms.filter((r) => r.index === 0);
    const body = buildLayoutBody(baseLedger({ homeId: 'home-1', baseElevation: 0 }, rooms2()), file, doorsHome(), { captureBlocks: true });
    expect(body.spaces[0]).toMatchObject({ captureKey: KEYS[0], sessionPose: { key: SESSION } });
    expect(body.spaces[1]).toEqual({ captureKey: KEYS[1], placed: false });
    expect(body.connections).toEqual([]);
    // A ledger of an older build (no base level) cannot trust a level either: no pose.
    const old = buildLayoutBody(baseLedger({ homeId: 'home-1' }, rooms2()), twoRooms(), doorsHome(), { captureBlocks: true });
    expect(old.spaces).toEqual([{ captureKey: KEYS[0], placed: false }, { captureKey: KEYS[1], placed: false }]);
  });

  it('a session without resume, or with a group, is unchanged by the option (byte-identical body)', () => {
    const plain = baseLedger(undefined, rooms2());
    expect(JSON.stringify(buildLayoutBody(plain, twoRooms(), doorsHome(), { captureBlocks: true }))).toBe(JSON.stringify(buildLayoutBody(plain, twoRooms(), doorsHome())));
    const grouped = baseLedger({ homeId: 'home-1', baseElevation: 0, group: { dx: 10, dz: 0, yaw: 0, dy: 0 } }, rooms2());
    expect(JSON.stringify(buildLayoutBody(grouped, twoRooms(), doorsHome(), { captureBlocks: true }))).toBe(JSON.stringify(buildLayoutBody(grouped, twoRooms(), doorsHome())));
  });

  it('the pass reads the capability once per layout and sends the poses; the same connections go out on every PUT, also a later one', async () => {
    jest.mocked(fetchServerCapabilities).mockResolvedValue([CAPTURE_BLOCKS_CAPABILITY]);
    useHomeCaptureStore.setState({ resume: { [SESSION]: { homeId: 'home-1', baseElevation: 0 } } });
    seed([room(0), room(1)], { layout: twoRooms() });
    jest.mocked(postCaptureHomeRoom).mockImplementation(async (body) => {
      const result = created();
      (result.room.document as { openings: unknown[] }).openings = [{ id: result.spaceId === 'space-1' ? 'od' : 'nd', type: 'DOOR', wallIndex: result.spaceId === 'space-1' ? 1 : 3, offset: 1.05, width: 0.9, height: 2.1 }];
      calls.push(`post:${body.captureKey}`);
      return result as never;
    });
    jest.mocked(fetchHome).mockImplementation(async () => doorsHomeFor() as never);
    const doorsHomeFor = () => {
      const detail = doorsHome() as unknown as ReturnType<typeof homeDetail>;
      (detail as { spaces: unknown[] }).spaces = (detail.spaces as { id: string }[]).map((s) => ({ ...s, id: s.id === 's0' ? 'space-1' : 'space-2' }));
      return detail;
    };
    jest.mocked(putCaptureLayout).mockImplementation(async () => ({ ...doorsHomeFor(), skipped: [] }) as never);
    await scheduleHomeUpload(OWNER, SESSION);
    const bodies = () => jest.mocked(putCaptureLayout).mock.calls.map(([, body]) => body);
    const last = bodies().at(-1)!;
    expect(last.spaces).toEqual([
      expect.objectContaining({ captureKey: KEYS[0], placed: false, sessionPose: { key: SESSION, x: 0, z: 0, rotationY: 0 } }),
      expect.objectContaining({ captureKey: KEYS[1], placed: false, sessionPose: { key: SESSION, x: 4.11, z: 0, rotationY: 0 } }),
    ]);
    expect(last.connections).toEqual([DOOR]);
    // A review edit after the final acknowledgement sends another PUT: it repeats the connection (the layout diff would delete it otherwise).
    const before = bodies().length;
    await updateHomeLedger(OWNER, SESSION, (l) => { l.layout.dirty = true; });
    expect(bodies().length).toBe(before + 1);
    expect(bodies().at(-1)).toEqual(last);
  });

  it('an API without the capability gets the 5a body from the pass', async () => {
    jest.mocked(fetchServerCapabilities).mockResolvedValue(['structure-drop@1', 'home-merge@1']);
    useHomeCaptureStore.setState({ resume: { [SESSION]: { homeId: 'home-1', baseElevation: 0 } } });
    seed([room(0), room(1)], { layout: twoRooms() });
    await scheduleHomeUpload(OWNER, SESSION);
    expect(jest.mocked(putCaptureLayout).mock.calls.at(-1)![1]).toEqual({ levels: [], spaces: [{ captureKey: KEYS[0], placed: false }, { captureKey: KEYS[1], placed: false }], connections: [] });
  });

  it('a failed capability read is not "old API": nothing is sent, the revision is not marked as sent and the pass retries', async () => {
    jest.useFakeTimers();
    useHomeCaptureStore.setState({ resume: { [SESSION]: { homeId: 'home-1', baseElevation: 0 } } });
    seed([room(0)], { layout: layout(1, [0]) });
    jest.mocked(fetchServerCapabilities).mockRejectedValueOnce(new Error('health timeout'));
    await scheduleHomeUpload(OWNER, SESSION);
    expect(jest.mocked(putCaptureLayout)).not.toHaveBeenCalled();
    expect(ledger().layout.sentRevision).toBeNull();
    expect(ledger().layout.errorRevision ?? null).toBeNull();
    expect(useHomeCaptureStore.getState().sessions[SESSION]?.retrying).toBe(true);
    // The retry asks again and now sends the pose.
    jest.mocked(fetchServerCapabilities).mockResolvedValue([CAPTURE_BLOCKS_CAPABILITY]);
    jest.useRealTimers();
    await scheduleHomeUpload(OWNER, SESSION, { force: true });
    expect(jest.mocked(putCaptureLayout).mock.calls.at(-1)![1].spaces[0]).toMatchObject({ placed: false, sessionPose: { key: SESSION } });
  });

  it('a session without resume never reads the capabilities', async () => {
    seed([room(0)]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(jest.mocked(fetchServerCapabilities)).not.toHaveBeenCalled();
  });
});

describe('review 2 (2026-11-15): P2, P3 and the degraded body', () => {
  const frame = { rotation: 0, minX: 0, minZ: 0, floorY: 0 };
  const startBlock = () => useHomeCaptureStore.setState({ resume: { [SESSION]: { homeId: 'home-1', baseElevation: 0 } } });
  const savedRoom = (key: string, id: string, extra: Record<string, unknown> = {}) => ({ captureKey: key, state: 'saved', roomId: `room-${id}`, spaceId: id, chip: 'living', frame, ...extra });
  const baseLedger = (rooms: Record<number, unknown>, resume?: HomeCaptureLedger['resume']): HomeCaptureLedger =>
    ({ version: 1, sessionId: SESSION, homeId: 'home-1', homeName: 'Evim', layout: { sentRevision: null, anchor: 0 }, ...(resume ? { resume } : {}), rooms }) as never;
  const twoRooms = () => {
    const file = layout(2, [0, 1]);
    file.rooms[0]!.placement = { yaw: 0, x: 0, z: 0, floorY: 0 };
    file.rooms[1]!.placement = { yaw: 0, x: 4.11, z: 0, floorY: 0 };
    return file;
  };
  const withDoors = () => {
    const detail = homeDetail(['s0', 's1']) as unknown as { spaces: { room: Record<string, unknown> }[]; connections: unknown[] };
    detail.spaces[0]!.room = { ...detail.spaces[0]!.room, openings: [{ id: 'od', type: 'DOOR', wallIndex: 1, offset: 1.05, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] };
    detail.spaces[1]!.room = { ...detail.spaces[1]!.room, openings: [{ id: 'nd', type: 'DOOR', wallIndex: 3, offset: 1.05, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] };
    return detail;
  };
  const captureLink = { id: 'c1', kind: 'DOOR', spaceAId: 's0', spaceBId: 's1', openingAId: 'od', openingBId: 'nd', params: null, source: 'CAPTURE', stale: false };
  const DOOR = { kind: 'DOOR', a: { captureKey: KEYS[0], openingId: 'od' }, b: { captureKey: KEYS[1], openingId: 'nd' } };
  /** What `reconcileLedger` makes of a lost `upload.json`: the tombstones say `saved`, but no frame, origin or chip survives. */
  const rebuilt = (resume?: HomeCaptureLedger['resume']) => reconcileLedger(null, null, SESSION, [
    { version: 1, index: 0, captureKey: KEYS[0]!, uploaded: true, final: true, homeId: 'home-1', roomId: 'room-s0', spaceId: 's0' },
    { version: 1, index: 1, captureKey: KEYS[1]!, uploaded: true, final: true, homeId: 'home-1', roomId: 'room-s1', spaceId: 's1' },
  ] as never, resume ? { homeId: 'home-1', ...(resume.baseElevation !== undefined ? { baseElevation: resume.baseElevation } : {}) } : null);

  describe('P2: the folder is not deleted while the session pose was not sent', () => {
    beforeEach(() => { jest.mocked(fetchServerCapabilities).mockResolvedValue([CAPTURE_BLOCKS_CAPABILITY]); });

    it('a resumed session whose layout PUT failed for good: no delete on "Bitti", the error and a retry stay, a later successful PUT deletes', async () => {
      startBlock();
      seed([room(0)], { layout: layout(1, [0]) });
      jest.mocked(putCaptureLayout).mockRejectedValueOnce(new ApiError(422, 'HOME_LIMIT', 'limit'));
      await scheduleHomeUpload(OWNER, SESSION);
      expect(ledger().layout).toMatchObject({ errorRevision: 1, error: 'HOME_LIMIT', dirty: false });
      const view = () => useHomeCaptureStore.getState().sessions[SESSION]!;
      // The review stays unlocked for edits (unchanged), but the pose never reached the server: the session is not "delivered".
      expect(finalLayoutAcknowledged(view())).toBe(true);
      expect(buildReviewModel(view(), undefined, () => 'x').layoutError).toBe('HOME_LIMIT');
      await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
      expect(native.deleteHomeCapture).not.toHaveBeenCalled();
      expect(disk[SESSION]).toBeDefined();
      expect(finalLayoutDelivered(view())).toBe(false);
      // The review's retry (see home-review.tsx): the PUT is sent again; once it is accepted the folder may go.
      await updateHomeLedger(OWNER, SESSION, (value) => { value.layout.errorRevision = null; delete value.layout.error; value.layout.dirty = true; });
      expect(putCaptureLayout).toHaveBeenCalledTimes(2);
      expect(jest.mocked(putCaptureLayout).mock.calls.at(-1)![1].spaces[0]).toMatchObject({ placed: false, sessionPose: { key: SESSION } });
      expect(native.deleteHomeCapture).toHaveBeenCalledWith(OWNER, SESSION);
    });

    it('a 400 for a pose out of range and three local errors are not delivery either', async () => {
      startBlock();
      seed([room(0)], { layout: layout(1, [0]) });
      jest.mocked(putCaptureLayout).mockRejectedValueOnce(new ApiError(400, 'VALIDATION_FAILED', 'pose out of range'));
      await scheduleHomeUpload(OWNER, SESSION);
      await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
      expect(native.deleteHomeCapture).not.toHaveBeenCalled();
      expect(finalLayoutDelivered(useHomeCaptureStore.getState().sessions[SESSION]!)).toBe(false);
    });

    it('a session that is not resumed is exactly as before: the error settles the revision and "Bitti" deletes', async () => {
      seed([room(0)]);
      jest.mocked(putCaptureLayout).mockRejectedValue(new ApiError(422, 'HOME_LIMIT', 'limit'));
      await scheduleHomeUpload(OWNER, SESSION);
      const view = useHomeCaptureStore.getState().sessions[SESSION]!;
      expect(finalLayoutDelivered(view)).toBe(true);
      await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
      expect(native.deleteHomeCapture).toHaveBeenCalledWith(OWNER, SESSION);
    });

    it('a resumed session whose PUT went through is delivered and "Bitti" deletes', async () => {
      startBlock();
      seed([room(0)], { layout: layout(1, [0]) });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(finalLayoutDelivered(useHomeCaptureStore.getState().sessions[SESSION]!)).toBe(true);
      await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
      expect(native.deleteHomeCapture).toHaveBeenCalledWith(OWNER, SESSION);
    });

    it('a session that is still dirty or not ended is not delivered', async () => {
      startBlock();
      seed([room(0)], { layout: layout(1, [0]) });
      await scheduleHomeUpload(OWNER, SESSION);
      const view = useHomeCaptureStore.getState().sessions[SESSION]!;
      expect(finalLayoutDelivered({ ...view, ledger: { ...view.ledger, layout: { ...view.ledger.layout, dirty: true } } })).toBe(false);
      expect(finalLayoutDelivered({ ...view, entry: { ...view.entry, active: true }, session: null })).toBe(false);
    });
  });

  describe('P3: a ledger that cannot compute the connections never shrinks the links of its rooms', () => {
    it('a rebuilt ledger (no frames) repeats the CAPTURE links of the server instead of naming the rooms with an empty list', () => {
      const home = withDoors();
      home.connections = [captureLink];
      const body = buildLayoutBody(rebuilt({ homeId: 'home-1', baseElevation: 0 }), twoRooms(), home as never, { captureBlocks: true });
      expect(body.spaces.map((s) => s.captureKey)).toEqual([KEYS[0], KEYS[1]]);
      expect(body.connections).toEqual([DOOR]);
    });
    it('the same for a rebuilt ledger of a session that is not resumed', () => {
      const home = withDoors();
      home.connections = [captureLink, { ...captureLink, id: 'c2', kind: 'STAIR', openingAId: null, openingBId: null }];
      const body = buildLayoutBody(rebuilt(), twoRooms(), home as never);
      expect(body.connections).toEqual([DOOR, { kind: 'STAIR', a: { captureKey: KEYS[0] }, b: { captureKey: KEYS[1] } }]);
    });
    it('layout.json reading as null (revision 0) is the same case', () => {
      const home = withDoors();
      home.connections = [captureLink];
      const ledgerValue = baseLedger({ 0: savedRoom(KEYS[0]!, 's0'), 1: savedRoom(KEYS[1]!, 's1') }, { homeId: 'home-1', baseElevation: 0 });
      expect(buildLayoutBody(ledgerValue, null, home as never, { captureBlocks: true }).connections).toEqual([DOOR]);
      expect(buildLayoutBody(ledgerValue, null, home as never).connections).toEqual([DOOR]);
    });
    it('only the CAPTURE rows are repeated; a USER link (never touched by a layout) and a row of another session are left out', () => {
      const home = withDoors();
      home.connections = [captureLink, { ...captureLink, id: 'u1', source: 'USER' }, { ...captureLink, id: 'o1', spaceAId: 'other-a', spaceBId: 'other-b', openingAId: 'x', openingBId: 'y' }];
      const body = buildLayoutBody(rebuilt({ homeId: 'home-1', baseElevation: 0 }), twoRooms(), home as never, { captureBlocks: true });
      expect(body.connections).toEqual([DOOR]);
    });
    it('a row that cannot be named by capture keys (an endpoint outside the session) makes the body unprovable', () => {
      const home = withDoors() as unknown as ReturnType<typeof homeDetail>;
      home.spaces = [...home.spaces, ...homeDetail(['other-room']).spaces];
      home.connections = [{ ...captureLink, spaceBId: 'other-room' }] as never;
      expect(() => buildLayoutBody(rebuilt({ homeId: 'home-1', baseElevation: 0 }), twoRooms(), home as never, { captureBlocks: true })).toThrow(LayoutUnprovable);
    });
    it('D8 stays: a normal session computes its connections from the frames and repeats nothing from the server', () => {
      const home = withDoors();
      home.connections = [{ ...captureLink, id: 'stale-one', openingAId: 'gone' }];
      const ledgerValue = baseLedger({ 0: savedRoom(KEYS[0]!, 's0'), 1: savedRoom(KEYS[1]!, 's1') }, { homeId: 'home-1', baseElevation: 0 });
      const body = buildLayoutBody(ledgerValue, twoRooms(), home as never, { captureBlocks: true });
      expect(body.connections).toEqual([DOOR]);
      expect(buildLayoutBody(ledgerValue, twoRooms(), home as never, { captureBlocks: true })).toEqual(body);
    });
    it('the pass after a lost ledger sends the server links in the PUT; a body that cannot be proven sends nothing and marks nothing', async () => {
      startBlock();
      jest.mocked(fetchServerCapabilities).mockResolvedValue([CAPTURE_BLOCKS_CAPABILITY]);
      seed([
        { version: 1, index: 0, captureKey: KEYS[0]!, uploaded: true, final: true, homeId: 'home-1', roomId: 'room-s0', spaceId: 's0' },
        { version: 1, index: 1, captureKey: KEYS[1]!, uploaded: true, final: true, homeId: 'home-1', roomId: 'room-s1', spaceId: 's1' },
      ] as never, { layout: twoRooms() });
      const home = withDoors();
      home.connections = [captureLink];
      jest.mocked(fetchHome).mockResolvedValue(home as never);
      jest.mocked(putCaptureLayout).mockResolvedValue({ ...home, skipped: [] } as never);
      await scheduleHomeUpload(OWNER, SESSION);
      const bodies = jest.mocked(putCaptureLayout).mock.calls.map(([, body]) => body);
      expect(bodies.length).toBeGreaterThan(0);
      for (const body of bodies) expect(body.connections).toEqual([DOOR]);
      // Unprovable: the server row names a space outside the session.
      jest.mocked(putCaptureLayout).mockClear();
      const odd = withDoors() as unknown as ReturnType<typeof homeDetail>;
      odd.spaces = [...odd.spaces, ...homeDetail(['other-room']).spaces];
      odd.connections = [{ ...captureLink, spaceBId: 'other-room' }] as never;
      jest.mocked(fetchHome).mockResolvedValue(odd as never);
      await updateHomeLedger(OWNER, SESSION, (value) => { value.layout.dirty = true; value.layout.sentRevision = null; });
      expect(putCaptureLayout).not.toHaveBeenCalled();
      expect(ledger().layout.sentRevision ?? null).toBeNull();
    });
  });

  describe('minor 4: a body sent without block fields is re-sent once the API lists capture-blocks@1', () => {
    it('is recorded in the ledger, kept for a later pass, and re-sent with the poses once the capability appears (a fresh read is asked for)', async () => {
      startBlock();
      seed([room(0)], { layout: layout(1, [0]) });
      jest.mocked(fetchServerCapabilities).mockResolvedValue(['home-merge@1']);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(jest.mocked(putCaptureLayout).mock.calls.at(-1)![1].spaces).toEqual([{ captureKey: KEYS[0], placed: false }]);
      expect(ledger().layout).toMatchObject({ sentRevision: 1, dirty: false, degraded: true });
      // Not delivered: "Bitti" keeps the folder while the body is the degraded one.
      await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
      expect(native.deleteHomeCapture).not.toHaveBeenCalled();
      expect(finalLayoutDelivered(useHomeCaptureStore.getState().sessions[SESSION]!)).toBe(false);
      // Still old: no second PUT.
      expect(putCaptureLayout).toHaveBeenCalledTimes(1);
      // The API was upgraded; the next pass (the app comes to the foreground) asks again, with a fresh read.
      jest.mocked(fetchServerCapabilities).mockClear();
      jest.mocked(fetchServerCapabilities).mockResolvedValue([CAPTURE_BLOCKS_CAPABILITY]);
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(fetchServerCapabilities).toHaveBeenCalledWith({ refresh: true });
      expect(putCaptureLayout).toHaveBeenCalledTimes(2);
      expect(jest.mocked(putCaptureLayout).mock.calls.at(-1)![1].spaces[0]).toMatchObject({ placed: false, sessionPose: { key: SESSION } });
      expect(useHomeCaptureStore.getState().sessions[SESSION]!.ledger.layout.degraded).toBeUndefined();
      expect(native.deleteHomeCapture).toHaveBeenCalledWith(OWNER, SESSION);
    });
    it('a failed fresh read leaves the session as it was (no PUT, no error)', async () => {
      startBlock();
      seed([room(0)], { layout: layout(1, [0]) });
      jest.mocked(fetchServerCapabilities).mockResolvedValueOnce([]);
      await scheduleHomeUpload(OWNER, SESSION);
      jest.mocked(fetchServerCapabilities).mockRejectedValue(new Error('health timeout'));
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(putCaptureLayout).toHaveBeenCalledTimes(1);
      expect(ledger().layout).toMatchObject({ sentRevision: 1, degraded: true });
    });
    it('a session that is not resumed never reads the capabilities and has no degraded mark', async () => {
      seed([room(0)]);
      await scheduleHomeUpload(OWNER, SESSION);
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(fetchServerCapabilities).not.toHaveBeenCalled();
      expect(ledger().layout.degraded).toBeUndefined();
    });
  });
});

describe('review 2 minor 5: the folders on this phone are published for the home screen gate', () => {
  const list = () => useHomeCaptureStore.getState().localSessions;
  it('is unknown (null) until the app has listed the folders, then holds their lower-case ids', async () => {
    seed([room(0)], { layout: layout(1, [0]) });
    expect(list()).toBeNull();
    await resumeHomeUploads(OWNER);
    expect(list()).toEqual([SESSION]);
  });
  it('a failed listing leaves the answer unknown', async () => {
    jest.mocked(native.listHomeCaptures).mockRejectedValueOnce(new Error('storage'));
    await resumeHomeUploads(OWNER);
    expect(list()).toBeNull();
  });
  it('a folder leaves the list when "Bitti" deleted it', async () => {
    seed([room(0)]);
    await resumeHomeUploads(OWNER);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(list()).toEqual([SESSION]);
    await updateHomeLedger(OWNER, SESSION, (value) => { value.reviewed = true; });
    expect(native.deleteHomeCapture).toHaveBeenCalled();
    expect(list()).toEqual([]);
  });
  it('a folder that is found gone by a pass leaves the list', async () => {
    seed([room(0)]);
    await resumeHomeUploads(OWNER);
    await scheduleHomeUpload(OWNER, SESSION); // the pass resumeHomeUploads started settles first
    delete disk[SESSION];
    await scheduleHomeUpload(OWNER, SESSION);
    expect(list()).toEqual([]);
  });
  it('a sign-out stop makes it unknown again', async () => {
    seed([room(0)]);
    await resumeHomeUploads(OWNER);
    expect(list()).toEqual([SESSION]);
    resetHomeUploaderForTests();
    expect(list()).toBeNull();
  });
});


describe('M9-2 J2: detector items of a home room (the room file\'s marks)', () => {
  const detectedMark = (key: string, anchor: CaptureMark['anchor'], surface: CaptureMark['surface'], position: CaptureMark['position'], size: [number, number] = [0.5, 0.8], extra: Partial<CaptureMark> = {}): CaptureMark =>
    ({ key, anchor, surface, position, method: 'detector', reseated: true, origin: 'detected', size, score: 0.9, n: 4, clusterId: '5f0c2f6e-7a3b-4c1d-9e2a-0b1c2d3e4f50', ...extra });
  const radiator = () => detectedMark('climate.radiator', 'WALL', 'wall', [2, 0.5, 0], [1, 0.5]);
  const plant = () => detectedMark('decor.plant', 'FLOOR', 'floor', [2.5, 0, 2]);
  const curtain: CaptureMark = { key: 'textiles.curtain', anchor: 'WALL', surface: 'wall', position: [1, 1, 0], method: 'capturedRoom', reseated: true };
  const marksField = (items: CaptureMark[], extra: Record<string, unknown> = {}) => ({ version: 1, state: 'committed', detectorStatus: null, items, rawScanId: null, ...extra });
  const row = (type: string) => ({ type, textVersion: 1, withdrawnAt: null, grantedAt: '2026-10-01T00:00:00Z' });
  const flaggedMe = (detector = true) => ({
    consents: [consent, ...(detector ? [row('DETECTOR'), row('OBJECT_PHOTOS')] : [])],
    features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true },
    consentRequirements: { DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1 },
  });
  const refused = (code: string, message = 'Refused.', details?: unknown) => new ApiError(400, code, message, details);
  /** The API as it answers: the stored room holds the objects of the body it accepted. */
  const stores = (body: { capturedObjects: unknown[]; captureKey?: string }) => {
    const answer = created() as unknown as { room: { document: Record<string, unknown> } };
    answer.room.document.capturedObjects = body.capturedObjects;
    return answer as never;
  };
  const bodies = () => jest.mocked(postCaptureHomeRoom).mock.calls.map(([body]) => body);
  const detectorOf = (body: { capturedObjects: { source?: string }[] }) => body.capturedObjects.filter((object) => object.source === 'DETECTOR');
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.mocked(queryClient.fetchQuery).mockResolvedValue(flaggedMe() as never);
    // The cache the per-room check reads (`/me` as it is now): the same account as the pass's.
    jest.mocked(queryClient.getQueryData).mockReturnValue(flaggedMe() as never);
    jest.mocked(postCaptureHomeRoom).mockImplementation(async (body) => { calls.push(`post:${body.captureKey}`); return stores(body); });
  });
  afterEach(() => { warn.mockRestore(); wire.length = 0; jest.mocked(acceptDetectedSuggestions).mockClear(); jest.mocked(queryClient.getQueryData).mockReset(); jest.mocked(normalizeCapture).mockClear(); });

  // M9-7b S2: `captureQuality` is a new POST key BEHIND the capability flag `capture-quality@1`. `postCaptureHomeRoom` is mocked in this file, so the mock runs the
  // real wrapper (`postWithCaptureQuality`) and records the body as it would go on the wire (`wire`); the real `homeCapture.api` is driven in the composition tests below.
  const wire: Record<string, unknown>[] = [];
  const throughWrapper = () => jest.mocked(postCaptureHomeRoom).mockImplementation((body) =>
    postWithCaptureQuality(body, async (shaped) => { wire.push(shaped as never); calls.push(`post:${body.captureKey}`); return stores(shaped as never); }));
  const detectorBodyChecks = (body: Awaited<ReturnType<typeof bodies>>[number] | Record<string, unknown>) => {
    const objects = (body as { capturedObjects: { source?: string }[] }).capturedObjects;
    const sources = objects.map((object) => object.source);
    expect(sources.slice(0, sources.indexOf('DETECTOR'))).not.toContain('DETECTOR');
    expect(sources.filter((source) => source === 'DETECTOR')).toHaveLength(2);
    expect(sources.filter((source) => source === 'MANUAL')).toHaveLength(1);
    expect(sources.lastIndexOf('DETECTOR')).toBe(sources.length - 1);
    expect(detectorOf(body as never)).toEqual([
      expect.objectContaining({ category: 'climate.radiator', visible: true, anchor: 'WALL' }),
      expect.objectContaining({ category: 'decor.plant', visible: true, anchor: 'FLOOR' }),
    ]);
    expect(objects.length).toBeLessThanOrEqual(150);
    expect(body).not.toHaveProperty('detectionSummary');
  };
  /** Everything a POST body may carry besides `captureQuality` (which only the capability flag lets through). */
  const withoutQuality = (body: unknown) => JSON.stringify(body, (key, value) => (key === 'captureQuality' ? undefined : value));
  it('without capture-quality@1 the DETECTOR objects go as visible objects after the RoomPlan objects with no new key and no detectionSummary', async () => {
    throughWrapper();
    seed([room(0, { marks: marksField([curtain, radiator(), plant()]) as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(wire).toHaveLength(1);
    detectorBodyChecks(wire[0]!);
    expect(JSON.stringify(wire[0])).not.toMatch(/suggested|"origin"|"score"|clusterId|marks|captureQuality/);
    expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 2 } });
    expect(ledger().rooms[0]!.detections).not.toHaveProperty('reason');
  });
  it('with capture-quality@1 captureQuality is the only new key and only on DETECTOR objects (the normaliser hands it to the POST either way)', async () => {
    jest.mocked(fetchServerCapabilities).mockResolvedValue([CAPTURE_QUALITY_CAPABILITY]);
    throughWrapper();
    seed([room(0, { marks: marksField([curtain, radiator(), plant()]) as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    // What the uploader hands to the API layer already carries it on the detected objects (and nowhere else).
    const [handed] = bodies();
    detectorBodyChecks(handed!);
    for (const object of handed!.capturedObjects as { source?: string }[]) expect('captureQuality' in object).toBe(object.source === 'DETECTOR');
    expect(withoutQuality(handed)).not.toMatch(/suggested|"origin"|"score"|clusterId|marks/);
    // And it reaches the wire with the flag.
    expect(wire).toHaveLength(1);
    detectorBodyChecks(wire[0]!);
    for (const object of (wire[0] as { capturedObjects: { source?: string }[] }).capturedObjects) expect('captureQuality' in object).toBe(object.source === 'DETECTOR');
    expect(wire[0]).toEqual(handed);
    expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 2 } });
  });
  it('never changes the room file\'s own scan: the marks are merged into a copy (H3)', async () => {
    const file = room(0, { marks: marksField([radiator()]) as never });
    const before = JSON.stringify(file.scan);
    seed([file]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(JSON.stringify(file.scan)).toBe(before);
    expect(JSON.stringify(disk[SESSION] ? disk[SESSION]!.files['room-0.json'] : null)).not.toContain('climate.radiator');
  });
  it('keeps the order POST -> ledger -> mark and drops the marks with the tombstone', async () => {
    seed([room(0, { marks: marksField([radiator()]) as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(calls.filter((call) => call !== 'put:1').slice(0, 4)).toEqual(['ledger', `post:${KEYS[0]}`, 'ledger', 'mark:0']);
    expect(disk[SESSION]!.files['room-0.json']).not.toHaveProperty('marks');
  });
  it('without DETECTOR current at upload time only the manual marks go (NO_CONSENT); the room is never held back', async () => {
    jest.mocked(queryClient.fetchQuery).mockResolvedValue(flaggedMe(false) as never);
    seed([room(0, { marks: marksField([curtain, radiator(), plant()]) as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    const [body] = bodies();
    expect(detectorOf(body!)).toHaveLength(0);
    expect(body!.capturedObjects.filter((object) => object.source === 'MANUAL')).toHaveLength(1);
    expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'NO_CONSENT' } });
  });
  it('an account that lost the ROOM_DETECTOR flag sends no detector items either', async () => {
    jest.mocked(queryClient.fetchQuery).mockResolvedValue({ ...flaggedMe(), features: [] } as never);
    seed([room(0, { marks: marksField([radiator()]) as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(detectorOf(bodies()[0]!)).toHaveLength(0);
    expect(ledger().rooms[0]!.detections).toEqual({ included: 0, reason: 'NO_CONSENT' });
  });
  it.each([['late', 'LATE'], ['failed', 'FAILED'], ['stripped', 'NO_CONSENT']])('a %s marks field sends its manual items and notes %s', async (state, reason) => {
    seed([room(0, { marks: marksField([curtain], { state, detectorStatus: state === 'failed' ? 'MODEL_MISSING' : null }) as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(detectorOf(bodies()[0]!)).toHaveLength(0);
    expect(bodies()[0]!.capturedObjects.some((object) => object.source === 'MANUAL')).toBe(true);
    expect(ledger().rooms[0]!.detections).toEqual({ included: 0, reason });
  });
  it('a room without marks posts today\'s body and keeps today\'s ledger (no detections note); an empty or malformed marks field counts as absent', async () => {
    seed([room(0), room(1, { marks: { version: 2, items: [] } as never }), room(2, { marks: { version: 1, items: new Array(101).fill(curtain) } as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    const plain = bodies();
    expect(plain).toHaveLength(3);
    const normalized = normalizeCapture(sampleScanV2());
    const built = buildCapturePayload({ input: normalized.input, meta: normalized.meta, level: null, saveColors: false });
    expect(normalized.input.capturedObjects.length).toBeGreaterThan(0);
    for (const body of plain) expect(body).toMatchObject({ ...built.payload, name: expect.any(String) });
    for (const index of [0, 1, 2]) expect(ledger().rooms[index]).not.toHaveProperty('detections');
    // An empty (valid) marks field: the detector ran and found nothing, so the ledger says so.
    disk = {};
    posted = 0;
    jest.mocked(postCaptureHomeRoom).mockClear();
    seed([room(0, { marks: marksField([]) as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(bodies()[0]!.capturedObjects).toEqual(plain[0]!.capturedObjects);
    expect(ledger().rooms[0]!.detections).toEqual({ included: 0 });
  });
  it('detected items never become openings or structures (a detected glass door and a detected column)', async () => {
    const glass = detectedMark('openings.glass_door', 'WALL', 'wall', [3, 1, 0], [0.9, 2.1]);
    const column = detectedMark('structure.column', 'FLOOR', 'floor', [5, 0, 3], [0.4, 2.7]);
    seed([room(0)]);
    await scheduleHomeUpload(OWNER, SESSION);
    const reference = bodies()[0]!;
    disk = {};
    posted = 0;
    jest.mocked(postCaptureHomeRoom).mockClear();
    seed([room(0, { marks: marksField([glass, column, plant()]) as never })]);
    await scheduleHomeUpload(OWNER, SESSION);
    const [body] = bodies();
    // The glass door is dropped (a detected one is never an opening); the column stays an ordinary DETECTOR object, never a structure.
    expect(body!.openings).toEqual(reference.openings);
    expect(body).not.toHaveProperty('structures');
    expect(detectorOf(body!).map((object) => (object as { category: string }).category)).toEqual(['structure.column', 'decor.plant']);
  });
  it('detections.included is counted from the response: a replay of an earlier detection-free save reports 0', async () => {
    seed([room(0, { marks: marksField([radiator(), plant()]) as never })]);
    jest.mocked(postCaptureHomeRoom).mockImplementation(async () => created() as never);
    await scheduleHomeUpload(OWNER, SESSION);
    expect(detectorOf(bodies()[0]!)).toHaveLength(2);
    expect(ledger().rooms[0]!.detections).toEqual({ included: 0 });
  });

  // M9-7b S2 composition: the REAL `homeCapture.api` (its `postCaptureHomeRoom` wraps the POST in `postWithCaptureQuality`) over a mocked HTTP client, driven by the uploader's `postRoom`.
  describe('captureQuality through the real homeCapture.api (mocked HTTP client)', () => {
    const wireBodies = () => (jest.mocked(client.POST).mock.calls as unknown as [string, { body: { capturedObjects: Record<string, unknown>[] } }][]).map(([, init]) => init.body);
    const answer = (body: { capturedObjects: unknown[] }) => {
      const result = created() as unknown as { room: { document: Record<string, unknown> } };
      result.room.document.capturedObjects = body.capturedObjects;
      return { data: result, response: { ok: true, status: 201 } };
    };
    const rejection = (details: string[]) => ({ error: { code: 'VALIDATION_FAILED', message: 'Bad Request', statusCode: 400, details }, response: { ok: false, status: 400 } });
    const hasQuality = (body: { capturedObjects: Record<string, unknown>[] }) => body.capturedObjects.map((object) => 'captureQuality' in object);
    beforeEach(() => {
      const actual = jest.requireActual<{ postCaptureHomeRoom: typeof postCaptureHomeRoom }>('../capture/homeCapture.api');
      jest.mocked(postCaptureHomeRoom).mockImplementation(actual.postCaptureHomeRoom);
      jest.mocked(client.POST).mockReset();
      jest.mocked(client.POST).mockImplementation((async (_path: string, init: { body: { capturedObjects: unknown[] } }) => answer(init.body)) as never);
      jest.mocked(fetchServerCapabilities).mockResolvedValue([CAPTURE_QUALITY_CAPABILITY]);
    });
    afterEach(() => { jest.mocked(client.POST).mockReset(); });

    it('a 400 that names captureQuality is retried once inside the wrapper without the field: the DETECTOR objects stay and the ledger has no reason', async () => {
      jest.mocked(client.POST).mockImplementationOnce((async () => rejection(['capturedObjects.3.property captureQuality should not exist'])) as never);
      seed([room(0, { marks: marksField([curtain, radiator(), plant()]) as never })]);
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, second] = wireBodies();
      expect(wireBodies()).toHaveLength(2);
      expect(hasQuality(first!)).toContain(true);
      expect(detectorOf(first as never)).toHaveLength(2);
      expect(detectorOf(second as never)).toHaveLength(2);
      expect(hasQuality(second!).some(Boolean)).toBe(false);
      expect(second!.capturedObjects.map((object) => object.category)).toEqual(first!.capturedObjects.map((object) => object.category));
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 2 } });
      expect(ledger().rooms[0]!.detections).not.toHaveProperty('reason');
    });
    it('a VALIDATION_FAILED 400 that is not about captureQuality takes the API_400 path: the final body has no DETECTOR objects and no captureQuality', async () => {
      jest.mocked(client.POST).mockImplementationOnce((async () => rejection(['capturedObjects.7.size invalid'])) as never);
      seed([room(0, { marks: marksField([curtain, radiator(), plant()]) as never })]);
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, final] = wireBodies();
      expect(wireBodies()).toHaveLength(2); // the wrapper did not retry (not its error); postRoom did, once
      expect(hasQuality(first!)).toContain(true);
      expect(detectorOf(final as never)).toHaveLength(0);
      expect(hasQuality(final!).some(Boolean)).toBe(false);
      expect(final!.capturedObjects.some((object) => object.source === 'MANUAL')).toBe(true);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'API_400' } });
    });
    it('without capture-quality@1 captureQuality is never on a home body', async () => {
      jest.mocked(fetchServerCapabilities).mockResolvedValue([]);
      seed([room(0, { marks: marksField([curtain, radiator(), plant()]) as never }), room(1, { marks: marksField([radiator()]) as never })]);
      await scheduleHomeUpload(OWNER, SESSION);
      const sent = wireBodies();
      expect(sent).toHaveLength(2);
      for (const body of sent) expect(hasQuality(body).some(Boolean)).toBe(false);
      expect(detectorOf(sent[0] as never)).toHaveLength(2);
      expect(JSON.stringify(sent)).not.toContain('captureQuality');
    });
    it('with the capability a box the user corrected carries no captureQuality while an untouched one still does', async () => {
      const actual = jest.requireActual<{ normalizeCapture: typeof normalizeCapture }>('../capture/normalizeCapture');
      jest.mocked(normalizeCapture).mockImplementation((raw) => {
        const out = actual.normalizeCapture(raw);
        const radiatorObject = out.input.capturedObjects.find((object) => object.source === 'DETECTOR' && object.category === 'climate.radiator');
        if (radiatorObject) radiatorObject.userCorrected = true;
        return out;
      });
      try {
        seed([room(0, { marks: marksField([radiator(), plant()]) as never })]);
        await scheduleHomeUpload(OWNER, SESSION);
      } finally {
        jest.mocked(normalizeCapture).mockImplementation(actual.normalizeCapture);
      }
      const [body] = wireBodies();
      const detectors = detectorOf(body as never) as unknown as Record<string, unknown>[];
      expect(detectors.find((object) => object.category === 'climate.radiator')).toMatchObject({ userCorrected: true });
      expect(detectors.find((object) => object.category === 'climate.radiator')).not.toHaveProperty('captureQuality');
      expect(detectors.find((object) => object.category === 'decor.plant')).toHaveProperty('captureQuality');
    });
  });

  describe('the POST fallback (H3)', () => {
    it('a VALIDATION_FAILED 400 with detections retries once without them (API_400); the retry keeps the manual objects', async () => {
      seed([room(0, { marks: marksField([curtain, radiator(), plant()]) as never })]);
      jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async () => { throw refused('VALIDATION_FAILED', 'Some fields are invalid.', ['capturedObjects.7.size invalid']); });
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, second] = bodies();
      expect(detectorOf(first!)).toHaveLength(2);
      expect(detectorOf(second!)).toHaveLength(0);
      expect(second!.capturedObjects.length).toBe(first!.capturedObjects.length - 2);
      expect(second!.capturedObjects.some((object) => object.source === 'MANUAL')).toBe(true);
      expect(second!.captureKey).toBe(first!.captureKey);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'API_400' } });
    });
    it('retries only once: a second refusal takes the usual failed path', async () => {
      seed([room(0, { marks: marksField([radiator()]) as never })]);
      jest.mocked(postCaptureHomeRoom).mockImplementation(async () => { throw refused('VALIDATION_FAILED'); });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(bodies()).toHaveLength(2);
      expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'VALIDATION_FAILED', detections: { included: 0, reason: 'API_400' } });
    });
    it('does not retry a 400 without detections in the body, or any other 400 code', async () => {
      seed([room(0, { marks: marksField([curtain]) as never }), room(1, { marks: marksField([radiator()]) as never })]);
      jest.mocked(postCaptureHomeRoom)
        .mockImplementationOnce(async () => { throw refused('VALIDATION_FAILED'); })
        .mockImplementationOnce(async () => { throw refused('POLYGON_INVALID'); });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(bodies()).toHaveLength(2);
      expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'VALIDATION_FAILED' });
      expect(ledger().rooms[1]).toMatchObject({ state: 'failed', error: 'POLYGON_INVALID' });
    });
    it.each(['CAPTURE_CONSENT_REQUIRED', 'CAPTURE_CONSENT_OUTDATED'])('never retries %s: the queue pauses with the room unposted twice', async (code) => {
      seed([room(0, { marks: marksField([radiator()]) as never })]);
      jest.mocked(postCaptureHomeRoom).mockImplementation(async () => { throw refused(code); });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(bodies()).toHaveLength(1);
      expect(useHomeCaptureStore.getState().sessions[SESSION]?.paused).toBe(code === 'CAPTURE_CONSENT_REQUIRED' ? 'consent' : 'outdated');
    });
    it('an interior-wall rejection keeps the existing retries (the detections stay while the walls are the problem)', async () => {
      seed([room(0, { scan: partitionScan(), marks: marksField([detectedMark('decor.plant', 'FLOOR', 'floor', [3, 0, 3])]) as never })]);
      jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async () => { throw refused('STRUCTURE_INVALID'); });
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, second] = bodies();
      expect(first).toHaveProperty('structures');
      expect(second).not.toHaveProperty('structures');
      expect(detectorOf(first!)).toHaveLength(1);
      expect(detectorOf(second!)).toHaveLength(1);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 1 } });
    });
    it('a detection 400 on an interior-wall retry strips the detections there too', async () => {
      seed([room(0, { scan: partitionScan(), marks: marksField([detectedMark('decor.plant', 'FLOOR', 'floor', [3, 0, 3])]) as never })]);
      jest.mocked(postCaptureHomeRoom)
        .mockImplementationOnce(async () => { throw refused('STRUCTURE_INVALID'); })
        .mockImplementationOnce(async () => { throw refused('VALIDATION_FAILED', 'Some fields are invalid.', ['capturedObjects.2.size invalid']); });
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, second, third, fourth] = bodies();
      expect(bodies()).toHaveLength(3);
      expect(first).toHaveProperty('structures');
      expect(second).not.toHaveProperty('structures');
      expect(detectorOf(second!)).toHaveLength(1);
      expect(third).not.toHaveProperty('structures');
      expect(detectorOf(third!)).toHaveLength(0);
      expect(fourth).toBeUndefined();
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'API_400' } });
    });
    it('with two interior-wall retries, the detections stay off every body after the API_400 strip (STRUCTURE, VALIDATION, STRUCTURE, success)', async () => {
      const partition = wallFrom('partition', [0, 2], 0, 2.5);
      const withPlain = scan([partition, wallFrom('plain', [4, 0], -Math.PI / 2, 1.5)], [['doors', on('door', partition, 1.5)]]);
      seed([room(0, { scan: withPlain, marks: marksField([detectedMark('decor.plant', 'FLOOR', 'floor', [3, 0, 3])]) as never })]);
      jest.mocked(postCaptureHomeRoom)
        .mockImplementationOnce(async () => { throw refused('STRUCTURE_INVALID'); })
        .mockImplementationOnce(async () => { throw refused('VALIDATION_FAILED', 'Some fields are invalid.', ['capturedObjects.2.size invalid']); })
        .mockImplementationOnce(async () => { throw refused('STRUCTURE_INVALID'); });
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, second, third, fourth, fifth] = bodies();
      expect(bodies()).toHaveLength(4);
      expect(first!.structures!.map((structure) => structure.id)).toEqual(['w-0', 'w-1']);
      expect(detectorOf(first!)).toHaveLength(1);
      expect(second!.structures!.map((structure) => structure.id)).toEqual(['w-0']);
      expect(detectorOf(second!)).toHaveLength(1);
      // The detection 400 on the first retry: the stripped body is posted, and the next retry continues from it.
      expect(third!.structures!.map((structure) => structure.id)).toEqual(['w-0']);
      expect(detectorOf(third!)).toHaveLength(0);
      expect(fourth).not.toHaveProperty('structures');
      expect(detectorOf(fourth!)).toHaveLength(0);
      expect(fifth).toBeUndefined();
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'API_400' } });
    });
    it('after the detections were stripped, a later interior-wall refusal continues from the detection-free body', async () => {
      seed([room(0, { scan: partitionScan(), marks: marksField([detectedMark('decor.plant', 'FLOOR', 'floor', [3, 0, 3])]) as never })]);
      jest.mocked(postCaptureHomeRoom)
        .mockImplementationOnce(async () => { throw refused('VALIDATION_FAILED', 'Some fields are invalid.', ['capturedObjects.2.size invalid']); })
        .mockImplementationOnce(async () => { throw refused('STRUCTURE_INVALID'); });
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, second, third] = bodies();
      expect(detectorOf(first!)).toHaveLength(1);
      expect(first).toHaveProperty('structures');
      expect(detectorOf(second!)).toHaveLength(0);
      expect(second).toHaveProperty('structures');
      expect(third).not.toHaveProperty('structures');
      expect(detectorOf(third!)).toHaveLength(0);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'API_400' } });
    });
  });

  describe('after a detector strip (J3)', () => {
    it('drops the cached room files, so a later pass reads the stripped marks and posts no detections', async () => {
      // A pass that cannot post (offline) leaves the parsed file in the cache of this ended session.
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.useFakeTimers();
      jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async () => { throw network(); });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(detectorOf(bodies()[0]!)).toHaveLength(1);
      // The native strip rewrote the file on disk; the uploader's cache still holds the detected item.
      (disk[SESSION]!.files['room-0.json'] as HomeCaptureRoomFile).marks = marksField([curtain], { state: 'stripped' }) as never;
      await stripHomeDetector(OWNER, Date.now());
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(bodies()).toHaveLength(2);
      expect(detectorOf(bodies()[1]!)).toHaveLength(0);
      expect(bodies()[1]!.capturedObjects.some((object) => object.source === 'MANUAL')).toBe(true);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'NO_CONSENT' } });
    });
    it('without the drop the cached file would have posted the stripped detections again (the cache is what this guards)', async () => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.useFakeTimers();
      jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async () => { throw network(); });
      await scheduleHomeUpload(OWNER, SESSION);
      (disk[SESSION]!.files['room-0.json'] as HomeCaptureRoomFile).marks = marksField([curtain], { state: 'stripped' }) as never;
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(detectorOf(bodies()[1]!)).toHaveLength(1);
    });
    it('another owner\'s cached files stay', async () => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.useFakeTimers();
      jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async () => { throw network(); });
      await scheduleHomeUpload(OWNER, SESSION);
      (disk[SESSION]!.files['room-0.json'] as HomeCaptureRoomFile).marks = marksField([curtain], { state: 'stripped' }) as never;
      await stripHomeDetector('someone-else', Date.now());
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(detectorOf(bodies()[1]!)).toHaveLength(1);
    });
  });

  describe('the consent is re-checked for every room of a pass (H1)', () => {
    it('a withdrawal landing in the cache between two rooms: room 2 goes without DETECTOR objects, its manual marks still go', async () => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never }), room(1, { marks: marksField([curtain, plant()]) as never })]);
      jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async (body) => {
        calls.push(`post:${body.captureKey}`);
        // The person withdraws DETECTOR in the app while the pass is running: `/me` in the cache changes, the pass's own `me` does not.
        jest.mocked(queryClient.getQueryData).mockReturnValue(flaggedMe(false) as never);
        return stores(body);
      });
      await scheduleHomeUpload(OWNER, SESSION);
      const [first, second] = bodies();
      expect(detectorOf(first!)).toHaveLength(1);
      expect(detectorOf(second!)).toHaveLength(0);
      expect(second!.capturedObjects.some((object) => object.source === 'MANUAL')).toBe(true);
      expect(ledger().rooms[0]!.detections).toEqual({ included: 1 });
      expect(ledger().rooms[1]!.detections).toEqual({ included: 0, reason: 'NO_CONSENT' });
    });
    it('a withdrawal that is in flight (its cache mark may be provisional) sends no detected items', async () => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      withdrawalStarted();
      try {
        await scheduleHomeUpload(OWNER, SESSION);
      } finally { withdrawalEnded(); }
      expect(detectorOf(bodies()[0]!)).toHaveLength(0);
      expect(ledger().rooms[0]!.detections).toEqual({ included: 0, reason: 'NO_CONSENT' });
    });
    it('without a cached `/me` nothing is sent as detected either', async () => {
      seed([room(0, { marks: marksField([radiator()]) as never })]);
      jest.mocked(queryClient.getQueryData).mockReturnValue(undefined);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(detectorOf(bodies()[0]!)).toHaveLength(0);
    });
    const withdrawnThenRegranted = (withdrawnAt: string) => ({
      ...flaggedMe(),
      consents: [consent, { ...row('DETECTOR'), withdrawnAt }, { ...row('DETECTOR'), grantedAt: '2026-11-05T00:00:00Z' }, row('OBJECT_PHOTOS')],
    });
    it('a session that started before the latest DETECTOR withdrawal sends no detected items (the cutoff of the native strip), also after a re-grant', async () => {
      const me = withdrawnThenRegranted('2026-10-31T00:00:00Z'); // the seed's session started 2026-10-30T10:00
      jest.mocked(queryClient.fetchQuery).mockResolvedValue(me as never);
      jest.mocked(queryClient.getQueryData).mockReturnValue(me as never);
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(detectorOf(bodies()[0]!)).toHaveLength(0);
      expect(bodies()[0]!.capturedObjects.some((object) => object.source === 'MANUAL')).toBe(true);
      expect(ledger().rooms[0]!.detections).toEqual({ included: 0, reason: 'NO_CONSENT' });
    });
    it('a session that started after the withdrawal (and its 5 minute margin) keeps its detections', async () => {
      const me = withdrawnThenRegranted('2026-10-29T00:00:00Z');
      jest.mocked(queryClient.fetchQuery).mockResolvedValue(me as never);
      jest.mocked(queryClient.getQueryData).mockReturnValue(me as never);
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(detectorOf(bodies()[0]!)).toHaveLength(1);
    });
  });

  describe('a strip racing the room read (M2)', () => {
    it('a strip that lands while the files are being read does not leave the stale files in the cache', async () => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.useFakeTimers();
      const original = jest.mocked(native.readHomeCaptureJSON).getMockImplementation()!;
      jest.mocked(native.readHomeCaptureJSON).mockImplementation(async (owner, id, name) => {
        const value = await original(owner, id, name);
        if (name === 'room-0.json' && bodies().length === 0) {
          // The native strip rewrites the file and the JS side forgets the cache, after this read parsed the old content.
          (disk[SESSION]!.files['room-0.json'] as HomeCaptureRoomFile).marks = marksField([curtain], { state: 'stripped' }) as never;
          forgetHomeCaptureFiles(OWNER);
        }
        return value;
      });
      jest.mocked(postCaptureHomeRoom).mockImplementationOnce(async () => { throw network(); });
      await scheduleHomeUpload(OWNER, SESSION);
      jest.mocked(native.readHomeCaptureJSON).mockImplementation(original);
      await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(bodies()).toHaveLength(2);
      expect(detectorOf(bodies()[1]!)).toHaveLength(0);
    });
  });

  describe('object-level normaliser errors never fail a room (M1)', () => {
    it.each(['INVALID_SCAN'] as const)('%s raised by a mark falls back to the manual marks (BUILD_ERROR)', async (code) => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.mocked(normalizeCapture).mockImplementationOnce(() => { throw new CaptureNormalizationError(code); });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(detectorOf(bodies()[0]!)).toHaveLength(0);
      expect(bodies()[0]!.capturedObjects.some((object) => object.source === 'MANUAL')).toBe(true);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'BUILD_ERROR' } });
      expect(ledger().rooms[0]!.detections).not.toHaveProperty('manualDropped');
    });
    it.each(['NO_FLOOR', 'TOO_COMPLEX', 'INVALID_POLYGON', 'NO_WALLS', 'UNSUPPORTED_VERSION'] as const)('the scan-level %s fails the room at once, without the fallback', async (code) => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.mocked(normalizeCapture).mockImplementation(() => { throw new CaptureNormalizationError(code); });
      try {
        await scheduleHomeUpload(OWNER, SESSION);
      } finally { jest.mocked(normalizeCapture).mockImplementation(jest.requireActual('../capture/normalizeCapture').normalizeCapture); }
      expect(bodies()).toHaveLength(0);
      expect(jest.mocked(normalizeCapture)).toHaveBeenCalledTimes(1);
      expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: code });
    });
    it('when the marks cannot be saved at all, the ledger says how many of the person\'s own marks were left out', async () => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.mocked(acceptDetectedSuggestions).mockImplementationOnce(() => { throw new Error('boom'); }).mockImplementationOnce(() => { throw new Error('boom'); });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'BUILD_ERROR', manualDropped: 1 } });
    });
    it('a LOCAL_ERROR failure writes the detections note too', async () => {
      seed([room(0, { marks: marksField([radiator()]) as never })]);
      jest.mocked(postCaptureHomeRoom).mockImplementation(async () => { throw new TypeError('bug'); });
      for (let pass = 0; pass < 3; pass++) await scheduleHomeUpload(OWNER, SESSION, { force: true });
      expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'LOCAL_ERROR', detections: { included: 0 } });
    });
  });

  describe('the build fallback', () => {
    it('an error in the accept step posts the room without the detected items and records BUILD_ERROR; the manual marks stay', async () => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.mocked(acceptDetectedSuggestions).mockImplementationOnce(() => { throw new Error('boom'); });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(bodies()).toHaveLength(1);
      expect(detectorOf(bodies()[0]!)).toHaveLength(0);
      expect(bodies()[0]!.capturedObjects.some((object) => object.source === 'MANUAL')).toBe(true);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'BUILD_ERROR' } });
    });
    it('a failure that persists rebuilds from the scan alone: the room is posted, never failed', async () => {
      seed([room(0, { marks: marksField([curtain, radiator()]) as never })]);
      jest.mocked(acceptDetectedSuggestions).mockImplementationOnce(() => { throw new Error('boom'); }).mockImplementationOnce(() => { throw new Error('boom'); });
      await scheduleHomeUpload(OWNER, SESSION);
      expect(bodies()[0]!.capturedObjects.some((object) => object.source === 'MANUAL' || object.source === 'DETECTOR')).toBe(false);
      expect(ledger().rooms[0]).toMatchObject({ state: 'saved', detections: { included: 0, reason: 'BUILD_ERROR' } });
    });
    it('the scan\'s own errors are not retried away: NO_FLOOR still fails the room', async () => {
      const broken = sampleScanV2();
      broken.floors = [];
      seed([room(0, { scan: broken, marks: marksField([radiator()]) as never })]);
      await scheduleHomeUpload(OWNER, SESSION);
      expect(bodies()).toHaveLength(0);
      expect(ledger().rooms[0]).toMatchObject({ state: 'failed', error: 'NO_FLOOR', detections: { included: 0 } });
    });
  });
});
