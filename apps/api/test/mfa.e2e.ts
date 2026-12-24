import { createHash, randomBytes } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../src/auth/auth.service';
import { resetMfa } from '../src/auth/mfa/mfa-reset';
import { base32Decode, hotp, totpStep } from '../src/auth/mfa/totp';
import { hashPassword } from '../src/auth/password';
import { resetMfaCli } from '../src/bootstrap/cli';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// M2 (docs/architecture/mobile-admin-vendor-access.md): set before AppModule is imported. The key is made for this run only.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.MFA_ADMIN = 'required';
  process.env.MFA_VENDOR = 'optional';
  process.env.MFA_ENCRYPTION_KEY = `e2e-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
});

const APP = { 'x-renoda-surface': 'app' };
const CONSOLE = { 'x-renoda-surface': 'admin' };
const PASSWORD = 'mfa-test-password-1';

const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { amr?: string[]; sat?: number };
const codeAt = (secret: string, offset = 0) => hotp(base32Decode(secret), totpStep(Date.now()) + offset);
const codeOf = (secret: string, step: number) => hotp(base32Decode(secret), step);

describe('M2 second factor at sign-in', () => {
  let t: TestApp;
  const emails: string[] = [];

  async function admin(role: 'SUPER_ADMIN' | 'MODERATOR' = 'SUPER_ADMIN'): Promise<string> {
    const email = `${unique('m2-admin')}@test.local`;
    emails.push(email);
    await t.prisma.user.create({
      data: { email, name: 'M2 Admin', role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword(PASSWORD), adminMember: { create: { role } } },
    });
    return email;
  }

  const login = (email: string, headers: Record<string, string> = {}, password = PASSWORD) =>
    t.http().post('/api/v1/auth/login').set(headers).send({ email, password });

  /** Full first sign-in on the console: password, enrollment ticket, set-up, first code. */
  async function enrollOnConsole(email: string) {
    const first = await login(email, CONSOLE).expect(401);
    expect(first.body.code).toBe('MFA_ENROLL_REQUIRED');
    const ticket = first.body.details.ticket as string;
    const start = await t.http().post('/api/v1/auth/mfa/enroll/start').set(CONSOLE).send({ ticket }).expect(200);
    const secret = start.body.secret as string;
    // The step is fixed here, so a 30-second boundary during the test cannot change which codes count as used or next.
    const step = totpStep(Date.now());
    const done = await t.http().post('/api/v1/auth/mfa/enroll/confirm').set(CONSOLE).send({ ticket, code: codeOf(secret, step) }).expect(200);
    return { secret, step, ...(done.body as { accessToken: string; refreshToken: string; recoveryCodes: string[] }) };
  }

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    const users = await t.prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
    const ids = users.map((u) => u.id);
    // Admin audit rows are append-only; the suite's own rows go with the maintenance switch, as in global-setup.ts.
    await t.prisma.$transaction([
      t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      t.prisma.adminAuditLog.deleteMany({ where: { actorId: { in: ids } } }),
    ]);
    await t.prisma.user.deleteMany({ where: { id: { in: ids } } });
    await t.close();
  });

  it('an admin without a code cannot sign in on the phone or on a host that is not the admin console; no tokens, no cookie', async () => {
    const email = await admin();
    for (const headers of [{}, APP, { 'x-renoda-surface': 'consumer' }]) {
      const res = await login(email, headers).expect(403);
      expect(res.body.code).toBe('MFA_ENROLL_ON_CONSOLE');
      expect(res.body.accessToken).toBeUndefined();
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    // A wrong password still gets the ordinary answer, so the rule reveals nothing before the password.
    expect((await login(email, APP, 'wrong-password-1').expect(401)).body.code).toBe('INVALID_CREDENTIALS');
  });

  it('on the console the password gives an enrollment-only ticket, usable for nothing else', async () => {
    const email = await admin();
    const res = await login(email, CONSOLE).expect(401);
    expect(res.body.code).toBe('MFA_ENROLL_REQUIRED');
    expect(res.headers['set-cookie']).toBeUndefined();
    const ticket = res.body.details.ticket as string;
    // Not an access token, not a sign-in ticket, and not usable off the console.
    await t.http().get('/api/v1/admin/me').set(bearer(ticket)).expect(401);
    expect((await t.http().post('/api/v1/auth/mfa/verify').send({ ticket, code: '123456' }).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
    expect((await t.http().post('/api/v1/auth/mfa/enroll/start').set(APP).send({ ticket }).expect(403)).body.code).toBe('MFA_ENROLL_ON_CONSOLE');
  });

  it('set-up: wrong first code refused; right code enables it, returns ten recovery codes and an `otp` session; the secret is stored sealed', async () => {
    const email = await admin();
    const ticket = (await login(email, CONSOLE).expect(401)).body.details.ticket as string;
    const start = await t.http().post('/api/v1/auth/mfa/enroll/start').set(CONSOLE).send({ ticket }).expect(200);
    expect(start.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/Renoda:/);
    const wrong = codeAt(start.body.secret) === '000000' ? '111111' : '000000';
    expect((await t.http().post('/api/v1/auth/mfa/enroll/confirm').set(CONSOLE).send({ ticket, code: wrong }).expect(401)).body.code).toBe('MFA_CODE_INVALID');
    const done = await t.http().post('/api/v1/auth/mfa/enroll/confirm').set(CONSOLE).send({ ticket, code: codeAt(start.body.secret) }).expect(200);
    expect(done.body.recoveryCodes).toHaveLength(10);
    expect(new Set(done.body.recoveryCodes).size).toBe(10);
    expect(claims(done.body.accessToken).amr).toEqual(['pwd', 'otp']);
    expect(done.headers['set-cookie']?.[0]).toMatch(/^keyif_rt=/);
    await t.http().get('/api/v1/admin/me').set(bearer(done.body.accessToken)).set(CONSOLE).expect(200);

    const user = await t.prisma.user.findUniqueOrThrow({ where: { email }, include: { mfa: true, mfaRecoveryCodes: true } });
    expect(user.mfa?.enabledAt).not.toBeNull();
    expect(user.mfa?.secretEnc).not.toContain(start.body.secret);
    expect(user.mfa?.keyId).toMatch(/^[0-9a-f]{8}$/);
    expect(user.mfaRecoveryCodes.map((c) => c.codeHash)).not.toContain(done.body.recoveryCodes[0]);
    // Set-up happens once; a second start is refused.
    const again = await t.http().post('/api/v1/auth/mfa/enroll/start').set(CONSOLE).set(bearer(done.body.accessToken)).send({ password: PASSWORD }).expect(409);
    expect(again.body.code).toBe('MFA_ALREADY_ENABLED');
  });

  it('an enrollment ticket completes one set-up: spent, it is refused even after a reset; before that a reload and a wrong code do not spend it', async () => {
    const email = await admin();
    const ticket = (await login(email, CONSOLE).expect(401)).body.details.ticket as string;
    const start = () => t.http().post('/api/v1/auth/mfa/enroll/start').set(CONSOLE).send({ ticket });
    const confirm = (code: string) => t.http().post('/api/v1/auth/mfa/enroll/confirm').set(CONSOLE).send({ ticket, code });
    await start().expect(200);
    const secret = (await start().expect(200)).body.secret as string; // a page reload starts again
    const wrong = codeAt(secret) === '000000' ? '111111' : '000000';
    expect((await confirm(wrong).expect(401)).body.code).toBe('MFA_CODE_INVALID');
    await confirm(codeAt(secret)).expect(200);

    // Without the factor only the ticket itself can refuse a second set-up.
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    await t.prisma.$transaction((tx) => resetMfa(tx, user.id));
    expect((await start().expect(401)).body.code).toBe('MFA_TICKET_INVALID');
    expect((await confirm(codeAt(secret)).expect(401)).body.code).toBe('MFA_TICKET_INVALID');
    // The account is not locked: signing in again gives a new ticket that works.
    const next = (await login(email, CONSOLE).expect(401)).body.details.ticket as string;
    await t.http().post('/api/v1/auth/mfa/enroll/start').set(CONSOLE).send({ ticket: next }).expect(200);
  });

  // The answer to a confirm can get lost (network, or an error after the write). The factor is on then: the retry must say so, not "expired",
  // or the person would throw away the authenticator entry that now protects the account.
  it('a retry after a lost confirm answer says that the code is already set up; the entry in the app signs in', async () => {
    const email = await admin();
    const ticket = (await login(email, CONSOLE).expect(401)).body.details.ticket as string;
    const start = () => t.http().post('/api/v1/auth/mfa/enroll/start').set(CONSOLE).send({ ticket });
    const secret = (await start().expect(200)).body.secret as string;
    const step = totpStep(Date.now());
    const confirm = () => t.http().post('/api/v1/auth/mfa/enroll/confirm').set(CONSOLE).send({ ticket, code: codeOf(secret, step) });
    await confirm().expect(200); // this answer never reaches the page
    for (const again of [await confirm().expect(409), await start().expect(409)]) {
      expect(again.body.code).toBe('MFA_ALREADY_ENABLED');
      expect(again.body.accessToken).toBeUndefined();
      expect(again.headers['set-cookie']).toBeUndefined();
    }
    const next = (await login(email, CONSOLE).expect(401)).body;
    expect(next.code).toBe('MFA_REQUIRED');
    await t.http().post('/api/v1/auth/mfa/verify').set(CONSOLE).send({ ticket: next.details.ticket, code: codeOf(secret, step + 1) }).expect(200);
  });

  it('two confirms at once give one session', async () => {
    const email = await admin();
    const ticket = (await login(email, CONSOLE).expect(401)).body.details.ticket as string;
    const secret = (await t.http().post('/api/v1/auth/mfa/enroll/start').set(CONSOLE).send({ ticket }).expect(200)).body.secret as string;
    const code = codeAt(secret);
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => t.http().post('/api/v1/auth/mfa/enroll/confirm').set(CONSOLE).send({ ticket, code })),
    );
    expect(answers.filter((r) => r.status === 200)).toHaveLength(1);
    expect(answers.filter((r) => r.body.accessToken || r.headers['set-cookie'])).toHaveLength(1);
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    expect(await t.prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(1);
  });

  it('afterwards every sign-in, the phone included, asks for the code; a code is never accepted twice', async () => {
    const email = await admin();
    const { secret, step } = await enrollOnConsole(email);
    const challenge = await login(email, APP).expect(401);
    expect(challenge.body.code).toBe('MFA_REQUIRED');
    expect(challenge.body.details.methods).toEqual(['totp', 'recovery']);
    expect(challenge.headers['set-cookie']).toBeUndefined();
    const ticket = challenge.body.details.ticket as string;
    // The set-up already used this step's code.
    expect((await t.http().post('/api/v1/auth/mfa/verify').set(APP).send({ ticket, code: codeOf(secret, step) }).expect(401)).body.code).toBe('MFA_CODE_INVALID');
    const next = codeOf(secret, step + 1);
    const ok = await t.http().post('/api/v1/auth/mfa/verify').set(APP).send({ ticket, code: next }).expect(200);
    expect(claims(ok.body.accessToken).amr).toEqual(['pwd', 'otp']);
    expect(claims(ok.body.refreshToken).amr).toEqual(['pwd', 'otp']);
    // Rotation keeps `otp`.
    const rotated = await t.http().post('/api/v1/auth/refresh').set(APP).send({ refreshToken: ok.body.refreshToken }).expect(200);
    expect(claims(rotated.body.accessToken).amr).toEqual(['pwd', 'otp']);
    // Replaying the same code with a fresh ticket fails.
    const ticket2 = (await login(email, CONSOLE).expect(401)).body.details.ticket as string;
    await t.http().post('/api/v1/auth/mfa/verify').send({ ticket: ticket2, code: next }).expect(401);
  });

  it('recovery codes work once each, typed in any case and with or without the dash', async () => {
    const email = await admin();
    const { recoveryCodes } = await enrollOnConsole(email);
    const code = recoveryCodes[0]!;
    const ticket = (await login(email).expect(401)).body.details.ticket as string;
    await t.http().post('/api/v1/auth/mfa/verify').send({ ticket, recoveryCode: code.toLowerCase().replace('-', ' ') }).expect(200);
    const ticket2 = (await login(email).expect(401)).body.details.ticket as string;
    await t.http().post('/api/v1/auth/mfa/verify').send({ ticket: ticket2, recoveryCode: code }).expect(401);
    const done = await t.http().post('/api/v1/auth/mfa/verify').send({ ticket: ticket2, recoveryCode: recoveryCodes[1] }).expect(200);
    const status = await t.http().get('/api/v1/auth/mfa').set(bearer(done.body.accessToken)).expect(200);
    expect(status.body).toEqual({ mode: 'required', enabled: true, required: true, recoveryCodesLeft: 8 });
  });

  it('wrong codes are limited per ticket and per account, even when the right code follows', async () => {
    const email = await admin();
    const { secret, step } = await enrollOnConsole(email);
    const near = (s: string) => [-1, 0, 1, 2].map((d) => codeOf(s, step + d));
    const wrong = (s: string) => (near(s).includes('000000') ? '999999' : '000000');
    const ticket = (await login(email).expect(401)).body.details.ticket as string;
    for (let i = 0; i < 5; i++) await t.http().post('/api/v1/auth/mfa/verify').send({ ticket, code: wrong(secret) }).expect(401);
    const blocked = await t.http().post('/api/v1/auth/mfa/verify').send({ ticket, code: codeOf(secret, step + 1) }).expect(429);
    expect(blocked.body.code).toBe('MFA_TOO_MANY_ATTEMPTS');
    // A new ticket starts its own count, but the account count (10 in 15 minutes) carries on.
    const ticket2 = (await login(email).expect(401)).body.details.ticket as string;
    for (let i = 0; i < 5; i++) await t.http().post('/api/v1/auth/mfa/verify').send({ ticket: ticket2, code: wrong(secret) }).expect(401);
    // Ten wrong codes on the account: a third ticket is refused at once, recovery codes included.
    const ticket3 = (await login(email).expect(401)).body.details.ticket as string;
    await t.http().post('/api/v1/auth/mfa/verify').send({ ticket: ticket3, recoveryCode: 'AAAAA-AAAAA' }).expect(429);
  });

  it('sessions from before the switch end: an admin refresh token or access token without `otp` is refused', async () => {
    const email = await admin();
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    const jwt = t.app.get(JwtService);
    const jti = randomBytes(16).toString('hex');
    const refresh = await jwt.signAsync({ sub: user.id, jti, typ: 'refresh', sat: Math.floor(Date.now() / 1000) }, { secret: process.env.JWT_REFRESH_SECRET, expiresIn: 3600 });
    await t.prisma.refreshToken.create({ data: { id: jti, userId: user.id, tokenHash: createHash('sha256').update(refresh).digest('hex'), expiresAt: new Date(Date.now() + 3_600_000) } });
    expect((await t.http().post('/api/v1/auth/refresh').send({ refreshToken: refresh }).expect(401)).body.code).toBe('REFRESH_INVALID');
    const access = await jwt.signAsync({ sub: user.id, email, role: 'ADMIN', typ: 'access' }, { secret: process.env.JWT_ACCESS_SECRET, expiresIn: 600 });
    expect((await t.http().get('/api/v1/admin/me').set(bearer(access)).expect(401)).body.code).toBe('SESSION_MFA_REQUIRED');
  });

  it('a password reset does not remove the code; a password change keeps the `otp` session', async () => {
    const email = await admin();
    const { accessToken } = await enrollOnConsole(email);
    const changed = await t.http().post('/api/v1/auth/change-password').set(bearer(accessToken)).send({ currentPassword: PASSWORD, newPassword: `${PASSWORD}-2` }).expect(200);
    expect(claims(changed.body.accessToken).amr).toEqual(['pwd', 'otp']);
    // M1: the sign-in time is kept, so a password change does not restart the phone session cap.
    expect(claims(changed.body.refreshToken).sat).toBe(claims(accessToken).sat);
    expect(claims(accessToken).sat).toEqual(expect.any(Number));
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    const raw = await t.prisma.$transaction((tx) => t.app.get(AuthService).issuePasswordResetToken(tx, user.id));
    await t.http().post('/api/v1/auth/reset-password').send({ token: raw, password: PASSWORD }).expect(204);
    expect((await login(email).expect(401)).body.code).toBe('MFA_REQUIRED');
    expect(await t.prisma.userMfa.count({ where: { userId: user.id, enabledAt: { not: null } } })).toBe(1);
  });

  it('a super admin resets another member (audited, sessions closed), never themself; the CLI resets the last one', async () => {
    const aEmail = await admin();
    const bEmail = await admin('MODERATOR');
    const a = await enrollOnConsole(aEmail);
    await enrollOnConsole(bEmail);
    const [aUser, bUser] = await Promise.all([
      t.prisma.user.findUniqueOrThrow({ where: { email: aEmail } }),
      t.prisma.user.findUniqueOrThrow({ where: { email: bEmail } }),
    ]);
    const self = await t.http().post(`/api/v1/admin/admins/${aUser.id}/mfa/reset`).set(bearer(a.accessToken)).set(CONSOLE).expect(403);
    expect(self.body.code).toBe('ADMIN_SELF');
    // Admin team management is not on the phone (M1 is not configured here; the console route itself is the check).
    const reset = await t.http().post(`/api/v1/admin/admins/${bUser.id}/mfa/reset`).set(bearer(a.accessToken)).set(CONSOLE).expect(200);
    expect(reset.body.hadFactor).toBe(true);
    expect(await t.prisma.refreshToken.count({ where: { userId: bUser.id, revokedAt: null } })).toBe(0);
    expect(await t.prisma.adminAuditLog.count({ where: { action: 'admin.mfa_reset', targetId: bUser.id, actorId: aUser.id } })).toBe(1);
    expect((await login(bEmail, CONSOLE).expect(401)).body.code).toBe('MFA_ENROLL_REQUIRED');
    const list = await t.http().get('/api/v1/admin/admins').set(bearer(a.accessToken)).set(CONSOLE).expect(200);
    const row = (list.body.members as { userId: string; mfaEnabled: boolean }[]).find((m) => m.userId === aUser.id);
    expect(row?.mfaEnabled).toBe(true);

    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await resetMfaCli(t.prisma, aEmail, 'not-this-database')).toBe(2);
      expect(await resetMfaCli(t.prisma, aEmail)).toBe(0);
      expect(await resetMfaCli(t.prisma, 'nobody@test.local')).toBe(1);
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
    expect(await t.prisma.userMfa.count({ where: { userId: aUser.id } })).toBe(0);
    expect((await login(aEmail, CONSOLE).expect(401)).body.code).toBe('MFA_ENROLL_REQUIRED');
  });

  it('vendors: optional; a vendor sets it up from a signed-in session with the password, on any surface, and is asked from then on', async () => {
    const vendor = await registerVendor(t);
    emails.push(vendor.email);
    const plain = await login(vendor.email, APP, vendor.password).expect(200);
    expect(claims(plain.body.accessToken).amr).toEqual(['pwd']);
    await t.http().post('/api/v1/auth/mfa/enroll/start').set(APP).set(bearer(plain.body.accessToken)).send({}).expect(400);
    const start = await t.http().post('/api/v1/auth/mfa/enroll/start').set(APP).set(bearer(plain.body.accessToken)).send({ password: vendor.password }).expect(200);
    const done = await t.http().post('/api/v1/auth/mfa/enroll/confirm').set(APP).set(bearer(plain.body.accessToken)).send({ code: codeAt(start.body.secret) }).expect(200);
    expect(claims(done.body.accessToken).amr).toEqual(['pwd', 'otp']);
    // The session that set it up without the code is closed.
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: plain.body.refreshToken }).expect(401);
    expect((await login(vendor.email, APP, vendor.password).expect(401)).body.code).toBe('MFA_REQUIRED');
  });

  it('GENEL-12: after a vendor sets it up, another device that still holds its old session is refused, and the new session lives on', async () => {
    const vendor = await registerVendor(t);
    emails.push(vendor.email);
    const phone = await login(vendor.email, APP, vendor.password).expect(200);
    const here = await login(vendor.email, {}, vendor.password).expect(200);
    const start = await t.http().post('/api/v1/auth/mfa/enroll/start').set(bearer(here.body.accessToken)).send({ password: vendor.password }).expect(200);
    const done = await t.http().post('/api/v1/auth/mfa/enroll/confirm').set(bearer(here.body.accessToken)).send({ code: codeAt(start.body.secret) }).expect(200);
    // The phone knows nothing of it and refreshes as usual: refused, but not a theft that closes the new session too.
    expect((await t.http().post('/api/v1/auth/refresh').set(APP).send({ refreshToken: phone.body.refreshToken }).expect(401)).body.code).toBe('REFRESH_INVALID');
    // So does another tab of this browser that still sends the cookie from before the set-up.
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: here.body.refreshToken }).expect(401);
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: done.body.refreshToken }).expect(200);
    const status = await t.http().get('/api/v1/auth/mfa').set(bearer(done.body.accessToken)).expect(200);
    expect(status.body).toEqual({ mode: 'optional', enabled: true, required: false, recoveryCodesLeft: 10 });
  });

  it('end users never get a code and cannot set one up', async () => {
    const user = await registerUser(t);
    emails.push(user.email);
    const res = await login(user.email, APP, user.password).expect(200);
    const refused = await t.http().post('/api/v1/auth/mfa/enroll/start').set(bearer(res.body.accessToken)).send({ password: user.password }).expect(403);
    expect(refused.body.code).toBe('MFA_DISABLED');
  });
});
