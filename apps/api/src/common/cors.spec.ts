import { describe, expect, it, vi } from 'vitest';
import { corsOptionsFor } from './cors';

const CORS = ['https://renoda.app', 'https://m.renoda.app'];
const config = (mode: 'off' | 'log' | 'enforce') => ({ corsOrigins: CORS, surfaceRule: { mode, appAdmin: true } });
const req = (surface?: string, origin?: string) => ({
  method: 'POST',
  originalUrl: '/api/v1/auth/refresh',
  headers: { ...(surface ? { 'x-renoda-surface': surface } : {}), ...(origin ? { origin } : {}) },
});

describe('subdomains P3b: API CORS options per surface', () => {
  it('off is today\'s options on every surface, a hostile header included, and logs nothing', () => {
    const log = { warn: vi.fn() };
    for (const surface of [undefined, 'consumer', 'partner', 'admin', 'app', 'all', 'bogus']) {
      expect(corsOptionsFor(req(surface, 'https://m.renoda.app'), config('off'), log)).toEqual({ origin: CORS, credentials: true });
    }
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('log keeps today\'s options and logs only an origin that enforce would stop answering', () => {
    const log = { warn: vi.fn() };
    expect(corsOptionsFor(req('partner', 'https://m.renoda.app'), config('log'), log)).toEqual({ origin: CORS, credentials: true });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]?.[0]).toMatchObject({ origin: 'https://m.renoda.app', surface: 'partner' });
    log.warn.mockClear();
    corsOptionsFor(req('app', 'https://m.renoda.app'), config('log'), log); // allowed on app
    corsOptionsFor(req('partner', 'https://evil.example'), config('log'), log); // refused today already
    corsOptionsFor(req('partner'), config('log'), log); // same-origin GET without Origin
    const samePost = req('consumer', 'https://renoda.app');
    corsOptionsFor({ ...samePost, headers: { ...samePost.headers, 'sec-fetch-site': 'same-origin' } }, config('log'), log); // the site's own POST
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('enforce gives each surface its own list (none on the browser surfaces and without the header)', () => {
    const log = { warn: vi.fn() };
    for (const surface of ['consumer', 'partner', 'admin', undefined, 'bogus']) {
      expect(corsOptionsFor(req(surface, 'https://m.renoda.app'), config('enforce'), log)).toEqual({ origin: [], credentials: true });
    }
    for (const surface of ['app', 'all']) {
      expect(corsOptionsFor(req(surface, 'https://m.renoda.app'), config('enforce'), log)).toEqual({ origin: CORS, credentials: true });
    }
    expect(log.warn).not.toHaveBeenCalled();
  });
});
