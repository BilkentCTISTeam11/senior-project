import { randomUUID } from 'node:crypto';
import { hashPassword } from '../src/auth/password';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type AdminRole } from '../src/generated/prisma/client';
import { SESSION_ZONES, sessionZone } from './helpers/session-zone';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { SampleWorld } from './helpers/samples';

// Registers several vendors and users; the registration throttle (5/min) is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.SAMPLE_REQUESTS_ENABLED = 'true';
});

const PASSWORD = 'password123';

/** Faz 5 — admin team and roles (A14), customers (A24), reports & appeals queue (A15), message reports (A28). */
describe.each(SESSION_ZONES)('admin users and reports (%s session)', (zone) => {
  let t: TestApp;
  let admin: string;
  let adminId: string;
  const stamp = unique('usr');
  const emails: string[] = [];

  const race = async (requests: Promise<{ status: number }>[]) => (await Promise.all(requests)).map((r) => r.status).sort();

  /** An admin account with a role, created the way an accepted invitation would. */
  async function staff(role: AdminRole, label: string) {
    const email = `${unique(`adm-${label}`)}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({
      data: { email, name: `Admin ${label} ${stamp}`, role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword(PASSWORD) },
    });
    await t.prisma.adminMember.create({ data: { userId: user.id, role } });
    return { id: user.id, email, token: await loginAs(t, email, PASSWORD) };
  }

  async function approvedVendor(label: string) {
    const v = await registerVendor(t, `Users ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id: me.body.id as string, email: v.email, token: await loginAs(t, v.email, v.password) };
  }

  async function customer() {
    const u = await registerUser(t, { name: `Müşteri ${stamp}` });
    emails.push(u.email);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    return { id: row.id, email: u.email, password: u.password, token: u.accessToken, refreshToken: u.refreshToken };
  }

  beforeAll(async () => {
    t = await createTestApp([sessionZone(zone)]);
    admin = await adminToken(t);
    adminId = (await t.http().get('/api/v1/admin/me').set(bearer(admin)).expect(200)).body.id;
  });

  it('runs in the session zone under test', async () => {
    expect(await t.prisma.$queryRaw`SELECT current_setting('TimeZone') AS zone`).toEqual([{ zone }]);
  });

  afterAll(async () => {
    await t.prisma.adminInvite.deleteMany({ where: { email: { contains: stamp } } });
    // Records written by this suite's own admins (the seed admin's are purged by the global teardown).
    await t.prisma.$transaction([
      t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      t.prisma.$executeRaw`DELETE FROM admin_audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email = ANY(${emails}))`,
    ]);
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.close();
  });

  it('every new route is ADMIN-only', async () => {
    const user = await customer();
    const v = await registerVendor(t, `Users ${stamp} auth`);
    emails.push(v.email);
    const id = randomUUID();
    const routes: [method: 'get' | 'post' | 'patch' | 'put', path: string][] = [
      ['get', '/api/v1/admin/me'],
      ['get', '/api/v1/admin/admins'],
      ['get', '/api/v1/admin/admins/export.csv'],
      ['post', '/api/v1/admin/admins/invites'],
      ['patch', `/api/v1/admin/admins/${id}/role`],
      ['post', `/api/v1/admin/admins/${id}/disable`],
      ['get', '/api/v1/admin/users'],
      ['get', '/api/v1/admin/users/counts'],
      ['post', `/api/v1/admin/users/${id}/suspend`],
      ['put', `/api/v1/admin/users/${id}/features`],
      ['get', '/api/v1/admin/message-reports'],
      ['post', `/api/v1/admin/message-reports/${id}/decide`],
      ['get', '/api/v1/admin/queue'],
    ];
    for (const [method, path] of routes) {
      await t.http()[method](path).send({}).expect(401);
      await t.http()[method](path).set(bearer(user.token)).send({}).expect(403);
      await t.http()[method](path).set(bearer(v.accessToken)).send({}).expect(403);
    }
  });

  describe('roles (A14)', () => {
    it('each role reaches its own areas; the analyst only reads', async () => {
      const editor = await staff('CONTENT_EDITOR', 'editor');
      const analyst = await staff('ANALYST', 'analyst');
      const moderator = await staff('MODERATOR', 'moderator');
      const ops = await staff('VENDOR_OPS', 'ops');

      expect((await t.http().get('/api/v1/admin/me').set(bearer(editor.token)).expect(200)).body).toMatchObject({ role: 'CONTENT_EDITOR', areas: ['content', 'audit'], readOnly: false });
      await t.http().get('/api/v1/admin/categories').set(bearer(editor.token)).expect(200);
      expect((await t.http().get('/api/v1/admin/vendors').set(bearer(editor.token)).expect(403)).body.code).toBe('ADMIN_AREA_FORBIDDEN');
      await t.http().get('/api/v1/admin/audit-log').set(bearer(editor.token)).expect(200);

      await t.http().get('/api/v1/admin/vendors').set(bearer(analyst.token)).expect(200);
      await t.http().get('/api/v1/admin/admins').set(bearer(analyst.token)).expect(200);
      expect((await t.http().post('/api/v1/admin/categories').set(bearer(analyst.token)).send({ name: 'Analyst cannot' }).expect(403)).body.code).toBe('ADMIN_AREA_FORBIDDEN');

      await t.http().get('/api/v1/admin/users').set(bearer(moderator.token)).expect(200);
      await t.http().get('/api/v1/admin/message-reports').set(bearer(moderator.token)).expect(200);
      await t.http().get('/api/v1/admin/settings').set(bearer(moderator.token)).expect(403);
      await t.http().post('/api/v1/admin/admins/invites').set(bearer(moderator.token)).send({ email: `x-${stamp}@test.local`, name: 'X', role: 'ANALYST' }).expect(403);

      await t.http().get('/api/v1/admin/vendors').set(bearer(ops.token)).expect(200);
      await t.http().get('/api/v1/admin/home-modules').set(bearer(ops.token)).expect(403);
      // The queue spans appeals (vendors) and reports (moderation).
      await t.http().get('/api/v1/admin/queue').set(bearer(ops.token)).expect(200);

      // A role change applies to the next request with the same token.
      await t.http().patch(`/api/v1/admin/admins/${editor.id}/role`).set(bearer(admin)).send({ role: 'VENDOR_OPS', note: 'Ekip değişikliği' }).expect(200);
      await t.http().get('/api/v1/admin/vendors').set(bearer(editor.token)).expect(200);
      await t.http().get('/api/v1/admin/categories').set(bearer(editor.token)).expect(403);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'admin.role', targetId: editor.id } })).toBe(1);
    });

    it('disabling a member takes effect at once and closes sessions; nobody changes their own account', async () => {
      const member = await staff('MODERATOR', 'disable');
      const login = await t.http().post('/api/v1/auth/login').send({ email: member.email, password: PASSWORD }).expect(200);
      await t.http().post(`/api/v1/admin/admins/${member.id}/disable`).set(bearer(admin)).send({ note: 'eksik' }).expect(400);
      await t.http().post(`/api/v1/admin/admins/${member.id}/disable`).set(bearer(admin)).send({ reasonCode: 'POLICY_VIOLATION', note: 'Yetki gözden geçirme' }).expect(201);

      expect((await t.http().get('/api/v1/admin/users').set(bearer(member.token)).expect(403)).body.code).toBe('ADMIN_DISABLED');
      expect((await t.http().post('/api/v1/auth/login').send({ email: member.email, password: PASSWORD }).expect(403)).body.code).toBe('ADMIN_DISABLED');
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(401);
      await t.http().post(`/api/v1/admin/admins/${member.id}/disable`).set(bearer(admin)).send({ reasonCode: 'OTHER', note: 'tekrar' }).expect(409);

      await t.http().post(`/api/v1/admin/admins/${member.id}/enable`).set(bearer(admin)).send({ note: 'Geri alındı' }).expect(201);
      await loginAs(t, member.email, PASSWORD);

      expect((await t.http().patch(`/api/v1/admin/admins/${adminId}/role`).set(bearer(admin)).send({ role: 'ANALYST' }).expect(403)).body.code).toBe('ADMIN_SELF');
      expect((await t.http().post(`/api/v1/admin/admins/${adminId}/disable`).set(bearer(admin)).send({ reasonCode: 'OTHER', note: 'kendim' }).expect(403)).body.code).toBe('ADMIN_SELF');
    });

    it('the last super admin stays: two super admins demoting each other cannot both win', async () => {
      const a = await staff('SUPER_ADMIN', 'super-a');
      const b = await staff('SUPER_ADMIN', 'super-b');
      // Leave a and b as the only super admins: every other one (the e2e admin, the seed admin) is taken out of the count.
      const others = (await t.prisma.adminMember.findMany({ where: { role: 'SUPER_ADMIN', userId: { notIn: [a.id, b.id] } }, select: { userId: true } })).map((m) => m.userId);
      await t.prisma.adminMember.updateMany({ where: { userId: { in: others } }, data: { role: 'ANALYST' } });
      try {
        const statuses = await race([
          t.http().patch(`/api/v1/admin/admins/${b.id}/role`).set(bearer(a.token)).send({ role: 'ANALYST' }),
          t.http().patch(`/api/v1/admin/admins/${a.id}/role`).set(bearer(b.token)).send({ role: 'ANALYST' }),
        ]);
        // One demotion goes through; the other finds no other super admin (or loses its own role first: 403).
        expect(statuses[0]).toBe(200);
        expect([403, 409]).toContain(statuses[1]);
        expect(await t.prisma.adminMember.count({ where: { userId: { in: [a.id, b.id] }, role: 'SUPER_ADMIN' } })).toBe(1);
        // The database refuses it too, whatever the code path.
        const left = (await t.prisma.adminMember.findFirstOrThrow({ where: { userId: { in: [a.id, b.id] }, role: 'SUPER_ADMIN' } })).userId;
        await expect(t.prisma.adminMember.update({ where: { userId: left }, data: { role: 'ANALYST' } })).rejects.toThrow(/super admin/);
      } finally {
        await t.prisma.adminMember.updateMany({ where: { userId: { in: others } }, data: { role: 'SUPER_ADMIN' } });
      }
    });

    it('invites are single-use, one open per e-mail, revocable and never take over an account', async () => {
      const email = `invite-${stamp}@test.local`;
      emails.push(email);
      const sent = t.mail.sent.length;
      const invite = (await t.http().post('/api/v1/admin/admins/invites').set(bearer(admin)).send({ email, name: 'Selin Yurt', role: 'CONTENT_EDITOR' }).expect(201)).body;
      expect(invite.tokenHash).toBeUndefined();
      const mail = t.mail.sent.slice(sent).find((m) => m.to === email);
      const token = decodeURIComponent(/token=([^\s]+)/.exec(mail?.text ?? '')?.[1] ?? '');
      expect(token).not.toBe('');

      expect((await t.http().post('/api/v1/admin/admins/invites').set(bearer(admin)).send({ email, name: 'Again', role: 'ANALYST' }).expect(409)).body.code).toBe('ADMIN_INVITE_OPEN');
      const existing = await customer();
      expect((await t.http().post('/api/v1/admin/admins/invites').set(bearer(admin)).send({ email: existing.email, name: 'Taken', role: 'ANALYST' }).expect(409)).body.code).toBe('ADMIN_INVITE_EMAIL_TAKEN');

      // Resending replaces the link.
      const resent = (await t.http().post(`/api/v1/admin/admins/invites/${invite.id}/resend`).set(bearer(admin)).expect(201)).body;
      await t.http().get(`/api/v1/auth/admin-invites/${token}`).expect(400);
      const newMail = t.mail.sent.filter((m) => m.to === email).at(-1);
      const newToken = decodeURIComponent(/token=([^\s]+)/.exec(newMail?.text ?? '')?.[1] ?? '');
      expect((await t.http().get(`/api/v1/auth/admin-invites/${newToken}`).expect(200)).body).toEqual({ email, name: 'Selin Yurt', role: 'CONTENT_EDITOR' });

      const accepted = await t.http().post('/api/v1/auth/admin-invites/accept').send({ token: newToken, password: PASSWORD }).expect(201);
      expect((await t.http().get('/api/v1/admin/me').set(bearer(accepted.body.accessToken)).expect(200)).body.role).toBe('CONTENT_EDITOR');
      await t.http().post('/api/v1/auth/admin-invites/accept').send({ token: newToken, password: PASSWORD }).expect(400);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'admin.join', targetLabel: 'Selin Yurt' } })).toBeGreaterThanOrEqual(1);
      await t.http().post(`/api/v1/admin/admins/invites/${resent.id}/revoke`).set(bearer(admin)).expect(409);

      // A revoked invitation's link stops working.
      const other = `invite2-${stamp}@test.local`;
      const inv2 = (await t.http().post('/api/v1/admin/admins/invites').set(bearer(admin)).send({ email: other, name: 'Can Aksoy', role: 'ANALYST' }).expect(201)).body;
      const token2 = decodeURIComponent(/token=([^\s]+)/.exec(t.mail.sent.filter((m) => m.to === other).at(-1)?.text ?? '')?.[1] ?? '');
      await t.http().post(`/api/v1/admin/admins/invites/${inv2.id}/revoke`).set(bearer(admin)).expect(200);
      await t.http().post('/api/v1/auth/admin-invites/accept').send({ token: token2, password: PASSWORD }).expect(400);

      const team = (await t.http().get('/api/v1/admin/admins').set(bearer(admin)).expect(200)).body;
      expect(team.members.find((m: { email: string }) => m.email === email)).toMatchObject({ role: 'CONTENT_EDITOR', status: 'ACTIVE' });
      expect(team.roles).toHaveLength(5);
      const csv = await t.http().get('/api/v1/admin/admins/export.csv').set(bearer(admin)).expect(200);
      expect(csv.text).toContain('Selin Yurt');
    });

    it('closes the sessions of a member', async () => {
      const member = await staff('ANALYST', 'sessions');
      const login = await t.http().post('/api/v1/auth/login').send({ email: member.email, password: PASSWORD }).expect(200);
      const res = await t.http().post(`/api/v1/admin/admins/${member.id}/sessions/revoke`).set(bearer(admin)).expect(200);
      expect(res.body.closed).toBeGreaterThanOrEqual(2);
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(401);
    });
  });

  describe('customers (A24)', () => {
    it('shows the customer plan before and after an audited admin assignment', async () => {
      const user = await customer();
      const endpoint = `/api/v1/admin/users/${user.id}`;
      const auth = bearer(admin);
      expect((await t.http().get(endpoint).set(auth).expect(200)).body.plan.code).toBe('user_free');
      await t.http().post(`${endpoint}/plan`).set(auth)
        .send({ planCode: 'user_plus_monthly', note: 'S6 admin plan test' }).expect(201);
      const detail = (await t.http().get(endpoint).set(auth).expect(200)).body;
      expect(detail.plan.code).toBe('user_plus_monthly');
      expect(detail.history).toContainEqual(expect.objectContaining({ action: 'user.plan', note: 'S6 admin plan test' }));
    });

    it('returns and records the annual cancellation quote for full future months and unused plan credits', async () => {
      const user = await customer();
      const endpoint = `/api/v1/admin/users/${user.id}`;
      const auth = bearer(admin);
      await t.http().post(`${endpoint}/plan`).set(auth).send({ planCode: 'user_pro_annual' }).expect(201);
      const now = new Date();
      const year = now.getUTCFullYear();
      const month = now.getUTCMonth();
      await t.prisma.userSubscription.updateMany({
        where: { userId: user.id, status: 'ACTIVE' },
        data: { startedAt: new Date(Date.UTC(year, month - 8, 1)), expiresAt: new Date(Date.UTC(year, month + 4, 1)) },
      });
      const switched = await t.http().post(`${endpoint}/plan`).set(auth).send({ planCode: 'user_free' }).expect(201);
      const refundQuote = { currency: 'USD', perCreditE4: 415, unusedPlanCredits: 400, refundMinor: 6635, moneyMoves: false };
      expect(switched.body.refundQuote).toEqual(refundQuote);
      const latest = await t.prisma.adminAuditLog.findFirstOrThrow({
        where: { targetId: user.id, action: 'user.plan' },
        orderBy: { createdAt: 'desc' },
      });
      expect(latest.metadata).toMatchObject({ from: 'user_pro_annual', to: 'user_free', refundQuote });
      const repeated = await t.http().post(`${endpoint}/plan`).set(auth).send({ planCode: 'user_free' }).expect(201);
      expect(repeated.body.refundQuote).toBeNull();
    });

    it('GENEL-03: stores written to again count in the 7-day signal, although their conversations are older', async () => {
      const u = await customer();
      const vendors = await Promise.all(['w1', 'w2', 'w3', 'w4', 'w5'].map((l) => approvedVendor(l)));
      let n = 0;
      const askAll = async () => {
        for (const v of vendors) await t.http().post('/api/v1/inquiries').set(bearer(u.token)).send({ vendorId: v.id, body: `Soru ${(n += 1)}` }).expect(201);
      };
      const risk = async () => {
        const { items } = (await t.http().get('/api/v1/admin/users').query({ q: u.email }).set(bearer(admin)).expect(200)).body;
        return { risk: items[0].risk, vendors: items[0].signals.vendorsTargeted };
      };
      await askAll();
      expect(await risk()).toEqual({ risk: 'MEDIUM', vendors: 5 });
      // Ten days later: nothing written this week. A store's answer is not the customer's message.
      const old = new Date(Date.now() - 10 * 86_400_000);
      await t.prisma.inquiryThread.updateMany({ where: { userId: u.id }, data: { createdAt: old, lastMessageAt: old } });
      await t.prisma.message.updateMany({ where: { senderId: u.id }, data: { sentAt: old } });
      const first = await t.prisma.inquiryThread.findFirstOrThrow({ where: { userId: u.id, vendorId: vendors[0]!.id } });
      await t.http().post(`/api/v1/inquiries/${first.id}/messages`).set(bearer(vendors[0]!.token)).send({ body: 'Yanıt' }).expect(201);
      expect(await risk()).toEqual({ risk: 'LOW', vendors: 0 });
      // A back-and-forth with one store is one store, however many messages it takes.
      for (const body of ['Bir', 'İki', 'Üç', 'Dört', 'Beş', 'Altı']) await t.http().post(`/api/v1/inquiries/${first.id}/messages`).set(bearer(u.token)).send({ body }).expect(201);
      expect(await risk()).toEqual({ risk: 'LOW', vendors: 1 });
      // The same five stores again: the questions join the old conversations and still count.
      await askAll();
      expect(await t.prisma.inquiryThread.count({ where: { userId: u.id } })).toBe(5);
      expect(await risk()).toEqual({ risk: 'MEDIUM', vendors: 5 });
    });

    it('PRO-V1-25: a cancelled sample request is not a repeated message; the same words typed by the person are', async () => {
      const w = new SampleWorld(t);
      try {
        await w.start(4);
        const d = await w.designer();
        const projectId = await w.project(d);
        const threads: string[] = [];
        for (const v of w.vendors) {
          const { parts } = await w.send(d, projectId, [{ productId: await w.product(v, `Kumaş ${v.name}`) }]);
          await w.cancel(d, projectId, parts[0]!.id).expect(200);
          threads.push(parts[0]!.threadId);
        }
        const signal = async () =>
          (await t.http().get('/api/v1/admin/users').query({ q: d.email }).set(bearer(admin)).expect(200)).body.items[0];
        expect(await signal()).toMatchObject({ risk: 'LOW', signals: { repeatedMessage: 1, vendorsTargeted: 4 } });
        // Neither the text nor the conversation hides a message the person wrote.
        for (const id of threads.slice(0, 3))
          await t.http().post(`/api/v1/inquiries/${id}/messages`).set(bearer(d.token)).send({ body: 'Numune talebini iptal ettim.' }).expect(201);
        expect(await signal()).toMatchObject({ risk: 'MEDIUM', signals: { repeatedMessage: 3 } });
      } finally {
        await w.stop();
      }
    });

    it('shows risk signals with a masked e-mail; warns, suspends at once, lifts', async () => {
      const u = await customer();
      const vendors = await Promise.all(['r1', 'r2', 'r3'].map((l) => approvedVendor(l)));
      for (const v of vendors) await t.http().post('/api/v1/inquiries').set(bearer(u.token)).send({ vendorId: v.id, body: 'Aynı mesaj, indirim var mı?' }).expect(201);

      const list = (await t.http().get('/api/v1/admin/users').query({ q: u.email, risk: 'medium' }).set(bearer(admin)).expect(200)).body;
      expect(list.total).toBe(1);
      expect(list.items[0]).toMatchObject({ id: u.id, risk: 'MEDIUM', status: 'ACTIVE', signals: { repeatedMessage: 3, vendorsTargeted: 3, reports: 0 } });
      expect(list.items[0].email).not.toContain(u.email.split('@')[0]);
      expect(list.items[0].email).toContain('•••');
      const detail = (await t.http().get(`/api/v1/admin/users/${u.id}`).set(bearer(admin)).expect(200)).body;
      expect(detail.activity).toMatchObject({ threads: 3, messages: 3 });

      const sent = t.mail.sent.length;
      await t.http().post(`/api/v1/admin/users/${u.id}/warn`).set(bearer(admin)).send({ reasonCode: 'SPAM', note: 'Aynı mesajı çok sayıda mağazaya gönderme.' }).expect(201);
      expect(t.mail.sent.slice(sent).some((m) => m.to === u.email && m.subject.includes('uyarı'))).toBe(true);

      expect(await race([0, 1].map(() => t.http().post(`/api/v1/admin/users/${u.id}/suspend`).set(bearer(admin)).send({ reasonCode: 'SPAM', note: 'Geçici askı', days: 7 })))).toEqual([201, 409]);
      expect((await t.http().get('/api/v1/inquiries').set(bearer(u.token)).expect(403)).body.code).toBe('ACCOUNT_SUSPENDED');
      const refused = await t.http().post('/api/v1/auth/login').send({ email: u.email, password: u.password }).expect(403);
      expect(refused.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
      expect(refused.body.details.until).toBeTruthy();
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
      // Public pages stay open; the token is simply not used.
      await t.http().get('/api/v1/categories').set(bearer(u.token)).expect(200);
      expect((await t.http().get('/api/v1/admin/users').query({ q: u.email, status: 'suspended' }).set(bearer(admin)).expect(200)).body.total).toBe(1);

      await t.http().post(`/api/v1/admin/users/${u.id}/unsuspend`).set(bearer(admin)).send({ note: 'İtiraz kabul' }).expect(201);
      await loginAs(t, u.email, u.password);
      expect(await t.prisma.adminAuditLog.count({ where: { targetType: 'user', targetId: u.id } })).toBe(3);

      // A suspension whose end has passed is over by itself.
      await t.prisma.user.update({ where: { id: u.id }, data: { status: 'SUSPENDED', suspendedUntil: new Date(Date.now() - 60_000) } });
      await loginAs(t, u.email, u.password);
      expect((await t.http().get('/api/v1/admin/users').query({ q: u.email }).set(bearer(admin)).expect(200)).body.items[0].status).toBe('ACTIVE');

      // Vendors and admins are not managed here.
      await t.http().post(`/api/v1/admin/users/${vendors[0]!.id}/warn`).set(bearer(admin)).send({ reasonCode: 'SPAM', note: 'yanlış hedef' }).expect(404);
      await t.http().post(`/api/v1/admin/users/${adminId}/suspend`).set(bearer(admin)).send({ reasonCode: 'SPAM', note: 'yanlış hedef' }).expect(404);
    });
  });

  describe('feature flags (M9-1a)', () => {
    const put = (id: string, token: string, body: unknown) => t.http().put(`/api/v1/admin/users/${id}/features`).set(bearer(token)).send(body as object);

    it('a super admin sets the whole set (deduplicated) with an audit row; /me returns it', async () => {
      const u = await customer();
      expect((await t.http().get('/api/v1/users/me').set(bearer(u.token)).expect(200)).body.features).toEqual([]);

      expect((await put(u.id, admin, { features: ['ROOM_DETECTOR', 'ROOM_DETECTOR'], note: '  Ekip test hesabı  ' }).expect(200)).body).toEqual({ id: u.id, features: ['ROOM_DETECTOR'] });
      expect((await t.http().get('/api/v1/users/me').set(bearer(u.token)).expect(200)).body.features).toEqual(['ROOM_DETECTOR']);
      const on = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'user.features', targetId: u.id }, orderBy: { createdAt: 'desc' } });
      expect(on).toMatchObject({ actorId: adminId, targetType: 'user', note: 'Ekip test hesabı', metadata: { from: [], to: ['ROOM_DETECTOR'] } });

      // The same set again is a no-op: no write, no audit record.
      const before = await t.prisma.user.findUniqueOrThrow({ where: { id: u.id }, select: { updatedAt: true } });
      expect((await put(u.id, admin, { features: ['ROOM_DETECTOR'] }).expect(200)).body).toEqual({ id: u.id, features: ['ROOM_DETECTOR'] });
      expect((await t.prisma.user.findUniqueOrThrow({ where: { id: u.id }, select: { updatedAt: true } })).updatedAt).toEqual(before.updatedAt);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'user.features', targetId: u.id } })).toBe(1);

      expect((await put(u.id, admin, { features: [] }).expect(200)).body.features).toEqual([]);
      expect((await t.http().get('/api/v1/users/me').set(bearer(u.token)).expect(200)).body.features).toEqual([]);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'user.features', targetId: u.id } })).toBe(2);
      expect(await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'user.features', targetId: u.id }, orderBy: { createdAt: 'desc' } })).toMatchObject({ note: null, metadata: { from: ['ROOM_DETECTOR'], to: [] } });
    });

    it('every role but SUPER_ADMIN is refused, though moderators work in the users area', async () => {
      const u = await customer();
      const moderator = await staff('MODERATOR', 'flags-mod');
      await t.http().get(`/api/v1/admin/users/${u.id}`).set(bearer(moderator.token)).expect(200);
      const others = [moderator, await staff('ANALYST', 'flags-analyst'), await staff('VENDOR_OPS', 'flags-ops'), await staff('CONTENT_EDITOR', 'flags-editor')];
      for (const member of others) {
        expect((await put(u.id, member.token, { features: ['ROOM_DETECTOR'] }).expect(403)).body.code).toBe('ADMIN_AREA_FORBIDDEN');
      }
      const row = await t.prisma.user.findUniqueOrThrow({ where: { id: u.id }, select: { features: true } });
      expect(row.features).toEqual([]);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'user.features', targetId: u.id } })).toBe(0);
    });

    it('validates the body and targets customers only', async () => {
      const u = await customer();
      for (const body of [{}, { features: 'ROOM_DETECTOR' }, { features: ['NOPE'] }, { features: [null] }, { features: [], extra: true }, { features: Array(11).fill('ROOM_DETECTOR') }, { features: [], note: 'x'.repeat(501) }]) {
        await put(u.id, admin, body).expect(400);
      }
      await put('bad', admin, { features: [] }).expect(400);
      await put(randomUUID(), admin, { features: [] }).expect(404);
      const v = await approvedVendor('flags');
      const vendorUser = await t.prisma.user.findUniqueOrThrow({ where: { email: v.email } });
      await put(vendorUser.id, admin, { features: ['ROOM_DETECTOR'] }).expect(404);
      await put(adminId, admin, { features: ['ROOM_DETECTOR'] }).expect(404);
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'user.features', targetId: { in: [u.id, vendorUser.id, adminId] } } })).toBe(0);
    });
  });

  describe('message reports (A28) and the queue (A15)', () => {
    it('both sides report; the admin reads it masked and audited; decisions are atomic; a restricted thread is read-only', async () => {
      const u = await customer();
      const v = await approvedVendor('msg');
      const thread = (await t.http().post('/api/v1/inquiries').set(bearer(u.token)).send({ vendorId: v.id, body: 'Ürün stokta mı? Beni 0532 123 45 67 numarasından ara, mail: ali@example.com' }).expect(201)).body;
      const threadId = thread.thread.id as string;
      const vendorMsg = (await t.http().post(`/api/v1/inquiries/${threadId}/messages`).set(bearer(v.token)).send({ body: 'Dışarıdan ucuza satarım, beni WhatsApp\'tan yaz.' }).expect(201)).body;
      const userMsgId = thread.messages[0].id as string;

      // Admins cannot read conversations outside a report.
      await t.http().get(`/api/v1/inquiries/${threadId}`).set(bearer(admin)).expect(404);

      await t.http().post(`/api/v1/inquiries/${threadId}/report`).set(bearer(u.token)).send({ reason: 'SPAM', messageId: userMsgId }).expect(400);
      const userReport = (await t.http().post(`/api/v1/inquiries/${threadId}/report`).set(bearer(u.token)).send({ reason: 'OFF_PLATFORM', note: 'Platform dışına yönlendiriyor', messageId: vendorMsg.id }).expect(201)).body;
      expect((await t.http().post(`/api/v1/inquiries/${threadId}/report`).set(bearer(u.token)).send({ reason: 'SPAM' }).expect(409)).body.code).toBe('REPORT_OPEN');
      const vendorReport = (await t.http().post(`/api/v1/inquiries/${threadId}/report`).set(bearer(v.token)).send({ reason: 'PERSONAL_DATA' }).expect(201)).body;
      const outsider = await customer();
      await t.http().post(`/api/v1/inquiries/${threadId}/report`).set(bearer(outsider.token)).send({ reason: 'SPAM' }).expect(404);

      // The badge count is a static path declared before ':id', so it is not read as a report id.
      expect((await t.http().get('/api/v1/admin/message-reports/counts/open').set(bearer(admin)).expect(200)).body.open).toBeGreaterThanOrEqual(2);
      const list = (await t.http().get('/api/v1/admin/message-reports').set(bearer(admin)).expect(200)).body;
      const row = list.items.find((r: { id: string }) => r.id === userReport.id);
      expect(row).toMatchObject({ number: userReport.number, reason: 'OFF_PLATFORM', reporterSide: 'USER' });
      expect(JSON.stringify(list)).not.toContain('WhatsApp');

      const before = await t.prisma.adminAuditLog.count({ where: { action: 'message_report.view', targetId: vendorReport.id } });
      const detail = (await t.http().get(`/api/v1/admin/message-reports/${vendorReport.id}`).set(bearer(admin)).expect(200)).body;
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'message_report.view', targetId: vendorReport.id } })).toBe(before + 1);
      expect(detail.contactsMasked).toBe(true);
      expect(detail.messages[0].body).not.toContain('0532');
      expect(detail.messages[0].body).not.toContain('ali@example.com');
      expect(detail.messages[0].body).toContain('[telefon gizli]');
      expect(detail.reported).toMatchObject({ side: 'USER' });
      expect(detail.risk).toBe('HIGH');

      await t.http().post(`/api/v1/admin/message-reports/${userReport.id}/decide`).set(bearer(admin)).send({ decision: 'WARN', note: 'Platform dışı' }).expect(400);
      const sent = t.mail.sent.length;
      const decide = () => t.http().post(`/api/v1/admin/message-reports/${userReport.id}/decide`).set(bearer(admin)).send({ decision: 'WARN', reasonCode: 'POLICY_VIOLATION', note: 'Platform dışına yönlendirme yapmayın.' });
      expect(await race([decide(), decide()])).toEqual([201, 409]);
      expect(t.mail.sent.slice(sent).filter((m) => m.to === v.email && m.subject.includes('uyarı'))).toHaveLength(1);

      await t.http().post(`/api/v1/admin/message-reports/${vendorReport.id}/decide`).set(bearer(admin)).send({ decision: 'RESTRICT', reasonCode: 'PERSONAL_DATA', note: 'Kişisel veri paylaşımı' }).expect(201);
      for (const token of [u.token, v.token]) {
        expect((await t.http().post(`/api/v1/inquiries/${threadId}/messages`).set(bearer(token)).send({ body: 'merhaba' }).expect(403)).body.code).toBe('THREAD_RESTRICTED');
      }
      expect((await t.http().get(`/api/v1/inquiries/${threadId}`).set(bearer(u.token)).expect(200)).body.thread.restricted).toBe(true);
      expect(await t.prisma.adminAuditLog.count({ where: { action: { in: ['message_report.warn', 'message_report.restrict'] }, targetId: { in: [userReport.id, vendorReport.id] } } })).toBe(2);

      // The vendor's account summary counts the upheld customer report.
      const overview = (await t.http().get(`/api/v1/admin/vendors/${v.id}/overview`).set(bearer(admin)).expect(200)).body;
      expect(overview.violations.messageViolations).toBe(1);
    });

    it('one queue for appeals, review reports and message reports, with numbers', async () => {
      const u = await customer();
      const v = await approvedVendor('queue');
      const thread = (await t.http().post('/api/v1/inquiries').set(bearer(u.token)).send({ vendorId: v.id, body: 'Merhaba' }).expect(201)).body;
      const msg = (await t.http().post(`/api/v1/inquiries/${thread.thread.id}/report`).set(bearer(u.token)).send({ reason: 'ABUSIVE' }).expect(201)).body;
      await t.prisma.vendorProfile.update({ where: { id: v.id }, data: { status: 'SUSPENDED', decisionReason: 'Politika' } });
      const appeal = await t.prisma.vendorAppeal.create({ data: { vendorId: v.id, status: 'SUBMITTED', message: 'Belgeleri ekledik', submittedAt: new Date() } });
      const review = await t.prisma.storeReview.create({ data: { vendorId: v.id, userId: u.id, rating: 1, body: 'Kötü' } });
      const report = await t.prisma.reviewReport.create({ data: { storeReviewId: review.id, vendorId: v.id, reporterId: v.id, reason: 'Yanıltıcı ürün bilgisi' } });

      const all = (await t.http().get('/api/v1/admin/queue').query({ limit: 200 }).set(bearer(admin)).expect(200)).body;
      const mine = all.items.filter((i: { id: string }) => [appeal.id, report.id, msg.id].includes(i.id));
      expect(mine.map((i: { kind: string }) => i.kind).sort()).toEqual(['APPEAL', 'MESSAGE', 'REVIEW']);
      expect(mine.find((i: { kind: string }) => i.kind === 'APPEAL')).toMatchObject({ number: appeal.number, subject: `Users ${stamp} queue`, priority: 'LOW' });
      expect(all.targetHours).toBe(24);
      const appeals = (await t.http().get('/api/v1/admin/queue').query({ kind: 'APPEAL', limit: 200 }).set(bearer(admin)).expect(200)).body;
      expect(appeals.items.every((i: { kind: string }) => i.kind === 'APPEAL')).toBe(true);
      const counts = (await t.http().get('/api/v1/admin/queue/counts').set(bearer(admin)).expect(200)).body;
      expect(counts.appeals).toBeGreaterThanOrEqual(1);
      expect(counts.total).toBe(counts.appeals + counts.reviews + counts.messages);

      // Vendor operations covers vendors, not moderation: it sees the appeals but none of the reports (customer names,
      // report reasons), in the list, by kind or in the counts.
      const ops = await staff('VENDOR_OPS', 'queue-ops');
      const opsAll = (await t.http().get('/api/v1/admin/queue').query({ limit: 200 }).set(bearer(ops.token)).expect(200)).body;
      expect(opsAll.items.every((i: { kind: string }) => i.kind === 'APPEAL')).toBe(true);
      expect(opsAll.items.some((i: { id: string }) => i.id === appeal.id)).toBe(true);
      expect((await t.http().get('/api/v1/admin/queue').query({ kind: 'MESSAGE' }).set(bearer(ops.token)).expect(200)).body.items).toEqual([]);
      const opsCounts = (await t.http().get('/api/v1/admin/queue/counts').set(bearer(ops.token)).expect(200)).body;
      expect(opsCounts).toMatchObject({ reviews: 0, messages: 0, total: opsCounts.appeals });

      // Deciding the appeal from the queue uses the appeal's own rule (V30).
      await t.http().post(`/api/v1/admin/vendor-appeals/${appeal.id}/accept`).set(bearer(admin)).send({ note: 'Belgeler yeterli' }).expect(201);
      const after = (await t.http().get('/api/v1/admin/queue').query({ kind: 'APPEAL', limit: 200 }).set(bearer(admin)).expect(200)).body;
      expect(after.items.some((i: { id: string }) => i.id === appeal.id)).toBe(false);
    });
  });
});
