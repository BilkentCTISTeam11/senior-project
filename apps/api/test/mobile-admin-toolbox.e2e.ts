import { createHash, randomBytes } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { bearer, createTestApp, type TestApp, unique } from './helpers/app';

// M1 (docs/architecture/mobile-admin-vendor-access.md): set before AppModule is imported (the config is read then).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.APP_ADMIN_AREAS = '';
  process.env.APP_ADMIN_SESSION_TTL = '3s';
});

const APP = { 'x-renoda-surface': 'app' };
const ADMIN = { 'x-renoda-surface': 'admin' };
const PASSWORD = 'phone-admin-password-1';

/**
 * M1: on the phone surface (Caddy sends `X-Renoda-Surface: app` once MOBILE_SURFACE=app) an admin gets the MD1 toolbox:
 * no admin team, settings, plans, costs or exports, no super-admin-only route; `/admin/me` reports the reduced areas; and
 * an admin session started there ends APP_ADMIN_SESSION_TTL after its sign-in. Elsewhere nothing changes.
 */
describe('M1 phone admin toolbox and session cap', () => {
  let t: TestApp;
  const emails: string[] = [];

  async function admin(role: 'SUPER_ADMIN' | 'VENDOR_OPS' | 'ANALYST'): Promise<string> {
    const email = `${unique(`m1-${role.toLowerCase()}`)}@test.local`;
    emails.push(email);
    await t.prisma.user.create({
      data: {
        email,
        name: `M1 ${role}`,
        role: 'ADMIN',
        emailVerified: true,
        passwordHash: await hashPassword(PASSWORD),
        adminMember: { create: { role } },
      },
    });
    return email;
  }

  async function login(email: string, headers: Record<string, string> = {}) {
    const res = await t.http().post('/api/v1/auth/login').set(headers).send({ email, password: PASSWORD }).expect(200);
    return res.body as { accessToken: string; refreshToken: string; expiresIn: number };
  }

  let superEmail: string;
  let superToken: string;

  beforeAll(async () => {
    t = await createTestApp();
    superEmail = await admin('SUPER_ADMIN');
    superToken = (await login(superEmail)).accessToken;
  });

  afterAll(async () => {
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.close();
  });

  const KEPT_ON_COMPUTER = [
    '/api/v1/admin/admins',
    '/api/v1/admin/settings',
    '/api/v1/admin/plans',
    '/api/v1/admin/costs',
    '/api/v1/admin/costs/ai',
    '/api/v1/admin/admins/export.csv',
    '/api/v1/admin/vendors/export.csv',
    '/api/v1/admin/audit-log/export.csv',
    '/api/v1/admin/overview/export.csv',
    '/api/v1/admin/analytics/export.csv',
  ];

  it('without the header (and with a spoofed unknown value) a super admin keeps the whole console', async () => {
    for (const headers of [{}, { 'x-renoda-surface': 'root' }, ADMIN]) {
      const me = await t.http().get('/api/v1/admin/me').set(bearer(superToken)).set(headers).expect(200);
      expect(me.body.areas).toContain('admins');
      expect(me.body.areas).toContain('settings');
      await t.http().get('/api/v1/admin/settings').set(bearer(superToken)).set(headers).expect(200);
    }
    await t.http().get('/api/v1/admin/costs').set(bearer(superToken)).expect(200);
  });

  it('on the phone a super admin gets the reduced /admin/me and is refused team, settings, plans, costs and every export', async () => {
    const me = await t.http().get('/api/v1/admin/me').set(bearer(superToken)).set(APP).expect(200);
    expect(me.body.areas).toEqual(['vendors', 'catalog', 'moderation', 'content', 'users', 'audit']);
    for (const path of KEPT_ON_COMPUTER) {
      const res = await t.http().get(path).set(bearer(superToken)).set(APP);
      expect({ path, status: res.status, code: res.body.code }).toEqual({ path, status: 403, code: 'ADMIN_NOT_ON_PHONE' });
    }
    // Daily work stays available.
    await t.http().get('/api/v1/admin/vendors').set(bearer(superToken)).set(APP).expect(200);
    await t.http().get('/api/v1/admin/audit-log').set(bearer(superToken)).set(APP).expect(200);
    await t.http().get('/api/v1/admin/overview').set(bearer(superToken)).set(APP).expect(200);
  });

  it('on the phone a route reserved to SUPER_ADMIN (no area) is refused even to a super admin', async () => {
    // The match-calibration routes carry no area at all.
    const res = await t.http().get('/api/v1/admin/match-calibration/status').set(bearer(superToken)).set(APP);
    expect({ status: res.status, code: res.body.code }).toEqual({ status: 403, code: 'ADMIN_NOT_ON_PHONE' });
  });

  it('the costs marker holds for a role that reaches costs through `catalog`; other roles keep their own limits', async () => {
    const opsToken = (await login(await admin('VENDOR_OPS'))).accessToken;
    await t.http().get('/api/v1/admin/costs').set(bearer(opsToken)).expect(200);
    const res = await t.http().get('/api/v1/admin/costs').set(bearer(opsToken)).set(APP).expect(403);
    expect(res.body.code).toBe('ADMIN_NOT_ON_PHONE');
    const me = await t.http().get('/api/v1/admin/me').set(bearer(opsToken)).set(APP).expect(200);
    expect(me.body.areas).toEqual(['vendors', 'catalog', 'audit']);
    // Outside the role's own areas the answer stays the ordinary one, on the phone too.
    const own = await t.http().get('/api/v1/admin/home-modules').set(bearer(opsToken)).set(APP).expect(403);
    expect(own.body.code).toBe('ADMIN_AREA_FORBIDDEN');
  });

  it('an ANALYST on the phone reads the phone areas and still changes nothing', async () => {
    const token = (await login(await admin('ANALYST'))).accessToken;
    const me = await t.http().get('/api/v1/admin/me').set(bearer(token)).set(APP).expect(200);
    expect(me.body.areas).not.toContain('settings');
    expect(me.body.readOnly).toBe(true);
    await t.http().get('/api/v1/admin/settings').set(bearer(token)).set(APP).expect(403);
  });

  it('a phone admin session is cut at sign-in + APP_ADMIN_SESSION_TTL: tokens never outlive it and refresh after it is refused', async () => {
    const first = await login(superEmail, APP);
    expect(first.expiresIn).toBeLessThanOrEqual(3);
    // Rotation inside the window works and does not extend the deadline.
    const rotated = await t.http().post('/api/v1/auth/refresh').set(APP).send({ refreshToken: first.refreshToken }).expect(200);
    expect(rotated.body.expiresIn).toBeLessThanOrEqual(3);
    // Two console sessions signed in now: past the cap, one is refreshed on the phone (refused, counted from its sign-in),
    // the other on the console (not capped).
    const consoleA = await login(superEmail, ADMIN);
    const consoleB = await login(superEmail, ADMIN);
    expect(consoleA.expiresIn).toBeGreaterThan(3);
    await new Promise((r) => setTimeout(r, 3_200));
    const refused = await t.http().post('/api/v1/auth/refresh').set(APP).send({ refreshToken: rotated.body.refreshToken });
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe('REFRESH_INVALID');
    const consoleOnPhone = await t.http().post('/api/v1/auth/refresh').set(APP).send({ refreshToken: consoleA.refreshToken });
    expect(consoleOnPhone.status).toBe(401);
    const onConsole = await t.http().post('/api/v1/auth/refresh').set(ADMIN).send({ refreshToken: consoleB.refreshToken }).expect(200);
    expect(onConsole.body.expiresIn).toBeGreaterThan(3);
  });

  it('a phone refresh of an admin token without a sign-in time (issued before M1) is refused; on the console it still works', async () => {
    const jwt = t.app.get(JwtService);
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email: superEmail } });
    const legacy = async () => {
      const jti = randomBytes(16).toString('hex');
      const token = await jwt.signAsync({ sub: user.id, jti, typ: 'refresh' }, { secret: process.env.JWT_REFRESH_SECRET, expiresIn: 3600 });
      await t.prisma.refreshToken.create({
        data: { id: jti, userId: user.id, tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3_600_000) },
      });
      return token;
    };
    const refused = await t.http().post('/api/v1/auth/refresh').set(APP).send({ refreshToken: await legacy() });
    expect(refused.status).toBe(401);
    await t.http().post('/api/v1/auth/refresh').set(ADMIN).send({ refreshToken: await legacy() }).expect(200);
  });

  it('end users on the phone are never capped', async () => {
    const email = `${unique('m1-user')}@test.local`;
    emails.push(email);
    const reg = await t.http().post('/api/v1/auth/register').set(APP).send({ name: 'M1 User', email, password: PASSWORD, privacyConsent: true }).expect(201);
    expect(reg.body.expiresIn).toBeGreaterThan(3);
    await new Promise((r) => setTimeout(r, 3_200));
    const res = await t.http().post('/api/v1/auth/refresh').set(APP).send({ refreshToken: reg.body.refreshToken }).expect(200);
    expect(res.body.expiresIn).toBeGreaterThan(3);
  });
});
