import AsyncStorage from '@react-native-async-storage/async-storage';
import { waitFor } from '@testing-library/react-native';
import { markPendingWipe } from '../account/pendingWipe';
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
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();

beforeEach(async () => {
  jest.clearAllMocks();
  global.fetch = fetchMock as typeof fetch;
  storage.get.mockResolvedValue('stored-refresh');
  storage.clear.mockResolvedValue(undefined);
  storage.set.mockResolvedValue(undefined);
  // A fresh session (this also re-arms the session's one-shot "expired" event), then the leftover marker of a deletion request.
  const payload = Buffer.from(JSON.stringify({ sub: 'user-1', email: 'a@b.c', role: 'END_USER', exp: 4102444800 })).toString('base64url');
  await useSession.getState().adoptTokens({ accessToken: `h.${payload}.s`, refreshToken: 'stored-refresh', expiresIn: 900 });
  await AsyncStorage.removeItem('pendingWipe');
  await markPendingWipe('user-1'); // a deletion request was started before the app was killed
  jest.clearAllMocks();
});

const wiped = () => (purgeHomeCaptures as jest.Mock).mock.calls.length + (deleteRoomScans as jest.Mock).mock.calls.length + (deleteObjectCrops as jest.Mock).mock.calls.length + (clearDetectorModel as jest.Mock).mock.calls.length;

it('a network failure keeps the marker and every local copy', async () => {
  fetchMock.mockRejectedValue(new TypeError('Network request failed'));
  await expect(useSession.getState().refresh()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(wiped()).toBe(0);
  expect(await AsyncStorage.getItem('pendingWipe')).toBe('["user-1"]');
});

it('an ordinary 401 (expired or revoked session) ends the session but keeps the marker and every local copy', async () => {
  fetchMock.mockResolvedValue(json(401, { statusCode: 401, code: 'REFRESH_INVALID', message: 'Session expired.' }));
  await useSession.getState().refresh();
  expect(useSession.getState().status).toBe('guest');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(wiped()).toBe(0);
  expect(await AsyncStorage.getItem('pendingWipe')).toBe('["user-1"]');
});

it('ACCOUNT_DELETED from the server wipes the marked owner and clears the marker', async () => {
  fetchMock.mockResolvedValue(json(401, { statusCode: 401, code: 'ACCOUNT_DELETED', message: 'This account was deleted.' }));
  await useSession.getState().refresh();
  await waitFor(() => expect(deleteRoomScans).toHaveBeenCalledWith('user-1'));
  expect(purgeHomeCaptures).toHaveBeenCalledWith('user-1'); // home scans waiting for their upload
  expect(deleteObjectCrops).toHaveBeenCalledWith('user-1');
  expect(clearDetectorModel).toHaveBeenCalled();
  await waitFor(async () => expect(await AsyncStorage.getItem('pendingWipe')).toBeNull());
});
