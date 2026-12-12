import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { PrivateStorageService } from '../src/storage/private-storage.service';
import { adminToken, assignPlan, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// Registers several accounts; the registration throttle is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const PASSWORD = 'password123';
const PDF = Buffer.from('%PDF-1.4\n% professional proof\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

/** The private bucket, in memory: what was put and what was deleted (the suite needs no S3). */
class FakePrivateStorage {
  enabled = true;
  readonly objects = new Map<string, Buffer>();
  readonly deleted: string[] = [];
  async put(key: string, body: Buffer) {
    this.objects.set(key, body);
    return key;
  }
  async delete(key: string) {
    this.objects.delete(key);
    this.deleted.push(key);
  }
  async presignGet(key: string) {
    return `https://private.example.test/${key}?sig=1`;
  }
}

/**
 * PRO-V1-1 (docs/tasks/pro/PRO-V1-1-professional-profile.md): Pro plan ≠ verified professional. Acceptance (ClickUp
 * z8tj1j61x5): a user who has Pro but is not verified gets neither the badge nor the professional label.
 */
describe('verified professional profile (PRO-V1-1)', () => {
  let t: TestApp;
  let admin: string;
  const storage = new FakePrivateStorage();
  const stamp = unique('pro');
  const emails: string[] = [];

  /** A customer with a verified e-mail (smoke B3: an unverified one can neither apply nor be approved). */
  async function customer(label: string, options: { name?: string; verified?: boolean } = {}) {
    const u = await registerUser(t, { name: options.name ?? `Pro ${label} ${stamp}` });
    emails.push(u.email);
    const row = await t.prisma.user.update({ where: { email: u.email }, data: { emailVerified: options.verified ?? true } });
    return { id: row.id, email: u.email, token: u.accessToken };
  }

  async function approvedVendor(label: string) {
    const v = await registerVendor(t, `Pro ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id: me.body.id as string, token: await loginAs(t, v.email, v.password) };
  }

  async function staff(role: 'MODERATOR' | 'ANALYST' | 'CONTENT_EDITOR') {
    const email = `${unique(`adm-${role.toLowerCase()}`)}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({
      data: { email, name: `Admin ${role} ${stamp}`, role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword(PASSWORD) },
    });
    await t.prisma.adminMember.create({ data: { userId: user.id, role } });
    return loginAs(t, email, PASSWORD);
  }

  const me = async (token: string) => (await t.http().get('/api/v1/users/me').set(bearer(token)).expect(200)).body;
  const apply = (token: string, body: Record<string, unknown>) => t.http().put('/api/v1/users/me/professional').set(bearer(token)).send(body);
  const upload = (token: string, file: Buffer, name: string) =>
    t.http().post('/api/v1/users/me/professional/documents').set(bearer(token)).attach('file', file, name);
  const inboxCustomer = async (vendorToken: string, userId: string) => {
    const overview = await t.http().get('/api/v1/vendor/inquiries/overview').set(bearer(vendorToken)).expect(200);
    const item = (overview.body.items as { id: string; customer: { id: string; verifiedProfessional: boolean } }[]).find((i) => i.customer.id === userId)!;
    const context = await t.http().get(`/api/v1/vendor/inquiries/${item.id}/context`).set(bearer(vendorToken)).expect(200);
    return { list: item.customer.verifiedProfessional, context: context.body.customer.verifiedProfessional as boolean };
  };

  /** What the admin reviewed: approve and reject send it back. */
  const reviewed = async (userId: string) =>
    (await t.http().get(`/api/v1/admin/professionals/${userId}`).set(bearer(admin)).expect(200)).body.updatedAt as string;
  /** The decision mail is sent fire-and-forget after the response: wait for it instead of assuming it is there. */
  const mailTo = async (email: string, subject: RegExp) => {
    for (let i = 0; i < 50; i++) {
      if (t.mail.sent.some((m) => m.to === email && subject.test(m.subject))) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };

  beforeAll(async () => {
    t = await createTestApp([{ token: PrivateStorageService, useValue: storage }]);
    admin = await adminToken(t);
  });

  afterAll(async () => {
    await t.prisma.$transaction([
      t.prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      t.prisma.$executeRaw`DELETE FROM admin_audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email = ANY(${emails}))`,
    ]);
    // The e2e super admin's audit rows about these users are removed by the global teardown.
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.close();
  });

  it('acceptance: a Pro user who is not verified gets Pro tools but no badge and no professional label for vendors', async () => {
    const vendor = await approvedVendor('acceptance');
    const pro = await customer('paid');
    await assignPlan(t, pro.token, 'user_pro_monthly');
    const body = await me(pro.token);
    expect(body.entitlements.plan.code).toBe('user_pro_monthly');
    expect(body.entitlements.proTools).toBe(true);
    expect(body.verifiedProfessional).toBe(false);

    await t.http().post('/api/v1/inquiries').set(bearer(pro.token)).send({ vendorId: vendor.id, body: 'Bir proje için fiyat alabilir miyim?' }).expect(201);
    expect(await inboxCustomer(vendor.token, pro.id)).toEqual({ list: false, context: false });

    // A pending application does not change that either.
    await apply(pro.token, { title: 'INTERIOR_DESIGNER', officeName: 'Atölye' }).expect(200);
    expect((await me(pro.token)).verifiedProfessional).toBe(false);
    expect(await inboxCustomer(vendor.token, pro.id)).toEqual({ list: false, context: false });

    // Free and Plus have no Pro tools; Studio has.
    const free = await customer('free');
    expect((await me(free.token)).entitlements.proTools).toBe(false);
    await assignPlan(t, free.token, 'user_plus_monthly');
    expect((await me(free.token)).entitlements.proTools).toBe(false);
    await assignPlan(t, free.token, 'user_studio_annual');
    expect((await me(free.token)).entitlements.proTools).toBe(true);
  });

  it('only customers apply; only admins with the users area review', async () => {
    const vendor = await registerVendor(t, `Pro ${stamp} role`);
    emails.push(vendor.email);
    await t.http().get('/api/v1/users/me/professional').set(bearer(vendor.accessToken)).expect(403);
    await apply(vendor.accessToken, { title: 'OTHER' }).expect(403);
    await t.http().put('/api/v1/users/me/professional').send({ title: 'OTHER' }).expect(401);

    const user = await customer('role');
    const id = randomUUID();
    for (const [method, path] of [
      ['get', '/api/v1/admin/professionals'],
      ['get', '/api/v1/admin/professionals/counts'],
      ['get', `/api/v1/admin/professionals/${id}`],
      ['post', `/api/v1/admin/professionals/${id}/approve`],
      ['post', `/api/v1/admin/professionals/${id}/reject`],
      ['post', `/api/v1/admin/professionals/${id}/revoke`],
    ] as const) {
      await t.http()[method](path).set(bearer(user.token)).send({}).expect(403);
    }

    const editor = await staff('CONTENT_EDITOR');
    await t.http().get('/api/v1/admin/professionals').set(bearer(editor)).expect(403);
    const analyst = await staff('ANALYST');
    await t.http().get('/api/v1/admin/professionals').set(bearer(analyst)).expect(200);
    const body = { updatedAt: new Date().toISOString() };
    await t.http().post(`/api/v1/admin/professionals/${id}/approve`).set(bearer(analyst)).send(body).expect(403);
    const moderator = await staff('MODERATOR');
    await t.http().post(`/api/v1/admin/professionals/${id}/approve`).set(bearer(moderator)).send(body).expect(404);
  });

  it('validates the application (KVKK minimum: short fields, https link, no unknown fields)', async () => {
    const u = await customer('validate');
    await apply(u.token, {}).expect(400);
    await apply(u.token, { title: 'CHAMBER_PRESIDENT' }).expect(400);
    await apply(u.token, { title: 'OTHER', websiteUrl: 'javascript:alert(1)' }).expect(400);
    await apply(u.token, { title: 'OTHER', websiteUrl: 'http://ornek.example' }).expect(400); // https only
    await apply(u.token, { title: 'OTHER', officeName: 'x'.repeat(121) }).expect(400);
    await apply(u.token, { title: 'OTHER', nationalId: '12345678901' }).expect(400);
    const none = await t.http().get('/api/v1/users/me/professional').set(bearer(u.token)).expect(200);
    expect(none.body).toEqual({ profile: null });
    // Blank optional fields are "not given".
    const ok = await apply(u.token, { title: 'ARCHITECT', officeName: '  ', city: ' Ankara ', websiteUrl: 'https://ornek.example' }).expect(200);
    expect(ok.body.profile).toMatchObject({ title: 'ARCHITECT', officeName: null, city: 'Ankara', status: 'PENDING', verified: false, editable: true, documentsEditable: true });
  });

  it('documents: pending only, PDF/JPG/PNG by content, at most 3; nothing to attach to before applying', async () => {
    const u = await customer('docs');
    await upload(u.token, PDF, 'oda-kaydi.pdf').expect(404);
    await apply(u.token, { title: 'INTERIOR_ARCHITECT', registrationNo: 'IMO-12345' }).expect(200);
    await upload(u.token, Buffer.from('not a pdf'), 'fake.pdf').expect(400);
    const first = await upload(u.token, PDF, 'oda-kaydi.pdf').expect(201);
    await upload(u.token, PNG, 'diploma.png').expect(201);
    await upload(u.token, PDF, 'portfolyo.pdf').expect(201);
    const over = await upload(u.token, PDF, 'fazla.pdf').expect(400);
    expect(over.body.code).toBe('DOCUMENTS_LIMIT');
    const own = (await t.http().get('/api/v1/users/me/professional').set(bearer(u.token)).expect(200)).body.profile;
    expect(own.documents.map((d: { name: string }) => d.name)).toEqual(['oda-kaydi.pdf', 'diploma.png', 'portfolyo.pdf']);
    expect(JSON.stringify(own)).not.toContain('professionals/'); // no storage keys leave the API
    const link = await t.http().get(`/api/v1/users/me/professional/documents/${first.body.id}/link`).set(bearer(u.token)).expect(200);
    expect(link.body.url).toContain('https://private.example.test/professionals/');
    await t.http().delete(`/api/v1/users/me/professional/documents/${first.body.id}`).set(bearer(u.token)).expect(204);
    expect(storage.deleted.some((k) => k.startsWith(`professionals/${u.id}/`))).toBe(true);

    // Another user cannot read or remove it.
    const other = await customer('docs-other');
    await apply(other.token, { title: 'OTHER' }).expect(200);
    const second = own.documents[1].id as string;
    await t.http().get(`/api/v1/users/me/professional/documents/${second}/link`).set(bearer(other.token)).expect(404);
    await t.http().delete(`/api/v1/users/me/professional/documents/${second}`).set(bearer(other.token)).expect(404);

    // Without the private bucket uploads are refused, never stored publicly.
    storage.enabled = false;
    try {
      const off = await upload(other.token, PDF, 'a.pdf').expect(503);
      expect(off.body.code).toBe('PRIVATE_STORAGE_OFF');
    } finally {
      storage.enabled = true;
    }
  });

  it('reject → re-apply → approve → revoke → withdraw, with badge, audit, mail and KVKK clean-up', async () => {
    const vendor = await approvedVendor('flow');
    const u = await customer('flow');
    await t.http().post('/api/v1/inquiries').set(bearer(u.token)).send({ vendorId: vendor.id, body: 'Merhaba, bir proje için yazıyorum.' }).expect(201);
    await apply(u.token, { title: 'INTERIOR_ARCHITECT', officeName: `Ofis ${stamp}`, city: 'İzmir', registrationNo: 'IMO-777' }).expect(200);
    await upload(u.token, PDF, 'oda.pdf').expect(201);

    // The queue: oldest first, masked e-mail, document count, searchable by office name.
    const queue = await t.http().get('/api/v1/admin/professionals').query({ q: `Ofis ${stamp}` }).set(bearer(admin)).expect(200);
    expect(queue.body.items).toHaveLength(1);
    expect(queue.body.items[0]).toMatchObject({ userId: u.id, status: 'PENDING', documentCount: 1, title: 'INTERIOR_ARCHITECT' });
    expect(queue.body.items[0].email).not.toBe(u.email);
    const counts = await t.http().get('/api/v1/admin/professionals/counts').set(bearer(admin)).expect(200);
    expect(counts.body.PENDING).toBeGreaterThanOrEqual(1);
    const detail = (await t.http().get(`/api/v1/admin/professionals/${u.id}`).set(bearer(admin)).expect(200)).body;
    expect(detail).toMatchObject({ registrationNo: 'IMO-777', status: 'PENDING' });
    await t.http().get(`/api/v1/admin/professionals/${u.id}/documents/${detail.documents[0].id}/link`).set(bearer(admin)).expect(200);
    // KVKK minimum: a read-only role sees the application but cannot open the proof files.
    const analyst = await staff('ANALYST');
    await t.http().get(`/api/v1/admin/professionals/${u.id}`).set(bearer(analyst)).expect(200);
    await t.http().get(`/api/v1/admin/professionals/${u.id}/documents/${detail.documents[0].id}/link`).set(bearer(analyst)).expect(403);

    // A decision on data the applicant changed after the admin opened it is refused.
    const stale = detail.updatedAt as string;
    await apply(u.token, { title: 'INTERIOR_ARCHITECT', officeName: `Ofis ${stamp}`, city: 'İzmir', registrationNo: 'IMO-999' }).expect(200);
    const changed = await t.http().post(`/api/v1/admin/professionals/${u.id}/approve`).set(bearer(admin)).send({ updatedAt: stale }).expect(409);
    expect(changed.body.code).toBe('PROFESSIONAL_CHANGED');
    await t.http().post(`/api/v1/admin/professionals/${u.id}/approve`).set(bearer(admin)).send({}).expect(400); // updatedAt is required

    // Reject needs a reason shown to the applicant; documents and the registration number go.
    await t.http().post(`/api/v1/admin/professionals/${u.id}/reject`).set(bearer(admin)).send({ updatedAt: await reviewed(u.id) }).expect(400);
    const keysBefore = [...storage.objects.keys()].filter((k) => k.startsWith(`professionals/${u.id}/`));
    expect(keysBefore).toHaveLength(1);
    await t.http().post(`/api/v1/admin/professionals/${u.id}/reject`).set(bearer(admin)).send({ reason: 'Oda kaydı okunamıyor', reasonCode: 'DOCUMENTS_INVALID', updatedAt: await reviewed(u.id) }).expect(201);
    let own = (await t.http().get('/api/v1/users/me/professional').set(bearer(u.token)).expect(200)).body.profile;
    expect(own).toMatchObject({ status: 'REJECTED', verified: false, decisionReason: 'Oda kaydı okunamıyor', registrationNo: null, documents: [], editable: true, documentsEditable: true });
    expect(storage.objects.has(keysBefore[0]!)).toBe(false);
    // Smoke B2: the missing proof is added while still rejected, then the user re-applies; the file goes with the application.
    await upload(u.token, PDF, 'yeni.pdf').expect(201);
    expect((await me(u.token)).verifiedProfessional).toBe(false);

    // Re-apply: back to PENDING, the old decision cleared, the new document kept.
    own = (await apply(u.token, { title: 'INTERIOR_ARCHITECT', officeName: `Ofis ${stamp}`, registrationNo: 'IMO-778' }).expect(200)).body.profile;
    expect(own).toMatchObject({ status: 'PENDING', decisionReason: null, decidedAt: null, registrationNo: 'IMO-778' });
    expect(own.documents.map((d: { name: string }) => d.name)).toEqual(['yeni.pdf']);
    const queued = (await t.http().get('/api/v1/admin/professionals').query({ q: `Ofis ${stamp}` }).set(bearer(admin)).expect(200)).body.items[0];
    expect(queued).toMatchObject({ documentCount: 1, emailVerified: true });

    // Two admins decide at once: exactly one wins.
    const seen = await reviewed(u.id);
    const race = (await Promise.all([
      t.http().post(`/api/v1/admin/professionals/${u.id}/approve`).set(bearer(admin)).send({ note: 'Oda kaydı doğrulandı', updatedAt: seen }),
      t.http().post(`/api/v1/admin/professionals/${u.id}/reject`).set(bearer(admin)).send({ reason: 'Yarış', updatedAt: seen }),
    ])).map((r) => r.status).sort();
    expect(race).toEqual([201, 409]);
    const status = (await t.prisma.professionalProfile.findUniqueOrThrow({ where: { userId: u.id } })).status;
    if (status !== 'APPROVED') {
      // The reject won the race: re-apply and approve, so the rest of the flow runs on a verified profile.
      await apply(u.token, { title: 'INTERIOR_ARCHITECT', officeName: `Ofis ${stamp}`, registrationNo: 'IMO-778' }).expect(200);
      await t.http().post(`/api/v1/admin/professionals/${u.id}/approve`).set(bearer(admin)).send({ note: 'Oda kaydı doğrulandı', updatedAt: await reviewed(u.id) }).expect(201);
    }

    // Approved: the badge shows on /me and to the vendor; documents are deleted, the registration number kept.
    expect((await me(u.token)).verifiedProfessional).toBe(true);
    expect(await inboxCustomer(vendor.token, u.id)).toEqual({ list: true, context: true });
    own = (await t.http().get('/api/v1/users/me/professional').set(bearer(u.token)).expect(200)).body.profile;
    expect(own).toMatchObject({ status: 'APPROVED', verified: true, documents: [], registrationNo: 'IMO-778', decisionReason: null, editable: false });
    expect([...storage.objects.keys()].filter((k) => k.startsWith(`professionals/${u.id}/`))).toEqual([]);
    expect(await mailTo(u.email, /doğrulandı/)).toBe(true);
    // What was verified does not change silently, and a decision is not taken twice.
    expect((await apply(u.token, { title: 'OTHER' }).expect(409)).body.code).toBe('PROFESSIONAL_APPROVED');
    expect((await upload(u.token, PDF, 'sonra.pdf').expect(409)).body.code).toBe('PROFESSIONAL_DOCUMENTS_LOCKED');
    expect((await t.http().post(`/api/v1/admin/professionals/${u.id}/approve`).set(bearer(admin)).send({ updatedAt: await reviewed(u.id) }).expect(409)).body.code).toBe('PROFESSIONAL_TRANSITION');
    // A plan change never touches the verification.
    await assignPlan(t, u.token, 'user_free');
    expect((await me(u.token)).verifiedProfessional).toBe(true);

    // A suspension in force hides the badge from vendors; an expired one does not.
    await t.prisma.user.update({ where: { id: u.id }, data: { status: 'SUSPENDED', suspendedUntil: new Date(Date.now() + 86_400_000) } });
    expect(await inboxCustomer(vendor.token, u.id)).toEqual({ list: false, context: false });
    await t.prisma.user.update({ where: { id: u.id }, data: { suspendedUntil: new Date(Date.now() - 1000) } });
    expect(await inboxCustomer(vendor.token, u.id)).toEqual({ list: true, context: true });
    await t.prisma.user.update({ where: { id: u.id }, data: { status: 'ACTIVE', suspendedUntil: null } });

    // Revoke: the badge goes at once.
    await t.http().post(`/api/v1/admin/professionals/${u.id}/revoke`).set(bearer(admin)).send({}).expect(400);
    await t.http().post(`/api/v1/admin/professionals/${u.id}/revoke`).set(bearer(admin)).send({ reason: 'Oda kaydı düşmüş' }).expect(201);
    expect((await me(u.token)).verifiedProfessional).toBe(false);
    expect(await inboxCustomer(vendor.token, u.id)).toEqual({ list: false, context: false });
    own = (await t.http().get('/api/v1/users/me/professional').set(bearer(u.token)).expect(200)).body.profile;
    expect(own).toMatchObject({ status: 'REVOKED', decisionReason: 'Oda kaydı düşmüş', registrationNo: null });

    // Every decision is in the audit log, with the history on the detail.
    const history = (await t.http().get(`/api/v1/admin/professionals/${u.id}`).set(bearer(admin)).expect(200)).body.history as { action: string }[];
    const actions = history.map((h) => h.action);
    for (const a of ['professional.document_view', 'professional.reject', 'professional.approve', 'professional.revoke']) expect(actions).toContain(a);

    // Withdraw removes everything.
    await t.http().delete('/api/v1/users/me/professional').set(bearer(u.token)).expect(204);
    expect((await t.http().get('/api/v1/users/me/professional').set(bearer(u.token)).expect(200)).body).toEqual({ profile: null });
    await t.http().delete('/api/v1/users/me/professional').set(bearer(u.token)).expect(404);
    expect(await t.prisma.professionalProfile.count({ where: { userId: u.id } })).toBe(0);
  });

  it('two first submissions at once create one profile (no 500)', async () => {
    const u = await customer('double');
    const statuses = (await Promise.all([apply(u.token, { title: 'OTHER' }), apply(u.token, { title: 'ARCHITECT' })])).map((r) => r.status);
    expect(statuses).toEqual([200, 200]);
    expect(await t.prisma.professionalProfile.count({ where: { userId: u.id } })).toBe(1);
  });

  it('smoke B3: an unverified e-mail can neither apply nor be approved, and never shows the badge', async () => {
    const unverified = await customer('unverified', { verified: false });
    expect((await apply(unverified.token, { title: 'OTHER' }).expect(403)).body.code).toBe('EMAIL_NOT_VERIFIED');

    // A pending application whose e-mail is no longer verified (e.g. applied before the rule): visible, not approvable.
    const u = await customer('lost-verify');
    await apply(u.token, { title: 'INTERIOR_DESIGNER', officeName: `Doğrulama ${stamp}` }).expect(200);
    await t.prisma.user.update({ where: { id: u.id }, data: { emailVerified: false } });
    const row = (await t.http().get('/api/v1/admin/professionals').query({ q: `Doğrulama ${stamp}` }).set(bearer(admin)).expect(200)).body.items[0];
    expect(row).toMatchObject({ userId: u.id, emailVerified: false });
    expect((await t.http().get(`/api/v1/admin/professionals/${u.id}`).set(bearer(admin)).expect(200)).body.emailVerified).toBe(false);
    const refused = await t.http().post(`/api/v1/admin/professionals/${u.id}/approve`).set(bearer(admin)).send({ updatedAt: await reviewed(u.id) }).expect(409);
    expect(refused.body.code).toBe('PROFESSIONAL_EMAIL_UNVERIFIED');
    // Rejecting stays possible.
    await t.http().post(`/api/v1/admin/professionals/${u.id}/reject`).set(bearer(admin)).send({ reason: 'E-posta doğrulanmadı', updatedAt: await reviewed(u.id) }).expect(201);

    // An approved profile loses the badge while the e-mail is unverified.
    const v = await customer('verified-then-not');
    await apply(v.token, { title: 'OTHER' }).expect(200);
    await t.http().post(`/api/v1/admin/professionals/${v.id}/approve`).set(bearer(admin)).send({ updatedAt: await reviewed(v.id) }).expect(201);
    expect((await me(v.token)).verifiedProfessional).toBe(true);
    await t.prisma.user.update({ where: { id: v.id }, data: { emailVerified: false } });
    expect((await me(v.token)).verifiedProfessional).toBe(false);
  });

  it('smoke B4: a decision on a withdrawn application answers PROFESSIONAL_NOT_FOUND', async () => {
    const u = await customer('withdrawn-decision');
    await apply(u.token, { title: 'OTHER' }).expect(200);
    const seen = await reviewed(u.id);
    await t.http().delete('/api/v1/users/me/professional').set(bearer(u.token)).expect(204);
    const gone = await t.http().post(`/api/v1/admin/professionals/${u.id}/approve`).set(bearer(admin)).send({ updatedAt: seen }).expect(404);
    expect(gone.body.code).toBe('PROFESSIONAL_NOT_FOUND');
    expect((await t.http().post(`/api/v1/admin/professionals/${u.id}/reject`).set(bearer(admin)).send({ reason: 'Geç kaldı', updatedAt: seen }).expect(404)).body.code).toBe('PROFESSIONAL_NOT_FOUND');
  });

  it('admin search is Turkish-aware: ÇINAR finds Çınar, IĞDIR finds Iğdır', async () => {
    const tag = stamp.slice(-6);
    const u = await customer('turkish', { name: `Çınar Yılmaz ${tag}` });
    await apply(u.token, { title: 'ARCHITECT', officeName: `Iğdır Mimarlık ${tag}` }).expect(200);
    for (const q of [`ÇINAR YILMAZ ${tag}`, `çınar yılmaz ${tag}`, `IĞDIR MİMARLIK ${tag}`, `ığdır ${tag}`.replace(` ${tag}`, ''), `iğdir mimarlik ${tag}`]) {
      const items = (await t.http().get('/api/v1/admin/professionals').query({ q }).set(bearer(admin)).expect(200)).body.items as { userId: string }[];
      expect(items.map((i) => i.userId), q).toContain(u.id);
    }
    // LIKE wildcards are literal.
    expect((await t.http().get('/api/v1/admin/professionals').query({ q: '%_%' }).set(bearer(admin)).expect(200)).body.items).toEqual([]);
  });

  it('a withdrawn pending application takes its documents with it', async () => {
    const u = await customer('withdraw');
    await apply(u.token, { title: 'INTERIOR_DESIGNER' }).expect(200);
    await upload(u.token, PDF, 'a.pdf').expect(201);
    const key = [...storage.objects.keys()].find((k) => k.startsWith(`professionals/${u.id}/`))!;
    await t.http().delete('/api/v1/users/me/professional').set(bearer(u.token)).expect(204);
    expect(storage.objects.has(key)).toBe(false);
    expect(await t.prisma.professionalDocument.count({ where: { userId: u.id } })).toBe(0);
  });
});
