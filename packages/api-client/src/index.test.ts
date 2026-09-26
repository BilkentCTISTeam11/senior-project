import { describe, expect, it, vi } from 'vitest';
import { ApiError, createKeyifClient, unwrap, type Me } from './index';

const ok = () =>
  new Response(JSON.stringify({ status: 'ok', time: '2026-09-26T00:00:00.000Z' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const unauthorized = () =>
  new Response(JSON.stringify({ statusCode: 401, code: 'UNAUTHORIZED', message: 'Expired' }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });

describe('client authorization middleware', () => {
  it('attaches the bearer token and omits credentials', async () => {
    const fetch = vi.fn(async (request: Request) => {
      expect(request.headers.get('Authorization')).toBe('Bearer original');
      expect(request.credentials).toBe('omit');
      expect(request.cache).toBe('no-store');
      return ok();
    });
    const client = createKeyifClient({
      baseUrl: 'http://localhost:3000',
      getAccessToken: () => 'original',
      refreshAccessToken: () => null,
      onUnauthorized: vi.fn(),
      fetch: fetch as typeof globalThis.fetch,
    });
    await unwrap(client.GET('/api/v1/health'));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refreshes and retries exactly once with the new token', async () => {
    const fetch = vi.fn(async (request: Request) =>
      request.headers.get('Authorization') === 'Bearer original' ? unauthorized() : ok(),
    );
    const refreshAccessToken = vi.fn(async () => 'new-token');
    const onUnauthorized = vi.fn();
    const client = createKeyifClient({
      baseUrl: 'http://localhost:3000',
      getAccessToken: () => 'original',
      refreshAccessToken,
      onUnauthorized,
      fetch: fetch as typeof globalThis.fetch,
    });
    await unwrap(client.GET('/api/v1/health'));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect((fetch.mock.calls[1] as [Request])[0].headers.get('Authorization')).toBe(
      'Bearer new-token',
    );
    expect((fetch.mock.calls[1] as [Request])[0].cache).toBe('no-store');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('keeps repeated /users/me responses out of browser HTTP cache', async () => {
    const fetch = vi.fn(async (request: Request) => request.cache === 'no-store'
      ? new Response(JSON.stringify({ name: 'Admin' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      : new Response(null, { status: 304 }));
    const client = createKeyifClient({
      baseUrl: 'http://localhost:3000',
      getAccessToken: () => 'access',
      refreshAccessToken: vi.fn(),
      onUnauthorized: vi.fn(),
      fetch: fetch as typeof globalThis.fetch,
    });
    expect((await unwrap<Me>(client.GET('/api/v1/users/me'))).name).toBe('Admin');
    expect((await unwrap<Me>(client.GET('/api/v1/users/me'))).name).toBe('Admin');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.every(([request]) => request.cache === 'no-store')).toBe(true);
  });

  it('retries with a token rotated by another request without refreshing again', async () => {
    let current = 'original';
    let releaseFirst: ((response: Response) => void) | undefined;
    let signalFirst: (() => void) | undefined;
    const firstStarted = new Promise<void>((resolve) => { signalFirst = resolve; });
    const fetch = vi.fn(async (request: Request) => {
      if (request.headers.get('Authorization') === 'Bearer original') {
        signalFirst?.();
        return new Promise<Response>((resolve) => { releaseFirst = resolve; });
      }
      expect(request.headers.get('Authorization')).toBe('Bearer rotated');
      return ok();
    });
    const refreshAccessToken = vi.fn();
    const client = createKeyifClient({
      baseUrl: 'http://localhost:3000',
      getAccessToken: () => current,
      refreshAccessToken,
      onUnauthorized: vi.fn(),
      fetch: fetch as typeof globalThis.fetch,
    });
    const request = unwrap(client.GET('/api/v1/health'));
    await firstStarted;
    current = 'rotated';
    releaseFirst?.(unauthorized());
    await request;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(refreshAccessToken).not.toHaveBeenCalled();
  });

  it('replays a POST body after the first request consumes it', async () => {
    const bodies: unknown[] = [];
    const fetch = vi.fn(async (request: Request) => {
      bodies.push(await request.json());
      return bodies.length === 1
        ? unauthorized()
        : new Response(JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresIn: 900 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
    });
    const client = createKeyifClient({
      baseUrl: 'http://localhost:3000',
      getAccessToken: () => 'original',
      refreshAccessToken: () => 'new-token',
      onUnauthorized: vi.fn(),
      fetch: fetch as typeof globalThis.fetch,
    });
    await unwrap(
      client.POST('/api/v1/auth/login', {
        body: { email: 'a@example.com', password: 'secret123' },
      }),
    );
    expect(bodies).toEqual([
      { email: 'a@example.com', password: 'secret123' },
      { email: 'a@example.com', password: 'secret123' },
    ]);
  });

  it('does not loop when the retry also returns 401', async () => {
    const fetch = vi.fn(async () => unauthorized());
    const refreshAccessToken = vi.fn(async () => 'new-token');
    const onUnauthorized = vi.fn();
    const client = createKeyifClient({
      baseUrl: 'http://localhost:3000',
      getAccessToken: () => 'original',
      refreshAccessToken,
      onUnauthorized,
      fetch: fetch as typeof globalThis.fetch,
    });
    await expect(unwrap(client.GET('/api/v1/health'))).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('calls onUnauthorized when refresh fails', async () => {
    const fetch = vi.fn(async () => unauthorized());
    const onUnauthorized = vi.fn();
    const client = createKeyifClient({
      baseUrl: 'http://localhost:3000',
      getAccessToken: () => 'original',
      refreshAccessToken: () => {
        throw new Error('refresh failed');
      },
      onUnauthorized,
      fetch: fetch as typeof globalThis.fetch,
    });
    await expect(unwrap(client.GET('/api/v1/health'))).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('does not refresh requests without a token', async () => {
    const refreshAccessToken = vi.fn();
    const client = createKeyifClient({
      baseUrl: 'http://localhost:3000',
      getAccessToken: () => null,
      refreshAccessToken,
      onUnauthorized: vi.fn(),
      fetch: vi.fn(async () => unauthorized()) as typeof globalThis.fetch,
    });
    await expect(unwrap(client.GET('/api/v1/health'))).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(refreshAccessToken).not.toHaveBeenCalled();
  });
});

describe('unwrap', () => {
  it('maps structured API errors', async () => {
    await expect(
      unwrap({
        response: new Response(null, { status: 422 }),
        error: { statusCode: 422, code: 'INVALID', message: 'Bad input', details: ['name'] },
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'INVALID',
      message: 'Bad input',
      details: ['name'],
    });
  });

  it('maps non-JSON errors and network failures', async () => {
    await expect(
      unwrap({
        response: new Response('bad gateway', { status: 502, statusText: 'Bad Gateway' }),
        error: 'bad gateway',
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'HTTP_502', message: 'Bad Gateway' });
    await expect(unwrap(Promise.reject(new TypeError('connection failed')))).rejects.toMatchObject({
      statusCode: 0,
      code: 'NETWORK_ERROR',
      message: 'connection failed',
    });
  });

  it('returns successful data', async () => {
    expect(await unwrap({ response: ok(), data: { value: 1 } })).toEqual({ value: 1 });
    expect(new ApiError(400, 'BAD_REQUEST', 'Bad').name).toBe('ApiError');
  });
});

describe('React Native fetch responses', () => {
  // RN's fetch returns its own Response class; openapi-fetch rejects middleware results that are not
  // instances of the global Response ("must return new Response() when modifying the response").
  class ForeignResponse {
    constructor(private readonly inner: Response) {}
    get ok() { return this.inner.ok; }
    get status() { return this.inner.status; }
    get statusText() { return this.inner.statusText; }
    get headers() { return this.inner.headers; }
    get body() { return this.inner.body; }
    clone() { return new ForeignResponse(this.inner.clone()); }
    json() { return this.inner.json(); }
    text() { return this.inner.text(); }
    blob() { return this.inner.blob(); }
  }
  const foreign = (response: Response) => new ForeignResponse(response) as unknown as Response;

  it('reads a non-global response without the middleware touching it', async () => {
    const client = createKeyifClient({
      baseUrl: 'http://api.test',
      fetch: vi.fn(async () => foreign(ok())),
      getAccessToken: () => 'token',
      refreshAccessToken: vi.fn(),
      onUnauthorized: vi.fn(),
    });
    await expect(unwrap(client.GET('/api/v1/health'))).resolves.toMatchObject({ status: 'ok' });
  });

  it('converts a non-global retry response after a refresh', async () => {
    const fetch = vi.fn(async (request: Request) =>
      foreign(request.headers.get('Authorization') === 'Bearer fresh' ? ok() : unauthorized()),
    );
    const client = createKeyifClient({
      baseUrl: 'http://api.test',
      fetch,
      getAccessToken: () => 'stale',
      refreshAccessToken: async () => 'fresh',
      onUnauthorized: vi.fn(),
    });
    await expect(unwrap(client.GET('/api/v1/health'))).resolves.toMatchObject({ status: 'ok' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
