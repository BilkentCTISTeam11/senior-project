import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// M3 flags at their defaults (off): today's behaviour, nothing recorded, no session routes, no wait after wrong passwords.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  delete process.env.AUTH_EVENTS;
  delete process.env.AUTH_NEW_DEVICE_MAIL;
  delete process.env.LOGIN_BACKOFF;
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
});
