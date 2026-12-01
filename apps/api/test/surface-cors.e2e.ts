import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { createTestApp, registerUser, type TestApp } from './helpers/app';

// Subdomains P3b (docs/architecture/subdomains-partner-admin.md 3.3, 3.4): CORS per surface and the Origin check on cookie
// refresh and logout, under the P3a switch. The switch and the origins are config getters read on every request, so one app
// (with main.ts's CORS middleware) covers off, log and enforce. The origins are fixed here so the suite does not depend on the
// CI or developer CORS_ORIGINS. Accounts are created with the switch off (the helpers send no surface header).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

type Mode = 'off' | 'log' | 'enforce';
const WEB = 'https://renoda.test';
const PHONE = 'https://m.renoda.test';
const PARTNER = 'https://partner.renoda.test';
const ADMIN = 'https://admin.renoda.test';
const CORS = [WEB, PHONE];

describe('subdomains P3b: CORS per surface and the Origin of cookie requests', () => {
  let t: TestApp;
  let mode: Mode = 'off';
  const emails: string[] = [];

  beforeAll(async () => {
    vi.spyOn(AppConfigService.prototype, 'surfaceRule', 'get').mockImplementation(() => ({ mode, appAdmin: true }));
    t = await createTestApp([], { cors: true });
    // After boot, so the bucket CORS rule written at start-up keeps the stack's own origins; both getters are read per request.
    vi.spyOn(AppConfigService.prototype, 'corsOrigins', 'get').mockImplementation(() => [...CORS]);
    vi.spyOn(AppConfigService.prototype, 'surfaceOrigins', 'get').mockImplementation(() => ({ web: WEB, partner: PARTNER, admin: ADMIN, cors: CORS }));
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.close();
  });

  const on = (surface?: string): Record<string, string> => (surface ? { 'x-renoda-surface': surface } : {});
  const preflight = (origin: string, surface?: string) =>
    t
      .http()
      .options('/api/v1/auth/refresh')
      .set(on(surface))
      .set({ Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,authorization' });
  /** The CORS headers of a response (everything else, e.g. Date, is not CORS's business). */
  const corsHeaders = (headers: Record<string, string>) =>
    Object.fromEntries(Object.entries(headers).filter(([k]) => k.startsWith('access-control-') || k === 'vary'));
  const cookieRefresh = (token: string, surface: string | undefined, headers: Record<string, string>) =>
    t.http().post('/api/v1/auth/refresh').set(on(surface)).set({ Cookie: `keyif_rt=${token}`, ...headers }).send({});
  const cookieLogout = (token: string, surface: string | undefined, headers: Record<string, string>) =>
    t.http().post('/api/v1/auth/logout').set(on(surface)).set({ Cookie: `keyif_rt=${token}`, ...headers }).send({});
  const newUser = async () => {
    mode = 'off';
    const u = await registerUser(t);
    emails.push(u.email);
    return u;
  };

  describe('off (default): exactly today', () => {
    it('a listed origin gets the credentialed CORS answer on every surface header, an unlisted one never', async () => {
      mode = 'off';
      const baseline = await preflight(PHONE).expect(204);
      expect(baseline.headers['access-control-allow-origin']).toBe(PHONE);
      expect(baseline.headers['access-control-allow-credentials']).toBe('true');
      for (const surface of ['consumer', 'partner', 'admin', 'app', 'all', 'bogus']) {
        const res = await preflight(PHONE, surface).expect(204);
        expect(corsHeaders(res.headers), surface).toEqual(corsHeaders(baseline.headers));
      }
      const foreign = await preflight('https://evil.example', 'partner');
      expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('a cookie refresh and logout from a foreign origin go through as today', async () => {
      const u = await newUser();
      const res = await cookieRefresh(u.refreshToken, 'consumer', { Origin: PARTNER }).expect(200);
      await cookieLogout(res.body.refreshToken, 'consumer', { Origin: 'https://evil.example' }).expect(204);
    });
  });

  describe('log: answers unchanged', () => {
    it('CORS headers are those of off, and a foreign cookie refresh still goes through', async () => {
      mode = 'off';
      const off = await preflight(PHONE, 'partner').expect(204);
      mode = 'log';
      const log = await preflight(PHONE, 'partner').expect(204);
      expect(corsHeaders(log.headers)).toEqual(corsHeaders(off.headers));
      const u = await newUser();
      mode = 'log';
      await cookieRefresh(u.refreshToken, 'consumer', { Origin: PARTNER }).expect(200);
    });
  });

  describe('enforce', () => {
    it('preflight per surface: no CORS on consumer, partner, admin or without the header; CORS_ORIGINS on app and all', async () => {
      mode = 'enforce';
      for (const surface of ['consumer', 'partner', 'admin', undefined, 'bogus']) {
        for (const origin of [WEB, PHONE, PARTNER, ADMIN]) {
          const res = await preflight(origin, surface);
          expect(res.headers['access-control-allow-origin'], `${surface} ${origin}`).toBeUndefined();
        }
      }
      for (const surface of ['app', 'all']) {
        const res = await preflight(PHONE, surface).expect(204);
        expect(res.headers['access-control-allow-origin']).toBe(PHONE);
        expect(res.headers['access-control-allow-credentials']).toBe('true');
        expect((await preflight(PARTNER, surface)).headers['access-control-allow-origin']).toBeUndefined();
      }
    });

    it('a plain request from a sibling host gets no CORS headers on a browser surface', async () => {
      mode = 'enforce';
      const res = await t.http().get('/api/v1/health').set(on('consumer')).set({ Origin: PHONE });
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('a cookie refresh from a foreign origin is refused and the token is not burned; its own origin passes', async () => {
      const u = await newUser();
      mode = 'enforce';
      const foreign: Record<string, string>[] = [
        { Origin: PARTNER },
        { Origin: PHONE },
        { Origin: 'null' },
        { Origin: PARTNER, 'Sec-Fetch-Site': 'same-site' },
        { 'Sec-Fetch-Site': 'cross-site' },
        {},
      ];
      for (const headers of foreign) {
        const res = await cookieRefresh(u.refreshToken, 'consumer', headers).expect(403);
        expect(res.body.code, JSON.stringify(headers)).toBe('ORIGIN_REFUSED');
        expect(res.headers['set-cookie']).toBeUndefined();
      }
      const ok = await cookieRefresh(u.refreshToken, 'consumer', { Origin: WEB }).expect(200);
      const again = await cookieRefresh(ok.body.refreshToken, 'consumer', { 'Sec-Fetch-Site': 'same-origin' }).expect(200);
      // app and all keep CORS_ORIGINS (the phone host is not an API setting)
      const phone = await cookieRefresh(again.body.refreshToken, 'app', { Origin: PHONE }).expect(200);
      await cookieRefresh(phone.body.refreshToken, 'all', { Origin: PHONE }).expect(200);
    });

    it('a body-token refresh (the native app) is not checked', async () => {
      const u = await newUser();
      mode = 'enforce';
      const res = await t.http().post('/api/v1/auth/refresh').set(on('app')).set({ Origin: 'https://evil.example' }).send({ refreshToken: u.refreshToken }).expect(200);
      await t.http().post('/api/v1/auth/refresh').set(on('consumer')).send({ refreshToken: res.body.refreshToken }).expect(200);
    });

    it('a cookie logout from a foreign origin is refused before anything is revoked or cleared', async () => {
      const u = await newUser();
      mode = 'enforce';
      const refused = await cookieLogout(u.refreshToken, 'consumer', { Origin: PARTNER }).expect(403);
      expect(refused.body.code).toBe('ORIGIN_REFUSED');
      expect(refused.headers['set-cookie']).toBeUndefined();
      const still = await cookieRefresh(u.refreshToken, 'consumer', { Origin: WEB }).expect(200); // the session is alive
      const out = await cookieLogout(still.body.refreshToken, 'consumer', { Origin: WEB }).expect(204);
      expect(String(out.headers['set-cookie'])).toMatch(/keyif_rt=;/);
      await cookieRefresh(still.body.refreshToken, 'consumer', { Origin: WEB }).expect(401);
    });

    it('a logout without cookie or body token (a cross-site form post) is refused and clears nothing', async () => {
      mode = 'enforce';
      const forms: Record<string, string>[] = [{ Origin: 'https://evil.example' }, { Origin: PARTNER, 'Sec-Fetch-Site': 'same-site' }];
      for (const headers of forms) {
        const res = await t.http().post('/api/v1/auth/logout').set(on('consumer')).set(headers).send({}).expect(403);
        expect(res.body.code).toBe('ORIGIN_REFUSED');
        expect(res.headers['set-cookie']).toBeUndefined();
      }
      await t.http().post('/api/v1/auth/logout').set(on('consumer')).set({ Origin: WEB }).send({}).expect(204);
    });

    it('the partner surface expects its own public origin, not the consumer one', async () => {
      mode = 'off';
      const res = await t
        .http()
        .post('/api/v1/auth/register-vendor')
        .send({
          name: 'Vendor Contact',
          email: `p3b-vendor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}@test.local`,
          password: 'password123',
          companyName: `P3b Vendor ${Date.now().toString(36)}`,
          taxId: '1234567890',
          privacyConsent: true,
          location: { name: 'Merkez', address: 'Moda Cad. 1', city: 'İstanbul', district: 'Kadıköy', latitude: 40.98, longitude: 29.03 },
        })
        .expect(201);
      mode = 'enforce';
      await cookieRefresh(res.body.refreshToken, 'partner', { Origin: WEB }).expect(403);
      await cookieRefresh(res.body.refreshToken, 'partner', { Origin: PARTNER }).expect(200);
    });
  });
});
