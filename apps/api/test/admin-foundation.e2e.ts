import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// This suite registers a dozen throw-away vendors; the registration throttle (5/min) is not what it tests.
// The config is read when AppModule is imported, so the switch is set before the imports run.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * Admin foundation (Faz 1): every admin route is ADMIN-only and checks the account live; decisions claim their
 * record atomically (two concurrent decisions → one wins, the other 409) and leave an append-only audit record;
 * lists are paged in SQL.
 */
describe('admin foundation', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('adm');
  const userEmails: string[] = [];
  const auditTargets: string[] = [];
  let categoryId: string;

  const LISTS = [
    '/api/v1/admin/vendors',
    '/api/v1/admin/vendor-appeals',
    '/api/v1/admin/assets',
    '/api/v1/admin/model-requests',
    '/api/v1/admin/campaigns',
    '/api/v1/admin/reviews/replies',
    '/api/v1/admin/reviews/reports',
    '/api/v1/admin/audit-log',
    '/api/v1/admin/audit-log/export.csv',
  ];
  const id = randomUUID();
  const DECISIONS = [
    `/api/v1/admin/vendors/${id}/approve`,
    `/api/v1/admin/vendors/${id}/reject`,
    `/api/v1/admin/vendors/${id}/suspend`,
    `/api/v1/admin/vendors/${id}/reinstate`,
    `/api/v1/admin/vendors/${id}/reopen`,
    `/api/v1/admin/vendor-appeals/${id}/review`,
    `/api/v1/admin/vendor-appeals/${id}/accept`,
    `/api/v1/admin/vendor-appeals/${id}/reject`,
    `/api/v1/admin/assets/${id}/approve`,
    `/api/v1/admin/assets/${id}/reject`,
    `/api/v1/admin/model-requests/${id}/status`,
    `/api/v1/admin/campaigns/${id}/approve`,
    `/api/v1/admin/campaigns/${id}/reject`,
    `/api/v1/admin/reviews/replies/${id}/approve`,
    `/api/v1/admin/reviews/replies/${id}/reject`,
    `/api/v1/admin/reviews/reports/${id}/uphold`,
    `/api/v1/admin/reviews/reports/${id}/dismiss`,
  ];

  /** A vendor registered by this suite, optionally approved; returns its profile id. */
  async function vendor(label: string, approve = true): Promise<{ id: string; email: string; password: string }> {
    const v = await registerVendor(t, `Admin Test ${stamp} ${label}`);
    userEmails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    auditTargets.push(me.body.id);
    if (approve) await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id: me.body.id as string, email: v.email, password: v.password };
  }

  async function product(vendorId: string, label: string): Promise<string> {
    const p = await t.prisma.product.create({
      data: { vendorId, categoryId, name: `Ürün ${label} ${stamp}`, slug: `urun-${label}-${stamp}`.toLowerCase(), price: 1000, width: 1, depth: 1, height: 1, status: 'ACTIVE' },
    });
    return p.id;
  }

  /** Fires the same decision twice at once: exactly one wins. */
  async function race(path: string, body: object = {}): Promise<number[]> {
    const results = await Promise.all([
      t.http().post(path).set(bearer(admin)).send(body),
      t.http().post(path).set(bearer(admin)).send(body),
    ]);
    return results.map((r) => r.status).sort();
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const category = await t.prisma.category.create({ data: { name: `Admin Leaf ${stamp}`, slug: `admin-leaf-${stamp}`, depth: 2 } });
    categoryId = category.id;
  });

  afterAll(async () => {
    // The audit log is append-only; the maintenance switch lets the suite remove only its own throw-away records.
    await t.prisma.$transaction([
      t.prisma.$executeRawUnsafe(`SET LOCAL keyif.audit_maintenance = 'on'`),
      t.prisma.adminAuditLog.deleteMany({ where: { OR: [{ targetId: { in: auditTargets } }, { targetLabel: { contains: stamp } }] } }),
    ]);
    await t.prisma.user.deleteMany({ where: { email: { in: userEmails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  describe('access', () => {
    it('anonymous callers get 401 on every admin route', async () => {
      for (const path of LISTS) await t.http().get(path).expect(401);
      for (const path of DECISIONS) await t.http().post(path).send({}).expect(401);
    });

    it('end users and vendors get 403 on every admin route', async () => {
      const user = await registerUser(t);
      userEmails.push(user.email);
      const v = await vendor('access');
      const vendorToken = await loginAs(t, v.email, v.password);
      for (const token of [user.accessToken, vendorToken]) {
        for (const path of LISTS) {
          const res = await t.http().get(path).set(bearer(token)).expect(403);
          expect(res.body.code).toBe('ROLE_FORBIDDEN');
        }
        for (const path of DECISIONS) await t.http().post(path).set(bearer(token)).send({}).expect(403);
      }
    });

    it('admins can read every list', async () => {
      for (const path of LISTS) await t.http().get(path).set(bearer(admin)).expect(200);
    });

    it('admin accounts have no customer side: customer routes refuse them, public catalog stays open', async () => {
      const customerCalls: [string, string][] = [
        ['get', '/api/v1/rooms'],
        ['post', '/api/v1/rooms/rect'],
        ['get', '/api/v1/designs'],
        ['get', '/api/v1/favorites'],
        ['get', '/api/v1/inquiries'],
        ['post', '/api/v1/inquiries'],
        ['post', '/api/v1/users/me/plan'],
      ];
      for (const [method, path] of customerCalls) {
        const req = method === 'get' ? t.http().get(path) : t.http().post(path);
        const res = await req.set(bearer(admin)).send({});
        expect(res.status, `${method.toUpperCase()} ${path}`).toBe(403);
        expect(res.body.code).toBe('ROLE_FORBIDDEN');
      }
      await t.http().get('/api/v1/products').set(bearer(admin)).expect(200);
      await t.http().get('/api/v1/rooms/templates').set(bearer(admin)).expect(200);
      // Reading the account does not subscribe the admin to an end-user plan.
      const me = await t.http().get('/api/v1/users/me').set(bearer(admin)).expect(200);
      expect(await t.prisma.userSubscription.count({ where: { userId: me.body.id } })).toBe(0);
    });

    it('admin rights are read live: a demoted admin is refused with the same token', async () => {
      const staff = await registerUser(t);
      userEmails.push(staff.email);
      const promoted = await t.prisma.user.update({ where: { email: staff.email }, data: { role: 'ADMIN' } });
      await t.prisma.adminMember.create({ data: { userId: promoted.id, role: 'VENDOR_OPS' } });
      const token = await loginAs(t, staff.email, staff.password);
      await t.http().get('/api/v1/admin/vendors').set(bearer(token)).expect(200);

      await t.prisma.user.update({ where: { email: staff.email }, data: { role: 'END_USER' } });
      await t.http().get('/api/v1/admin/vendors').set(bearer(token)).expect(403);

      // A deleted account is no session at all (the bearer guard reads the account on every request).
      await t.prisma.user.update({ where: { email: staff.email }, data: { role: 'ADMIN', deletedAt: new Date() } });
      await t.http().get('/api/v1/admin/vendors').set(bearer(token)).expect(401);
    });
  });

  describe('paging', () => {
    it('lists page in SQL with total and hasMore, and refuse pages over 200', async () => {
      await vendor('page-1', false);
      await vendor('page-2', false);
      const first = await t.http().get('/api/v1/admin/vendors').query({ q: stamp, status: 'PENDING', limit: 1 }).set(bearer(admin)).expect(200);
      expect(first.body).toMatchObject({ total: 2, limit: 1, offset: 0, hasMore: true });
      expect(first.body.items).toHaveLength(1);
      const second = await t.http().get('/api/v1/admin/vendors').query({ q: stamp, status: 'PENDING', limit: 1, offset: 1 }).set(bearer(admin)).expect(200);
      expect(second.body.hasMore).toBe(false);
      expect(second.body.items[0].id).not.toBe(first.body.items[0].id);

      for (const path of LISTS.filter((p) => !p.endsWith('.csv'))) {
        const tooBig = await t.http().get(path).query({ limit: 500 }).set(bearer(admin)).expect(400);
        expect(tooBig.body.code).toBe('VALIDATION_FAILED');
      }
    });
  });

  describe('vendor decisions', () => {
    it('two concurrent approvals: one wins, the other answers 409', async () => {
      const v = await vendor('race-approve', false);
      expect(await race(`/api/v1/admin/vendors/${v.id}/approve`)).toEqual([201, 409]);
      const row = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: v.id } });
      expect(row.status).toBe('APPROVED');
      const audit = await t.prisma.adminAuditLog.findMany({ where: { targetId: v.id, action: 'vendor.approve' } });
      expect(audit).toHaveLength(1);
    });

    it('two concurrent suspensions: one wins', async () => {
      const v = await vendor('race-suspend');
      expect(await race(`/api/v1/admin/vendors/${v.id}/suspend`, { reason: 'Politika ihlali', reasonCode: 'POLICY_VIOLATION' })).toEqual([201, 409]);
    });

    it('only listed transitions are allowed; reinstate and reopen need a reason', async () => {
      const v = await vendor('transitions', false);
      const path = (action: string) => `/api/v1/admin/vendors/${v.id}/${action}`;
      const wrong = await t.http().post(path('suspend')).set(bearer(admin)).send({ reason: 'Henüz onaylı değil' }).expect(409);
      expect(wrong.body.code).toBe('VENDOR_TRANSITION');
      await t.http().post(path('reject')).set(bearer(admin)).send({ reason: 'Belge eksik', reasonCode: 'DOCUMENTS_MISSING' }).expect(201);
      await t.http().post(path('approve')).set(bearer(admin)).send({}).expect(409);
      await t.http().post(path('reopen')).set(bearer(admin)).send({}).expect(400);
      await t.http().post(path('reopen')).set(bearer(admin)).send({ reason: 'Yeni belge geldi' }).expect(201);
      const reopened = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: v.id } });
      expect(reopened).toMatchObject({ status: 'PENDING', decisionReason: null });
      await t.http().post(path('approve')).set(bearer(admin)).send({}).expect(201);
      await t.http().post(path('suspend')).set(bearer(admin)).send({ reason: 'Şikâyetler' }).expect(201);
      await t.http().post(path('reinstate')).set(bearer(admin)).send({ reason: 'Şikâyetler çözüldü', reasonCode: 'RESOLVED' }).expect(201);
      await t.http().post(path('reinstate')).set(bearer(admin)).send({ reason: 'Tekrar' }).expect(409);
      await t.http().post(`/api/v1/admin/vendors/${randomUUID()}/approve`).set(bearer(admin)).send({}).expect(404);
      await t.http().post(path('reject')).set(bearer(admin)).send({ reason: 'x', reasonCode: 'NOT_A_CODE' }).expect(400);

      const trail = await t.http().get('/api/v1/admin/audit-log').query({ targetId: v.id }).set(bearer(admin)).expect(200);
      expect(trail.body.items.map((r: { action: string }) => r.action)).toEqual([
        'vendor.reinstate',
        'vendor.suspend',
        'vendor.approve',
        'vendor.reopen',
        'vendor.reject',
      ]);
      const rejected = trail.body.items.find((r: { action: string }) => r.action === 'vendor.reject');
      expect(rejected).toMatchObject({ reasonCode: 'DOCUMENTS_MISSING', note: 'Belge eksik', targetType: 'vendor', metadata: { from: 'PENDING', to: 'REJECTED' } });
      expect(rejected.actor.name).toBeTruthy();
      expect(rejected.targetLabel).toContain(stamp);
    });
  });

  describe('queue decisions are atomic', () => {
    it('vendor appeals', async () => {
      const v = await vendor('appeal');
      await t.http().post(`/api/v1/admin/vendors/${v.id}/suspend`).set(bearer(admin)).send({ reason: 'Belge güncel değil' }).expect(201);
      const appeal = await t.prisma.vendorAppeal.create({ data: { vendorId: v.id, status: 'SUBMITTED', message: 'Yeni belge ektedir.', submittedAt: new Date() } });
      auditTargets.push(appeal.id);
      expect(await race(`/api/v1/admin/vendor-appeals/${appeal.id}/accept`, { note: 'Belge doğrulandı' })).toEqual([201, 409]);
      const after = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: v.id } });
      expect(after.status).toBe('APPROVED');
      const queue = await t.http().get('/api/v1/admin/vendor-appeals').query({ vendorId: v.id, status: 'ACCEPTED' }).set(bearer(admin)).expect(200);
      expect(queue.body.items[0].documents).toEqual([]);
    });

    it('3D model versions', async () => {
      const v = await vendor('asset');
      const productId = await product(v.id, 'asset');
      const asset = await t.prisma.asset3D.create({ data: { productId, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'ADMIN_REVIEW' } });
      auditTargets.push(asset.id);
      expect(await race(`/api/v1/admin/assets/${asset.id}/approve`)).toEqual([201, 409]);
      const row = await t.prisma.asset3D.findUniqueOrThrow({ where: { id: asset.id } });
      expect(row).toMatchObject({ status: 'VALIDATED', isCurrent: true });
    });

    it('model requests', async () => {
      const v = await vendor('model');
      const productId = await product(v.id, 'model');
      const request = await t.prisma.modelRequest.create({ data: { vendorId: v.id, productId, photos: [] } });
      auditTargets.push(request.id);
      expect(await race(`/api/v1/admin/model-requests/${request.id}/status`, { status: 'IN_PROGRESS' })).toEqual([201, 409]);
      expect(await race(`/api/v1/admin/model-requests/${request.id}/status`, { status: 'REJECTED', adminNote: 'Fotoğraflar yetersiz' })).toEqual([201, 409]);
    });

    it("Editor's Pick campaigns", async () => {
      const v = await vendor('campaign');
      const campaign = await t.prisma.campaign.create({ data: { vendorId: v.id, name: `Seçki ${stamp}`, type: 'EDITORS_PICK', status: 'PENDING_REVIEW' } });
      auditTargets.push(campaign.id);
      const results = await Promise.all([
        t.http().post(`/api/v1/admin/campaigns/${campaign.id}/approve`).set(bearer(admin)).send({}),
        t.http().post(`/api/v1/admin/campaigns/${campaign.id}/reject`).set(bearer(admin)).send({ note: 'Görseller yetersiz' }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      await t.http().post(`/api/v1/admin/campaigns/${campaign.id}/approve`).set(bearer(admin)).send({ note: 'x' }).expect(400);
    });

    it('review replies and reports', async () => {
      const v = await vendor('review');
      const productId = await product(v.id, 'review');
      const author = await registerUser(t);
      userEmails.push(author.email);
      const user = await t.prisma.user.findUniqueOrThrow({ where: { email: author.email } });
      const review = await t.prisma.productReview.create({ data: { productId, userId: user.id, rating: 2, body: 'Beklediğim gibi değil.' } });
      await t.prisma.product.update({ where: { id: productId }, data: { reviewCount: 1, averageScore: 2 } });
      const reply = await t.prisma.reviewReply.create({ data: { productReviewId: review.id, vendorId: v.id, authorId: user.id, body: 'Geri bildiriminiz için teşekkürler.' } });
      const report = await t.prisma.reviewReport.create({ data: { productReviewId: review.id, vendorId: v.id, reporterId: user.id, reason: 'Ürünle ilgisiz.' } });
      auditTargets.push(reply.id, report.id);

      expect(await race(`/api/v1/admin/reviews/replies/${reply.id}/approve`)).toEqual([201, 409]);
      const results = await Promise.all([
        t.http().post(`/api/v1/admin/reviews/reports/${report.id}/uphold`).set(bearer(admin)).send({ reasonCode: 'OFF_TOPIC' }),
        t.http().post(`/api/v1/admin/reviews/reports/${report.id}/dismiss`).set(bearer(admin)).send({}),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const decided = await t.prisma.reviewReport.findUniqueOrThrow({ where: { id: report.id } });
      if (decided.status === 'UPHELD') {
        // The review is hidden and the counters follow in the same transaction.
        const p = await t.prisma.product.findUniqueOrThrow({ where: { id: productId } });
        expect(p.reviewCount).toBe(0);
      }
      const queue = await t.http().get('/api/v1/admin/reviews/reports').query({ vendorId: v.id, status: decided.status }).set(bearer(admin)).expect(200);
      expect(queue.body.items[0].productReview.product.name).toContain(stamp);
    });
  });

  describe('audit log', () => {
    it('is append-only at the database level', async () => {
      const v = await vendor('immutable');
      const row = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { targetId: v.id } });
      await expect(t.prisma.adminAuditLog.update({ where: { id: row.id }, data: { note: 'değiştirildi' } })).rejects.toThrow();
      await expect(t.prisma.adminAuditLog.delete({ where: { id: row.id } })).rejects.toThrow();
      await expect(t.prisma.$executeRawUnsafe('TRUNCATE admin_audit_logs')).rejects.toThrow();
      expect(await t.prisma.adminAuditLog.count({ where: { id: row.id } })).toBe(1);
    });

    it('filters by action prefix and searches labels; the CSV carries every match with a BOM', async () => {
      const list = await t.http().get('/api/v1/admin/audit-log').query({ action: 'vendor.', q: stamp, limit: 200 }).set(bearer(admin)).expect(200);
      expect(list.body.total).toBeGreaterThan(5);
      expect(list.body.items.every((r: { action: string }) => r.action.startsWith('vendor.'))).toBe(true);

      const csv = await t.http().get('/api/v1/admin/audit-log/export.csv').query({ action: 'vendor.', q: stamp }).set(bearer(admin)).buffer(true).parse((res, done) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => done(null, text));
      }).expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      const text = csv.body as string;
      expect(text.startsWith('﻿')).toBe(true);
      expect(text.trim().split('\r\n')).toHaveLength(list.body.total + 1);
    });
  });
});
