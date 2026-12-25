// Phase P6 of docs/architecture/subdomains-partner-admin.md (3.8): the Cloudflare Access expiry reload on the admin host.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import type { Surface } from '../surface/surface';
import { REARM_AFTER_MS, setAccessExpiryEnvForTests } from './accessExpiry';
import { api, apiDownload, isApiError } from './client';

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = () => new Response('<!doctype html><title>Sign in · Cloudflare Access</title>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
/** What `fetch` hands back for a redirect when asked for `redirect: 'manual'` (status 0, type `opaqueredirect`). */
const opaqueRedirect = () => {
  const res = new Response(null, { status: 200 });
  Object.defineProperty(res, 'type', { value: 'opaqueredirect' });
  Object.defineProperty(res, 'status', { value: 0 });
  return res;
};

describe('Access expiry in the API client', () => {
  let storage: MemoryStorage;
  let reload: ReturnType<typeof vi.fn<() => void>>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let clock: number;
  const on = (surface: Surface) => setAccessExpiryEnvForTests({ surface: () => surface, storage: () => storage, reload, now: () => clock });

  beforeEach(() => {
    storage = new MemoryStorage();
    reload = vi.fn<() => void>();
    clock = 1_000_000;
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    useAuthStore.getState().clear();
  });
  afterEach(() => {
    setAccessExpiryEnvForTests(undefined);
    vi.unstubAllGlobals();
    useAuthStore.getState().clear();
  });

  async function failure(call: Promise<unknown>) {
    const error = await call.then(() => null, (e: unknown) => e);
    expect(isApiError(error)).toBe(true);
    return error as { code: string; statusCode: number };
  }

  it('admin surface: an opaque redirect reloads the page once and the call fails with ACCESS_EXPIRED', async () => {
    on('admin');
    fetchMock.mockResolvedValue(opaqueRedirect());
    expect((await failure(api('/admin/me'))).code).toBe('ACCESS_EXPIRED');
    expect(reload).toHaveBeenCalledTimes(1);
    // The redirect is looked at, not followed to the Access login on another origin.
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', credentials: 'include' });
  });

  it('admin surface: an HTML page where JSON was expected counts too', async () => {
    on('admin');
    fetchMock.mockResolvedValue(html());
    expect((await failure(api('/admin/vendors'))).code).toBe('ACCESS_EXPIRED');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never loops: after the reload, a second expiry before any real answer does not reload again', async () => {
    on('admin');
    fetchMock.mockResolvedValue(html());
    await failure(api('/admin/me'));
    // The new page (same tab, same sessionStorage) hits Access again: no second reload, just the error.
    expect((await failure(api('/admin/me'))).code).toBe('ACCESS_EXPIRED');
    expect((await failure(api('/admin/me'))).code).toBe('ACCESS_EXPIRED');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('mixed answers (one endpoint keeps redirecting, the rest answer) still reload only once', async () => {
    on('admin');
    fetchMock.mockImplementation((url: string) => Promise.resolve(url.endsWith('/admin/broken') ? opaqueRedirect() : json({ ok: true })));
    for (let round = 0; round < 5; round++) {
      await expect(api('/admin/me')).resolves.toEqual({ ok: true });
      expect((await failure(api('/admin/broken'))).code).toBe('ACCESS_EXPIRED');
      clock += 30_000;
    }
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([429, 413, 502, 524])('a Cloudflare HTML error page (%i) is not an Access expiry: no reload', async (status) => {
    on('admin');
    fetchMock.mockResolvedValue(new Response('<html>Cloudflare</html>', { status, headers: { 'content-type': 'text/html' } }));
    await expect(api('/admin/me')).rejects.toThrow();
    expect(reload).not.toHaveBeenCalled();
  });

  it('Access\'s own 403 denial page counts (the address was taken off the Access list)', async () => {
    on('admin');
    fetchMock.mockResolvedValue(new Response('<html>Forbidden</html>', { status: 403, headers: { 'content-type': 'text/html' } }));
    expect((await failure(api('/admin/me'))).code).toBe('ACCESS_EXPIRED');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a real API answer after the cooling period re-arms it: the next expiry (hours later) reloads once more', async () => {
    on('admin');
    fetchMock.mockResolvedValueOnce(html());
    await failure(api('/admin/me'));
    clock += REARM_AFTER_MS;
    fetchMock.mockResolvedValueOnce(json({ id: 'a1' }));
    await expect(api('/admin/me')).resolves.toEqual({ id: 'a1' });
    fetchMock.mockResolvedValueOnce(html());
    await failure(api('/admin/me'));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('an API error answer (JSON) is the API speaking: it re-arms and is reported as before', async () => {
    on('admin');
    storage.setItem('renoda.accessReload', '1');
    fetchMock.mockResolvedValue(json({ statusCode: 403, code: 'FORBIDDEN', message: 'no' }, 403));
    expect((await failure(api('/admin/vendors'))).code).toBe('FORBIDDEN');
    expect(storage.map.size).toBe(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it('no usable storage: no reload at all (it could not remember that it tried)', async () => {
    setAccessExpiryEnvForTests({
      surface: () => 'admin',
      storage: () => {
        throw new Error('SecurityError');
      },
      reload,
    });
    fetchMock.mockResolvedValue(html());
    expect((await failure(api('/admin/me'))).code).toBe('ACCESS_EXPIRED');
    expect(reload).not.toHaveBeenCalled();
  });

  it('a storage that silently drops the write does not reload either', async () => {
    setAccessExpiryEnvForTests({ surface: () => 'admin', storage: () => ({ getItem: () => null, setItem: () => {}, removeItem: () => {} }), reload });
    fetchMock.mockResolvedValue(html());
    await failure(api('/admin/me'));
    expect(reload).not.toHaveBeenCalled();
  });

  it('the refresh call: an Access expiry keeps the session (no sign-out) and reloads', async () => {
    on('admin');
    useAuthStore.getState().setTokens({ accessToken: 'h.eyJzdWIiOiJhMSIsInJvbGUiOiJBRE1JTiIsImVtYWlsIjoiYUB0LmwiLCJleHAiOjk5OTk5OTk5OTl9.s' });
    fetchMock
      .mockResolvedValueOnce(json({ statusCode: 401, code: 'TOKEN_INVALID', message: 'expired' }, 401))
      .mockResolvedValueOnce(opaqueRedirect());
    expect((await failure(api('/admin/me'))).code).toBe('SERVER_UNREACHABLE');
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/v1/auth/refresh');
    expect(useAuthStore.getState().accessToken).not.toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('downloads go through it as well', async () => {
    on('admin');
    fetchMock.mockResolvedValue(opaqueRedirect());
    expect((await failure(apiDownload('/admin/admins/export.csv', 'x.csv'))).code).toBe('ACCESS_EXPIRED');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('`auth: false` calls are never judged (they carry no Access cookie)', async () => {
    on('admin');
    fetchMock.mockResolvedValue(json({ ok: true }));
    await api('/public/thing', { auth: false });
    expect(fetchMock.mock.calls[0]![1]).not.toHaveProperty('redirect');
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ credentials: 'omit' });
    expect(reload).not.toHaveBeenCalled();
  });

  it.each<Surface>(['all', 'consumer', 'partner', 'app'])('`%s` surface: untouched (no new fetch option, no reload)', async (surface) => {
    on(surface);
    fetchMock.mockResolvedValue(json({ id: 'u1' }));
    await api('/users/me');
    expect(fetchMock.mock.calls[0]![1]).not.toHaveProperty('redirect');
    fetchMock.mockResolvedValue(html());
    // As before P6: HTML is not JSON, so the parse fails; nothing reloads.
    await expect(api('/users/me')).rejects.toThrow(SyntaxError);
    expect(reload).not.toHaveBeenCalled();
    expect(storage.map.size).toBe(0);
  });
});
