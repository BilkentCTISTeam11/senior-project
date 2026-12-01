import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../src/auth/auth.service';
import { AppConfigService } from '../src/config/app-config.service';
import { UserTokenType } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/e2e-admin';

// Subdomains P3a (docs/architecture/subdomains-partner-admin.md 3.2). The switch is read on every request, so one app covers
// off, log and enforce through the config getter. Accounts are created with the switch off: the helpers send no header, which
// `enforce` treats as "did not come through Caddy" and refuses.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

type Mode = 'off' | 'log' | 'enforce';
const PASSWORD = 'password123';

describe('subdomains P3a: role by surface', () => {
  let t: TestApp;
  let mode: Mode = 'off';
  let appAdmin = true;
  const stamp = unique('p3a');
  const adminEmails: string[] = [];

  beforeAll(async () => {
    vi.spyOn(AppConfigService.prototype, 'surfaceRule', 'get').mockImplementation(() => ({ mode, appAdmin }));
    t = await createTestApp();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await t.prisma.adminInvite.deleteMany({ where: { email: { contains: stamp } } });
    await t.prisma.$transaction([
      t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      t.prisma.$executeRaw`DELETE FROM admin_audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email = ANY(${adminEmails}))`,
    ]);
    await t.prisma.user.deleteMany({ where: { email: { in: adminEmails } } });
    await t.close();
  });

  const on = (surface?: string): Record<string, string> => (surface ? { 'x-renoda-surface': surface } : {});
  const login = (email: string, password: string, surface?: string) =>
    t.http().post('/api/v1/auth/login').set(on(surface)).send({ email, password });
  const refresh = (refreshToken: string, surface?: string) => t.http().post('/api/v1/auth/refresh').set(on(surface)).send({ refreshToken });
  const adminMe = (token: string, surface?: string) => t.http().get('/api/v1/admin/me').set(bearer(token)).set(on(surface));
  const vendorMe = (token: string, surface?: string) => t.http().get('/api/v1/vendor/me').set(bearer(token)).set(on(surface));
  const userMe = (token: string, surface?: string) => t.http().get('/api/v1/users/me').set(bearer(token)).set(on(surface));
  const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
  const vendorBody = (email: string) => ({
    name: 'Vendor Contact',
    email,
    password: PASSWORD,
    companyName: `P3a Vendor ${unique('')}`,
    taxId: '1234567890',
    privacyConsent: true,
    location: { name: 'Merkez', address: 'Moda Cad. 1', city: 'İstanbul', district: 'Kadıköy', latitude: 40.98, longitude: 29.03 },
  });
  const userBody = (email: string) => ({ name: 'Test User', email, password: PASSWORD, privacyConsent: true });

  /** A single-use link token of the given type for an account, as the mail would carry it. */
  const linkToken = async (userId: string, type: UserTokenType) => {
    const raw = randomBytes(32).toString('base64url');
    await t.prisma.userToken.create({ data: { userId, type, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + 30 * 60_000) } });
    return raw;
  };
  const userIdOf = async (email: string) => (await t.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).id;

  /** Admin invite created by the e2e admin (on the admin surface, which the admin may use in every mode). */
  const adminInvite = async (adminAccess: string) => {
    const email = `invite-${stamp}-${unique('')}@test.local`;
    adminEmails.push(email);
    const sent = t.mail.sent.length;
    await t.http().post('/api/v1/admin/admins/invites').set(bearer(adminAccess)).set(on('admin')).send({ email, name: 'Selin Yurt', role: 'ANALYST' }).expect(201);
    const mail = t.mail.sent.slice(sent).find((m) => m.to === email);
    return decodeURIComponent(/token=([^\s]+)/.exec(mail?.text ?? '')?.[1] ?? '');
  };
  const vendorInvite = async (vendorAccess: string) => {
    const email = `colleague-${stamp}-${unique('')}@test.local`;
    const sent = t.mail.sent.length;
    await t.http().post('/api/v1/vendor/team/invites').set(bearer(vendorAccess)).set(on('partner')).send({ name: 'Emre Aydın', email }).expect(201);
    const mail = t.mail.sent.slice(sent).find((m) => m.to === email);
    return decodeURIComponent(/token=([^\s]+)/.exec(mail?.text ?? '')?.[1] ?? '');
  };

  it('off (default): the header changes nothing, whatever it says', async () => {
    mode = 'off';
    const user = await registerUser(t);
    const vendor = await registerVendor(t);
    for (const surface of [undefined, 'partner', 'admin', 'consumer', 'nonsense']) {
      // Every role signs in and uses its routes on every surface, as today.
      expect((await login(user.email, PASSWORD, surface).expect(200)).body.accessToken).toBeTruthy();
      expect((await login(vendor.email, PASSWORD, surface).expect(200)).body.accessToken).toBeTruthy();
      const admin = (await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, surface).expect(200)).body.accessToken as string;
      await adminMe(admin, surface).expect(200);
      await vendorMe(vendor.accessToken, surface).expect(200);
      await userMe(user.accessToken, surface).expect(200);
    }
    await t.http().post('/api/v1/auth/register').set(on('partner')).send(userBody(`${unique('off-user')}@test.local`)).expect(201);
    await t.http().post('/api/v1/auth/register-vendor').set(on('admin')).send(vendorBody(`${unique('off-vendor')}@test.local`)).expect(201);
    await refresh(vendor.refreshToken, 'consumer').expect(200);
    // The ordinary wrong-password answer is untouched.
    expect((await login(vendor.email, 'wrong-password', 'consumer').expect(401)).body.code).toBe('INVALID_CREDENTIALS');
  });

  it('log: a violation goes through', async () => {
    mode = 'off';
    const vendor = await registerVendor(t);
    mode = 'log';
    await login(vendor.email, PASSWORD, 'consumer').expect(200);
    await vendorMe(vendor.accessToken, 'consumer').expect(200);
    await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD).expect(200);
    await t.http().post('/api/v1/auth/register').set(on('partner')).send(userBody(`${unique('log-user')}@test.local`)).expect(201);
  });

  describe('enforce', () => {
    it('login: each role on its own surface and on the phone; WRONG_SURFACE for customers and vendors, the generic answer for admins', async () => {
      mode = 'off';
      const user = await registerUser(t);
      const vendor = await registerVendor(t);
      mode = 'enforce';
      appAdmin = true;

      await login(user.email, PASSWORD, 'consumer').expect(200);
      await login(user.email, PASSWORD, 'app').expect(200);
      await login(user.email, PASSWORD, 'all').expect(200);
      const userOnPartner = await login(user.email, PASSWORD, 'partner').expect(403);
      expect(userOnPartner.body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'consumer' } });
      expect(userOnPartner.body.accessToken).toBeUndefined();
      expect(userOnPartner.headers['set-cookie']).toBeUndefined();

      await login(vendor.email, PASSWORD, 'partner').expect(200);
      await login(vendor.email, PASSWORD, 'app').expect(200);
      expect((await login(vendor.email, PASSWORD, 'consumer').expect(403)).body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'partner' } });
      expect((await login(vendor.email, PASSWORD, 'admin').expect(403)).body.details).toEqual({ surface: 'partner' });
      // The surface is only revealed after the password: a wrong one gets the ordinary answer.
      expect((await login(vendor.email, 'wrong-password', 'consumer').expect(401)).body.code).toBe('INVALID_CREDENTIALS');

      await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, 'admin').expect(200);
      await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, 'app').expect(200);
      for (const surface of ['consumer', 'partner']) {
        const res = await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, surface).expect(401);
        expect(res.body).toEqual({ statusCode: 401, code: 'INVALID_CREDENTIALS', message: 'E-mail or password is incorrect.' });
      }
      // APP_SURFACE_ADMIN=false: admins lose the phone, nobody else does.
      appAdmin = false;
      expect((await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, 'app').expect(401)).body.code).toBe('INVALID_CREDENTIALS');
      await login(vendor.email, PASSWORD, 'app').expect(200);
      appAdmin = true;
    });

    it('fails closed on a missing or unknown header: no session for any role', async () => {
      mode = 'off';
      const user = await registerUser(t);
      const vendor = await registerVendor(t);
      mode = 'enforce';
      for (const surface of [undefined, 'nonsense']) {
        expect((await login(user.email, PASSWORD, surface).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
        expect((await login(vendor.email, PASSWORD, surface).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
        expect((await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, surface).expect(401)).body.code).toBe('INVALID_CREDENTIALS');
        expect((await vendorMe(vendor.accessToken, surface).expect(401)).body.code).toBe('TOKEN_INVALID');
        expect((await refresh(user.refreshToken, surface).expect(401)).body.code).toBe('REFRESH_INVALID');
      }
      // Public routes stay open.
      await t.http().get('/api/v1/plans').expect(200);
    });

    it('routes: a copied token is refused on the wrong surface (admin: an ordinary expiry), accepted on its own and on the phone', async () => {
      mode = 'off';
      const user = await registerUser(t);
      const vendor = await registerVendor(t);
      const admin = (await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD).expect(200)).body.accessToken as string;
      mode = 'enforce';

      await adminMe(admin, 'admin').expect(200);
      await adminMe(admin, 'app').expect(200);
      await adminMe(admin, 'all').expect(200);
      for (const surface of ['consumer', 'partner', undefined]) {
        expect((await adminMe(admin, surface).expect(401)).body).toMatchObject({ code: 'TOKEN_INVALID' });
      }
      appAdmin = false;
      expect((await adminMe(admin, 'app').expect(401)).body.code).toBe('TOKEN_INVALID');
      appAdmin = true;

      await vendorMe(vendor.accessToken, 'partner').expect(200);
      await vendorMe(vendor.accessToken, 'app').expect(200);
      expect((await vendorMe(vendor.accessToken, 'consumer').expect(403)).body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'partner' } });
      await userMe(user.accessToken, 'consumer').expect(200);
      expect((await userMe(user.accessToken, 'partner').expect(403)).body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'consumer' } });
      // On a public route a wrong-surface token is a guest (this route needs a signed-in session or a ticket).
      const enroll = (surface: string) => t.http().post('/api/v1/auth/mfa/enroll/start').set(bearer(vendor.accessToken)).set(on(surface)).send({});
      expect((await enroll('consumer').expect(401)).body.code).toBe('AUTH_REQUIRED');
      expect((await enroll('partner')).body.code).not.toBe('AUTH_REQUIRED');
      // A wrong-surface token on the admin API never reveals more than for a guest.
      expect((await adminMe(user.accessToken, 'admin').expect(403)).body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'consumer' } });
    });

    it('refresh: refused on the wrong surface without consuming the token, which still rotates on its own surface', async () => {
      mode = 'off';
      const vendor = await registerVendor(t);
      const admin = await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD).expect(200);
      mode = 'enforce';

      expect((await refresh(vendor.refreshToken, 'consumer').expect(403)).body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'partner' } });
      const rotated = await refresh(vendor.refreshToken, 'partner').expect(200);
      // No reuse alarm: the refused attempt did not revoke anything, so the new pair works.
      await vendorMe(rotated.body.accessToken as string, 'partner').expect(200);
      await refresh(rotated.body.refreshToken as string, 'app').expect(200);

      const adminRefresh = admin.body.refreshToken as string;
      expect((await refresh(adminRefresh, 'consumer').expect(401)).body.code).toBe('REFRESH_INVALID');
      await refresh(adminRefresh, 'admin').expect(200);
    });

    it('register and register-vendor are bound to their surface and write nothing elsewhere', async () => {
      mode = 'enforce';
      const userEmail = `${unique('p3a-user')}@test.local`;
      for (const surface of ['partner', 'admin', undefined]) {
        const res = await t.http().post('/api/v1/auth/register').set(on(surface)).send(userBody(userEmail)).expect(403);
        expect(res.body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'consumer' } });
      }
      expect(await t.prisma.user.findUnique({ where: { email: userEmail } })).toBeNull();
      await t.http().post('/api/v1/auth/register').set(on('consumer')).send(userBody(userEmail)).expect(201);
      await t.http().post('/api/v1/auth/register').set(on('app')).send(userBody(`${unique('p3a-app')}@test.local`)).expect(201);

      const vendorEmail = `${unique('p3a-vendor')}@test.local`;
      for (const surface of ['consumer', 'admin', undefined]) {
        const res = await t.http().post('/api/v1/auth/register-vendor').set(on(surface)).send(vendorBody(vendorEmail)).expect(403);
        expect(res.body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'partner' } });
      }
      expect(await t.prisma.user.findUnique({ where: { email: vendorEmail } })).toBeNull();
      await t.http().post('/api/v1/auth/register-vendor').set(on('partner')).send(vendorBody(vendorEmail)).expect(201);
    });

    it('vendor and admin invites: only on their surface; elsewhere the invite is left untouched', async () => {
      mode = 'off';
      const owner = await registerVendor(t);
      const admin = (await login(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, 'admin').expect(200)).body.accessToken as string;
      const vToken = await vendorInvite(owner.accessToken);
      const aToken = await adminInvite(admin);
      mode = 'enforce';

      for (const surface of ['consumer', 'admin', undefined]) {
        expect((await t.http().get(`/api/v1/auth/vendor-invites/${vToken}`).set(on(surface)).expect(403)).body.code).toBe('WRONG_SURFACE');
        const accept = await t.http().post('/api/v1/auth/vendor-invites/accept').set(on(surface)).send({ token: vToken, password: PASSWORD }).expect(403);
        expect(accept.body).toMatchObject({ code: 'WRONG_SURFACE', details: { surface: 'partner' } });
      }
      await t.http().get(`/api/v1/auth/vendor-invites/${vToken}`).set(on('partner')).expect(200);
      await t.http().post('/api/v1/auth/vendor-invites/accept').set(on('partner')).send({ token: vToken, password: PASSWORD }).expect(201);

      for (const surface of ['consumer', 'partner', 'app', undefined]) {
        // A dead link, not a hint that an admin host exists.
        expect((await t.http().get(`/api/v1/auth/admin-invites/${aToken}`).set(on(surface)).expect(400)).body.code).toBe('TOKEN_INVALID');
        expect((await t.http().post('/api/v1/auth/admin-invites/accept').set(on(surface)).send({ token: aToken, password: PASSWORD }).expect(400)).body.code).toBe('TOKEN_INVALID');
      }
      await t.http().get(`/api/v1/auth/admin-invites/${aToken}`).set(on('admin')).expect(200);
      await t.http().post('/api/v1/auth/admin-invites/accept').set(on('admin')).send({ token: aToken, password: PASSWORD }).expect(201);
    });

    it('reset and verify links: only where the owner may sign in; a refused attempt keeps the link usable', async () => {
      mode = 'off';
      const vendor = await registerVendor(t);
      const vendorId = await userIdOf(vendor.email);
      const resetToken = await t.prisma.$transaction((tx) => t.app.get(AuthService).issuePasswordResetToken(tx, vendorId));
      const verifyToken = await linkToken(vendorId, UserTokenType.EMAIL_VERIFY);
      mode = 'enforce';

      for (const surface of ['consumer', 'admin', undefined]) {
        const reset = await t.http().post('/api/v1/auth/reset-password').set(on(surface)).send({ token: resetToken, password: 'new-password-123' }).expect(400);
        expect(reset.body.code).toBe('TOKEN_INVALID');
        expect((await t.http().post('/api/v1/auth/verify-email').set(on(surface)).send({ token: verifyToken }).expect(400)).body.code).toBe('TOKEN_INVALID');
      }
      expect((await t.prisma.user.findUniqueOrThrow({ where: { id: vendorId } })).emailVerified).toBe(false);
      await t.http().post('/api/v1/auth/reset-password').set(on('partner')).send({ token: resetToken, password: 'new-password-123' }).expect(204);
      await t.http().post('/api/v1/auth/verify-email').set(on('partner')).send({ token: verifyToken }).expect(204);
      await login(vendor.email, 'new-password-123', 'partner').expect(200);
      // forgot-password answers the same on every surface.
      for (const surface of ['consumer', 'partner', 'admin', undefined]) {
        await t.http().post('/api/v1/auth/forgot-password').set(on(surface)).send({ email: vendor.email }).expect(204);
      }
    });
  });
});
