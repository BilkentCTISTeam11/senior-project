import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp } from './helpers/app';

// This file registers more accounts than /auth/register allows per minute (10); no test here is about rate limits.
// The switch is read when AppModule loads, so it is set before the imports run.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

describe('auth (FR-ACC-01/03/04/07/08/10)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('registers an end user, account immediately active, verification e-mail queued', async () => {
    const u = await registerUser(t);
    const me = await t.http().get('/api/v1/users/me').set(bearer(u.accessToken)).expect(200);
    expect(me.body.role).toBe('END_USER');
    expect(me.body.emailVerified).toBe(false);
    expect(me.body.entitlements.plan.code).toBe('user_free');
    expect(me.body.consents.map((c: { type: string }) => c.type)).toContain('PRIVACY');
    const token = await t.prisma.userToken.findFirst({ where: { user: { email: u.email }, type: 'EMAIL_VERIFY' } });
    expect(token).not.toBeNull();
  });

  it('rejects a duplicate e-mail with 409', async () => {
    const u = await registerUser(t);
    await t
      .http()
      .post('/api/v1/auth/register')
      .send({ name: 'Dup', email: u.email, password: 'password123', privacyConsent: true })
      .expect(409);
  });

  it('requires the privacy consent (NFR-LEG-01)', async () => {
    await t
      .http()
      .post('/api/v1/auth/register')
      .send({ name: 'No', email: 'no-consent@test.local', password: 'password123', privacyConsent: false })
      .expect(400);
  });

  it('login fails without revealing which field was wrong', async () => {
    const u = await registerUser(t);
    const wrongPw = await t.http().post('/api/v1/auth/login').send({ email: u.email, password: 'nope-nope' }).expect(401);
    const wrongEmail = await t
      .http()
      .post('/api/v1/auth/login')
      .send({ email: 'ghost@test.local', password: 'nope-nope' })
      .expect(401);
    expect(wrongPw.body.code).toBe('INVALID_CREDENTIALS');
    expect(wrongEmail.body.message).toBe(wrongPw.body.message);
  });

  it('rotates refresh tokens along a chain', async () => {
    const u = await registerUser(t);
    const first = await t.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(200);
    expect(first.body.accessToken).toBeTypeOf('string');
    const second = await t
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first.body.refreshToken })
      .expect(200);
    expect(second.body.refreshToken).not.toBe(first.body.refreshToken);
  });

  it('treats reuse of a rotated refresh token as theft and revokes the whole family', async () => {
    const u = await registerUser(t);
    const first = await t.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(200);
    // Replaying the already-rotated token…
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
    // …invalidates the legitimate successor too, forcing a fresh sign-in.
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: first.body.refreshToken }).expect(401);
    await t.http().post('/api/v1/auth/login').send({ email: u.email, password: u.password }).expect(200);
  });

  it('guest can read public routes but not protected ones', async () => {
    await t.http().get('/api/v1/plans').expect(200);
    const res = await t.http().get('/api/v1/users/me').expect(401);
    expect(res.body.code).toBe('AUTH_REQUIRED');
  });

  it('enforces roles: end user on vendor and admin routes → 403', async () => {
    const u = await registerUser(t);
    await t.http().get('/api/v1/vendor/me').set(bearer(u.accessToken)).expect(403);
    await t.http().get('/api/v1/admin/vendors').set(bearer(u.accessToken)).expect(403);
  });

  it('persists the onboarding flag (FR-ACC-10)', async () => {
    const u = await registerUser(t);
    await t.http().patch('/api/v1/users/me/onboarding').set(bearer(u.accessToken)).send({ seen: true }).expect(204);
    const me = await t.http().get('/api/v1/users/me').set(bearer(u.accessToken)).expect(200);
    expect(me.body.onboardingSeen).toBe(true);
    expect(me.body.onboardingSeenMobile).toBe(false);
  });

  it('keeps mobile and web onboarding flags independent in both directions', async () => {
    const u = await registerUser(t);
    const url = '/api/v1/users/me/onboarding';
    const me = async () => (await t.http().get('/api/v1/users/me').set(bearer(u.accessToken)).expect(200)).body;
    await t.http().patch(url).set(bearer(u.accessToken)).send({ seen: true, client: 'mobile' }).expect(204);
    expect(await me()).toMatchObject({ onboardingSeen: false, onboardingSeenMobile: true });
    await t.http().patch(url).set(bearer(u.accessToken)).send({ seen: true }).expect(204);
    expect(await me()).toMatchObject({ onboardingSeen: true, onboardingSeenMobile: true });
    await t.http().patch(url).set(bearer(u.accessToken)).send({ seen: false, client: 'web' }).expect(204);
    expect(await me()).toMatchObject({ onboardingSeen: false, onboardingSeenMobile: true });
    await t.http().patch(url).set(bearer(u.accessToken)).send({ seen: false, client: 'mobile' }).expect(204);
    expect(await me()).toMatchObject({ onboardingSeen: false, onboardingSeenMobile: false });
  });

  it('verifies the e-mail with the single-use token from the mail', async () => {
    const u = await registerUser(t);
    const mail = t.mail.sent.find((m) => m.to === u.email && m.subject.includes('doğrula'));
    expect(mail).toBeDefined();
    const token = /token=([^\s&]+)/.exec(mail!.text)?.[1];
    expect(token).toBeTruthy();
    await t.http().post('/api/v1/auth/verify-email').send({ token: decodeURIComponent(token!) }).expect(204);
    const me = await t.http().get('/api/v1/users/me').set(bearer(u.accessToken)).expect(200);
    expect(me.body.emailVerified).toBe(true);
    // Single use.
    const again = await t.http().post('/api/v1/auth/verify-email').send({ token: decodeURIComponent(token!) }).expect(400);
    expect(again.body.code).toBe('TOKEN_INVALID');
  });

  it('errors share one shape: statusCode, code, message', async () => {
    const res = await t.http().post('/api/v1/auth/login').send({ email: 'not-an-email' }).expect(400);
    expect(res.body).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(Array.isArray(res.body.details)).toBe(true);
  });

  it('vendor registration creates a PENDING vendor with a location, usable but not approved', async () => {
    const v = await registerVendor(t, undefined, { plan: 'application' });
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    expect(me.body.status).toBe('PENDING');
    expect(me.body.locations).toHaveLength(1);
    // P7 (D3): an application, not a plan offer.
    expect(me.body.entitlements.plan.code).toBe('vendor_application');
    expect(me.body.entitlements.activeListings).toEqual({ used: 0, limit: 0 });
  });
});
