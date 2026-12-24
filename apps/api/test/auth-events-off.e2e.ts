import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// M3 flags at their defaults (off): today's behaviour, nothing recorded, no session routes, no wait after wrong passwords.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  delete process.env.AUTH_EVENTS;
  delete process.env.AUTH_NEW_DEVICE_MAIL;
  delete process.env.LOGIN_BACKOFF;
  process.env.AUTH_MAX_SESSIONS = '2';
});

const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { sid?: string };

describe('M3 with every flag off', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('writes no record and no address, answers 404 on the session routes, and never delays a sign-in', async () => {
    const u = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } })).id;
    for (let i = 0; i < 7; i++) await t.http().post('/api/v1/auth/login').set('cf-ipcountry', 'TR').send({ email: u.email, password: 'wrong-one-1' }).expect(401);
    const ok = await t.http().post('/api/v1/auth/login').set('cf-ipcountry', 'TR').send({ email: u.email, password: u.password }).expect(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(await t.prisma.authEvent.count({ where: { userId: id } })).toBe(0);
    const rows = await t.prisma.refreshToken.findMany({ where: { userId: id } });
    expect(rows.every((r) => r.ipPrefix === null && r.country === null)).toBe(true);
    // The session id is stamped anyway, so the list works the moment the flag is switched on.
    expect(claims(ok.body.accessToken).sid).toBeTruthy();
    expect(rows.every((r) => r.sessionId)).toBe(true);
    expect((await t.http().get('/api/v1/auth/sessions').set(bearer(ok.body.accessToken)).expect(404)).body.code).toBe('SESSIONS_OFF');
    await t.http().post(`/api/v1/auth/sessions/${claims(ok.body.accessToken).sid}/close`).set(bearer(ok.body.accessToken)).expect(404);
    expect(t.mail.sent.some((m) => m.to === u.email && /yeni bir cihaz|new sign-in/.test(m.subject))).toBe(false);
  });

  it('the session limit (GENEL-12) works without the records; a password change from a closed session gives a session that lasts', async () => {
    const u = await registerUser(t);
    const id = (await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } })).id;
    const login = async () => (await t.http().post('/api/v1/auth/login').send({ email: u.email, password: u.password }).expect(200)).body as { accessToken: string; refreshToken: string };
    await login();
    await login();
    expect(await t.prisma.refreshToken.count({ where: { userId: id, revokedAt: null } })).toBe(2);
    expect((await t.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401)).body.code).toBe('REFRESH_INVALID');
    expect(await t.prisma.refreshToken.count({ where: { userId: id, revokedAt: null } })).toBe(2);
    expect(await t.prisma.authEvent.count({ where: { userId: id } })).toBe(0);
    // The guard asks for closed sessions only while the records are on: this access token lives out its minutes.
    const changed = await t.http().post('/api/v1/auth/change-password').set(bearer(u.accessToken)).send({ currentPassword: u.password, newPassword: 'password456' }).expect(200);
    expect(claims(changed.body.accessToken).sid).not.toBe(claims(u.accessToken).sid);
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: changed.body.refreshToken }).expect(200);
  });
});
