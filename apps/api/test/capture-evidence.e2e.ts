import sharp from 'sharp';
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, unique, type TestApp } from './helpers/app';

/**
 * OC-05 capture evidence through the whole app: what only the multipart interceptor enforces (0 and 13 frames, a 5 MB frame,
 * too many parts), the guards, and the 503 while evidence storage is off. Evidence storage is off in this suite (no
 * S3_EVIDENCE_* settings), so nothing is ever written to a bucket; the store itself is covered by the unit specs and by
 * test/capture-evidence-sweep.db-check.ts.
 */
describe('OC-05 capture evidence upload', () => {
  let t: TestApp;
  let admin: string;
  let a: string;
  let b: string;
  const stamp = unique('oc05');
  const vendorIds: string[] = [];
  const emails: string[] = [];
  let categoryId: string;
  let productA: string;
  let productB: string;
  let assetA: string;
  let frame: Buffer;

  async function approvedVendor(label: string): Promise<string> {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return loginAs(t, v.email, v.password);
  }
  const newProduct = async (token: string, name: string): Promise<string> =>
    (await t.http().post('/api/v1/vendor/products').set(bearer(token)).send({ name, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' }).expect(201)).body.id as string;

  const post = (token: string, productId: string, frames: number, extra: (r: Test) => Test = r => r) => {
    let r = t.http().post(`/api/v1/vendor/products/${productId}/capture-evidence`).set(bearer(token)).field('assetId', assetA).field('consentVersion', '1');
    r = extra(r);
    for (let i = 0; i < frames; i++) r = r.attach('frames', frame, `frame-${i}.jpg`);
    return r;
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    categoryId = (await t.prisma.category.create({ data: { name: `Yaprak ${stamp}`, slug: `yaprak-${stamp}`, depth: 2 } })).id;
    frame = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#b8afa4' } }).jpeg().toBuffer();
    a = await approvedVendor('A');
    b = await approvedVendor('B');
    productA = await newProduct(a, `Koltuk ${stamp}`);
    productB = await newProduct(b, `Masa ${stamp}`);
    assetA = (await t.prisma.asset3D.create({ data: { productId: productA, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'ADMIN_REVIEW', version: 1 } })).id;
  });

  afterAll(async () => {
    await t.prisma.captureEvidence.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.prisma.category.deleteMany({ where: { id: categoryId } });
    await t.close();
  });

  it('GET /users/me names the accepted OBJECT_CAPTURE versions beside the existing requirements', async () => {
    const me = await t.http().get('/api/v1/users/me').set(bearer(a)).expect(200);
    expect(me.body.objectCaptureConsent).toEqual({ required: 1, latest: 1 });
    expect(Object.keys(me.body.consentRequirements)).toEqual(['CAPTURE']);
  });

  it('0 frames: 400 FRAMES_COUNT', async () => {
    expect((await post(a, productA, 0).expect(400)).body.code).toBe('FRAMES_COUNT');
  });

  it('13 frames: 400 FRAMES_COUNT', async () => {
    expect((await post(a, productA, 13).expect(400)).body.code).toBe('FRAMES_COUNT');
  });

  it('a 5 MB frame: 413 PAYLOAD_TOO_LARGE', async () => {
    const big = Buffer.alloc(5 * 1024 * 1024, 1);
    const res = await t.http().post(`/api/v1/vendor/products/${productA}/capture-evidence`).set(bearer(a))
      .field('assetId', assetA).field('consentVersion', '1').attach('frames', big, 'big.jpg').expect(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('too many parts: 400 MULTIPART_LIMIT', async () => {
    const res = await post(a, productA, 1, r => { for (let i = 0; i < 20; i++) r = r.field(`x${i}`, 'y'); return r; }).expect(400);
    expect(res.body.code).toBe('MULTIPART_LIMIT');
  });

  it("another vendor's product: 404", async () => {
    await post(a, productB, 1).expect(404);
  });

  it('a valid upload while evidence storage is off: 503 EVIDENCE_STORAGE_UNAVAILABLE, nothing stored', async () => {
    const res = await post(a, productA, 2).expect(503);
    expect(res.body.code).toBe('EVIDENCE_STORAGE_UNAVAILABLE');
    expect(JSON.stringify(res.body)).not.toMatch(/evidence\/|https?:\/\//);
    expect(await t.prisma.captureEvidence.count({ where: { productId: productA } })).toBe(0);
  });

  it('DELETE of an unknown or foreign set is 404; the route is vendor-only', async () => {
    const id = '0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f80';
    await t.http().delete(`/api/v1/vendor/capture-evidence/${id}`).set(bearer(a)).expect(404);
    await t.http().delete(`/api/v1/vendor/capture-evidence/${id}`).set(bearer(admin)).expect(403);
  });
});
