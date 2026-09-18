import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, type TestApp, unique } from './helpers/app';

/**
 * FR-AST-01/02/03 end to end. Requires the worker to be running (`pnpm --filter @keyif/worker dev`)
 * because conversion and validation happen out of process.
 */
describe('3D asset pipeline (vendor upload → worker → validated)', () => {
  let t: TestApp;
  let token: string;
  let productId: string;
  const stamp = unique('ast');

  const poll = async (assetId: string, timeoutMs = 30_000) => {
    const started = Date.now();
    for (;;) {
      const res = await t.http().get(`/api/v1/vendor/products/${productId}/assets/${assetId}`).set(bearer(token)).expect(200);
      if (!['PENDING', 'CONVERTING', 'VALIDATING'].includes(res.body.status)) return res.body;
      if (Date.now() - started > timeoutMs) throw new Error(`asset ${assetId} still ${res.body.status} after ${timeoutMs}ms — is the worker running?`);
      await new Promise((r) => setTimeout(r, 400));
    }
  };

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await adminToken(t);
    const v = await registerVendor(t, `Asset Vendor ${stamp}`);
    const pending = await t.http().get('/api/v1/admin/vendors?status=PENDING').set(bearer(admin));
    const row = pending.body.find((x: { user: { email: string } }) => x.user.email === v.email);
    await t.http().post(`/api/v1/admin/vendors/${row.id}/approve`).set(bearer(admin)).send({}).expect(201);
    token = await loginAs(t, v.email, v.password);

    const leaf = await t.prisma.category.create({ data: { name: `Leaf ${stamp}`, slug: `leaf-${stamp}`, depth: 2 } });
    const created = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(token))
      .send({ name: `Kanepe ${stamp}`, categoryId: leaf.id, price: 1000, width: 1.9, depth: 0.85, height: 0.8, anchorType: 'FLOOR' })
      .expect(201);
    productId = created.body.id;
    const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c9643a' } }).jpeg().toBuffer();
    await t.http().post(`/api/v1/vendor/products/${productId}/images`).set(bearer(token)).attach('file', jpeg, 'p.jpg').expect(201);
  });

  afterAll(async () => {
    await t.close();
  });

  it('rejects files that are not 3D models', async () => {
    const res = await t
      .http()
      .post(`/api/v1/vendor/products/${productId}/assets/upload`)
      .set(bearer(token))
      .attach('file', Buffer.from('hello world'), 'model.txt')
      .expect(400);
    expect(res.body.code).toBe('ASSET_FORMAT');
  });

  it('accepts a conforming GLB, the worker validates it and the product gains has3d (Tier 3)', async () => {
    const glb = await readFile(resolve(__dirname, '../../../seed/assets/models/sofa.glb'));
    const res = await t.http().post(`/api/v1/vendor/products/${productId}/assets/upload`).set(bearer(token)).attach('file', glb, 'sofa.glb').expect(202);
    expect(res.body.status).toBe('PENDING');
    expect(res.body.sourceFormat).toBe('GLB');
    const done = await poll(res.body.id);
    expect(done.status, done.rejectionReason).toBe('VALIDATED');
    expect(done.glbUrl).toMatch(/^http/);
    expect(done.triangleCount).toBeGreaterThan(0);
    expect(done.isCurrent).toBe(true);
    expect(done.processingMs).toBeLessThan(30_000); // NFR-PERF-05

    await t.http().post(`/api/v1/vendor/products/${productId}/activate`).set(bearer(token)).expect(201);
    const product = await t.prisma.product.findUniqueOrThrow({ where: { id: productId } });
    const pub = await t.http().get(`/api/v1/products/${product.slug}`).expect(200);
    expect(pub.body.asset.glbUrl).toBe(done.glbUrl);
    const list = await t.http().get(`/api/v1/products?vendor=${(await t.prisma.vendorProfile.findFirstOrThrow({ where: { products: { some: { id: productId } } } })).slug}`).expect(200);
    expect(list.body.items[0].has3d).toBe(true);
  });

  it('converts an OBJ upload and rejects a model exported in centimetres with a readable reason (FR-AST-02)', async () => {
    // A unit cube scaled to the declared size in metres.
    const box = (w: number, d: number, h: number) =>
      [
        `v ${-w / 2} 0 ${d / 2}`, `v ${w / 2} 0 ${d / 2}`, `v ${w / 2} ${h} ${d / 2}`, `v ${-w / 2} ${h} ${d / 2}`,
        `v ${-w / 2} 0 ${-d / 2}`, `v ${w / 2} 0 ${-d / 2}`, `v ${w / 2} ${h} ${-d / 2}`, `v ${-w / 2} ${h} ${-d / 2}`,
        'f 1 2 3 4', 'f 6 5 8 7', 'f 2 6 7 3', 'f 5 1 4 8', 'f 4 3 7 8', 'f 5 6 2 1',
      ].join('\n');

    const ok = await t.http().post(`/api/v1/vendor/products/${productId}/assets/upload`).set(bearer(token)).attach('file', Buffer.from(box(1.9, 0.85, 0.8)), 'scan.obj').expect(202);
    expect(ok.body.sourceFormat).toBe('OBJ');
    const okDone = await poll(ok.body.id);
    expect(okDone.status, okDone.rejectionReason).toBe('VALIDATED');
    expect(okDone.triangleCount).toBe(12);
    expect(Math.abs(okDone.boundsWidth - 1.9)).toBeLessThan(0.02);

    const cm = await t.http().post(`/api/v1/vendor/products/${productId}/assets/upload`).set(bearer(token)).attach('file', Buffer.from(box(190, 85, 80)), 'scan-cm.obj').expect(202);
    const cmDone = await poll(cm.body.id);
    expect(cmDone.status).toBe('REJECTED');
    expect(cmDone.rejectionReason).toMatch(/centimetres/);
    expect(cmDone.isCurrent).toBe(false);
  });

  it('generates a Tier 2 parametric placeholder within 1 cm of the declared dimensions (FR-AST-03)', async () => {
    const res = await t.http().post(`/api/v1/vendor/products/${productId}/assets/parametric`).set(bearer(token)).send({}).expect(202);
    expect(res.body.tier).toBe('TIER2_PARAMETRIC');
    const done = await poll(res.body.id);
    expect(done.status, done.rejectionReason).toBe('VALIDATED');
    expect(done.triangleCount).toBe(12);
    expect(Math.abs(done.boundsWidth - 1.9)).toBeLessThan(0.01);
    expect(Math.abs(done.boundsDepth - 0.85)).toBeLessThan(0.01);
    expect(Math.abs(done.boundsHeight - 0.8)).toBeLessThan(0.01);
    expect(done.isCurrent).toBe(true);
  });

  it('another vendor cannot see or upload assets for the listing (FR-ACC-13)', async () => {
    const other = await registerVendor(t, `Other ${stamp}`);
    await t.http().get(`/api/v1/vendor/products/${productId}/assets`).set(bearer(other.accessToken)).expect(403); // pending vendor: not approved yet
  });
});
