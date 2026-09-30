import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSession, onSessionExpired, handleAppStateChange } from '../auth/session';
import { tokenStorage } from '../auth/tokenStorage';
import { queryClient } from '../api/queryClient';

jest.mock('../auth/tokenStorage', () => ({
  tokenStorage: { get: jest.fn(), set: jest.fn(), clear: jest.fn() },
}));

const storage = tokenStorage as jest.Mocked<typeof tokenStorage>;
const jwt = (email = 'user@example.com') => {
  const payload = Buffer.from(JSON.stringify({ sub: 'user-1', email, role: 'END_USER', exp: 4102444800 }))
    .toString('base64url');
  return `header.${payload}.signature`;
};
const pair = (refreshToken = 'new-refresh', email = 'user@example.com') => ({ accessToken: jwt(email), refreshToken, expiresIn: 900 });
const response = (status: number, body?: object) => new Response(body ? JSON.stringify(body) : null, {
  status,
  headers: { 'content-type': 'application/json' },
});
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  storage.get.mockResolvedValue(null);
  storage.clear.mockResolvedValue(undefined);
  fetchMock.mockResolvedValue(response(204));
  global.fetch = fetchMock as typeof fetch;
  await useSession.getState().logout().catch(() => {});
  jest.clearAllMocks();
  jest.spyOn(AsyncStorage, 'getItem').mockResolvedValue('1');
  jest.spyOn(AsyncStorage, 'setItem').mockResolvedValue(undefined);
  storage.get.mockResolvedValue('old-refresh');
  storage.set.mockResolvedValue(undefined);
  storage.clear.mockResolvedValue(undefined);
  useSession.setState({ status: 'booting', accessToken: null, accessExpiresAt: null, principal: null });
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('shares a single refresh request among concurrent callers', async () => {
  fetchMock.mockResolvedValue(response(200, pair()));
  const results = await Promise.all([useSession.getState().refresh(), useSession.getState().refresh(), useSession.getState().refresh()]);
  expect(results).toEqual([jwt(), jwt(), jwt()]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(storage.set).toHaveBeenCalledTimes(1);
  expect((fetchMock.mock.calls[0]?.[1] as RequestInit).credentials).toBe('omit');
  expect((fetchMock.mock.calls[0]?.[1] as RequestInit).cache).toBe('no-store');
});

it('does not expose access until the rotated refresh token is stored', async () => {
  let finishWrite: (() => void) | undefined;
  let signalWrite: (() => void) | undefined;
  const writeStarted = new Promise<void>((resolve) => { signalWrite = resolve; });
  storage.set.mockImplementation(() => {
    signalWrite?.();
    return new Promise<void>((resolve) => { finishWrite = resolve; });
  });
  fetchMock.mockResolvedValue(response(200, pair()));
  const refresh = useSession.getState().refresh();
  await writeStarted;
  expect(storage.set).toHaveBeenCalledWith('new-refresh');
  expect(useSession.getState().accessToken).toBeNull();
  finishWrite?.();
  await refresh;
  expect(useSession.getState().accessToken).toBe(jwt());
});

it('uses the newest rotated token after a secure-store write fails', async () => {
  storage.set.mockRejectedValueOnce(new Error('keychain locked')).mockResolvedValue(undefined);
  fetchMock.mockResolvedValueOnce(response(200, pair('rotated'))).mockResolvedValueOnce(response(200, pair('newest')));
  await expect(useSession.getState().refresh()).rejects.toThrow('keychain locked');
  expect(useSession.getState().accessToken).toBeNull();
  expect(storage.clear).not.toHaveBeenCalled();
  await useSession.getState().refresh();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(storage.set).toHaveBeenLastCalledWith('rotated');
  useSession.setState({ accessExpiresAt: Date.now() - 1 });
  await useSession.getState().refresh();
  expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string)).toEqual({ refreshToken: 'rotated' });
});

it('retries a failed secure-store write when the app becomes active', async () => {
  storage.set.mockRejectedValueOnce(new Error('keychain locked')).mockResolvedValue(undefined);
  fetchMock.mockResolvedValue(response(200, pair('rotated')));
  await expect(useSession.getState().refresh()).rejects.toThrow('keychain locked');
  await handleAppStateChange('active');
  expect(storage.set).toHaveBeenCalledTimes(2);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(useSession.getState().status).toBe('authenticated');
});

it('clears storage and emits session expiry once on refresh 401', async () => {
  const expired = jest.fn();
  const unsubscribe = onSessionExpired(expired);
  fetchMock.mockResolvedValue(response(401, { code: 'TOKEN_REVOKED', message: 'Expired' }));
  const results = await Promise.all([useSession.getState().refresh(), useSession.getState().refresh()]);
  expect(results).toEqual([null, null]);
  expect(useSession.getState().status).toBe('guest');
  expect(storage.clear).toHaveBeenCalledTimes(1);
  expect(expired).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it('keeps the stored token and current state on network failure', async () => {
  useSession.setState({ status: 'authenticated', accessToken: jwt(), accessExpiresAt: Date.now() - 1 });
  fetchMock.mockRejectedValue(new TypeError('offline'));
  await expect(useSession.getState().refresh()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  await useSession.getState().onUnauthorized();
  expect(useSession.getState().status).toBe('authenticated');
  expect(storage.clear).not.toHaveBeenCalled();
});

it('keeps the stored token and current state on server failure', async () => {
  useSession.setState({ status: 'authenticated', accessToken: jwt(), accessExpiresAt: Date.now() - 1 });
  fetchMock.mockResolvedValue(response(503, { code: 'UNAVAILABLE', message: 'Try later' }));
  await expect(useSession.getState().refresh()).rejects.toMatchObject({ statusCode: 503 });
  await useSession.getState().onUnauthorized();
  expect(useSession.getState().status).toBe('authenticated');
  expect(storage.clear).not.toHaveBeenCalled();
});

it('bootstraps a guest without a stored token', async () => {
  storage.get.mockResolvedValue(null);
  await useSession.getState().bootstrap();
  expect(useSession.getState().status).toBe('guest');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('bootstraps an authenticated session from a stored token', async () => {
  fetchMock.mockResolvedValue(response(200, pair()));
  await useSession.getState().bootstrap();
  expect(useSession.getState().status).toBe('authenticated');
  expect(storage.set).toHaveBeenCalledWith('new-refresh');
});

it('clears an iOS keychain token on the first launch after install', async () => {
  jest.spyOn(AsyncStorage, 'getItem').mockResolvedValue(null);
  let stored: string | null = 'orphaned-refresh';
  storage.get.mockImplementation(async () => stored);
  storage.clear.mockImplementation(async () => { stored = null; });
  await useSession.getState().bootstrap();
  expect(storage.clear).toHaveBeenCalledTimes(1);
  expect(AsyncStorage.setItem).toHaveBeenCalledWith('keyif.installed', '1');
  expect(fetchMock).not.toHaveBeenCalled();
  expect(useSession.getState().status).toBe('guest');
});

it('leaves offline bootstrap as guest and retries the retained token on active', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(response(200, pair()));
  await expect(useSession.getState().bootstrap()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  expect(useSession.getState().status).toBe('guest');
  expect(storage.clear).not.toHaveBeenCalled();
  await handleAppStateChange('active');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(useSession.getState().status).toBe('authenticated');
});

it('stores the refresh token returned by login', async () => {
  fetchMock.mockResolvedValue(response(200, pair()));
  await useSession.getState().login('user@example.com', 'password');
  expect(storage.set).toHaveBeenCalledWith('new-refresh');
  expect(useSession.getState().principal?.email).toBe('user@example.com');
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({ email: 'user@example.com', password: 'password' });
  expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe('no-store');
});

it('adopts external tokens only after SecureStore confirms the refresh token', async () => {
  let finishWrite: (() => void) | undefined;
  let signalWrite: (() => void) | undefined;
  const started = new Promise<void>((resolve) => { signalWrite = resolve; });
  storage.set.mockImplementation(() => {
    signalWrite?.();
    return new Promise<void>((resolve) => { finishWrite = resolve; });
  });
  const adopting = useSession.getState().adoptTokens(pair('registered-refresh'));
  await started;
  expect(useSession.getState().status).toBe('booting');
  expect(useSession.getState().accessToken).toBeNull();
  expect(jest.getTimerCount()).toBe(0);
  finishWrite?.();
  await adopting;
  expect(storage.set).toHaveBeenCalledWith('registered-refresh');
  expect(useSession.getState().status).toBe('authenticated');
  expect(jest.getTimerCount()).toBe(1);
});

it.each(['adoptTokens', 'login'] as const)('%s schedules one proactive refresh using the persisted token', async (method) => {
  await useSession.getState().adoptTokens(pair('previous-refresh'));
  await jest.advanceTimersByTimeAsync(1_000);
  if (method === 'login') {
    fetchMock.mockResolvedValueOnce(response(200, pair('adopted-refresh')));
    await useSession.getState().login('user@example.com', 'password');
  } else {
    await useSession.getState().adoptTokens(pair('adopted-refresh'));
  }
  expect(jest.getTimerCount()).toBe(1);
  fetchMock.mockClear().mockResolvedValue(response(200, pair('rotated-refresh')));
  await jest.advanceTimersByTimeAsync(839_999);
  expect(fetchMock).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({ refreshToken: 'adopted-refresh' });
  expect(storage.set).toHaveBeenLastCalledWith('rotated-refresh');
  expect(jest.getTimerCount()).toBe(1);
});

it('surfaces a failed token adoption without exposing a session', async () => {
  useSession.setState({ status: 'guest' });
  storage.set.mockRejectedValueOnce(new Error('keychain locked'));
  await expect(useSession.getState().adoptTokens(pair('registered-refresh'))).rejects.toThrow('keychain locked');
  expect(useSession.getState().status).toBe('guest');
  expect(useSession.getState().accessToken).toBeNull();
  expect(jest.getTimerCount()).toBe(0);
});

it('drops an authenticated session after an unauthorized API response', async () => {
  fetchMock.mockResolvedValueOnce(response(200, pair())).mockResolvedValueOnce(response(204));
  await useSession.getState().login('user@example.com', 'password');
  await useSession.getState().onUnauthorized();
  expect(useSession.getState().status).toBe('guest');
  expect(storage.clear).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string)).toEqual({ refreshToken: 'new-refresh' });
});

it('still clears the session when best-effort server logout fails', async () => {
  fetchMock.mockResolvedValueOnce(response(200, pair())).mockRejectedValueOnce(new TypeError('offline'));
  await useSession.getState().login('user@example.com', 'password');
  await useSession.getState().onUnauthorized();
  expect(useSession.getState().status).toBe('guest');
  expect(storage.clear).toHaveBeenCalledTimes(1);
});

it('clears memory and query data before a failing secure-store delete', async () => {
  fetchMock.mockResolvedValueOnce(response(200, pair())).mockResolvedValueOnce(response(204));
  await useSession.getState().login('user@example.com', 'password');
  queryClient.setQueryData(['me'], { name: 'Private' });
  storage.clear.mockImplementation(async () => {
    expect(useSession.getState().status).toBe('guest');
    expect(useSession.getState().accessToken).toBeNull();
    expect(queryClient.getQueryData(['me'])).toBeUndefined();
    throw new Error('delete failed');
  });
  await expect(useSession.getState().logout()).rejects.toThrow('delete failed');
  expect(useSession.getState().status).toBe('guest');
});

it('ignores unauthorized callbacks while logout is in progress', async () => {
  fetchMock.mockResolvedValueOnce(response(200, pair()));
  await useSession.getState().login('user@example.com', 'password');
  let releaseLogout: ((response: Response) => void) | undefined;
  let signalLogout: (() => void) | undefined;
  const logoutStarted = new Promise<void>((resolve) => { signalLogout = resolve; });
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { releaseLogout = resolve; signalLogout?.(); }));
  const expired = jest.fn();
  const unsubscribe = onSessionExpired(expired);
  const logout = useSession.getState().logout();
  await logoutStarted;
  await useSession.getState().onUnauthorized();
  releaseLogout?.(response(204));
  await logout;
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(storage.clear).toHaveBeenCalledTimes(1);
  expect(expired).not.toHaveBeenCalled();
  unsubscribe();
});

it('waits for an in-flight refresh before applying login tokens', async () => {
  let releaseRefresh: ((response: Response) => void) | undefined;
  let signalRefresh: (() => void) | undefined;
  const refreshStarted = new Promise<void>((resolve) => { signalRefresh = resolve; });
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { releaseRefresh = resolve; signalRefresh?.(); }))
    .mockResolvedValueOnce(response(200, pair('login-refresh', 'new@example.com')));
  const refresh = useSession.getState().refresh();
  await refreshStarted;
  const login = useSession.getState().login('new@example.com', 'password');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  releaseRefresh?.(response(200, pair('old-rotation')));
  await refresh;
  await login;
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(useSession.getState().principal?.email).toBe('new@example.com');
  expect(storage.set).toHaveBeenLastCalledWith('login-refresh');
});

it('posts the body refresh token on logout and clears locally', async () => {
  fetchMock.mockResolvedValue(response(204));
  await useSession.getState().logout();
  expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({ refreshToken: 'old-refresh' });
  expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe('no-store');
  expect(storage.clear).toHaveBeenCalledTimes(1);
  expect(useSession.getState().status).toBe('guest');
});

it('logs out with the rotated token when refresh is in progress', async () => {
  let currentToken = 'old-refresh';
  storage.get.mockImplementation(async () => currentToken);
  storage.set.mockImplementation(async (token) => { currentToken = token; });
  let finishRefresh: ((value: Response) => void) | undefined;
  let signalRequest: (() => void) | undefined;
  const requestStarted = new Promise<void>((resolve) => { signalRequest = resolve; });
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finishRefresh = resolve; signalRequest?.(); }))
    .mockResolvedValueOnce(response(204));
  const refresh = useSession.getState().refresh();
  await requestStarted;
  const logout = useSession.getState().logout();
  finishRefresh?.(response(200, pair()));
  await refresh;
  await logout;
  expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string)).toEqual({ refreshToken: 'new-refresh' });
  expect(useSession.getState().status).toBe('guest');
});

it('clears locally when logout is offline', async () => {
  fetchMock.mockRejectedValue(new TypeError('offline'));
  await expect(useSession.getState().logout()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  expect(storage.clear).toHaveBeenCalledTimes(1);
  expect(useSession.getState().status).toBe('guest');
});

it('gives queries the new access token while login is still finishing', async () => {
  // Regression (manual QA): useMe fires as soon as the state flips to authenticated, before login() settles.
  let tokenDuringLogin: string | null | undefined;
  const unsubscribe = useSession.subscribe((state) => {
    if (state.status === 'authenticated' && tokenDuringLogin === undefined) {
      void state.getValidAccessToken().then((token) => { tokenDuringLogin = token; });
    }
  });
  fetchMock.mockResolvedValue(response(200, pair('login-refresh')));
  await useSession.getState().login('user@example.com', 'secret123');
  await Promise.resolve();
  unsubscribe();
  expect(tokenDuringLogin).toBe(jwt());
});
