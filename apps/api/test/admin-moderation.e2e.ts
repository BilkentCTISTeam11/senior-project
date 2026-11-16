import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Queue } from 'bullmq';
import { StorageService } from '../src/storage/storage.service';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { perfBudget } from '../src/testing/perfBudget';

// Registers more vendors than the registration throttle (5/min) allows; the config is read at import time.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/** A JSON-only binary glTF: enough for the API's proxy-mesh reader (it never decodes the binary chunk). */
function proxyGlb(size: { w: number; d: number; h: number }, opts: { normals?: boolean; minY?: number } = {}): Buffer {
  const { normals = true, minY = 0 } = opts;
  let text = JSON.stringify({
    asset: { version: '2.0' },
    meshes: [{ primitives: [{ attributes: { POSITION: 0, ...(normals ? { NORMAL: 1 } : {}) }, indices: 2 }] }],
    accessors: [
      { count: 24, min: [-size.w / 2, minY, -size.d / 2], max: [size.w / 2, minY + size.h, size.d / 2] },
      { count: 24 },
      { count: 36 },
    ],
  });
  while (text.length % 4 !== 0) text += ' ';
  const chunk = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + chunk.length, 8);
  header.writeUInt32LE(chunk.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, chunk]);
}

/** Faz 3 — moderation: products (A10/A11), reviews (A06/A07/A21), 3D and Tier 1 (A20), placement (A22), proxy meshes (A23). */
describe('admin moderation', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('mod');
  const userEmails: string[] = [];
  const vendorIds: string[] = [];
  const proxyIds: string[] = [];
  let leafId: string;
  let vendor: { id: string; token: string; email: string };

  async function newVendor(label: string) {
    const v = await registerVendor(t, `Moderation ${stamp} ${label}`);
    userEmails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id: me.body.id as string, token: await loginAs(t, v.email, v.password), email: v.email };
  }

  async function product(label: string, data: Partial<{ description: string; materials: string[]; width: number }> = {}) {
    const p = await t.prisma.product.create({
      data: {
        vendorId: vendor.id,
        categoryId: leafId,
        name: `Ürün ${label} ${stamp}`,
        slug: `urun-${label}-${stamp}`.toLowerCase(),
        price: 1000,
        width: data.width ?? 1.9,
        depth: 0.85,
        height: 0.8,
        status: 'ACTIVE',
        description: data.description ?? '',
        materials: data.materials ?? [],
      },
    });
    return p;
  }

  const race = async (requests: Promise<{ status: number }>[]) => (await Promise.all(requests)).map((r) => r.status).sort();

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    leafId = (await t.prisma.category.create({ data: { name: `Mod Leaf ${stamp}`, slug: `mod-leaf-${stamp}`, depth: 1 } })).id;
    vendor = await newVendor('main');
  });

  afterAll(async () => {
    const storage = t.app.get(StorageService);
    const meshes = await t.prisma.proxyMeshTemplate.findMany({ where: { id: { in: proxyIds } }, select: { glbKey: true } });
    await Promise.all(meshes.map((m) => storage.delete(m.glbKey).catch(() => undefined)));
    await t.prisma.proxyMeshTemplate.deleteMany({ where: { id: { in: proxyIds } } });
    await t.prisma.placementType.update({ where: { kind_code: { kind: 'fixture', code: 'SCONCE' } }, data: { label: 'Aplik', compatibleAnchors: ['WALL'] } });
    await t.prisma.$transaction([
      t.prisma.$executeRawUnsafe(`SET LOCAL keyif.audit_maintenance = 'on'`),
      t.prisma.adminAuditLog.deleteMany({ where: { OR: [{ targetLabel: { contains: stamp } }, { targetId: { in: [...vendorIds, ...proxyIds, leafId] } }] } }),
    ]);
    await t.prisma.user.deleteMany({ where: { email: { in: userEmails } } });
    await t.prisma.category.deleteMany({ where: { id: leafId } });
    await t.close();
  });

  it('new routes are admin-only', async () => {
    const user = await registerUser(t);
    userEmails.push(user.email);
    const id = randomUUID();
    const gets = [
      '/api/v1/admin/products/moderation',
      '/api/v1/admin/products/moderation/counts',
      `/api/v1/admin/products/${id}`,
      '/api/v1/admin/reviews/counts',
      `/api/v1/admin/reviews/reports/${id}`,
      `/api/v1/admin/reviews/replies/${id}`,
      `/api/v1/admin/assets/${id}`,
      '/api/v1/admin/placement',
      '/api/v1/admin/proxy-meshes',
    ];
    const posts = [
      `/api/v1/admin/products/${id}/reviewed`,
      `/api/v1/admin/products/${id}/take-down`,
      `/api/v1/admin/products/${id}/restore`,
      `/api/v1/admin/products/${id}/request-changes`,
      `/api/v1/admin/reviews/product/${id}/hide`,
      `/api/v1/admin/model-requests/${id}/deliver`,
      '/api/v1/admin/proxy-meshes',
    ];
    for (const path of gets) {
      await t.http().get(path).expect(401);
      await t.http().get(path).set(bearer(user.accessToken)).expect(403);
      await t.http().get(path).set(bearer(vendor.token)).expect(403);
    }
    for (const path of posts) {
      await t.http().post(path).send({}).expect(401);
      await t.http().post(path).set(bearer(vendor.token)).send({}).expect(403);
    }
  });

  describe('products (A10/A11)', () => {
    it('only content changes re-queue a product; views and ratings do not', async () => {
      const p = await product('content');
      await t.http().post(`/api/v1/admin/products/${p.id}/reviewed`).set(bearer(admin)).send({}).expect(201);
      const inQueue = async () =>
        (await t.http().get('/api/v1/admin/products/moderation').query({ q: p.name }).set(bearer(admin)).expect(200)).body.total;
      expect(await inQueue()).toBe(0);

      await t.http().get(`/api/v1/products/${p.slug}`).expect(200); // increments the view counter
      await t.prisma.product.update({ where: { id: p.id }, data: { averageScore: 4.5, reviewCount: 2 } });
      expect(await inQueue()).toBe(0);

      await t.prisma.product.update({ where: { id: p.id }, data: { description: 'Yeni açıklama' } });
      const back = await t.http().get('/api/v1/admin/products/moderation').query({ q: p.name }).set(bearer(admin)).expect(200);
      expect(back.body.items[0]).toMatchObject({ id: p.id, kind: 'UPDATE' });
    });

    it('checks and risk are computed in SQL; filters page the queue', async () => {
      const weak = await product('weak'); // no images, no description, no materials
      const strong = await product('strong', { description: 'x'.repeat(130), materials: ['meşe'] });
      const res = await t.http().get('/api/v1/admin/products/moderation').query({ q: stamp, kind: 'new' }).set(bearer(admin)).expect(200);
      const w = res.body.items.find((i: { id: string }) => i.id === weak.id);
      const s = res.body.items.find((i: { id: string }) => i.id === strong.id);
      expect(w).toMatchObject({ kind: 'NEW', risk: 'HIGH' });
      expect(w.failedChecks).toEqual(expect.arrayContaining(['images', 'description', 'materials']));
      expect(s.failedChecks).toEqual(['images']);
      expect(s.risk).toBe('MEDIUM');
      const high = await t.http().get('/api/v1/admin/products/moderation').query({ q: stamp, risk: 'high' }).set(bearer(admin)).expect(200);
      expect(high.body.items.map((i: { id: string }) => i.id)).toContain(weak.id);
      expect(high.body.items.map((i: { id: string }) => i.id)).not.toContain(strong.id);
      const detail = await t.http().get(`/api/v1/admin/products/${weak.id}`).set(bearer(admin)).expect(200);
      expect(detail.body).toMatchObject({ inQueue: true, checks: { risk: 'HIGH' }, vendorSummary: { activeProducts: expect.any(Number) } });
      expect(detail.body.searchVector).toBeUndefined();
    });

    it('a review decision is claimed once; bulk review skips what is not queued', async () => {
      const a = await product('race');
      expect(await race([0, 1].map(() => t.http().post(`/api/v1/admin/products/${a.id}/reviewed`).set(bearer(admin)).send({})))).toEqual([201, 409]);
      const b = await product('bulk-1');
      const c = await product('bulk-2');
      const bulk = await t.http().post('/api/v1/admin/products/reviewed').set(bearer(admin)).send({ ids: [a.id, b.id, c.id] }).expect(201);
      expect(bulk.body.reviewed.sort()).toEqual([b.id, c.id].sort());
      expect(bulk.body.skipped).toEqual([a.id]);
    });

    it('"Düzeltme iste" e-mails the vendor and keeps the product live', async () => {
      const p = await product('changes');
      const before = t.mail.sent.length;
      await t.http().post(`/api/v1/admin/products/${p.id}/request-changes`).set(bearer(admin)).send({ reasonCode: 'QUALITY', note: 'x' }).expect(400);
      await t.http().post(`/api/v1/admin/products/${p.id}/request-changes`).set(bearer(admin)).send({ reasonCode: 'QUALITY', note: 'Materyal bilgisini ekleyin.' }).expect(201);
      expect(t.mail.sent.slice(before).some((m) => m.to === vendor.email && m.text.includes('Materyal bilgisini ekleyin.'))).toBe(true);
      await t.http().get(`/api/v1/products/${p.slug}`).expect(200);
    });

    it('a take-down hides the product everywhere public until restored, whatever the vendor does', async () => {
      const p = await product('takedown', { description: 'Kırmızı kadife berjer, ceviz ayaklı.' });
      const body = { reasonCode: 'COPYRIGHT', note: 'Görseller başka bir markaya ait.' };
      expect(await race([0, 1].map(() => t.http().post(`/api/v1/admin/products/${p.id}/take-down`).set(bearer(admin)).send(body)))).toEqual([201, 409]);

      await t.http().get(`/api/v1/products/${p.slug}`).expect(404);
      const search = await t.http().get('/api/v1/products').query({ q: p.name }).expect(200);
      expect(search.body.items.map((i: { id: string }) => i.id)).not.toContain(p.id);
      const own = await t.http().get(`/api/v1/vendor/products/${p.id}`).set(bearer(vendor.token)).expect(200);
      expect(own.body).toMatchObject({ takenDownAt: expect.any(String), takedownReason: body.note });
      expect(own.body.takenDownById).toBeUndefined();

      // The vendor's own status flow is untouched, and it does not bring the product back.
      await t.http().post(`/api/v1/vendor/products/${p.id}/deactivate`).set(bearer(vendor.token)).expect(201);
      await t.http().post(`/api/v1/vendor/products/${p.id}/activate`).set(bearer(vendor.token));
      await t.http().get(`/api/v1/products/${p.slug}`).expect(404);

      const list = await t.http().get('/api/v1/admin/products/moderation').query({ view: 'taken_down', q: p.name }).set(bearer(admin)).expect(200);
      expect(list.body.items[0]).toMatchObject({ id: p.id, takedownReason: body.note });

      await t.http().post(`/api/v1/admin/products/${p.id}/restore`).set(bearer(admin)).send({ note: 'Telif belgesi geldi.' }).expect(201);
      await t.http().post(`/api/v1/admin/products/${p.id}/restore`).set(bearer(admin)).send({ note: 'Tekrar' }).expect(409);
      const restored = await t.prisma.product.findUniqueOrThrow({ where: { id: p.id } });
      expect(restored.takenDownAt).toBeNull();
      if (restored.status === 'ACTIVE') await t.http().get(`/api/v1/products/${p.slug}`).expect(200);
      const trail = await t.prisma.adminAuditLog.findMany({ where: { targetId: p.id }, orderBy: { createdAt: 'asc' } });
      expect(trail.map((a) => a.action)).toEqual(['product.take_down', 'product.restore']);
    });
  });

  describe('reviews (A06/A07/A21)', () => {
    it('report detail, hiding and restoring a review with counters, and the reply context', async () => {
      const p = await product('review', { description: 'x'.repeat(130), materials: ['meşe'] });
      const author = await registerUser(t, { name: 'Ayşe Yılmaz' });
      userEmails.push(author.email);
      const user = await t.prisma.user.findUniqueOrThrow({ where: { email: author.email } });
      await t.prisma.interactionEvent.create({ data: { userId: user.id, productId: p.id, type: 'PLACE' } });
      const review = await t.prisma.productReview.create({ data: { productId: p.id, userId: user.id, rating: 2, body: 'Beklediğim gibi değil.' } });
      await t.prisma.product.update({ where: { id: p.id }, data: { reviewCount: 1, averageScore: 2 } });
      const owner = await t.prisma.user.findUniqueOrThrow({ where: { email: vendor.email } });
      const report = await t.prisma.reviewReport.create({ data: { productReviewId: review.id, vendorId: vendor.id, reporterId: owner.id, reason: 'Ürünle ilgisiz.', createdAt: new Date(Date.now() - 30 * 3_600_000) } });
      const reply = await t.prisma.reviewReply.create({ data: { productReviewId: review.id, vendorId: vendor.id, authorId: owner.id, body: 'Üzgünüz, yardımcı olalım.' } });

      const counts = await t.http().get('/api/v1/admin/reviews/counts').set(bearer(admin)).expect(200);
      expect(counts.body.highPriority).toBeGreaterThanOrEqual(1);
      const high = await t.http().get('/api/v1/admin/reviews/reports').query({ vendorId: vendor.id, priority: 'high', type: 'product' }).set(bearer(admin)).expect(200);
      expect(high.body.items.map((r: { id: string }) => r.id)).toContain(report.id);

      const detail = await t.http().get(`/api/v1/admin/reviews/reports/${report.id}`).set(bearer(admin)).expect(200);
      expect(detail.body.review).toMatchObject({ kind: 'product', rating: 2, author: { name: 'Ayşe Yılmaz' }, eligibility: { placed: true, inquired: false } });
      expect(detail.body.review.author.email).toBeUndefined();
      expect(detail.body.reports).toHaveLength(1);
      const replyDetail = await t.http().get(`/api/v1/admin/reviews/replies/${reply.id}`).set(bearer(admin)).expect(200);
      expect(replyDetail.body).toMatchObject({ status: 'PENDING', review: { id: review.id }, vendor: { id: vendor.id } });

      const hide = { reasonCode: 'OFF_TOPIC', note: 'Ürünle ilgisi yok.' };
      expect(await race([0, 1].map(() => t.http().post(`/api/v1/admin/reviews/product/${review.id}/hide`).set(bearer(admin)).send(hide)))).toEqual([201, 409]);
      expect((await t.prisma.product.findUniqueOrThrow({ where: { id: p.id } })).reviewCount).toBe(0);
      await t.http().post(`/api/v1/admin/reviews/product/${review.id}/restore`).set(bearer(admin)).send({ reasonCode: 'RESOLVED', note: 'İtiraz yerinde.' }).expect(201);
      expect((await t.prisma.product.findUniqueOrThrow({ where: { id: p.id } })).reviewCount).toBe(1);
      await t.http().post(`/api/v1/admin/reviews/garbage/${review.id}/hide`).set(bearer(admin)).send(hide).expect(400);
      await t.http().post(`/api/v1/admin/reviews/product/${review.id}/hide`).set(bearer(admin)).send({ note: 'gerekçesiz' }).expect(400);
    });
  });

  describe('3D models and Tier 1 delivery (A20)', () => {
    it('delivers a team-made GLB, reviews it, and approval delivers the request', async () => {
      const p = await product('tier1');
      const request = await t.prisma.modelRequest.create({ data: { vendorId: vendor.id, productId: p.id, photos: [] } });
      const sofa = await readFile(resolve(__dirname, '../../../seed/assets/models/sofa.glb'));

      await t.http().post(`/api/v1/admin/model-requests/${request.id}/status`).set(bearer(admin)).send({ status: 'DELIVERED' }).expect(409);
      const notGlb = await t.http().post(`/api/v1/admin/model-requests/${request.id}/deliver`).set(bearer(admin)).attach('file', Buffer.from('hello'), 'x.glb').expect(400);
      expect(notGlb.body.code).toBe('ASSET_FORMAT');

      // The queue refuses the job: the new model is failed at once, so it does not hold the request and the team can
      // deliver again (below).
      const add = vi.spyOn(Queue.prototype, 'add').mockRejectedValueOnce(new Error('queue down'));
      const refused = await t.http().post(`/api/v1/admin/model-requests/${request.id}/deliver`).set(bearer(admin)).attach('file', sofa, 'sofa.glb').expect(503);
      add.mockRestore();
      expect(refused.body.code).toBe('QUEUE_UNAVAILABLE');
      const orphan = await t.prisma.modelRequest.findUniqueOrThrow({ where: { id: request.id } });
      expect((await t.prisma.asset3D.findUniqueOrThrow({ where: { id: orphan.deliveredAssetId! } })).status).toBe('FAILED');
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'model_request.deliver_failed', targetId: request.id } })).toBe(1);

      const deliveries = await Promise.all([0, 1].map(() => t.http().post(`/api/v1/admin/model-requests/${request.id}/deliver`).set(bearer(admin)).attach('file', sofa, 'sofa.glb')));
      expect(deliveries.map((r) => r.status).sort()).toEqual([201, 409]);
      const assetId = deliveries.find((r) => r.status === 201)!.body.asset.id as string;
      expect((await t.prisma.modelRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe('IN_PROGRESS');

      const started = Date.now();
      for (;;) {
        const asset = await t.prisma.asset3D.findUniqueOrThrow({ where: { id: assetId } });
        if (asset.status === 'ADMIN_REVIEW') break;
        if (['REJECTED', 'FAILED'].includes(asset.status)) throw new Error(`worker ${asset.status}: ${asset.rejectionReason}`);
        if (Date.now() - started > perfBudget(30_000)) throw new Error('worker did not process the delivery — is it running?');
        await new Promise((r) => setTimeout(r, 400));
      }
      const detail = await t.http().get(`/api/v1/admin/assets/${assetId}`).set(bearer(admin)).expect(200);
      expect(detail.body).toMatchObject({ tier: 'TIER1_TEAM', modelRequest: { id: request.id }, comparison: { withinTolerance: true } });
      expect(detail.body.rawObjectKey).toBeUndefined();

      await t.http().post(`/api/v1/admin/assets/${assetId}/approve`).set(bearer(admin)).expect(201);
      const delivered = await t.prisma.modelRequest.findUniqueOrThrow({ where: { id: request.id } });
      expect(delivered.status).toBe('DELIVERED');
      expect(delivered.resolvedAt).toBeTruthy();
      await t.http().post(`/api/v1/admin/model-requests/${request.id}/deliver`).set(bearer(admin)).attach('file', sofa, 'sofa.glb').expect(409);
    });
  });

  describe('placement dictionary (A22)', () => {
    it('renames types, sets category rules, and A11 flags products that do not match', async () => {
      const overview = await t.http().get('/api/v1/admin/placement').set(bearer(admin)).expect(200);
      expect(overview.body.anchors.map((a: { code: string }) => a.code)).toEqual(expect.arrayContaining(['FLOOR', 'WALL', 'CEILING', 'SURFACE']));
      await t.http().patch('/api/v1/admin/placement/types/fixture/SCONCE').set(bearer(admin)).send({ label: `Aplik ${stamp}`, compatibleAnchors: ['WALL', 'CEILING'] }).expect(200);
      await t.http().patch('/api/v1/admin/placement/types/anchor/FLOOR').set(bearer(admin)).send({ compatibleAnchors: ['WALL'] }).expect(400);
      await t.http().patch('/api/v1/admin/placement/types/fixture/NOPE').set(bearer(admin)).send({ label: 'x' }).expect(404);

      await t.http().put(`/api/v1/admin/placement/rules/${leafId}`).set(bearer(admin)).send({ defaultAnchor: 'WALL', allowedAnchors: ['CEILING'] }).expect(400);
      await t.http().put(`/api/v1/admin/placement/rules/${leafId}`).set(bearer(admin)).send({ defaultAnchor: 'WALL', allowedAnchors: ['WALL'] }).expect(200);
      const p = await product('placement');
      const checks = await t.http().get(`/api/v1/admin/products/${p.id}`).set(bearer(admin)).expect(200);
      expect(checks.body.checks.failed).toContain('placement');
      expect(checks.body.checks.failed).not.toContain('category');
      const after = await t.http().get('/api/v1/admin/placement').set(bearer(admin)).expect(200);
      expect(after.body.categories.find((c: { id: string }) => c.id === leafId).isLeaf).toBe(true);
      const rule = after.body.rules.find((r: { categoryId: string }) => r.categoryId === leafId);
      expect(rule.mismatched).toBeGreaterThanOrEqual(1);
      await t.http().delete(`/api/v1/admin/placement/rules/${leafId}`).set(bearer(admin)).expect(204);
      await t.http().delete(`/api/v1/admin/placement/rules/${leafId}`).set(bearer(admin)).expect(404);
    });
  });

  describe('proxy mesh library (A23)', () => {
    const fields = {
      code: '',
      name: '',
      widthMinCm: 40,
      widthMaxCm: 400,
      depthMinCm: 30,
      depthMaxCm: 180,
      heightMinCm: 30,
      heightMaxCm: 160,
      anchorType: 'FLOOR',
    };
    const upload = (f: Record<string, string | number>, glb: Buffer) => {
      let req = t.http().post('/api/v1/admin/proxy-meshes').set(bearer(admin));
      for (const [k, v] of Object.entries(f)) req = req.field(k, String(v));
      return req.attach('file', glb, 'mesh.glb');
    };

    it('checks uploads, keeps failing templates inactive, and pages the library', async () => {
      const good = await upload({ ...fields, code: `koltuk-${stamp}`, name: `Koltuk ${stamp}`, categoryId: leafId }, proxyGlb({ w: 0.9, d: 0.8, h: 0.8 })).expect(201);
      proxyIds.push(good.body.id);
      expect(good.body).toMatchObject({ status: 'ACTIVE', checks: { normals: true, pivot: true, bounds: true, mobile: true } });
      expect(good.body.glbKey).toBeUndefined();

      const bad = await upload({ ...fields, code: `lamba-${stamp}`, name: `Lamba ${stamp}` }, proxyGlb({ w: 0.3, d: 0.3, h: 0.2 }, { normals: false, minY: 0.3 })).expect(201);
      proxyIds.push(bad.body.id);
      expect(bad.body).toMatchObject({ status: 'INVALID', checks: { normals: false, pivot: false, bounds: false } });
      const activate = await t.http().patch(`/api/v1/admin/proxy-meshes/${bad.body.id}`).set(bearer(admin)).send({ status: 'ACTIVE' }).expect(409);
      expect(activate.body.code).toBe('PROXY_INVALID');

      await upload({ ...fields, code: `koltuk-${stamp}`, name: 'Kopya' }, proxyGlb({ w: 0.9, d: 0.8, h: 0.8 })).expect(409);
      await upload({ ...fields, code: `zip-${stamp}`, name: 'Zip' }, Buffer.from('PK not a glb')).expect(400);
      await upload({ ...fields, code: `ters-${stamp}`, name: 'Ters', widthMinCm: 500 }, proxyGlb({ w: 0.9, d: 0.8, h: 0.8 })).expect(400);

      // Narrowing the size range re-runs the range check on the stored measurements.
      const narrowed = await t.http().patch(`/api/v1/admin/proxy-meshes/${good.body.id}`).set(bearer(admin)).send({ widthMinCm: 100 }).expect(200);
      expect(narrowed.body).toMatchObject({ status: 'INVALID', checks: { bounds: false, pivot: true } });
      await t.http().patch(`/api/v1/admin/proxy-meshes/${good.body.id}`).set(bearer(admin)).send({ widthMinCm: 40, status: 'ACTIVE' }).expect(200);
      const archived = await t.http().patch(`/api/v1/admin/proxy-meshes/${good.body.id}`).set(bearer(admin)).send({ status: 'ARCHIVED' }).expect(200);
      expect(archived.body.status).toBe('ARCHIVED');

      const list = await t.http().get('/api/v1/admin/proxy-meshes').query({ q: stamp }).set(bearer(admin)).expect(200);
      expect(list.body.total).toBe(2);
      expect(list.body.counts.all).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(list.body)).not.toContain('glbKey');
      const link = await t.http().get(`/api/v1/admin/proxy-meshes/${good.body.id}/link`).set(bearer(admin)).expect(200);
      expect((await fetch(link.body.url)).status).toBe(200);
    });
  });
});
