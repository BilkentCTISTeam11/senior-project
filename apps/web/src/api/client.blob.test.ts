// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import { apiBlob, isApiError } from './client';

/** OC-09 W7: `apiBlob` fetches authenticated bytes (a scan's shoot photos), which an `<img>` cannot ask for itself. */
const fetchMock = vi.fn();
const response = (body: BodyInit | null, init: ResponseInit) => new Response(body, init);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  useAuthStore.setState({ accessToken: 'token-1', principal: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  useAuthStore.setState({ accessToken: null, principal: null });
});

describe('apiBlob', () => {
  it('sends the bearer token, bypasses the HTTP cache and returns the bytes', async () => {
    fetchMock.mockResolvedValue(response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    const controller = new AbortController();
    const blob = await apiBlob('/admin/assets/a/evidence/e/frames/0', { signal: controller.signal });
    expect(blob.size).toBe(7);
    expect(blob.type).toBe('image/jpeg');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/admin/assets/a/evidence/e/frames/0');
    expect(init.headers).toEqual({ authorization: 'Bearer token-1' });
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBe(controller.signal);
    expect(init.method).toBeUndefined();
  });

  it.each([
    [403, 'EVIDENCE_VIEW_REQUIRED'],
    [404, 'NOT_FOUND'],
    [429, 'RATE_LIMITED'],
    [503, 'EVIDENCE_STORAGE_UNAVAILABLE'],
  ])('a refusal %i is the API\'s JSON error, with its code', async (status, code) => {
    fetchMock.mockResolvedValue(response(JSON.stringify({ statusCode: status, code, message: code }), { status, headers: { 'content-type': 'application/json' } }));
    const error = await apiBlob('/x').catch((e: unknown) => e);
    expect(isApiError(error)).toBe(true);
    expect(error).toMatchObject({ statusCode: status, code });
  });

  it('an error without a JSON body still carries the status', async () => {
    fetchMock.mockResolvedValue(response('gateway down', { status: 502, statusText: 'Bad Gateway' }));
    expect(await apiBlob('/x').catch((e: unknown) => e)).toMatchObject({ statusCode: 502, code: 'ERROR' });
  });

  it('on 401 it refreshes the session once and asks again with the new token', async () => {
    const pair = { accessToken: 'token-2', refreshToken: 'r', expiresIn: 900 };
    fetchMock
      .mockResolvedValueOnce(response(JSON.stringify({ statusCode: 401, code: 'TOKEN_INVALID' }), { status: 401 }))
      .mockResolvedValueOnce(response(JSON.stringify(pair), { status: 200 }))
      .mockResolvedValueOnce(response(new Uint8Array([1, 2]), { status: 200 }));
    expect((await apiBlob('/frames/1')).size).toBe(2);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/frames/1', '/api/v1/auth/refresh', '/api/v1/frames/1']);
    expect((fetchMock.mock.calls[2]![1] as RequestInit).headers).toEqual({ authorization: 'Bearer token-2' });
  });
});
