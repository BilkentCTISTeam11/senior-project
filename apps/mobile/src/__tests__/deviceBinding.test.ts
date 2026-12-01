import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  bindDeviceKey, bindMessage, deviceSignatureFor, DeviceKeyUnavailable, forgetDeviceKey, isDeviceBound, refreshMessage,
  retryPendingBind, setDeviceKeyModuleForTests,
} from '../auth/deviceKey';
import { useSession } from '../auth/session';
import { tokenStorage } from '../auth/tokenStorage';

// M5 (docs/architecture/mobile-admin-vendor-access.md O3): the JS side of the device key, with a fake native module.
jest.mock('@keyif/api-client', () => jest.requireActual('../../../../packages/api-client/src/index.ts'));
jest.mock('../auth/tokenStorage', () => ({
  tokenStorage: { get: jest.fn(), set: jest.fn(), clear: jest.fn() },
}));

const storage = tokenStorage as jest.Mocked<typeof tokenStorage>;
const jwt = (sid = 'sid-1', role = 'VENDOR_USER') =>
  `h.${Buffer.from(JSON.stringify({ sub: 'u1', email: 'v@example.com', role, sid, exp: 4102444800 })).toString('base64url')}.s`;
const response = (status: number, body?: object) => new Response(body ? JSON.stringify(body) : null, {
  status, headers: { 'content-type': 'application/json' },
});
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
const native = {
  deviceKeyCreate: jest.fn(),
  deviceKeySign: jest.fn(),
  deviceKeyDelete: jest.fn(),
};
const bodyOf = (call: number) => JSON.parse(String((fetchMock.mock.calls[call]?.[1] as RequestInit).body)) as Record<string, unknown>;
const urlOf = (call: number) => String(fetchMock.mock.calls[call]?.[0]);

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  global.fetch = fetchMock as typeof fetch;
  native.deviceKeyCreate.mockResolvedValue({ ok: true, publicKey: 'PUBKEY', hardwareBacked: true });
  native.deviceKeySign.mockImplementation(async (message: string) => ({ ok: true, signature: `sig(${message})` }));
  native.deviceKeyDelete.mockResolvedValue(true);
  setDeviceKeyModuleForTests(native);
});

afterAll(() => setDeviceKeyModuleForTests(undefined));

describe('deviceKey', () => {
  it('without the native module (web, old builds) nothing is created and refresh is unsigned, synchronously', async () => {
    setDeviceKeyModuleForTests(null);
    await bindDeviceKey(jwt());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deviceSignatureFor('rt')).toBeUndefined();
    expect(isDeviceBound()).toBe(false);
  });

  it('binds a new key right after sign-in with a proof over the session id and the key', async () => {
    fetchMock.mockResolvedValue(response(200, { deviceId: 'd1', boundAt: '2026-12-01T00:00:00Z' }));
    await bindDeviceKey(jwt('sid-1'));
    expect(native.deviceKeyCreate).toHaveBeenCalledTimes(1);
    expect(native.deviceKeySign).toHaveBeenCalledWith(bindMessage('sid-1', 'PUBKEY'));
    expect(urlOf(0)).toMatch(/\/auth\/device$/);
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({ Authorization: `Bearer ${jwt('sid-1')}` });
    expect(bodyOf(0)).toEqual({ publicKey: 'PUBKEY', proof: `sig(${bindMessage('sid-1', 'PUBKEY')})`, platform: 'ios', hardwareBacked: true });
    expect(isDeviceBound()).toBe(true);
    await expect(deviceSignatureFor('rt-1')).resolves.toBe(`sig(${refreshMessage('rt-1')})`);

    // The same session again (a password change keeps the sid): no new key, no request.
    await bindDeviceKey(jwt('sid-1'));
    expect(native.deviceKeyCreate).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('DEVICE_BINDING=off (404): the key is deleted and the session stays unbound', async () => {
    fetchMock.mockResolvedValue(response(404, { code: 'DEVICE_BINDING_OFF' }));
    await bindDeviceKey(jwt());
    expect(native.deviceKeyDelete).toHaveBeenCalled();
    expect(isDeviceBound()).toBe(false);
    expect(deviceSignatureFor('rt')).toBeUndefined();
  });

  it('a bind that did not reach the server is retried before the next refresh', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await bindDeviceKey(jwt('sid-2'));
    expect(isDeviceBound()).toBe(false);
    fetchMock.mockResolvedValue(response(200, { deviceId: 'd2', boundAt: '2026-12-01T00:00:00Z' }));
    await retryPendingBind(jwt('sid-2'));
    expect(native.deviceKeyCreate).toHaveBeenCalledTimes(1);
    expect(isDeviceBound()).toBe(true);
  });

  it('a lost key refreshes unsigned (the server decides); any other native failure is transient', async () => {
    fetchMock.mockResolvedValue(response(200, { deviceId: 'd3', boundAt: '2026-12-01T00:00:00Z' }));
    await bindDeviceKey(jwt('sid-3'));
    native.deviceKeySign.mockResolvedValueOnce({ ok: false, code: 'FAILED' });
    await expect(deviceSignatureFor('rt')).rejects.toBeInstanceOf(DeviceKeyUnavailable);
    expect(isDeviceBound()).toBe(true);
    native.deviceKeySign.mockResolvedValueOnce({ ok: false, code: 'NO_KEY' });
    await expect(deviceSignatureFor('rt')).resolves.toBeUndefined();
    expect(isDeviceBound()).toBe(false);
  });

  it('forgetting deletes the key and the marker', async () => {
    fetchMock.mockResolvedValue(response(200, { deviceId: 'd4', boundAt: '2026-12-01T00:00:00Z' }));
    await bindDeviceKey(jwt('sid-4'));
    await forgetDeviceKey();
    expect(native.deviceKeyDelete).toHaveBeenCalled();
    expect(isDeviceBound()).toBe(false);
    expect(await AsyncStorage.getItem('keyif.deviceKey')).toBeNull();
  });
});

describe('session with a bound key', () => {
  beforeEach(() => {
    storage.get.mockResolvedValue('rt-old');
    storage.set.mockResolvedValue(undefined);
    storage.clear.mockResolvedValue(undefined);
    useSession.setState({ status: 'authenticated', accessToken: jwt('sid-5'), accessExpiresAt: Date.now() + 900_000, principal: null });
  });

  it('signs every refresh with the key and sends the signature next to the token', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { deviceId: 'd5', boundAt: '2026-12-01T00:00:00Z' }));
    await bindDeviceKey(jwt('sid-5'));
    fetchMock.mockResolvedValueOnce(response(200, { accessToken: jwt('sid-5'), refreshToken: 'rt-new', expiresIn: 900 }));
    await useSession.getState().refresh();
    const refreshCall = fetchMock.mock.calls.findIndex((c) => String(c[0]).endsWith('/auth/refresh'));
    expect(bodyOf(refreshCall)).toEqual({ refreshToken: expect.any(String), deviceSignature: expect.stringMatching(/^sig\(renoda-device-refresh-v1\n/) });
    expect(String(bodyOf(refreshCall).deviceSignature)).toBe(`sig(${refreshMessage(String(bodyOf(refreshCall).refreshToken))})`);
  });

  it('a refused signature (enforce) signs out and deletes the key', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { deviceId: 'd6', boundAt: '2026-12-01T00:00:00Z' }));
    await bindDeviceKey(jwt('sid-6'));
    fetchMock.mockResolvedValueOnce(response(401, { code: 'DEVICE_SIGNATURE_INVALID' }));
    await useSession.getState().refresh();
    expect(useSession.getState().status).toBe('guest');
    await Promise.resolve();
    expect(native.deviceKeyDelete).toHaveBeenCalled();
  });

  it('a transient signing failure keeps the session and the refresh token', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { deviceId: 'd7', boundAt: '2026-12-01T00:00:00Z' }));
    await bindDeviceKey(jwt('sid-7'));
    native.deviceKeySign.mockResolvedValueOnce({ ok: false, code: 'FAILED' });
    await expect(useSession.getState().refresh()).rejects.toBeInstanceOf(DeviceKeyUnavailable);
    expect(useSession.getState().status).toBe('authenticated');
    expect(storage.clear).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/auth/refresh'))).toBe(false);
  });
});
