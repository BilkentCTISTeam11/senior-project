import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newVendorFileKey } from '../src/storage/vendor-files';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// Registers more vendors than the registration throttle (5/min) allows; the config is read at import time.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');

/**
 * Faz 2 — vendor management (A01–A05, A25, A27). The applicant side of the documents (V02) is in vendor-documents.e2e.
 */
describe('admin vendor management', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('avm');
  const userEmails: string[] = [];
  const vendorIds: string[] = [];
  let categoryId: string;

  async function vendor(label: string, approve = false) {
    const v = await registerVendor(t, `Vendor Mgmt ${stamp} ${label}`);
    userEmails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    if (approve) await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id: me.body.id as string, email: v.email, password: v.password, token: approve ? await loginAs(t, v.email, v.password) : v.accessToken };
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    categoryId = (await t.prisma.category.create({ data: { name: `Vendor Mgmt ${stamp}`, slug: `vendor-mgmt-${stamp}`, depth: 2 } })).id;
  });

  afterAll(async () => {
    await t.prisma.$transaction([
      t.prisma.$executeRawUnsafe(`SET LOCAL keyif.audit_maintenance = 'on'`),
      t.prisma.adminAuditLog.deleteMany({ where: { targetId: { in: vendorIds } } }),
    ]);
    await t.prisma.adminNote.deleteMany({ where: { targetId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { email: { in: userEmails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('new routes are admin-only (anonymous 401, end user 403, vendor 403)', async () => {
    const v = await vendor('guard');
    const user = await registerUser(t);
    userEmails.push(user.email);
    const gets = ['/api/v1/admin/vendors/counts', '/api/v1/admin/vendors/export.csv', '/api/v1/admin/vendors/next', `/api/v1/admin/vendors/${v.id}/overview`];
    for (const path of gets) {
      await t.http().get(path).expect(401);
      await t.http().get(path).set(bearer(user.accessToken)).expect(403);
      await t.http().get(path).set(bearer(v.token)).expect(403);
    }
    await t.http().patch(`/api/v1/admin/vendors/${v.id}/checklist`).set(bearer(v.token)).send({ item: 'tax', checked: true }).expect(403);
    await t.http().post(`/api/v1/admin/vendors/${v.id}/notes`).set(bearer(v.token)).send({ body: 'x' }).expect(403);
    await t.http().post(`/api/v1/admin/vendors/${v.id}/request-documents`).set(bearer(v.token)).send({ note: 'Belge' }).expect(403);
  });

  describe('lists (A01/A03/A04)', () => {
    it('counts follow the statuses', async () => {
      const before = (await t.http().get('/api/v1/admin/vendors/counts').set(bearer(admin)).expect(200)).body;
      const v = await vendor('count');
      const mid = (await t.http().get('/api/v1/admin/vendors/counts').set(bearer(admin)).expect(200)).body;
      expect(mid.PENDING).toBe(before.PENDING + 1);
      await t.http().post(`/api/v1/admin/vendors/${v.id}/reject`).set(bearer(admin)).send({ reason: 'Eksik belge' }).expect(201);
      const after = (await t.http().get('/api/v1/admin/vendors/counts').set(bearer(admin)).expect(200)).body;
      expect(after).toMatchObject({ PENDING: before.PENDING, REJECTED: before.REJECTED + 1 });
    });

    it('filters by several statuses, decision date and activity, and sorts by decision', async () => {
      const suspended = await vendor('suspended', true);
      await t.http().post(`/api/v1/admin/vendors/${suspended.id}/suspend`).set(bearer(admin)).send({ reason: 'Şikâyet' }).expect(201);
      const rejected = await vendor('rejected');
      await t.http().post(`/api/v1/admin/vendors/${rejected.id}/reject`).set(bearer(admin)).send({ reason: 'Bilgi uyuşmuyor' }).expect(201);

      const decided = await t.http().get('/api/v1/admin/vendors').query({ q: stamp, status: 'REJECTED,SUSPENDED', sort: 'decided' }).set(bearer(admin)).expect(200);
      expect(decided.body.items[0].id).toBe(rejected.id); // decided last
      expect(decided.body.items.every((v: { status: string }) => ['REJECTED', 'SUSPENDED'].includes(v.status))).toBe(true);

      const future = new Date(Date.now() + 86_400_000).toISOString();
      const none = await t.http().get('/api/v1/admin/vendors').query({ q: stamp, decidedSince: future }).set(bearer(admin)).expect(200);
      expect(none.body.total).toBe(0);

      // Everything this suite created changed just now, so it is "active"; none of it is idle.
      const idle = await t.http().get('/api/v1/admin/vendors').query({ q: stamp, activity: 'idle' }).set(bearer(admin)).expect(200);
      expect(idle.body.total).toBe(0);
      const active = await t.http().get('/api/v1/admin/vendors').query({ q: stamp, activity: 'active' }).set(bearer(admin)).expect(200);
      expect(active.body.total).toBeGreaterThan(1);
      expect(active.body.items[0].lastActivityAt).toBeTruthy();

      await t.http().get('/api/v1/admin/vendors').query({ status: 'NOPE' }).set(bearer(admin)).expect(400);
    });

    it('exports the filtered list as CSV with a BOM and without phone numbers', async () => {
      const csv = await t
        .http()
        .get('/api/v1/admin/vendors/export.csv')
        .query({ q: stamp })
        .set(bearer(admin))
        .buffer(true)
        .parse((res, done) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (text += chunk));
          res.on('end', () => done(null, text));
        })
        .expect(200);
      const text = csv.body as string;
      expect(text.startsWith('﻿')).toBe(true);
      const lines = text.trim().split('\r\n');
      const total = (await t.http().get('/api/v1/admin/vendors').query({ q: stamp }).set(bearer(admin))).body.total;
      expect(lines).toHaveLength(total + 1);
      expect(lines[0]).not.toContain('phone');
      expect(text).toContain(stamp);
    });

    it('"next" walks the pending queue oldest first', async () => {
      const a = await vendor('next-a');
      const b = await vendor('next-b');
      const afterA = await t.http().get('/api/v1/admin/vendors/next').query({ after: a.id }).set(bearer(admin)).expect(200);
      expect(afterA.body.id).toBe(b.id);
      const afterB = await t.http().get('/api/v1/admin/vendors/next').query({ after: b.id }).set(bearer(admin)).expect(200);
      expect(afterB.body.id).toBeNull();
    });
  });

  describe('application review (A02/A27)', () => {
    it('"Belge iste" is stored for V02 and e-mailed; only pending applications', async () => {
      const v = await vendor('request');
      const sentBefore = t.mail.sent.length;
      await t.http().post(`/api/v1/admin/vendors/${v.id}/request-documents`).set(bearer(admin)).send({ note: 'x' }).expect(400);
      await t
        .http()
        .post(`/api/v1/admin/vendors/${v.id}/request-documents`)
        .set(bearer(admin))
        .send({ note: 'Güncel vergi levhasını yükleyin.', reasonCode: 'DOCUMENTS_INVALID' })
        .expect(201);
      const stored = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: v.id } });
      expect(stored.documentsRequestNote).toBe('Güncel vergi levhasını yükleyin.');
      expect(stored.documentsRequestedAt).toBeTruthy();
      const mail = t.mail.sent.slice(sentBefore).find((m) => m.to === v.email);
      expect(mail?.text).toContain('Güncel vergi levhasını yükleyin.');
      const audit = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { targetId: v.id, action: 'vendor.request_documents' } });
      expect(audit.reasonCode).toBe('DOCUMENTS_INVALID');

      await t.http().post(`/api/v1/admin/vendors/${v.id}/approve`).set(bearer(admin)).send({}).expect(201);
      const late = await t.http().post(`/api/v1/admin/vendors/${v.id}/request-documents`).set(bearer(admin)).send({ note: 'Geç kaldı' }).expect(409);
      expect(late.body.code).toBe('VENDOR_TRANSITION');
    });

    it('document links are issued per request, scoped to the vendor and logged', async () => {
      const v = await vendor('doc-link');
      const other = await vendor('doc-link-other');
      const key = newVendorFileKey(v.id, 'documents', 'pdf');
      const doc = await t.prisma.vendorDocument.create({
        data: { vendorId: v.id, kind: 'TAX_CERTIFICATE', key, name: 'vergi_levhası.pdf', size: pdf.length, contentType: 'application/pdf', uploadedById: v.id },
      });
      const detail = await t.http().get(`/api/v1/admin/vendors/${v.id}`).set(bearer(admin)).expect(200);
      expect(detail.body.planAssignmentAllowed).toBe(true);
      expect(detail.body.documents).toHaveLength(1);
      expect(JSON.stringify(detail.body.documents)).not.toMatch(/"(url|key)"/);
      const link = await t.http().get(`/api/v1/admin/vendors/${v.id}/documents/${doc.id}/link`).set(bearer(admin)).expect(200);
      expect(link.body).toMatchObject({ name: 'vergi_levhası.pdf', contentType: 'application/pdf' });
      expect(link.body.url).toContain('X-Amz-Expires=300');
      await t.http().get(`/api/v1/admin/vendors/${other.id}/documents/${doc.id}/link`).set(bearer(admin)).expect(404);
      expect(await t.prisma.adminAuditLog.count({ where: { targetId: v.id, action: 'vendor.document_view' } })).toBe(1);
      await t.prisma.vendorDocument.create({ data: { vendorId: v.id, kind: 'OTHER', key: `x-${stamp}`, name: 'a.exe', size: 10, contentType: 'application/x-msdownload', uploadedById: v.id } }).then(
        () => { throw new Error('content type check missing'); },
        (err: Error) => expect(err.message).toMatch(/content_type_check/),
      );
    });

    it('checklist ticks do not overwrite each other; internal notes stay with the admins', async () => {
      const v = await vendor('checklist');
      const items = ['contact', 'tax', 'location', 'catalog'];
      await Promise.all(
        items.map((item) => t.http().patch(`/api/v1/admin/vendors/${v.id}/checklist`).set(bearer(admin)).send({ item, checked: true }).expect(200)),
      );
      await t.http().patch(`/api/v1/admin/vendors/${v.id}/checklist`).set(bearer(admin)).send({ item: 'catalog', checked: false }).expect(200);
      await t.http().patch(`/api/v1/admin/vendors/${v.id}/checklist`).set(bearer(admin)).send({ item: 'other', checked: true }).expect(400);

      await t.http().post(`/api/v1/admin/vendors/${v.id}/notes`).set(bearer(admin)).send({ body: '' }).expect(400);
      const note = await t.http().post(`/api/v1/admin/vendors/${v.id}/notes`).set(bearer(admin)).send({ body: `Vergi dairesi teyit edildi ${stamp}` }).expect(201);
      expect(note.body.author.name).toBeTruthy();

      const detail = await t.http().get(`/api/v1/admin/vendors/${v.id}`).set(bearer(admin)).expect(200);
      expect(detail.body.reviewChecklist).toMatchObject({ contact: { checked: true }, tax: { checked: true }, location: { checked: true }, catalog: { checked: false } });
      expect(detail.body.notes[0].body).toContain(stamp);
      expect(detail.body.user.email).toBe(v.email);

      const own = await t.http().get('/api/v1/vendor/me').set(bearer(v.token)).expect(200);
      expect(JSON.stringify(own.body)).not.toContain('Vergi dairesi teyit edildi'); // notes never reach the vendor
    });
  });

  describe('vendor detail and account health (A25)', () => {
    it('reports products, quotas, replies, violations and recent activity', async () => {
      const v = await vendor('overview', true);
      await t.prisma.product.create({
        data: { vendorId: v.id, categoryId, name: `Masa ${stamp}`, slug: `masa-${stamp}`, price: 1000, width: 1, depth: 1, height: 1, status: 'ACTIVE' },
      });
      const customer = await registerUser(t);
      userEmails.push(customer.email);
      const customerRow = await t.prisma.user.findUniqueOrThrow({ where: { email: customer.email } });
      const owner = await t.prisma.user.findUniqueOrThrow({ where: { email: v.email } });
      const thread = await t.prisma.inquiryThread.create({ data: { userId: customerRow.id, vendorId: v.id } });
      const asked = new Date(Date.now() - 2 * 3_600_000);
      await t.prisma.message.create({ data: { threadId: thread.id, senderId: customerRow.id, body: 'Merhaba', sentAt: asked } });
      await t.prisma.message.create({ data: { threadId: thread.id, senderId: owner.id, body: 'Merhaba, buyurun', sentAt: new Date(asked.getTime() + 90 * 60_000) } });

      const res = await t.http().get(`/api/v1/admin/vendors/${v.id}/overview`).set(bearer(admin)).expect(200);
      expect(res.body.stats).toMatchObject({ activeProducts: 1, openInquiries: 1, averageReplyMinutes: 90, repliedThreads: 1 });
      expect(res.body.quotas.map((q: { key: string }) => q.key)).toEqual(['products', 'ai', 'models', 'visualSearch']);
      expect(res.body.quotas.find((q: { key: string }) => q.key === 'ai').used).toBe(0);
      expect(res.body.health).toBe('GOOD');
      const kinds = res.body.activity.map((a: { kind: string }) => a.kind);
      expect(kinds).toEqual(expect.arrayContaining(['vendor.approve', 'product_created']));
      expect(res.body.locations).toHaveLength(1);

      await t.http().post(`/api/v1/admin/vendors/${v.id}/suspend`).set(bearer(admin)).send({ reason: 'Politika' }).expect(201);
      const risky = await t.http().get(`/api/v1/admin/vendors/${v.id}/overview`).set(bearer(admin)).expect(200);
      expect(risky.body).toMatchObject({ health: 'RISK', healthReasons: expect.arrayContaining(['SUSPENDED']) });
      await t.http().get(`/api/v1/admin/vendors/${randomUUID()}/overview`).set(bearer(admin)).expect(404);
    });
  });
});
