import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe('password reset, change and profile edit (FR-ACC-05/06)', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  async function requestToken(email: string): Promise<string> {
    const start = t.mail.sent.length;
    await t.http().post('/api/v1/auth/forgot-password').send({ email }).expect(204);
    for (let i = 0; i < 100 && t.mail.sent.length === start; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const mail = t.mail.sent
      .slice(start)
      .find((item) => item.to === email && item.subject.includes('sıfırlama'));
    expect(mail).toBeDefined();
    const token = /reset-password\?token=([^\s&]+)/.exec(mail!.text)?.[1];
    expect(token).toBeTruthy();
    return decodeURIComponent(token!);
  }

  it('returns 204 for unknown e-mail without sending mail', async () => {
    const count = t.mail.sent.length;
    await t
      .http()
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'unknown-reset@test.local' })
      .expect(204);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(t.mail.sent).toHaveLength(count);
  });

  it('mails a link and stores only its hash', async () => {
    const u = await registerUser(t);
    const token = await requestToken(u.email);
    const row = await t.prisma.userToken.findUnique({ where: { tokenHash: hash(token) } });
    expect(row?.type).toBe('PASSWORD_RESET');
    expect(row?.tokenHash).not.toBe(token);
    expect(row?.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('resets password once, verifies e-mail, and removes old sessions without revoking a fresh login', async () => {
    const u = await registerUser(t);
    const token = await requestToken(u.email);
    await t
      .http()
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'new-password123' })
      .expect(204);
    const reused = await t
      .http()
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'another-password123' })
      .expect(400);
    expect(reused.body.code).toBe('TOKEN_INVALID');
    await t
      .http()
      .post('/api/v1/auth/login')
      .send({ email: u.email, password: u.password })
      .expect(401);
    const login = await t
      .http()
      .post('/api/v1/auth/login')
      .send({ email: u.email, password: 'new-password123' })
      .expect(200);
    const oldSession = await t
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: u.refreshToken })
      .expect(401);
    expect(oldSession.body.code).toBe('REFRESH_INVALID');
    await t
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(200);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    expect(row.emailVerified).toBe(true);
  });

  it('rejects expired tokens and invalidates an older request', async () => {
    const u = await registerUser(t);
    const malformed = await t
      .http()
      .post('/api/v1/auth/reset-password')
      .send({ token: 'bad', password: 'new-password123' })
      .expect(400);
    expect(malformed.body.code).toBe('TOKEN_INVALID');
    const old = await requestToken(u.email);
    const newer = await requestToken(u.email);
    const invalid = await t
      .http()
      .post('/api/v1/auth/reset-password')
      .send({ token: old, password: 'new-password123' })
      .expect(400);
    expect(invalid.body.code).toBe('TOKEN_INVALID');
    await t.prisma.userToken.update({
      where: { tokenHash: hash(newer) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await t
      .http()
      .post('/api/v1/auth/reset-password')
      .send({ token: newer, password: 'new-password123' })
      .expect(400);
    expect(expired.body.code).toBe('TOKEN_INVALID');
  });

  it('changes password, removes both old sessions, and keeps the caller signed in', async () => {
    const u = await registerUser(t);
    const otherDevice = await t
      .http()
      .post('/api/v1/auth/login')
      .send({ email: u.email, password: u.password })
      .expect(200);
    const wrong = await t
      .http()
      .post('/api/v1/auth/change-password')
      .set(bearer(u.accessToken))
      .send({ currentPassword: 'wrong', newPassword: 'new-password123' })
      .expect(400);
    expect(wrong.body.code).toBe('PASSWORD_INCORRECT');
    const tooLong = await t
      .http()
      .post('/api/v1/auth/change-password')
      .set(bearer(u.accessToken))
      .send({ currentPassword: 'x'.repeat(129), newPassword: 'new-password123' })
      .expect(400);
    expect(tooLong.body.code).toBe('VALIDATION_FAILED');
    const unchanged = await t
      .http()
      .post('/api/v1/auth/change-password')
      .set(bearer(u.accessToken))
      .send({ currentPassword: u.password, newPassword: u.password })
      .expect(400);
    expect(unchanged.body.code).toBe('PASSWORD_UNCHANGED');
    const changed = await t
      .http()
      .post('/api/v1/auth/change-password')
      .set(bearer(u.accessToken))
      .send({ currentPassword: u.password, newPassword: 'new-password123' })
      .expect(200);
    expect(changed.body.accessToken).toBeTypeOf('string');
    expect(changed.headers['set-cookie']).toBeDefined();
    const otherOld = await t
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: otherDevice.body.refreshToken })
      .expect(401);
    expect(otherOld.body.code).toBe('REFRESH_INVALID');
    const old = await t
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: u.refreshToken })
      .expect(401);
    expect(old.body.code).toBe('REFRESH_INVALID');
    await t
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: changed.body.refreshToken })
      .expect(200);
    await t
      .http()
      .post('/api/v1/auth/login')
      .send({ email: u.email, password: 'new-password123' })
      .expect(200);
  });

  it('updates trimmed name and locale, and rejects invalid profile bodies', async () => {
    const u = await registerUser(t);
    const changed = await t
      .http()
      .patch('/api/v1/users/me')
      .set(bearer(u.accessToken))
      .send({ name: '  Yeni İsim  ', locale: 'en' })
      .expect(200);
    expect(changed.body).toMatchObject({ name: 'Yeni İsim', locale: 'en', id: changed.body.id });
    const me = await t.http().get('/api/v1/users/me').set(bearer(u.accessToken)).expect(200);
    expect(me.body).toEqual(changed.body);
    await t
      .http()
      .patch('/api/v1/users/me')
      .set(bearer(u.accessToken))
      .send({ locale: 'de' })
      .expect(400);
    await t.http().patch('/api/v1/users/me').set(bearer(u.accessToken)).send({}).expect(400);
    await t
      .http()
      .patch('/api/v1/users/me')
      .set(bearer(u.accessToken))
      .send({ unknown: true })
      .expect(400);
  });
});
