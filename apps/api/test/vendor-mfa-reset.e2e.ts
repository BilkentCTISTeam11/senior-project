import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { base32Decode, hotp, totpStep } from '../src/auth/mfa/totp';
import { hashPassword } from '../src/auth/password';
import { AuthService } from '../src/auth/auth.service';
import { AuthEventsService } from '../src/auth/events/auth-events.service';
import { MfaService } from '../src/auth/mfa/mfa.service';
import { resetMfaCli } from '../src/bootstrap/cli';
import { AppConfigService } from '../src/config/app-config.service';
import { type AdminRole } from '../src/generated/prisma/client';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// GENEL-17 (z8tj1j2xb0). Set before AppModule is imported; the vendor flag and STEP_UP are switched per test through the config getters.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.AUTH_EVENTS = 'on';
  process.env.MFA_ADMIN = 'optional';
  process.env.MFA_VENDOR = 'optional';
  process.env.MFA_ENCRYPTION_KEY = `e2e-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
});

const PASSWORD = 'password123';
const REASON = 'Telefonunu kaybetti, başvurudaki numaradan arandı';
const CONSOLE = { 'x-renoda-surface': 'admin' };

describe('GENEL-17: an admin resets the sign-in code of a vendor account', () => {
  let t: TestApp;
  let superAdmin: string;
  let vendorMfa: 'off' | 'optional' = 'optional';
  let stepUp: 'off' | 'enforce' = 'off';
  const emails: string[] = [];

  const login = (email: string, password = PASSWORD) => t.http().post('/api/v1/auth/login').send({ email, password });
  const reset = (token: string, vendorId: string, userId: string, body: object = { reason: REASON }) =>
    t.http().post(`/api/v1/admin/vendors/${vendorId}/members/${userId}/mfa/reset`).set(bearer(token)).send(body);
  const mails = (to: string, subject: RegExp) => t.mail.sent.filter((m) => m.to === to && subject.test(m.subject));
  const ON = /iki adımlı doğrulama açıldı/;
  const RESET = /iki adımlı doğrulaman sıfırlandı/;
  const audits = (vendorId: string) => t.prisma.adminAuditLog.findMany({ where: { action: 'vendor.mfa_reset', targetId: vendorId } });
  const closed = (userId: string) => t.prisma.authEvent.findMany({ where: { userId, type: 'SESSION_CLOSED' } });

  /** Sets the code up from a signed-in session, as the settings page does. */
  async function setUp(token: string, headers: Record<string, string> = {}, password = PASSWORD) {
    const start = await t.http().post('/api/v1/auth/mfa/enroll/start').set(headers).set(bearer(token)).send({ password }).expect(200);
    const secret = start.body.secret as string;
    const code = hotp(base32Decode(secret), totpStep(Date.now()));
    const done = await t.http().post('/api/v1/auth/mfa/enroll/confirm').set(headers).set(bearer(token)).send({ code }).expect(200);
    return { secret, ...(done.body as { accessToken: string; refreshToken: string; recoveryCodes: string[] }) };
  }

  async function store() {
    const v = await registerVendor(t);
    emails.push(v.email);
    const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } }, select: { id: true, userId: true } });
    return { ...v, id: vendor.id, ownerId: vendor.userId };
  }

  async function member(vendorId: string) {
    const email = `${unique('g17-member')}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({
      data: { email, name: 'Mağaza Üyesi', role: 'VENDOR_USER', emailVerified: true, passwordHash: await hashPassword(PASSWORD), vendorMembership: { create: { vendorId, role: 'MEMBER' } } },
    });
    return { id: user.id, email };
  }

  async function admin(role: AdminRole) {
    const email = `${unique('g17-admin')}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({
      data: { email, name: 'G17 Admin', role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword(PASSWORD), adminMember: { create: { role } } },
    });
    return { id: user.id, email, token: await loginAs(t, email, PASSWORD) };
  }

  beforeAll(async () => {
    const mfa = Object.getOwnPropertyDescriptor(AppConfigService.prototype, 'mfa')!.get!;
    vi.spyOn(AppConfigService.prototype, 'mfa', 'get').mockImplementation(function (this: AppConfigService) {
      return { ...(mfa.call(this) as AppConfigService['mfa']), vendor: vendorMfa };
    });
    vi.spyOn(AppConfigService.prototype, 'stepUp', 'get').mockImplementation(() => stepUp);
    t = await createTestApp();
    superAdmin = await adminToken(t);
  });
  beforeEach(() => {
    vendorMfa = 'optional';
    stepUp = 'off';
  });
  afterEach(() => vi.useRealTimers());

  afterAll(async () => {
    const users = await t.prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true, vendorMembership: { select: { vendorId: true } } } });
    const ids = users.map((u) => u.id);
    const vendorIds = users.flatMap((u) => u.vendorMembership?.vendorId ?? []);
    await t.prisma.$transaction([
      t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      t.prisma.adminAuditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { targetId: { in: [...ids, ...vendorIds] } }] } }),
    ]);
    await t.prisma.user.deleteMany({ where: { id: { in: ids } } });
    vi.restoreAllMocks();
    await t.close();
  });

  it('resets the owner: codes gone, sessions closed without a theft alarm, the password alone signs in and a new set-up works', async () => {
    const v = await store();
    const before = await setUp(v.accessToken);
    expect((await login(v.email).expect(401)).body.code).toBe('MFA_REQUIRED');

    const res = await reset(superAdmin, v.id, v.ownerId).expect(200);
    expect(res.body).toEqual({ sessionsClosed: 1 });
    expect(await t.prisma.userMfa.count({ where: { userId: v.ownerId } })).toBe(0);
    expect(await t.prisma.mfaRecoveryCode.count({ where: { userId: v.ownerId } })).toBe(0);
    // The access token of the closed session stops too (AUTH_EVENTS=on).
    expect((await t.http().get('/api/v1/auth/mfa').set(bearer(before.accessToken)).expect(401)).body.code).toBe('SESSION_CLOSED');

    const again = await login(v.email).expect(200);
    // The old device refreshes later: refused, and the new session lives on.
    expect((await t.http().post('/api/v1/auth/refresh').send({ refreshToken: before.refreshToken }).expect(401)).body.code).toBe('REFRESH_INVALID');
    const live = await t.http().post('/api/v1/auth/refresh').send({ refreshToken: again.body.refreshToken }).expect(200);
    expect(await t.prisma.authEvent.count({ where: { userId: v.ownerId, type: 'TOKEN_REUSE' } })).toBe(0);
    await setUp(live.body.accessToken as string);
    expect((await login(v.email).expect(401)).body.code).toBe('MFA_REQUIRED');
  });

  it('writes one audit row on the store with the reason, without an address or a code', async () => {
    const v = await store();
    await setUp(v.accessToken);
    await reset(superAdmin, v.id, v.ownerId, { reason: `  ${REASON}  ` }).expect(200);
    const rows = await audits(v.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: 'vendor', targetLabel: v.companyName, note: REASON, metadata: { userId: v.ownerId, memberRole: 'OWNER', sessionsClosed: 1 } });
    expect(JSON.stringify(rows[0])).not.toContain(v.email);
  });

  it('vendor operations may do it too, for a member; the owner of the store keeps their own code', async () => {
    const v = await store();
    const m = await member(v.id);
    await setUp(v.accessToken);
    await setUp(await loginAs(t, m.email, PASSWORD));
    const ops = await admin('VENDOR_OPS');
    await reset(ops.token, v.id, m.id).expect(200);
    await login(m.email).expect(200);
    expect((await login(v.email).expect(401)).body.code).toBe('MFA_REQUIRED');
    expect((await audits(v.id)).map((a) => [a.actorId, (a.metadata as { memberRole: string }).memberRole])).toEqual([[ops.id, 'MEMBER']]);
  });

  it('refuses every other admin role, vendors, customers and guests; nothing changes', async () => {
    const v = await store();
    const own = await setUp(v.accessToken);
    for (const role of ['MODERATOR', 'CONTENT_EDITOR', 'ANALYST'] as const) {
      expect((await reset((await admin(role)).token, v.id, v.ownerId).expect(403)).body.code, role).toBe('ADMIN_AREA_FORBIDDEN');
    }
    const other = await store();
    const customer = await registerUser(t);
    emails.push(customer.email);
    // The owner themselves, the owner of another store, a customer.
    for (const token of [own.accessToken, other.accessToken, customer.accessToken]) await reset(token, v.id, v.ownerId).expect(403);
    await t.http().post(`/api/v1/admin/vendors/${v.id}/members/${v.ownerId}/mfa/reset`).send({ reason: REASON }).expect(401);
    expect(await t.prisma.userMfa.count({ where: { userId: v.ownerId, enabledAt: { not: null } } })).toBe(1);
    expect(await audits(v.id)).toEqual([]);
  });

  it('never on the phone, whoever asks', async () => {
    const v = await store();
    await setUp(v.accessToken);
    const res = await reset(superAdmin, v.id, v.ownerId).set({ 'x-renoda-surface': 'app' }).expect(403);
    expect(res.body.code).toBe('ADMIN_NOT_ON_PHONE');
    expect(await t.prisma.userMfa.count({ where: { userId: v.ownerId } })).toBe(1);
  });

  it('an admin, a customer, somebody of another store and an unknown id all answer 404, even as a member row of the store', async () => {
    const v = await store();
    const other = await store();
    await setUp(other.accessToken);
    const target = await admin('SUPER_ADMIN');
    await setUp(target.token, CONSOLE);
    const customer = await registerUser(t);
    emails.push(customer.email);
    const customerId = (await t.prisma.user.findUniqueOrThrow({ where: { email: customer.email } })).id;
    const unknown = '00000000-0000-4000-8000-000000000000';
    // A row that should not exist must not open the route to an admin or a customer.
    await t.prisma.vendorMember.createMany({ data: [{ vendorId: v.id, userId: target.id, role: 'MEMBER' }, { vendorId: v.id, userId: customerId, role: 'MEMBER' }] });
    for (const [vendorId, userId] of [[v.id, target.id], [v.id, customerId], [v.id, other.ownerId], [v.id, unknown], [unknown, other.ownerId]] as const) {
      expect((await reset(superAdmin, vendorId, userId).expect(404)).body.code).toBe('NOT_FOUND');
    }
    await reset(superAdmin, v.id, 'not-an-id').expect(400);
    expect(await t.prisma.userMfa.count({ where: { userId: { in: [target.id, other.ownerId] }, enabledAt: { not: null } } })).toBe(2);
    expect(await audits(v.id)).toEqual([]);
  });

  it('needs a reason', async () => {
    const v = await store();
    await setUp(v.accessToken);
    for (const body of [{}, { reason: '' }, { reason: '     ' }, { reason: 'x'.repeat(501) }]) await reset(superAdmin, v.id, v.ownerId, body).expect(400);
    expect(await t.prisma.userMfa.count({ where: { userId: v.ownerId } })).toBe(1);
  });

  it('asks for the fresh check like the reset of an admin (STEP_UP=enforce)', async () => {
    const v = await store();
    await setUp(v.accessToken);
    const ops = await admin('VENDOR_OPS');
    const service = t.app.get((await import('../src/auth/step-up/step-up.service')).StepUpService);
    service.now = () => Date.now() + 6 * 60_000; // the sign-in itself counts as fresh for five minutes
    try {
      stepUp = 'enforce';
      expect((await reset(ops.token, v.id, v.ownerId).expect(403)).body.code).toBe('STEP_UP_REQUIRED');
      expect(await t.prisma.userMfa.count({ where: { userId: v.ownerId } })).toBe(1);
      await t.http().post('/api/v1/auth/step-up').set(bearer(ops.token)).send({ password: PASSWORD }).expect(200);
      await reset(ops.token, v.id, v.ownerId).expect(200);
    } finally {
      service.now = Date.now;
    }
  });

  it('a code that is not set up, or only started, answers 409 and closes nothing', async () => {
    const v = await store();
    expect((await reset(superAdmin, v.id, v.ownerId).expect(409)).body.code).toBe('MFA_NOT_SET_UP');
    await t.http().post('/api/v1/auth/mfa/enroll/start').set(bearer(v.accessToken)).send({ password: PASSWORD }).expect(200);
    expect((await reset(superAdmin, v.id, v.ownerId).expect(409)).body.code).toBe('MFA_NOT_SET_UP');
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: v.refreshToken }).expect(200);
    expect(await audits(v.id)).toEqual([]);
    expect(mails(v.email, RESET)).toEqual([]);
  });

  it('two resets at once: one does it, one audit row, one mail', async () => {
    const v = await store();
    await setUp(v.accessToken);
    const answers = await Promise.all(Array.from({ length: 5 }, () => reset(superAdmin, v.id, v.ownerId)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(answers.filter((a) => a.status === 409).every((a) => a.body.code === 'MFA_NOT_SET_UP')).toBe(true);
    expect(await audits(v.id)).toHaveLength(1);
    await vi.waitFor(() => expect(mails(v.email, RESET)).toHaveLength(1));
  });

  it('flag off: the route is refused and the store page names nobody', async () => {
    const v = await store();
    await setUp(v.accessToken);
    vendorMfa = 'off';
    expect((await reset(superAdmin, v.id, v.ownerId).expect(403)).body.code).toBe('MFA_DISABLED');
    const detail = await t.http().get(`/api/v1/admin/vendors/${v.id}`).set(bearer(superAdmin)).expect(200);
    expect(detail.body.twoStepAccounts).toBeNull();
    expect(await t.prisma.userMfa.count({ where: { userId: v.ownerId } })).toBe(1);
  });

  it('the store page names the people who have the code on, and only them', async () => {
    const v = await store();
    const m = await member(v.id);
    const read = async () => (await t.http().get(`/api/v1/admin/vendors/${v.id}`).set(bearer(superAdmin)).expect(200)).body.twoStepAccounts as unknown;
    await t.http().post('/api/v1/auth/mfa/enroll/start').set(bearer(v.accessToken)).send({ password: PASSWORD }).expect(200);
    expect(await read()).toEqual([]);
    await setUp(await loginAs(t, m.email, PASSWORD));
    expect(await read()).toEqual([{ userId: m.id, name: 'Mağaza Üyesi', email: m.email, role: 'MEMBER' }]);
  });

  it('mails: when it was set up and when it was reset, in the account\'s language, without a code or a link that signs in', async () => {
    const v = await store();
    await t.prisma.user.update({ where: { id: v.ownerId }, data: { locale: 'en' } });
    const { secret, recoveryCodes } = await setUp(v.accessToken);
    await vi.waitFor(() => expect(mails(v.email, /two-step verification was turned on/)).toHaveLength(1));
    await reset(superAdmin, v.id, v.ownerId).expect(200);
    await vi.waitFor(() => expect(mails(v.email, /two-step verification was reset/)).toHaveLength(1));
    const text = JSON.stringify(mails(v.email, /two-step/));
    for (const s of [secret, ...recoveryCodes, REASON, 'token=']) expect(text).not.toContain(s);
    expect(text).toContain('/forgot-password');
  });

  it('admins get both mails too; the reset of an admin closes the sessions without a theft alarm, and a second one mails nothing', async () => {
    const a = await admin('MODERATOR');
    const old = await setUp(a.token, CONSOLE);
    await vi.waitFor(() => expect(mails(a.email, ON)).toHaveLength(1));
    const again = () => t.http().post(`/api/v1/admin/admins/${a.id}/mfa/reset`).set(bearer(superAdmin)).set(CONSOLE);
    expect((await again().expect(200)).body).toEqual({ hadFactor: true, sessionsClosed: 1 });
    await vi.waitFor(() => expect(mails(a.email, RESET)).toHaveLength(1));
    const now = await login(a.email).expect(200);
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: old.refreshToken }).expect(401);
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: now.body.refreshToken }).expect(200);
    expect((await again().expect(200)).body.hadFactor).toBe(false);
    await new Promise((r) => setTimeout(r, 100));
    expect(mails(a.email, RESET)).toHaveLength(1);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('smtp down'))],
    ['never answers', () => new Promise<void>(() => undefined)],
  ])('a mail server that %s stops neither the set-up nor the reset', async (_name, answer) => {
    const v = await store();
    const send = vi.spyOn(t.mail, 'send').mockImplementation(answer);
    try {
      await setUp(v.accessToken);
      await reset(superAdmin, v.id, v.ownerId).expect(200);
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    } finally {
      send.mockRestore();
    }
    await login(v.email).expect(200);
  });

  it('AUTH_EVENTS=on: the set-up and the reset are recorded, the reset with the admin', async () => {
    const v = await store();
    await setUp(v.accessToken);
    const ops = await admin('VENDOR_OPS');
    await reset(ops.token, v.id, v.ownerId).expect(200);
    await vi.waitFor(async () => expect(await closed(v.ownerId)).toHaveLength(2));
    const rows = await closed(v.ownerId);
    expect(rows.map((r) => [r.reason, r.actorId]).sort()).toEqual([['mfa_reset', ops.id], ['mfa_set_up', null]]);
  });

  const code = (secret: string) => hotp(base32Decode(secret), totpStep(Date.now() + 30_000)); // the set-up used the current one
  const me = (token: string) => t.http().get('/api/v1/auth/mfa').set(bearer(token));
  const refresh = (refreshToken: string) => t.http().post('/api/v1/auth/refresh').send({ refreshToken });

  /** Runs `during` in the middle of a call: when `method` of the MFA service or the guard step before minting has just finished. */
  function between(target: object, method: string, during: () => Promise<unknown>) {
    const real = (target as Record<string, (...a: unknown[]) => Promise<unknown>>)[method]!;
    return vi.spyOn(target as Record<string, (...a: unknown[]) => Promise<unknown>>, method).mockImplementationOnce(async function (this: unknown, ...args: unknown[]) {
      const out = await real.apply(target, args);
      await during();
      return out;
    });
  }

  it('the session that did the set-up is over too: its older access token stops with the reset', async () => {
    const v = await store();
    await setUp(v.accessToken);
    await reset(superAdmin, v.id, v.ownerId).expect(200);
    expect((await me(v.accessToken).expect(401)).body.code).toBe('SESSION_CLOSED');
  });

  it('a refresh under way while the code is reset gets no new session', async () => {
    const v = await store();
    const on = await setUp(v.accessToken);
    // `gate` runs after the old token was used up and before the new one is written.
    const spy = between(t.app.get(MfaService), 'gate', () => reset(superAdmin, v.id, v.ownerId).expect(200));
    expect((await refresh(on.refreshToken)).status).toBe(401);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(await t.prisma.refreshToken.count({ where: { userId: v.ownerId, revokedAt: null } })).toBe(0);
  });

  it('a sign-in whose code was accepted just before the reset gets no session', async () => {
    const v = await store();
    const { secret } = await setUp(v.accessToken);
    const ticket = (await login(v.email).expect(401)).body.details.ticket as string;
    const spy = between(t.app.get(MfaService), 'verify', () => reset(superAdmin, v.id, v.ownerId).expect(200));
    expect((await t.http().post('/api/v1/auth/mfa/verify').send({ ticket, code: code(secret) })).status).toBe(401);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(await t.prisma.refreshToken.count({ where: { userId: v.ownerId, revokedAt: null } })).toBe(0);
    await login(v.email).expect(200);
  });

  it('a reset in the middle of a set-up being confirmed: they wait for each other, nobody gets a server error', async () => {
    const v = await store();
    const start = await t.http().post('/api/v1/auth/mfa/enroll/start').set(bearer(v.accessToken)).send({ password: PASSWORD }).expect(200);
    const events = t.app.get(AuthEventsService);
    const close = events.close.bind(events);
    let resetting: Promise<{ status: number }> | undefined;
    // The confirm has written the factor and is about to close the other sessions.
    const spy = vi.spyOn(events, 'close').mockImplementationOnce(async (...args) => {
      resetting = reset(superAdmin, v.id, v.ownerId).then((r) => r);
      await new Promise((r) => setTimeout(r, 400));
      return close(...args);
    });
    const confirm = await t.http().post('/api/v1/auth/mfa/enroll/confirm').set(bearer(v.accessToken)).send({ code: hotp(base32Decode(start.body.secret as string), totpStep(Date.now())) });
    spy.mockRestore();
    expect((await resetting!).status).toBe(200);
    expect([200, 401]).toContain(confirm.status); // 401: the reset came before the new session was written
    expect(await t.prisma.refreshToken.count({ where: { userId: v.ownerId, revokedAt: null } })).toBe(0);
  });

  it('resets and refreshes at once, many times: no session outlives the reset', async () => {
    for (let i = 0; i < 6; i += 1) {
      const v = await store();
      const on = await setUp(v.accessToken);
      const [, done] = await Promise.all([refresh(on.refreshToken), reset(superAdmin, v.id, v.ownerId)]);
      expect(done.status).toBe(200);
      expect(await t.prisma.refreshToken.count({ where: { userId: v.ownerId, revokedAt: null } })).toBe(0);
    }
  });

  it('the stolen case in the order of the dialog: the new password closes every page of the other person at once, then the reset', async () => {
    const v = await store();
    const thief = await setUp(v.accessToken);
    const raw = await t.prisma.$transaction((tx) => t.app.get(AuthService).issuePasswordResetToken(tx, v.ownerId));
    await t.http().post('/api/v1/auth/reset-password').send({ token: raw, password: 'new-password-456' }).expect(204);
    expect((await me(thief.accessToken).expect(401)).body.code).toBe('SESSION_CLOSED');
    expect((await refresh(thief.refreshToken).expect(401)).body.code).toBe('REFRESH_INVALID');
    await reset(superAdmin, v.id, v.ownerId).expect(200);
    await login(v.email).expect(401);
    const mine = await login(v.email, 'new-password-456').expect(200);
    await refresh(thief.refreshToken).expect(401);
    await refresh(mine.body.refreshToken as string).expect(200);
  });

  it('wrong codes typed before the reset do not hold up the new set-up', async () => {
    const v = await store();
    await setUp(v.accessToken);
    for (let i = 0; i < 12; i += 1) {
      const ticket = (await login(v.email).expect(401)).body.details.ticket as string;
      await t.http().post('/api/v1/auth/mfa/verify').send({ ticket, code: '000000' });
    }
    await reset(superAdmin, v.id, v.ownerId).expect(200);
    await setUp((await login(v.email).expect(200)).body.accessToken as string);
  });

  it('names and addresses only for a role that may reset, and not on the phone', async () => {
    const v = await store();
    await setUp(v.accessToken);
    const read = async (token: string, headers: Record<string, string> = {}) =>
      (await t.http().get(`/api/v1/admin/vendors/${v.id}`).set(bearer(token)).set(headers).expect(200)).body.twoStepAccounts as unknown;
    expect(await read((await admin('VENDOR_OPS')).token)).toHaveLength(1);
    expect(await read((await admin('ANALYST')).token)).toBeNull();
    expect(await read(superAdmin, { 'x-renoda-surface': 'app' })).toBeNull();
  });

  it('a person who left the store, and the store of the platform itself', async () => {
    const v = await store();
    const m = await member(v.id);
    await setUp(await loginAs(t, m.email, PASSWORD));
    await t.prisma.vendorMember.delete({ where: { userId: m.id } });
    expect((await reset(superAdmin, v.id, m.id).expect(404)).body.code).toBe('NOT_FOUND');
    const platform = await t.prisma.platformVendor.findFirst({ select: { vendorId: true } });
    if (platform) expect((await reset(superAdmin, platform.vendorId, m.id).expect(409)).body.code).toBe('PLATFORM_VENDOR_LOCKED');
  });

  it('the CLI reset closes the sessions as `remote` too', async () => {
    const a = await admin('MODERATOR');
    await setUp(a.token, CONSOLE);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(await resetMfaCli(t.prisma, a.email)).toBe(0);
    } finally {
      log.mockRestore();
    }
    const rows = await t.prisma.refreshToken.findMany({ where: { userId: a.id, revokeReason: null, revokedAt: { not: null } } });
    expect(rows).toEqual([]);
    expect(await t.prisma.refreshToken.count({ where: { userId: a.id, revokedAt: null } })).toBe(0);
  });
});
