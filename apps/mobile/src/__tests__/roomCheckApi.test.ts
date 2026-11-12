import { router } from 'expo-router';
import { confirmCaptureCheck, changeCapturedObjectType, designsKey } from '../rooms/rooms.api';
import { createNamedDesignAndOpen, findLatestDesign, openRoom } from '../rooms/openRoom';
import { queryClient } from '../api/queryClient';

const mockFetch = jest.fn();
// Metro consumes ESM; the transport factory below uses source for Jest's CJS environment.
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../api/client', () => ({ client: jest.requireActual('../../../../packages/api-client/src/index').createKeyifClient({
  baseUrl: 'https://api.example.test', getAccessToken: () => null, refreshAccessToken: () => null, onUnauthorized: () => {},
  fetch: (...args: unknown[]) => mockFetch(...args),
}) }));
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
beforeEach(() => { jest.clearAllMocks(); queryClient.clear(); queryClient.setDefaultOptions({ queries: { retry: false } }); });
afterEach(() => { queryClient.clear(); jest.restoreAllMocks(); });

test('confirmation encodes corner keys once, sends checkedAt, invalidates the whole rooms prefix and never writes its response as room data', async () => {
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  const setData = jest.spyOn(queryClient, 'setQueryData');
  mockFetch.mockResolvedValue(response({ captureStatus: 'VALIDATED' }));
  const key = 'CORNER_ANGLE:wall:[[0,0],410,-320]';
  await confirmCaptureCheck('room', key, 'revision');
  const request = mockFetch.mock.calls[0]![0] as Request;
  expect(request.url).toBe(`https://api.example.test/api/v1/rooms/room/capture-checks/${encodeURIComponent(key)}/confirm`);
  expect(await request.json()).toEqual({ checkedAt: 'revision' });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['rooms'] });
  expect(setData).not.toHaveBeenCalled();
});

test('retype calls the saved-room endpoint and invalidates rooms without caching the response', async () => {
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  const setData = jest.spyOn(queryClient, 'setQueryData');
  mockFetch.mockResolvedValue(response({ captureStatus: 'PENDING' }));
  await changeCapturedObjectType('room', 'lamp', 'lighting.wall_sconce');
  const request = mockFetch.mock.calls[0]![0] as Request;
  expect(request.method).toBe('PATCH');
  expect(request.url).toBe('https://api.example.test/api/v1/rooms/room/captured-objects/lamp');
  expect(await request.json()).toEqual({ category: 'lighting.wall_sconce' });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['rooms'] });
  expect(setData).not.toHaveBeenCalled();
});

test('opening waits for designs, filters the room and opens newest updatedAt without creating', async () => {
  let finish!: (value: Response) => void;
  mockFetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const opening = openRoom({ id: 'room', name: 'Living room' });
  const repeat = openRoom({ id: 'room', name: 'Living room' });
  await Promise.resolve(); await Promise.resolve();
  expect(router.push).not.toHaveBeenCalled();
  expect(mockFetch.mock.calls.every(([request]: [Request]) => request.method === 'GET')).toBe(true);
  finish(response([
    { id: 'old', roomId: 'room', updatedAt: '2026-10-01' },
    { id: 'other', roomId: 'other-room', updatedAt: '2026-10-19' },
    { id: 'latest', roomId: 'room', updatedAt: '2026-10-18' },
  ]));
  await Promise.all([opening, repeat]);
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'latest' } });
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('stale empty cache does not create duplicates while a fresh design exists', async () => {
  queryClient.setQueryData(designsKey, []);
  mockFetch.mockResolvedValue(response([{ id: 'saved', roomId: 'room', updatedAt: '2026-10-18' }]));
  await openRoom({ id: 'room', name: 'Room' });
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'saved' } });
});

test('creates a design with the room name only after designs finish loading', async () => {
  mockFetch.mockResolvedValueOnce(response([])).mockResolvedValueOnce(response({ id: 'created' }));
  await openRoom({ id: 'room', name: 'Living room' });
  const request = mockFetch.mock.calls[1]![0] as Request;
  expect(request.method).toBe('POST');
  expect(await request.json()).toEqual({ roomId: 'room', name: 'Living room' });
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'created' } });
});

test('explicit New design still creates, and quota errors go to plans', async () => {
  mockFetch.mockResolvedValueOnce(response({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'quota' }, 403));
  await openRoom({ id: 'room', name: 'Room' }, true);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/plans', params: { reason: 'quota' } });
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('findLatestDesign uses the cache, else one fresh read, and returns undefined for a room without a design', async () => {
  queryClient.setQueryData(designsKey, [{ id: 'cached', roomId: 'room', updatedAt: '2026-10-18' }]);
  expect((await findLatestDesign('room'))?.id).toBe('cached');
  expect(mockFetch).not.toHaveBeenCalled();
  queryClient.clear();
  mockFetch.mockResolvedValueOnce(response([{ id: 'other', roomId: 'other-room', updatedAt: '2026-10-19' }]));
  expect(await findLatestDesign('room')).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test('createNamedDesignAndOpen creates with the given name and opens the editor; quota goes to plans; other errors reject', async () => {
  mockFetch.mockResolvedValueOnce(response({ id: 'named' }));
  await createNamedDesignAndOpen({ id: 'room', name: 'Living room' }, 'Summer plan');
  const request = mockFetch.mock.calls[0]![0] as Request;
  expect(request.method).toBe('POST');
  expect(await request.json()).toEqual({ roomId: 'room', name: 'Summer plan' });
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'named' } });
  jest.mocked(router.push).mockClear();
  mockFetch.mockResolvedValueOnce(response({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'quota' }, 403));
  await createNamedDesignAndOpen({ id: 'room', name: 'Living room' }, 'Another');
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/plans', params: { reason: 'quota' } });
  jest.mocked(router.push).mockClear();
  mockFetch.mockRejectedValueOnce(new Error('offline'));
  await expect(createNamedDesignAndOpen({ id: 'room', name: 'Living room' }, 'Third')).rejects.toThrow();
  expect(router.push).not.toHaveBeenCalled();
});

test('failed design reads do not create; the next tap can retry', async () => {
  mockFetch.mockRejectedValueOnce(new Error('offline'));
  await expect(openRoom({ id: 'room', name: 'Room' })).rejects.toThrow();
  expect(mockFetch).toHaveBeenCalledTimes(1);
  mockFetch.mockResolvedValueOnce(response([])).mockResolvedValueOnce(response({ id: 'new' }));
  await openRoom({ id: 'room', name: 'Room' });
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'new' } });
});


test('opens the newest cached room design instantly offline without a GET', async () => {
  queryClient.setQueryData(designsKey, [
    { id: 'old', roomId: 'room', updatedAt: '2026-10-01' },
    { id: 'cached', roomId: 'room', updatedAt: '2026-10-18' },
    { id: 'other', roomId: 'other-room', updatedAt: '2026-10-19' },
  ]);
  mockFetch.mockRejectedValue(new Error('offline'));
  const opening = openRoom({ id: 'room', name: 'Room' });
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'cached' } });
  await opening;
  expect(mockFetch).not.toHaveBeenCalled();
});

test('explicit New design creates separately while opening the same room is waiting for designs', async () => {
  let finish!: (value: Response) => void;
  mockFetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce(response({ id: 'new' }));
  const opening = openRoom({ id: 'room', name: 'Room' });
  await Promise.resolve(); await Promise.resolve();
  const creating = openRoom({ id: 'room', name: 'Room' }, true);
  await creating;
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'new' } });
  expect((mockFetch.mock.calls[1]![0] as Request).method).toBe('POST');
  finish(response([{ id: 'existing', roomId: 'room', updatedAt: '2026-10-18' }]));
  await opening;
  expect(router.push).toHaveBeenLastCalledWith({ pathname: '/editor/[designId]', params: { designId: 'existing' } });
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

test('openRoom forwards panel and focus while retaining in-flight dedupe', async () => {
  let finish!: (response: Response) => void;
  mockFetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const options = { panel: 'openings', focus: '01234567-89ab-cdef-0123-456789abcdef' };
  const first = openRoom({ id: 'room', name: 'Room' }, false, options);
  const repeated = openRoom({ id: 'room', name: 'Room' }, false, options);
  expect(repeated).toBe(first);
  await Promise.resolve(); await Promise.resolve();
  finish(response([{ id: 'design', roomId: 'room', updatedAt: '2026-10-18' }]));
  await first;
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'design', ...options } });
});

test('two quick taps share the operation but the latest tab and focus win', async () => {
  let finish!: (value: Response) => void;
  mockFetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const first = openRoom({ id: 'room', name: 'Room' }, false, { panel: 'openings', focus: 'door' });
  const latest = { panel: 'structures', focus: 'wall' };
  const second = openRoom({ id: 'room', name: 'Room' }, false, latest);
  expect(second).toBe(first);
  await Promise.resolve(); await Promise.resolve();
  finish(response([{ id: 'design', roomId: 'room', updatedAt: '2026-10-18' }]));
  await first;
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/editor/[designId]', params: { designId: 'design', ...latest } });
});
