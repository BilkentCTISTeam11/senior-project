import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../src/auth/auth.service';
import { AuthEventsSweep } from '../src/auth/events/auth-events.sweep';
import { LoginBackoff } from '../src/auth/events/login-backoff';
import { hashPassword } from '../src/auth/password';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// M3 (docs/architecture/mobile-admin-vendor-access.md O6): set before AppModule is imported.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.AUTH_EVENTS = 'on';
  process.env.AUTH_NEW_DEVICE_MAIL = 'on';
  process.env.LOGIN_BACKOFF = 'on';
});

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';
const PASSWORD = 'password123';

const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { sid?: string };

/** Records are written next to the sign-in, not inside it; wait for them. */
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 3000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v) || Date.now() > until) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('M3 sign-in records, new-device mail, sessions and backoff', () => {
  let t: TestApp;
  let now = Date.now();
  const backoff = new LoginBackoff(() => now);
  const adminEmails: string[] = [];

  beforeAll(async () => {
    t = await createTestApp([{ token: LoginBackoff, useValue: backoff }]);
    // As in main.ts: the client address comes from the proxy's X-Forwarded-For.
    t.app.getHttpAdapter().getInstance().set('trust proxy', 1);
  });

  afterAll(async () => {
    const ids = (await t.prisma.user.findMany({ where: { email: { in: adminEmails } }, select: { id: true } })).map((u) => u.id);
    await t.prisma.$transaction([
      t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      t.prisma.adminAuditLog.deleteMany({ where: { actorId: { in: ids } } }),
    ]);
    await t.prisma.user.deleteMany({ where: { id: { in: ids } } });
    await t.close();
  });

  const login = (email: string, opts: { password?: string; ua?: string; ip?: string; country?: string } = {}) => {
    const req = t.http().post('/api/v1/auth/login').set('user-agent', opts.ua ?? CHROME_MAC);
    if (opts.ip) req.set('x-forwarded-for', opts.ip);
    if (opts.country) req.set('cf-ipcountry', opts.country);
    return req.send({ email, password: opts.password ?? PASSWORD });
  };
  const userId = async (email: string) => (await t.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).id;
  const eventsOf = (id: string) => t.prisma.authEvent.findMany({ where: { userId: id }, orderBy: { createdAt: 'asc' } });

  it('records success and failure with a coarse address, the country and a device label; no full IP, no raw user agent', async () => {
    const u = await registerUser(t);
    const id = await userId(u.email);
    await login(u.email, { password: 'wrong-password', ip: '203.0.113.57', country: 'TR' }).expect(401);
    await login(u.email, { ip: '203.0.113.57', country: 'TR' }).expect(200);
    const events = await eventually(() => eventsOf(id), (e) => e.length >= 3);
    expect(events.map((e) => e.type)).toEqual(['SIGN_IN', 'SIGN_IN_FAILED', 'SIGN_IN']);
    const [, failed, signedIn] = events;
    expect(failed).toMatchObject({ reason: 'password', ipPrefix: '203.0.113.0/24', country: 'TR', deviceLabel: 'Chrome · macOS' });
    expect(signedIn).toMatchObject({ method: 'pwd', ipPrefix: '203.0.113.0/24', country: 'TR', deviceLabel: 'Chrome · macOS' });
    expect(signedIn!.sessionId).toBeTruthy();
    const text = JSON.stringify(events);
    expect(text).not.toContain('203.0.113.57');
    expect(text).not.toContain('AppleWebKit');
  });

  it('mails the owner once for a new device, never for the first sign-in or a browser update', async () => {
    const before = t.mail.sent.length;
    const u = await registerUser(t); // first record of the account: silent
    const mine = () => t.mail.sent.slice(before).filter((m) => m.to === u.email && /yeni bir cihaz|new sign-in/.test(m.subject));
    await eventually(async () => (await eventsOf(await userId(u.email))).length, (n) => n >= 1);
    await login(u.email, { ua: CHROME_MAC, country: 'DE' }).expect(200);
    await eventually(async () => mine().length, (n) => n >= 1);
    expect(mine()).toHaveLength(1);
    expect(mine()[0]!.text).toContain('Chrome · macOS');
    expect(mine()[0]!.text).toContain('DE');
    expect(mine()[0]!.text).toContain('/settings');
    await eventually(async () => (await eventsOf(await userId(u.email))).length, (n) => n >= 2);
    await login(u.email, { ua: CHROME_MAC.replace('131.0.0.0', '132.0.1.2') }).expect(200);
    await eventually(async () => (await eventsOf(await userId(u.email))).length, (n) => n >= 3);
    await new Promise((r) => setTimeout(r, 200));
    expect(mine()).toHaveLength(1);
  });

  it('lists my sessions, closes one remotely (its access token stops at once, its refresh is refused) and leaves the others alone', async () => {
    const u = await registerUser(t);
    const a = (await login(u.email, { ua: CHROME_MAC }).expect(200)).body as { accessToken: string; refreshToken: string };
    const b = (await login(u.email, { ua: FIREFOX_WIN }).expect(200)).body as { accessToken: string; refreshToken: string };
    const list = await t.http().get('/api/v1/auth/sessions').set(bearer(a.accessToken)).expect(200);
    const sessions = list.body.sessions as { id: string; current: boolean; device: string }[];
    expect(sessions.length).toBeGreaterThanOrEqual(3); // registration + two sign-ins
    expect(sessions.filter((s) => s.current)).toEqual([expect.objectContaining({ id: claims(a.accessToken).sid, device: 'Chrome · macOS' })]);
    const bSid = claims(b.accessToken).sid!;
    expect(sessions.find((s) => s.id === bSid)?.device).toBe('Firefox · Windows');

    await t.http().post(`/api/v1/auth/sessions/${bSid}/close`).set(bearer(a.accessToken)).expect(200);
    expect((await t.http().get('/api/v1/users/me').set(bearer(b.accessToken)).expect(401)).body.code).toBe('SESSION_CLOSED');
    expect((await t.http().post('/api/v1/auth/refresh').send({ refreshToken: b.refreshToken }).expect(401)).body.code).toBe('REFRESH_INVALID');
    // Not the theft alarm: session A still works and still refreshes, with the same session id.
    await t.http().get('/api/v1/users/me').set(bearer(a.accessToken)).expect(200);
    const rotated = await t.http().post('/api/v1/auth/refresh').send({ refreshToken: a.refreshToken }).expect(200);
    expect(claims(rotated.body.accessToken).sid).toBe(claims(a.accessToken).sid);
    const after = (await t.http().get('/api/v1/auth/sessions').set(bearer(rotated.body.accessToken)).expect(200)).body.sessions as { id: string }[];
    expect(after.map((s) => s.id)).not.toContain(bSid);
    expect(after.filter((s) => s.id === claims(a.accessToken).sid)).toHaveLength(1);

    // Close the others: only the current one stays.
    const closed = await t.http().post('/api/v1/auth/sessions/others/close').set(bearer(rotated.body.accessToken)).expect(200);
    expect(closed.body.closed).toBeGreaterThanOrEqual(1);
    const left = (await t.http().get('/api/v1/auth/sessions').set(bearer(rotated.body.accessToken)).expect(200)).body.sessions as { current: boolean }[];
    expect(left).toEqual([expect.objectContaining({ current: true })]);
    const id = await userId(u.email);
    const types = (await eventually(() => eventsOf(id), (e) => e.filter((x) => x.type === 'SESSION_CLOSED').length >= 2)).map((e) => e.type);
    expect(types.filter((x) => x === 'SESSION_CLOSED')).toHaveLength(2);
  });

  it('keeps a closed session closed through a password change and a password reset', async () => {
    const u = await registerUser(t);
    const id = await userId(u.email);
    const a = (await login(u.email, { ua: CHROME_MAC }).expect(200)).body as { accessToken: string };
    const b = (await login(u.email, { ua: FIREFOX_WIN }).expect(200)).body as { accessToken: string };
    await t.http().post(`/api/v1/auth/sessions/${claims(b.accessToken).sid}/close`).set(bearer(a.accessToken)).expect(200);
    const changed = await t.http()
      .post('/api/v1/auth/change-password')
      .set(bearer(a.accessToken))
      .send({ currentPassword: PASSWORD, newPassword: 'password456' })
      .expect(200);
    // The changed session keeps its id; the closed one stays closed.
    expect(claims(changed.body.accessToken).sid).toBe(claims(a.accessToken).sid);
    expect((await t.http().get('/api/v1/users/me').set(bearer(b.accessToken)).expect(401)).body.code).toBe('SESSION_CLOSED');

    // A session opened after the change (the change itself signed the others out), then closed remotely, survives a reset closed.
    const c = (await login(u.email, { ua: FIREFOX_WIN, password: 'password456' }).expect(200)).body as { accessToken: string };
    await t.http().post(`/api/v1/auth/sessions/${claims(c.accessToken).sid}/close`).set(bearer(changed.body.accessToken)).expect(200);
    const auth = t.app.get(AuthService);
    const raw = await t.prisma.$transaction((tx) => auth.issuePasswordResetToken(tx, id));
    await t.http().post('/api/v1/auth/reset-password').send({ token: raw, password: 'password789' }).expect(204);
    expect((await t.http().get('/api/v1/users/me').set(bearer(b.accessToken)).expect(401)).body.code).toBe('SESSION_CLOSED');
    expect((await t.http().get('/api/v1/users/me').set(bearer(c.accessToken)).expect(401)).body.code).toBe('SESSION_CLOSED');
  });

  it("cannot see or close another account's session", async () => {
    const mine = await registerUser(t);
    const other = await registerUser(t);
    const otherSid = claims(other.accessToken).sid!;
    expect((await t.http().post(`/api/v1/auth/sessions/${otherSid}/close`).set(bearer(mine.accessToken)).expect(404)).body.code).toBe('SESSION_NOT_FOUND');
    await t.http().get('/api/v1/users/me').set(bearer(other.accessToken)).expect(200);
    const list = (await t.http().get('/api/v1/auth/sessions').set(bearer(mine.accessToken)).expect(200)).body.sessions as { id: string }[];
    expect(list.map((s) => s.id)).not.toContain(otherSid);
  });

  it('records refresh-token reuse (the theft alarm still closes everything)', async () => {
    const u = await registerUser(t);
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(200);
    await t.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
    const id = await userId(u.email);
    const events = await eventually(() => eventsOf(id), (e) => e.some((x) => x.type === 'TOKEN_REUSE'));
    expect(events.some((x) => x.type === 'TOKEN_REUSE')).toBe(true);
    expect(await t.prisma.refreshToken.count({ where: { userId: id, revokedAt: null } })).toBe(0);
  });

  it('delays an account and address after five wrong passwords, refuses even the right one meanwhile, and treats unknown addresses the same', async () => {
    const u = await registerUser(t);
    const ip = '198.51.100.7';
    for (let i = 0; i < 5; i++) expect((await login(u.email, { password: 'nope-nope-1', ip }).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
    const delayed = await login(u.email, { ip }).expect(429);
    expect(delayed.body.code).toBe('LOGIN_DELAYED');
    expect(delayed.body.details.retryAfterSeconds).toBe(30);
    // Another address is not held up by this one.
    await login(u.email, { ip: '192.0.2.44' }).expect(200);

    const ghost = `${unique('nobody')}@test.local`;
    for (let i = 0; i < 5; i++) expect((await login(ghost, { password: 'nope-nope-1', ip }).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
    const ghostDelayed = await login(ghost, { ip }).expect(429);
    expect(ghostDelayed.body).toMatchObject({ code: 'LOGIN_DELAYED', details: { retryAfterSeconds: 30 } });

    now += 31_000;
    await login(u.email, { ip }).expect(200);
    const id = await userId(u.email);
    const events = await eventually(() => eventsOf(id), (e) => e.some((x) => x.type === 'SIGN_IN_DELAYED'));
    expect(events.find((x) => x.type === 'SIGN_IN_DELAYED')?.reason).toBe('30s');
  });

  async function admin(role: 'MODERATOR' | 'VENDOR_OPS') {
    const email = `${unique('m3-admin')}@test.local`;
    adminEmails.push(email);
    await t.prisma.user.create({
      data: { email, name: 'M3 Admin', role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword(PASSWORD), adminMember: { create: { role } } },
    });
    return (await login(email).expect(200)).body.accessToken as string;
  }

  it('lets an admin close every session of a member, audited, within the areas of their role', async () => {
    const vendor = await registerVendor(t);
    const customer = await registerUser(t);
    const vendorId = await userId(vendor.email);
    const customerId = await userId(customer.email);
    const moderator = await admin('MODERATOR'); // users, not vendors

    const listed = await t.http().get(`/api/v1/admin/accounts/${customerId}/sessions`).set(bearer(moderator)).expect(200);
    expect(listed.body.sessions.length).toBeGreaterThanOrEqual(1);
    expect((await t.http().post(`/api/v1/admin/accounts/${vendorId}/sessions/close`).set(bearer(moderator)).expect(403)).body.code).toBe('ADMIN_AREA_FORBIDDEN');
    await t.http().get('/api/v1/users/me').set(bearer(vendor.accessToken)).expect(200);

    const superAdmin = await adminToken(t);
    const res = await t.http().post(`/api/v1/admin/accounts/${vendorId}/sessions/close`).set(bearer(superAdmin)).expect(200);
    expect(res.body.closed).toBeGreaterThanOrEqual(1);
    expect((await t.http().get('/api/v1/users/me').set(bearer(vendor.accessToken)).expect(401)).body.code).toBe('SESSION_CLOSED');
    const audit = await t.prisma.adminAuditLog.findFirst({ where: { action: 'account.sessions_close', targetId: vendorId } });
    expect(audit?.metadata).toMatchObject({ sessionsClosed: res.body.closed });
    const events = await eventually(() => eventsOf(vendorId), (e) => e.some((x) => x.type === 'SESSION_CLOSED'));
    expect(events.find((x) => x.type === 'SESSION_CLOSED')).toMatchObject({ reason: 'admin' });

    await t.http().post(`/api/v1/admin/accounts/${customerId}/sessions/close`).set(bearer(moderator)).expect(200);
    expect((await t.http().get('/api/v1/users/me').set(bearer(customer.accessToken)).expect(401)).body.code).toBe('SESSION_CLOSED');
    // A moderator cannot close an admin's sessions (admin team area).
    const opsEmailToken = await admin('VENDOR_OPS');
    const opsId = await userId(adminEmails[adminEmails.length - 1]!);
    await t.http().post(`/api/v1/admin/accounts/${opsId}/sessions/close`).set(bearer(moderator)).expect(403);
    await t.http().get('/api/v1/admin/me').set(bearer(opsEmailToken)).expect(200);
  });

  it('deletes records older than 90 days and clears the coarse address on old session rows (retention, MD6)', async () => {
    const u = await registerUser(t);
    const id = await userId(u.email);
    const day = 86_400_000;
    await t.prisma.authEvent.createMany({
      data: [
        { userId: id, type: 'SIGN_IN', reason: 'old', createdAt: new Date(Date.now() - 91 * day) },
        { userId: id, type: 'SIGN_IN', reason: 'recent', createdAt: new Date(Date.now() - 89 * day) },
      ],
    });
    const old = await t.prisma.refreshToken.create({
      data: { userId: id, tokenHash: unique('old-hash'), expiresAt: new Date(Date.now() - 60 * day), createdAt: new Date(Date.now() - 91 * day), ipPrefix: '203.0.113.0/24', country: 'TR' },
    });
    await t.app.get(AuthEventsSweep).runOnce();
    const reasons = (await eventsOf(id)).map((e) => e.reason);
    expect(reasons).toContain('recent');
    expect(reasons).not.toContain('old');
    expect(await t.prisma.refreshToken.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ ipPrefix: null, country: null });
  });
});
