import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { StepUpService } from '../src/auth/step-up/step-up.service';
import { base32Decode, hotp, totpStep } from '../src/auth/mfa/totp';
import { AppConfigService } from '../src/config/app-config.service';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// M4 (docs/architecture/mobile-admin-vendor-access.md O5). Set before AppModule is imported. STEP_UP itself is switched per
// test through the config getter (it is read on every request), so one app covers off, log and enforce.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.AUTH_EVENTS = 'on';
  process.env.MFA_VENDOR = 'optional';
  process.env.MFA_ENCRYPTION_KEY = `e2e-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
});

type Mode = 'off' | 'log' | 'enforce';
const SIX_MINUTES = 6 * 60_000;

describe('M4 step-up for risky actions', () => {
  let t: TestApp;
  let stepUp: StepUpService;
  let mode: Mode = 'off';

  beforeAll(async () => {
    vi.spyOn(AppConfigService.prototype, 'stepUp', 'get').mockImplementation(() => mode);
    t = await createTestApp();
    stepUp = t.app.get(StepUpService);
  });

  afterEach(() => {
    stepUp.now = Date.now;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await t.close();
  });

  /** A sign-in is itself a fresh check for five minutes; these tests look at sessions that signed in earlier. */
  const later = (ms = SIX_MINUTES) => {
    stepUp.now = () => Date.now() + ms;
  };
  const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { sub: string; sid?: string };

  /** Admin route: close every session of a customer (`admin.account.sessions_close`). */
  const closeCustomerSessions = async (token: string, status: number) => {
    const customer = await registerUser(t);
    return t.http().post(`/api/v1/admin/accounts/${claims(customer.accessToken).sub}/sessions/close`).set(bearer(token)).expect(status);
  };
  /** Vendor route: invite a colleague (`vendor.team.invite`). */
  const invite = (token: string) =>
    t.http().post('/api/v1/vendor/team/invites').set(bearer(token)).send({ name: 'Emre Aydın', email: `${unique('colleague')}@test.local` });
  const eventsOf = (userId: string, type: string) =>
    t.prisma.authEvent.findMany({ where: { userId, type: type as never }, orderBy: { createdAt: 'asc' } });

  it('off (default): nothing is asked and /auth/step-up answers 404', async () => {
    mode = 'off';
    later();
    const admin = await adminToken(t);
    const vendor = await registerVendor(t);
    await closeCustomerSessions(admin, 200);
    await invite(vendor.accessToken).expect(201);
    expect((await t.http().post('/api/v1/auth/step-up').set(bearer(admin)).send({ password: 'x' }).expect(404)).body.code).toBe('STEP_UP_OFF');
    await t.http().get('/api/v1/auth/step-up').set(bearer(admin)).expect(404);
  });

  it('log: the request goes ahead and what would have been asked is recorded with the route name', async () => {
    mode = 'log';
    later();
    const admin = await adminToken(t);
    const vendor = await registerVendor(t);
    await closeCustomerSessions(admin, 200);
    await invite(vendor.accessToken).expect(201);
    const adminId = claims(admin).sub;
    const vendorId = claims(vendor.accessToken).sub;
    await vi.waitFor(async () => {
      expect((await eventsOf(adminId, 'STEP_UP_WOULD_ASK')).map((e) => e.reason)).toContain('admin.account.sessions_close');
      expect((await eventsOf(vendorId, 'STEP_UP_WOULD_ASK')).map((e) => e.reason)).toEqual(['vendor.team.invite']);
    });
    // A fresh sign-in counts as the check: nothing would have been asked.
    stepUp.now = Date.now;
    const fresh = await registerVendor(t);
    await invite(fresh.accessToken).expect(201);
    await new Promise((r) => setTimeout(r, 200));
    expect(await eventsOf(claims(fresh.accessToken).sub, 'STEP_UP_WOULD_ASK')).toEqual([]);
  });

  describe('enforce', () => {
    it('admin route: 403 STEP_UP_REQUIRED, a wrong password is refused and recorded, the right one lets the retry through', async () => {
      mode = 'enforce';
      later();
      const admin = await adminToken(t);
      const refused = await closeCustomerSessions(admin, 403);
      expect(refused.body).toMatchObject({ code: 'STEP_UP_REQUIRED', details: { method: 'password', windowSeconds: 300 } });
      expect((await t.http().get('/api/v1/auth/step-up').set(bearer(admin)).expect(200)).body).toMatchObject({ mode: 'enforce', method: 'password', freshUntil: null });

      const wrong = await t.http().post('/api/v1/auth/step-up').set(bearer(admin)).send({ password: 'not-the-password' }).expect(403);
      expect(wrong.body.code).toBe('STEP_UP_PASSWORD_INVALID');
      const { E2E_ADMIN_PASSWORD } = await import('./helpers/e2e-admin');
      const ok = await t.http().post('/api/v1/auth/step-up').set(bearer(admin)).send({ password: E2E_ADMIN_PASSWORD }).expect(200);
      expect(ok.body.windowSeconds).toBe(300);
      await closeCustomerSessions(admin, 200);
      const adminId = claims(admin).sub;
      await vi.waitFor(async () => {
        expect((await eventsOf(adminId, 'STEP_UP_FAILED')).at(-1)).toMatchObject({ reason: 'password', sessionId: claims(admin).sid });
        expect((await eventsOf(adminId, 'STEP_UP')).at(-1)).toMatchObject({ method: 'pwd', sessionId: claims(admin).sid });
      });

      // The check belongs to that session: another session of the same account is still asked.
      const other = await adminToken(t);
      expect(claims(other).sid).not.toBe(claims(admin).sid);
      await closeCustomerSessions(other, 403);
      // And it ends after five minutes.
      later(SIX_MINUTES + 6 * 60_000);
      expect((await closeCustomerSessions(admin, 403)).body.code).toBe('STEP_UP_REQUIRED');
      // Routes without the marker are untouched.
      await t.http().get(`/api/v1/admin/accounts/${adminId}/sessions`).set(bearer(admin)).expect(200);
    });

    it('vendor route: password for an account without a code; refused roles are refused before any check', async () => {
      mode = 'enforce';
      later();
      const vendor = await registerVendor(t);
      expect((await invite(vendor.accessToken).expect(403)).body).toMatchObject({ code: 'STEP_UP_REQUIRED', details: { method: 'password' } });
      await t.http().post('/api/v1/auth/step-up').set(bearer(vendor.accessToken)).send({ password: vendor.password }).expect(200);
      await invite(vendor.accessToken).expect(201);
      // A customer is refused by the role guard, never asked for a check.
      const customer = await registerUser(t);
      expect((await invite(customer.accessToken).expect(403)).body.code).toBe('ROLE_FORBIDDEN');
    });

    it('vendor route with a sign-in code: only the code counts, the password does not', async () => {
      mode = 'enforce';
      const vendor = await registerVendor(t);
      const start = await t.http().post('/api/v1/auth/mfa/enroll/start').set(bearer(vendor.accessToken)).send({ password: vendor.password }).expect(200);
      const secret = base32Decode(start.body.secret as string);
      const step = totpStep(Date.now());
      const done = await t.http().post('/api/v1/auth/mfa/enroll/confirm').set(bearer(vendor.accessToken)).send({ code: hotp(secret, step) }).expect(200);
      const token = done.body.accessToken as string;
      later();
      expect((await invite(token).expect(403)).body.details.method).toBe('totp');
      expect((await t.http().post('/api/v1/auth/step-up').set(bearer(token)).send({ password: vendor.password }).expect(403)).body.code).toBe('STEP_UP_CODE_INVALID');
      // The code used at set-up cannot be replayed; the next one works.
      expect((await t.http().post('/api/v1/auth/step-up').set(bearer(token)).send({ code: hotp(secret, step) }).expect(403)).body.code).toBe('STEP_UP_CODE_INVALID');
      await t.http().post('/api/v1/auth/step-up').set(bearer(token)).send({ code: hotp(secret, step + 1) }).expect(200);
      await invite(token).expect(201);
      const userId = claims(token).sub;
      await vi.waitFor(async () => {
        expect((await eventsOf(userId, 'STEP_UP')).at(-1)).toMatchObject({ method: 'otp' });
        expect((await eventsOf(userId, 'STEP_UP_FAILED')).map((e) => e.reason)).toEqual(['mfa_code']);
      });
    });
  });
});
