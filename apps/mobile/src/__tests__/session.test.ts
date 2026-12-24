import { act, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { ApiError, unwrap } from '@keyif/api-client';
import { client, useMe } from '../api/client';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSession, onSessionExpired, handleAppStateChange, type Principal } from '../auth/session';
import { tokenStorage } from '../auth/tokenStorage';
import { queryClient } from '../api/queryClient';

// Use the real source exports; the package's built CJS default import is incompatible with Jest.
jest.mock('@keyif/api-client', () => jest.requireActual('../../../../packages/api-client/src/index.ts'));

jest.mock('../auth/tokenStorage', () => ({
  tokenStorage: { get: jest.fn(), set: jest.fn(), clear: jest.fn() },
}));

const storage = tokenStorage as jest.Mocked<typeof tokenStorage>;
const jwt = (email = 'user@example.com', id = 'user-1', role: Principal['role'] = 'END_USER') => {
  const payload = Buffer.from(JSON.stringify({ sub: id, email, role, exp: 4102444800 }))
    .toString('base64url');
  return `header.${payload}.signature`;
};
const pair = (refreshToken = 'new-refresh', email = 'user@example.com') => ({ accessToken: jwt(email), refreshToken, expiresIn: 900 });
const response = (status: number, body?: object) => new Response(body ? JSON.stringify(body) : null, {
  status,
  headers: { 'content-type': 'application/json' },
});
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
function apiRequest(method = 'GET') {
  return method === 'PATCH'
    ? unwrap(client.PATCH('/api/v1/users/me', { body: { name: 'Updated' } }))
    : unwrap(client.GET('/api/v1/users/me'));
}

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

it('signs out locally once when simultaneous queries and a mutation report ACCOUNT_SUSPENDED', async () => {
  await useSession.getState().adoptTokens(pair());
  const ended = jest.fn();
  const unsubscribe = onSessionExpired(ended);
  fetchMock.mockImplementation(async () => response(403, { code: 'ACCOUNT_SUSPENDED', message: 'Suspended' }));
  const clear = jest.spyOn(queryClient, 'clear');
  const request = () => apiRequest();
  const results = await Promise.allSettled([
    queryClient.fetchQuery({ queryKey: ['suspended', 1], queryFn: request }),
    queryClient.fetchQuery({ queryKey: ['suspended', 2], queryFn: request }),
    queryClient.getMutationCache().build(queryClient, { mutationFn: () => apiRequest('PATCH') }).execute(undefined),
  ]);
  expect(results.every((result) => result.status === 'rejected')).toBe(true);
  expect(useSession.getState()).toMatchObject({ status: 'guest', principal: null, accessToken: null, accessExpiresAt: null });
  expect(storage.clear).toHaveBeenCalledTimes(1);
  expect(clear).toHaveBeenCalledTimes(1);
  expect(ended).toHaveBeenCalledTimes(1);
  expect(ended).toHaveBeenCalledWith('suspended', null);
  expect(fetchMock.mock.calls.some(([input]) => String(input instanceof Request ? input.url : input).endsWith('/auth/logout'))).toBe(false);
  unsubscribe();
});

it('leaves other 403 errors signed in', async () => {
  await useSession.getState().adoptTokens(pair());
  fetchMock.mockResolvedValue(response(403, { code: 'ROLE_FORBIDDEN', message: 'Forbidden' }));
  await expect(apiRequest()).rejects.toBeInstanceOf(ApiError);
  expect(useSession.getState().status).toBe('authenticated');
  expect(storage.clear).not.toHaveBeenCalled();
});

it('does not restore a suspended account when an in-flight refresh succeeds later', async () => {
  await useSession.getState().adoptTokens(pair());
  let finishRefresh: (value: Response) => void = () => {};
  let started: () => void = () => {};
  const refreshStarted = new Promise<void>((resolve) => { started = resolve; });
  fetchMock.mockImplementation((input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/auth/refresh')) {
      started();
      return new Promise<Response>((resolve) => { finishRefresh = resolve; });
    }
    return Promise.resolve(response(403, { code: 'ACCOUNT_SUSPENDED', message: 'Suspended' }));
  });
  const refreshing = useSession.getState().refresh();
  await refreshStarted;
  await expect(apiRequest()).rejects.toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
  finishRefresh(response(200, pair('late-refresh')));
  expect(await refreshing).toBeNull();
  expect(useSession.getState().status).toBe('guest');
  expect(storage.set).not.toHaveBeenCalledWith('late-refresh');
});

it('ignores a late suspended response from account A after switching to account B', async () => {
  await useSession.getState().adoptTokens(pair());
  let finish: (response: Response) => void = () => {};
  let started: () => void = () => {};
  const requested = new Promise<void>((resolve) => { started = resolve; });
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; started(); }));
  const ended = jest.fn();
  const unsubscribe = onSessionExpired(ended);
  const oldRequest = apiRequest();
  await requested;
  await useSession.getState().adoptTokens({ ...pair('vendor-refresh'), accessToken: jwt('vendor@example.com', 'vendor-b', 'VENDOR_USER') });
  queryClient.setQueryData(['me'], { id: 'vendor-b', name: 'Vendor B' });
  finish(response(403, { code: 'ACCOUNT_SUSPENDED', message: 'Old account suspended' }));
  await expect(oldRequest).rejects.toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
  expect(useSession.getState()).toMatchObject({ status: 'authenticated', principal: { id: 'vendor-b' } });
  expect(queryClient.getQueryData(['me'])).toEqual({ id: 'vendor-b', name: 'Vendor B' });
  expect(storage.clear).not.toHaveBeenCalled();
  expect(ended).not.toHaveBeenCalled();
  unsubscribe();
});

it.each(['login', 'adoptTokens', 'refresh'] as const)('clears account A data before publishing account B through %s', async (method) => {
  await useSession.getState().adoptTokens(pair());
  fetchMock.mockResolvedValueOnce(response(200, { id: 'user-1', name: 'Customer A' }))
    .mockResolvedValueOnce(response(200, [{ id: 'a-private-inquiry' }]));
  await queryClient.fetchQuery({ queryKey: ['me'], queryFn: () => apiRequest() });
  await queryClient.fetchQuery({ queryKey: ['inquiries', 'list', 'user'], queryFn: () => unwrap(client.GET('/api/v1/inquiries')) });
  expect(queryClient.getQueryData(['me'])).toEqual({ id: 'user-1', name: 'Customer A' });
  const vendorPair = { ...pair('vendor-refresh'), accessToken: jwt('vendor@example.com', 'vendor-b', 'VENDOR_USER') };
  const visibleData: unknown[] = [];
  const unsubscribe = useSession.subscribe((state) => {
    if (state.principal?.id === 'vendor-b') visibleData.push(queryClient.getQueryData(['me']), queryClient.getQueryData(['inquiries', 'list', 'user']));
  });
  fetchMock.mockClear().mockResolvedValue(response(200, vendorPair));
  if (method === 'login') await useSession.getState().login('vendor@example.com', 'password');
  else if (method === 'adoptTokens') await useSession.getState().adoptTokens(vendorPair);
  else await useSession.getState().refresh();
  expect(useSession.getState().principal?.id).toBe('vendor-b');
  expect(visibleData).toEqual([undefined, undefined]);
  await queryClient.refetchQueries();
  // Removed customer queries cannot be refetched under B's bearer token.
  expect(fetchMock).toHaveBeenCalledTimes(method === 'adoptTokens' ? 0 : 1);
  unsubscribe();
});

it('does not emit suspension from repeated login errors', async () => {
  useSession.setState({ status: 'guest' });
  const ended = jest.fn();
  const unsubscribe = onSessionExpired(ended);
  fetchMock.mockImplementation(async () => response(403, { code: 'ACCOUNT_SUSPENDED', message: 'Suspended' }));
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(useSession.getState().login('suspended@example.com', 'password')).rejects.toMatchObject({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' });
  }
  expect(ended).not.toHaveBeenCalled();
  expect(storage.clear).not.toHaveBeenCalled();
  unsubscribe();
});

it('clears a suspended refresh with the suspended reason once', async () => {
  await useSession.getState().adoptTokens(pair());
  const ended = jest.fn();
  const unsubscribe = onSessionExpired(ended);
  fetchMock.mockResolvedValue(response(403, { code: 'ACCOUNT_SUSPENDED', message: 'Suspended' }));
  expect(await Promise.all([useSession.getState().refresh(), useSession.getState().refresh()])).toEqual([null, null]);
  expect(useSession.getState().status).toBe('guest');
  expect(ended).toHaveBeenCalledTimes(1);
  expect(ended).toHaveBeenCalledWith('suspended', null);
  expect(storage.clear).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it('clears logout locally without a suspended toast when logout returns ACCOUNT_SUSPENDED', async () => {
  await useSession.getState().adoptTokens(pair());
  const ended = jest.fn();
  const unsubscribe = onSessionExpired(ended);
  fetchMock.mockResolvedValue(response(403, { code: 'ACCOUNT_SUSPENDED', message: 'Suspended' }));
  await expect(useSession.getState().logout()).rejects.toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
  expect(useSession.getState().status).toBe('guest');
  expect(ended).not.toHaveBeenCalled();
  unsubscribe();
});

it('keeps the 20 second timeout on auth requests', async () => {
  useSession.setState({ status: 'guest' });
  fetchMock.mockImplementation((_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
  }));
  const login = useSession.getState().login('user@example.com', 'password');
  const failed = expect(login).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  await jest.advanceTimersByTimeAsync(20_000);
  await failed;
  expect(useSession.getState().status).toBe('guest');
});

it('updates an already mounted me observer when switching between accounts with the same role', async () => {
  await useSession.getState().adoptTokens(pair());
  queryClient.setQueryData(['me'], { id: 'user-1', name: 'Customer A' });
  const visibleAfterSwitch: (string | undefined)[] = [];
  const screen = await renderHook(() => {
    const query = useMe();
    if (useSession.getState().principal?.id === 'customer-b') visibleAfterSwitch.push(query.data?.name);
    return query;
  }, { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: queryClient }, children) });
  expect(screen.result.current.data?.name).toBe('Customer A');
  fetchMock.mockResolvedValue(response(200, { id: 'customer-b', name: 'Customer B' }));
  await act(async () => {
    await useSession.getState().adoptTokens({ ...pair('b-refresh'), accessToken: jwt('b@example.com', 'customer-b') });
  });
  await waitFor(() => expect(screen.result.current.data?.name).toBe('Customer B'));
  expect(visibleAfterSwitch).not.toContain('Customer A');
  expect(fetchMock.mock.calls.every(([input]) => input instanceof Request && input.headers.get('Authorization') === `Bearer ${jwt('b@example.com', 'customer-b')}`)).toBe(true);
  await screen.unmount();
});

it.each(['VENDOR_NOT_APPROVED', 'VENDOR_READ_ONLY', 'VENDOR_UNAVAILABLE'])('invalidates vendor/me through the shared transport after 403 %s', async (code) => {
  await useSession.getState().adoptTokens({ accessToken: jwt('vendor@example.com', 'vendor', 'VENDOR_USER'), refreshToken: 'vendor-refresh', expiresIn: 900 });
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  fetchMock.mockResolvedValue(response(403, { code, message: 'Status changed' }));
  await expect(unwrap(client.POST('/api/v1/inquiries/{id}/messages', { params: { path: { id: 'thread' } }, body: { body: 'Hello' } }))).rejects.toMatchObject({ code });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['vendor', 'me'] });
  expect(useSession.getState().status).toBe('authenticated');
});
