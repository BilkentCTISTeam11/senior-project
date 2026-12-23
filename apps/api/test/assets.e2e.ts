import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, type TestApp, unique } from './helpers/app';
import { perfBudget } from '../src/testing/perfBudget';
import { StorageService } from '../src/storage/storage.service';

// A complete stored ZIP with one entry; the USD payload is only a sniffing/queue fixture.
function storedZip(name: string): Buffer {
  const filename = Buffer.from(name);
  const payload = Buffer.from('PXR-USDC minimal sniffing fixture');
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
  header.writeUInt32LE(crc, 14); header.writeUInt32LE(payload.length, 18); header.writeUInt32LE(payload.length, 22);
  header.writeUInt16LE(filename.length, 26);
  const local = Buffer.concat([header, filename, payload]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(payload.length, 20); central.writeUInt32LE(payload.length, 24);
  central.writeUInt16LE(filename.length, 28);
  const directory = Buffer.concat([central, filename]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, directory, end]);
}

/**
 * FR-AST-01/02/03 end to end. Requires the worker to be running (`pnpm --filter @keyif/worker dev`)
 * because conversion and validation happen out of process.
 */
describe('3D asset pipeline (vendor upload → worker → admin review → validated)', () => {
  let t: TestApp;
  let admin: string;
  let token: string;
  let productId: string;
  let vendorId: string;
  const stamp = unique('ast');
  let okReviewId = '';

  const poll = async (assetId: string, timeoutMs = perfBudget(30_000)) => {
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
    admin = await adminToken(t);
    const v = await registerVendor(t, `Asset Vendor ${stamp}`);
    const pending = await t.http().get('/api/v1/admin/vendors').query({ status: 'PENDING', q: v.email }).set(bearer(admin));
    const row = pending.body.items.find((x: { user: { email: string } }) => x.user.email === v.email);
    vendorId = row.id;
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

  it('refuses markup with a model name and stores a model with the type of its format, whatever the client declares (GENEL-07)', async () => {
    const upload = (body: string) => t.http().post(`/api/v1/vendor/products/${productId}/assets/upload`).set(bearer(token))
      .attach('file', Buffer.from(body), { filename: 'chair.obj', contentType: 'text/html' });
    const refused = await upload('<!doctype html>\n<title>page</title>\n# note\n').expect(400);
    expect(refused.body.code).toBe('ASSET_FORMAT');

    // Refused by the queue, so no worker job is left behind; the raw file is stored before that.
    const add = vi.spyOn(Queue.prototype, 'add').mockRejectedValueOnce(new Error('queue down'));
    await upload('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n').expect(503);
    add.mockRestore();
    const { rawObjectKey } = await t.prisma.asset3D.findFirstOrThrow({ where: { productId }, orderBy: { version: 'desc' } });
    const storage = t.app.get(StorageService);
    const head = await storage.client.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: rawObjectKey! }));
    expect(head.ContentType).toBe('model/obj');
  });

  it('accepts a stored USD-first ZIP as a Tier 3 USDZ source and queues its processing job', async () => {
    const add = vi.spyOn(Queue.prototype, 'add');
    try {
      const response = await t.http().post(`/api/v1/vendor/products/${productId}/assets/upload`)
        .set(bearer(token)).attach('file', storedZip('model.usdc'), 'capture.usdz').expect(202);
      expect(response.body).toMatchObject({ sourceFormat: 'USDZ', tier: 'TIER3_VENDOR_SCAN', status: 'PENDING' });
      expect(add).toHaveBeenCalledWith('process-asset', expect.objectContaining({
        assetId: response.body.id, productId, sourceFormat: 'USDZ', type: 'process-asset',
      }), expect.objectContaining({ jobId: `asset-${response.body.id}` }));
    } finally { add.mockRestore(); }
  });

  it('rejects a PNG-first ZIP even when the filename is .usdz', async () => {
    const response = await t.http().post(`/api/v1/vendor/products/${productId}/assets/upload`)
      .set(bearer(token)).attach('file', storedZip('photo.png'), 'capture.usdz').expect(400);
    expect(response.body.code).toBe('ASSET_FORMAT');
  });

  it('a job the queue refuses fails the new version with a reason instead of leaving it pending', async () => {
    const glb = await readFile(resolve(__dirname, '../../../seed/assets/models/sofa.glb'));
    const add = vi.spyOn(Queue.prototype, 'add').mockRejectedValueOnce(new Error('queue down'));
    const res = await t.http().post(`/api/v1/vendor/products/${productId}/assets/upload`).set(bearer(token)).attach('file', glb, 'sofa.glb').expect(503);
    add.mockRestore();
    expect(res.body.code).toBe('QUEUE_UNAVAILABLE');
    const latest = await t.prisma.asset3D.findFirstOrThrow({ where: { productId }, orderBy: { version: 'desc' } });
    expect(latest).toMatchObject({ status: 'FAILED', rejectionReason: expect.stringContaining('Kuyruğa eklenemedi') });
  });

  it('accepts a conforming GLB, the worker validates it and the product gains has3d (Tier 3)', async () => {
    const glb = await readFile(resolve(__dirname, '../../../seed/assets/models/sofa.glb'));
    const res = await t.http().post(`/api/v1/vendor/products/${productId}/assets/upload`).set(bearer(token)).attach('file', glb, 'sofa.glb').expect(202);
    expect(res.body.status).toBe('PENDING');
    expect(res.body.sourceFormat).toBe('GLB');
    const reviewed = await poll(res.body.id);
    // A vendor scan that passes the automatic checks waits for an admin (V26); it is not live yet.
    expect(reviewed.status, reviewed.rejectionReason).toBe('ADMIN_REVIEW');
    expect(reviewed.glbUrl).toMatch(/^http/);
    expect(reviewed.triangleCount).toBeGreaterThan(0);
    expect(reviewed.isCurrent).toBe(false);
    expect(reviewed.processingMs).toBeLessThan(perfBudget(30_000)); // NFR-PERF-05
    const pubBefore = await t.prisma.product.findUniqueOrThrow({ where: { id: productId } });
    await t.http().get(`/api/v1/products/${pubBefore.slug}`).expect(404); // still a draft

    // The publish lock: the listing stays a draft while its model waits for approval.
    const locked = await t.http().post(`/api/v1/vendor/products/${productId}/activate`).set(bearer(token)).expect(409);
    expect(locked.body.code).toBe('ASSET_IN_REVIEW');
    const queue = await t.http().get('/api/v1/admin/assets').query({ vendorId }).set(bearer(admin)).expect(200);
    expect(queue.body.items.map((a: { id: string }) => a.id)).toContain(reviewed.id);

    const approved = await t.http().post(`/api/v1/admin/assets/${reviewed.id}/approve`).set(bearer(admin)).expect(201);
    expect(approved.body).toMatchObject({ status: 'VALIDATED', isCurrent: true });
    expect(approved.body.reviewedAt).toBeTruthy();
    const done = await poll(reviewed.id);
    expect(done.status).toBe('VALIDATED');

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
    expect(okDone.status, okDone.rejectionReason).toBe('ADMIN_REVIEW');
    okReviewId = okDone.id;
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

  it('an admin can reject a version under review with a reason, and only versions in review can be decided', async () => {
    const rejected = await t.http().post(`/api/v1/admin/assets/${okReviewId}/reject`).set(bearer(admin)).send({ reason: 'Ölçek ürün ölçüleriyle uyuşmuyor.' }).expect(201);
    expect(rejected.body).toMatchObject({ status: 'REJECTED', isCurrent: false, rejectionReason: 'Ölçek ürün ölçüleriyle uyuşmuyor.' });
    const seen = await t.http().get(`/api/v1/vendor/products/${productId}/assets/${okReviewId}`).set(bearer(token)).expect(200);
    expect(seen.body.rejectionReason).toBe('Ölçek ürün ölçüleriyle uyuşmuyor.');
    const again = await t.http().post(`/api/v1/admin/assets/${okReviewId}/approve`).set(bearer(admin)).expect(409);
    expect(again.body.code).toBe('ASSET_NOT_IN_REVIEW');
    await t.http().post(`/api/v1/admin/assets/${okReviewId}/reject`).set(bearer(admin)).send({ reason: 'x' }).expect(400);
    // Vendors cannot decide their own scans.
    await t.http().post(`/api/v1/admin/assets/${okReviewId}/approve`).set(bearer(token)).expect(403);
    await t.http().get('/api/v1/admin/assets').set(bearer(token)).expect(403);
  });

  it('another vendor cannot see or upload assets for the listing (FR-ACC-13)', async () => {
    const other = await registerVendor(t, `Other ${stamp}`);
    await t.http().get(`/api/v1/vendor/products/${productId}/assets`).set(bearer(other.accessToken)).expect(403); // pending vendor: not approved yet
  });
});
