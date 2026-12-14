import { getLegalDocument } from '@keyif/legal';
import sharp from 'sharp';
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EvidenceStorage } from '../src/storage/evidence-storage.service';
import { ConsentEvidenceService } from '../src/users/consent-evidence.service';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, unique, type TestApp } from './helpers/app';
import { grantObjectCapture, OBJECT_CAPTURE_GRANT, OBJECT_CAPTURE_LATEST as OC, OBJECT_CAPTURE_WITHDRAW, objectCaptureBody } from './helpers/consents';

vi.hoisted(() => {
  // OC-08 part 4 adds uploads to this file; the upload's 10-a-minute throttle is not what it tests (CI runs with this off too).
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.OBJECT_CAPTURE_SCAN_ENABLED = 'true'; // OC-19: these routes are the phone scan's (off by default).
});

/**
 * OC-05 capture evidence through the whole app: what only the multipart interceptor enforces (0 and 13 frames, a 5 MB frame,
 * too many parts), the guards, and the 503 while evidence writes are off. The evidence bucket is an in-memory stand-in
 * (EvidenceStorage overridden), so nothing is ever written to a real bucket; the sweep is covered by
 * test/capture-evidence-sweep.db-check.ts.
 *
 * OC-08 part 4: the upload no longer writes the OBJECT_CAPTURE consent. Vendors A and B grant it through
 * `vendor/consents/object-capture/grant` first; vendor C starts without it and covers the refusal, the withdrawal (also while
 * suspended) and what the withdrawal expires.
 */
describe('OC-05 capture evidence upload', () => {
  let t: TestApp;
  let admin: string;
  let a: string;
  let b: string;
  let c: string;
  let cVendorId: string;
  const stamp = unique('oc05');
  const vendorIds: string[] = [];
  const emails: string[] = [];
  let categoryId: string;
  let productA: string;
  let productB: string;
  let productC: string;
  let assetA: string;
  let assetB: string;
  let assetC: string;
  let frame: Buffer;

  async function approvedVendor(label: string): Promise<string> {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return loginAs(t, v.email, v.password);
  }
  const userIdOf = async (token: string): Promise<string> => (await t.http().get('/api/v1/users/me').set(bearer(token)).expect(200)).body.id as string;
  const vendorIdOf = async (token: string): Promise<string> => (await t.http().get('/api/v1/vendor/me').set(bearer(token)).expect(200)).body.id as string;
  const scan = async (productId: string): Promise<string> =>
    (await t.prisma.asset3D.create({ data: { productId, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', status: 'ADMIN_REVIEW', version: 1 } })).id;
  const consentRows = async (token: string) =>
    t.prisma.userConsent.findMany({ where: { userId: await userIdOf(token), type: 'OBJECT_CAPTURE' }, orderBy: { grantedAt: 'asc' } });
  const liveSets = (where: { productId?: string; uploadedById?: string }) =>
    t.prisma.captureEvidence.count({ where: { ...where, purgedAt: null, expiresAt: { gt: new Date() } } });
  const newProduct = async (token: string, name: string): Promise<string> =>
    (await t.http().post('/api/v1/vendor/products').set(bearer(token)).send({ name, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' }).expect(201)).body.id as string;

  const post = (token: string, productId: string, frames: number, extra: (r: Test) => Test = r => r, assetId = assetA) => {
    let r = t.http().post(`/api/v1/vendor/products/${productId}/capture-evidence`).set(bearer(token)).field('assetId', assetId);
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
    assetA = await scan(productA);
    assetB = await scan(productB);
    c = await approvedVendor('C');
    cVendorId = await vendorIdOf(c);
    productC = await newProduct(c, `Lamba ${stamp}`);
    assetC = await scan(productC);
    // OC-08 part 4: the one write path of the consent. C does not grant here.
    await grantObjectCapture(t, a);
    await grantObjectCapture(t, b);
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
    // Outside production the draft text is grantable (as for every consent text); the stand-in storage is on.
    expect(me.body.objectCaptureConsent).toEqual({ required: 1, latest: OC, enabled: true, grantable: true, scanFrames: 'CURRENT', productPhotos: 'CURRENT' });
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
      .field('assetId', assetA).attach('frames', big, 'big.jpg').expect(413);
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
      .field('assetId', assetA).attach('frames', png, 'f.png').expect(400);
    expect(res.body.code).toBe('IMAGE_FORMAT');
  });

  it('a valid upload: 201 with id, count and expiry only; the owner can withdraw it (204, repeatable), another vendor cannot (404)', async () => {
    const res = await post(a, productA, 2).expect(201);
    expect(Object.keys(res.body).sort()).toEqual(['assetId', 'expiresAt', 'frames', 'id']);
    expect(res.body.frames).toBe(2);
    // OC-08 part 4: the set records the grant's version, and the upload wrote no consent row (still the one grant).
    expect((await t.prisma.captureEvidence.findUniqueOrThrow({ where: { id: res.body.id } })).consentVersion).toBe(OC);
    expect((await consentRows(a)).map(r => [r.textVersion, r.withdrawnAt])).toEqual([[OC, null]]);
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
      // OC-08 part 4 / OC-06 06e: /users/me says so, and the client hides the consent step.
      const me = await t.http().get('/api/v1/users/me').set(bearer(a)).expect(200);
      expect(me.body.objectCaptureConsent).toEqual({ required: 1, latest: OC, enabled: false, grantable: true, scanFrames: 'CURRENT', productPhotos: 'CURRENT' });
    } finally {
      store.enabled = true;
    }
  });

  it('DELETE of an unknown or foreign set is 404; the route is vendor-only', async () => {
    const id = '0195f3a2-7c41-7d2e-9a10-3b4c5d6e7f80';
    await t.http().delete(`/api/v1/vendor/capture-evidence/${id}`).set(bearer(a)).expect(404);
    await t.http().delete(`/api/v1/vendor/capture-evidence/${id}`).set(bearer(admin)).expect(403);
  });

  // ───────────────────────────── OC-08 part 4: the OBJECT_CAPTURE consent routes ─────────────────────────────

  it('grant: approved vendor, the shipped text; a repeat is 200 created:false; one row with the text hash, one grant evidence row', async () => {
    const doc = getLegalDocument('OBJECT_CAPTURE', OC, 'tr')!;
    const again = await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(a)).send(objectCaptureBody()).expect(200);
    expect(again.body).toMatchObject({ type: 'OBJECT_CAPTURE', textVersion: OC, created: false });
    const rows = await consentRows(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ textVersion: OC, textSha256: doc.sha256, locale: 'tr', client: 'mobile', withdrawnAt: null });
    const hash = t.app.get(ConsentEvidenceService).userHash(await userIdOf(a));
    const events = await t.prisma.consentEvidence.findMany({ where: { userHash: hash, type: 'OBJECT_CAPTURE' } });
    expect(events.map(e => [e.event, e.version, e.textSha256, e.locale])).toEqual([['grant', OC, doc.sha256, 'tr']]);
  });

  it('grant: a wrong hash, the other locale\'s hash or a version without a text is 400 VALIDATION_FAILED; nothing written', async () => {
    const wrong = await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(c)).send({ ...objectCaptureBody(), textSha256: 'f'.repeat(64) }).expect(400);
    expect(wrong.body.code).toBe('VALIDATION_FAILED');
    const crossed = await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(c)).send({ ...objectCaptureBody(OC, 'tr'), textSha256: objectCaptureBody(OC, 'en').textSha256 }).expect(400);
    expect(crossed.body.code).toBe('VALIDATION_FAILED');
    expect((await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(c)).send({ ...objectCaptureBody(), textVersion: OC + 1 }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    // OC-10a part 2c: the text before the latest is no longer granted (its own hash, so the refusal is about the version).
    expect((await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(c)).send(objectCaptureBody(OC - 1)).expect(400)).body.code).toBe('CONSENT_OUTDATED');
    expect(await consentRows(c)).toEqual([]);
  });

  it('grant: a pending vendor is 403 VENDOR_NOT_APPROVED; customers and admins are 403; the customer :type route does not know the type', async () => {
    const pending = await registerVendor(t, `Test Vendor ${stamp} pending`);
    emails.push(pending.email);
    vendorIds.push(await vendorIdOf(pending.accessToken));
    expect((await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(pending.accessToken)).send(objectCaptureBody()).expect(403)).body.code).toBe('VENDOR_NOT_APPROVED');
    expect(await consentRows(pending.accessToken)).toEqual([]);
    const customer = await registerUser(t);
    emails.push(customer.email);
    expect((await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(customer.accessToken)).send(objectCaptureBody()).expect(403)).body.code).toBe('ROLE_FORBIDDEN');
    expect((await t.http().post(OBJECT_CAPTURE_WITHDRAW).set(bearer(customer.accessToken)).send({}).expect(403)).body.code).toBe('ROLE_FORBIDDEN');
    await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(admin)).send(objectCaptureBody()).expect(403);
    const viaCustomerRoute = await t.http().post('/api/v1/users/me/consents/object_capture').set(bearer(customer.accessToken)).send(objectCaptureBody()).expect(400);
    expect(viaCustomerRoute.body.code).toBe('VALIDATION_FAILED');
    expect(await consentRows(customer.accessToken)).toEqual([]);
  });

  it('upload without a grant: 400 OBJECT_CAPTURE_CONSENT_REQUIRED, no set, and no consent row written', async () => {
    const res = await post(c, productC, 2, r => r, assetC).expect(400);
    expect(res.body.code).toBe('OBJECT_CAPTURE_CONSENT_REQUIRED');
    expect(await t.prisma.captureEvidence.count({ where: { productId: productC } })).toBe(0);
    expect(await consentRows(c)).toEqual([]);
  });

  it('the former consentVersion form field is refused as unknown (400 VALIDATION_FAILED), nothing stored', async () => {
    const before = await t.prisma.captureEvidence.count({ where: { productId: productA } });
    const res = await post(a, productA, 1, r => r.field('consentVersion', '1')).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(await t.prisma.captureEvidence.count({ where: { productId: productA } })).toBe(before);
  });

  it('withdraw: works for a suspended vendor, expires only that user\'s live sets, is repeatable; uploads then need a new grant', async () => {
    // C grants the English text (its own hash), then uploads.
    const granted = await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(c)).send(objectCaptureBody(OC, 'en')).expect(200);
    expect(granted.body).toMatchObject({ type: 'OBJECT_CAPTURE', textVersion: OC, created: true });
    expect((await consentRows(c)).map(r => [r.locale, r.textSha256])).toEqual([['en', getLegalDocument('OBJECT_CAPTURE', OC, 'en')!.sha256]]);
    await post(c, productC, 2, r => r, assetC).expect(201);
    await post(b, productB, 1, r => r, assetB).expect(201);
    const cUser = await userIdOf(c);
    const bUser = await userIdOf(b);
    expect(await liveSets({ uploadedById: cUser })).toBe(1);
    const bLive = await liveSets({ uploadedById: bUser });
    expect(bLive).toBeGreaterThanOrEqual(1);

    await t.prisma.vendorProfile.update({ where: { id: cVendorId }, data: { status: 'SUSPENDED' } });
    try {
      expect((await t.http().post(OBJECT_CAPTURE_GRANT).set(bearer(c)).send(objectCaptureBody()).expect(403)).body.code).toBe('VENDOR_NOT_APPROVED');
      const first = await t.http().post(OBJECT_CAPTURE_WITHDRAW).set(bearer(c)).send({}).expect(200);
      expect(first.body).toEqual({ withdrawn: true, expiredSets: 1 });
      const again = await t.http().post(OBJECT_CAPTURE_WITHDRAW).set(bearer(c)).send({}).expect(200);
      expect(again.body).toEqual({ withdrawn: false, expiredSets: 0 });
    } finally {
      await t.prisma.vendorProfile.update({ where: { id: cVendorId }, data: { status: 'APPROVED' } });
    }
    expect(await liveSets({ uploadedById: cUser })).toBe(0);
    expect(await liveSets({ uploadedById: bUser })).toBe(bLive);
    // Expired, not purged: the sweep deletes the objects later.
    expect(await t.prisma.captureEvidence.count({ where: { uploadedById: cUser, purgedAt: null } })).toBe(1);
    expect((await consentRows(c)).map(r => r.withdrawnAt !== null)).toEqual([true]);
    const hash = t.app.get(ConsentEvidenceService).userHash(cUser);
    expect((await t.prisma.consentEvidence.findMany({ where: { userHash: hash, type: 'OBJECT_CAPTURE' }, orderBy: { at: 'asc' } })).map(e => e.event)).toEqual(['grant', 'withdraw']);

    expect((await post(c, productC, 1, r => r, assetC).expect(400)).body.code).toBe('OBJECT_CAPTURE_CONSENT_REQUIRED');
    const me = await t.http().get('/api/v1/users/me').set(bearer(c)).expect(200);
    expect(me.body.consents.filter((x: { type: string }) => x.type === 'OBJECT_CAPTURE').map((x: { withdrawnAt: string | null }) => x.withdrawnAt !== null)).toEqual([true]);
  });
});
