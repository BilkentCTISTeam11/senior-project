import AsyncStorage from '@react-native-async-storage/async-storage';
import { waitFor } from '@testing-library/react-native';
import { finishWipes } from '../account/pendingWipe';
import { useSession } from '../auth/session';
import { tokenStorage } from '../auth/tokenStorage';
import { clearDetectorModel } from '../capture/detectorState';
import { deleteObjectCrops } from '../capture/objectCrops';
import { purgeHomeCaptures } from '../capture/homeCaptureControl';
import { deleteRoomScans } from '../capture/rawScans';

jest.mock('@keyif/api-client', () => jest.requireActual('../../../../packages/api-client/src/index.ts'));
jest.mock('../auth/tokenStorage', () => ({ tokenStorage: { get: jest.fn(), set: jest.fn(), clear: jest.fn() } }));
jest.mock('../capture/rawScans', () => ({ deleteRoomScans: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../capture/homeCaptureControl', () => ({ purgeHomeCaptures: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../capture/objectCrops', () => ({ deleteObjectCrops: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../capture/detectorState', () => ({ clearDetectorModel: jest.fn().mockResolvedValue(undefined) }));

const storage = tokenStorage as jest.Mocked<typeof tokenStorage>;
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const deleted = () => json(401, { statusCode: 401, code: 'ACCOUNT_DELETED', message: 'This account was deleted.' });
const token = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const refreshTokenOf = (sub: string) => token({ sub, typ: 'refresh' });
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
const signIn = (sub: string) =>
  useSession.getState().adoptTokens({ accessToken: token({ sub, email: 'a@b.c', role: 'END_USER', exp: 4102444800 }), refreshToken: refreshTokenOf(sub), expiresIn: 900 });
const list = () => AsyncStorage.getItem('confirmedWipe');
const perOwner = [purgeHomeCaptures, deleteRoomScans, deleteObjectCrops] as jest.Mock[];
const wiped = () => perOwner.map((wipe) => wipe.mock.calls.map(([owner]) => owner as string));
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(async () => {
  global.fetch = fetchMock as typeof fetch;
  storage.get.mockResolvedValue(null);
  storage.clear.mockResolvedValue(undefined);
  storage.set.mockResolvedValue(undefined);
  await AsyncStorage.multiRemove(['confirmedWipe', 'pendingWipe']);
  await signIn('user-1'); // this also re-arms the session's one-shot "expired" event
  jest.clearAllMocks();
});

it('a network failure keeps every local copy', async () => {
  fetchMock.mockRejectedValue(new TypeError('Network request failed'));
  await expect(useSession.getState().refresh()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  await settled();
  expect(wiped()).toEqual([[], [], []]);
  expect(await list()).toBeNull();
});

it('an ordinary 401 (expired or revoked session) ends the session but keeps every local copy', async () => {
  fetchMock.mockResolvedValue(json(401, { statusCode: 401, code: 'REFRESH_INVALID', message: 'Session expired.' }));
  await useSession.getState().refresh();
  expect(useSession.getState().status).toBe('guest');
  await settled();
  expect(wiped()).toEqual([[], [], []]);
  expect(await list()).toBeNull();
});

it('ACCOUNT_DELETED wipes the account the server named and no other one on this phone', async () => {
  await AsyncStorage.setItem('pendingWipe', '["user-2"]'); // an older version: that account only tried to delete itself and is alive
  fetchMock.mockResolvedValue(deleted());
  await useSession.getState().refresh();
  await waitFor(() => expect(clearDetectorModel).toHaveBeenCalled());
  await finishWipes();
  expect(wiped()).toEqual([['user-1'], ['user-1'], ['user-1']]);
  expect(await list()).toBeNull();
  expect(await AsyncStorage.getItem('pendingWipe')).toBeNull();
});

it('it is wiped at a cold start too, when only the stored token names it (deleted on the web, or the app was killed)', async () => {
  fetchMock.mockResolvedValue(json(200, {}));
  await useSession.getState().logout();
  expect(useSession.getState().principal).toBeNull();
  storage.get.mockResolvedValue(refreshTokenOf('user-3'));
  fetchMock.mockResolvedValue(deleted());
  await useSession.getState().refresh();
  await waitFor(() => expect(wiped()).toEqual([['user-3'], ['user-3'], ['user-3']]));
});

it('a token that names nobody wipes nothing', async () => {
  fetchMock.mockResolvedValue(json(200, {}));
  await useSession.getState().logout();
  storage.get.mockResolvedValue('not-a-jwt');
  fetchMock.mockResolvedValue(deleted());
  await useSession.getState().refresh();
  await settled();
  expect(wiped()).toEqual([[], [], []]);
});

it('a storage error never loses the list of unfinished wipes, and never stops a wipe', async () => {
  await AsyncStorage.setItem('confirmedWipe', '["user-9"]');
  const read = jest.spyOn(AsyncStorage, 'getItem').mockRejectedValue(new Error('storage'));
  await finishWipes();
  fetchMock.mockResolvedValue(deleted());
  await useSession.getState().refresh();
  await waitFor(() => expect(wiped()).toEqual([['user-1'], ['user-1'], ['user-1']]));
  await settled();
  read.mockRestore();
  expect(await list()).toBe('["user-9"]');
  jest.spyOn(AsyncStorage, 'removeItem').mockRejectedValueOnce(new Error('storage')); // the old key
  await finishWipes();
  expect(deleteRoomScans).toHaveBeenLastCalledWith('user-9');
  expect(await list()).toBeNull();
});

it('a wipe that failed is finished at the next start, once', async () => {
  (deleteRoomScans as jest.Mock).mockRejectedValueOnce(new Error('locked'));
  fetchMock.mockResolvedValue(deleted());
  await useSession.getState().refresh();
  await waitFor(() => expect(clearDetectorModel).toHaveBeenCalled());
  await waitFor(async () => expect(await list()).toBe('["user-1"]'));
  await finishWipes();
  expect(deleteRoomScans).toHaveBeenCalledTimes(2);
  expect(await list()).toBeNull();
  await finishWipes();
  expect(deleteRoomScans).toHaveBeenCalledTimes(2);
});
