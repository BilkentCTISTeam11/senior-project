import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, apiBlob, retryAfterSecondsOf } from './client';

describe('retryAfterSecondsOf (OC-10a part 11: a 429 says how long to wait)', () => {
  it('reads seconds and an HTTP date, caps at an hour, and is null for anything else', () => {
    const now = Date.parse('2026-11-15T10:00:00.000Z');
    expect(retryAfterSecondsOf('30', now)).toBe(30);
    expect(retryAfterSecondsOf(' 0 ', now)).toBe(0);
    expect(retryAfterSecondsOf('Sun, 15 Nov 2026 10:00:45 GMT', now)).toBe(45);
    expect(retryAfterSecondsOf('Sun, 15 Nov 2026 09:00:00 GMT', now)).toBe(0);
    expect(retryAfterSecondsOf('86400', now)).toBe(3600);
    expect(retryAfterSecondsOf('soon', now)).toBeNull();
    expect(retryAfterSecondsOf('-5', now)).toBeNull();
    expect(retryAfterSecondsOf(null, now)).toBeNull();
  });
});

describe('the header reaches the error', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (headers: Record<string, string>) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ statusCode: 429, code: 'RATE_LIMITED', message: 'slow' }), { status: 429, headers })));

  it('api() and apiBlob() carry Retry-After on the ApiError; without it there is none', async () => {
    answer({ 'retry-after': '12' });
    const first = await api('/x').catch((error: unknown) => error);
    expect(first).toBeInstanceOf(ApiError);
    expect((first as ApiError).retryAfterSeconds).toBe(12);
    const blob = await apiBlob('/x').catch((error: unknown) => error);
    expect((blob as ApiError).retryAfterSeconds).toBe(12);
    answer({});
    const bare = await api('/x').catch((error: unknown) => error);
    expect((bare as ApiError).retryAfterSeconds).toBeUndefined();
  });
});
