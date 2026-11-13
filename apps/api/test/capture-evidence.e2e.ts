import sharp from 'sharp';
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EvidenceStorage } from '../src/storage/evidence-storage.service';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, unique, type TestApp } from './helpers/app';

/**
 * OC-05 capture evidence through the whole app: what only the multipart interceptor enforces (0 and 13 frames, a 5 MB frame,
 * too many parts), the guards, and the 503 while evidence writes are off. The evidence bucket is an in-memory stand-in
 * (EvidenceStorage overridden), so nothing is ever written to a real bucket; the sweep is covered by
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

  const objects = new Map<string, Buffer>();
  const store = {
    enabled: true,
    configured: true,
    state: 'ready',
    whenReady: async () => true,
    recheck: async () => true,
    onModuleInit: () => undefined,
    putEvidence: async (id: string, frame: number, body: Buffer) => { objects.set(`${id}/${frame}`, body); },
    getEvidence: async (id: string, frame: number) => objects.get(`${id}/${frame}`)!,
    deleteEvidence: async (id: string, frame: number) => { objects.delete(`${id}/${frame}`); },
  };

  beforeAll(async () => {
    t = await createTestApp([{ token: EvidenceStorage, useValue: store }]);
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
    // `consentRequirements` is the other consents' map (CAPTURE and, since M9-3b, the four detector types): OC-05 adds nothing to it.
    expect(Object.keys(me.body.consentRequirements)).toContain('CAPTURE');
    expect(Object.keys(me.body.consentRequirements)).not.toContain('OBJECT_CAPTURE');
  });

  it('0 frames: 400 FRAMES_COUNT', async () => {
    expect((await post(a, productA, 0).expect(400)).body.code).toBe('FRAMES_COUNT');
  });

  it('13 frames: 400 FRAMES_COUNT', async () => {
    expect((await post(a, productA, 13).expect(400)).body.code).toBe('FRAMES_COUNT');
  });

  it('a 3 MB frame (over 2 MB): 413 PAYLOAD_TOO_LARGE', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024, 1);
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

  it('a PNG frame: 400 IMAGE_FORMAT', async () => {
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#123' } }).png().toBuffer();
    const res = await t.http().post(`/api/v1/vendor/products/${productA}/capture-evidence`).set(bearer(a))
      .field('assetId', assetA).field('consentVersion', '1').attach('frames', png, 'f.png').expect(400);
    expect(res.body.code).toBe('IMAGE_FORMAT');
  });

  it('a valid upload: 201 with id, count and expiry only; the owner can withdraw it (204, repeatable), another vendor cannot (404)', async () => {
    const res = await post(a, productA, 2).expect(201);
    expect(Object.keys(res.body).sort()).toEqual(['expiresAt', 'frames', 'id']);
    expect(res.body.frames).toBe(2);
    expect(JSON.stringify(res.body)).not.toMatch(/evidence\/|https?:\/\//);
    await t.http().delete(`/api/v1/vendor/capture-evidence/${res.body.id}`).set(bearer(b)).expect(404);
    await t.http().delete(`/api/v1/vendor/capture-evidence/${res.body.id}`).set(bearer(a)).expect(204);
    await t.http().delete(`/api/v1/vendor/capture-evidence/${res.body.id}`).set(bearer(a)).expect(204);
  });

  it('while evidence writes are off: 503 EVIDENCE_STORAGE_UNAVAILABLE, nothing stored', async () => {
    store.enabled = false;
    try {
      const before = await t.prisma.captureEvidence.count({ where: { productId: productA } });
      const res = await post(a, productA, 2).expect(503);
      expect(res.body.code).toBe('EVIDENCE_STORAGE_UNAVAILABLE');
      expect(await t.prisma.captureEvidence.count({ where: { productId: productA } })).toBe(before);
    } finally {
      store.enabled = true;
    }
  });

  it('DELETE of an unknown or foreign set is 404; the route is vendor-only', async () => {
    const id = '0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f80';
    await t.http().delete(`/api/v1/vendor/capture-evidence/${id}`).set(bearer(a)).expect(404);
    await t.http().delete(`/api/v1/vendor/capture-evidence/${id}`).set(bearer(admin)).expect(403);
  });
});
