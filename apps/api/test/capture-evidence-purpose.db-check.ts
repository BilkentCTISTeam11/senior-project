/**
 * OC-10a part 2a against a real PostgreSQL: the evidence purpose (review B1), the product photo set and its database checks,
 * the approval rule, the consent version per purpose (B2) and the append-only frame list (M7). Real SQL, real services, the
 * real sweep and the real approve handler; the evidence bucket is an in-memory stand-in (no storage, network, Redis or AppModule).
 *
 * Runs only against a disposable local database named in CAPTURE_EVIDENCE_DB_CHECK_DATABASE (and equal to DATABASE_URL's),
 * migrated to head (20261114200000_capture_evidence_purpose), never one of the shared development databases:
 *   CAPTURE_EVIDENCE_DB_CHECK_DATABASE=oc10a_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc10a_tmp_xxxx \
 *     pnpm --filter @keyif/api test:capture-evidence-db:reviewed
 * It creates its own users, plan, vendor and products and deletes them afterwards.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminAssetsController } from '../src/admin/admin-assets.controller';
import { AuditService } from '../src/audit/audit.service';
import type { AuthUser } from '../src/auth/auth.types';
import { CaptureEvidenceService } from '../src/capture-evidence/capture-evidence.service';
import { CaptureEvidenceSweep } from '../src/capture-evidence/capture-evidence.sweep';
import { PHOTO_MODEL_ASSET_TIER, startsWithFrames } from '../src/capture-evidence/evidence-purpose';
import { NO_PHOTO_SET_RUNS } from '../src/capture-evidence/photo-set-run.seam';
import { ProductPhotoSetService } from '../src/capture-evidence/product-photo-set.service';
import type { AppConfigService } from '../src/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';
import type { EvidenceStorage } from '../src/storage/evidence-storage.service';
import type { StorageService } from '../src/storage/storage.service';
import { type ConsentPolicy, type ConsentTexts, DEFAULT_CONSENT_POLICY, legalConsentTexts } from '../src/users/consent';
import { objectCaptureTextSha } from './helpers/object-capture-texts';

const SHARED = ['keyif', 'keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif_catalog_e2e', 'postgres'];
const run = randomUUID().slice(0, 8);
const application = `oc10a-db-check-${run}`;
let observer: pg.Client;
const pools: PrismaService[] = [];
let evidence: CaptureEvidenceService;
let sets: ProductPhotoSetService;
let otherSets: ProductPhotoSetService;
let sweep: CaptureEvidenceSweep;
let approvals: AdminAssetsController;
/** `user` holds OBJECT_CAPTURE version 2, `scanner` version 1 only; both are members of the vendor. */
const ids = { user: randomUUID(), scanner: randomUUID(), admin: randomUUID(), plan: randomUUID(), vendor: randomUUID(), products: [] as string[] };
let categoryId: string;
let photos: Buffer[];

const bucket = { objects: new Map<string, Buffer>(), deleted: [] as string[], failPutAt: -1 };
const storage = {
  enabled: true,
  configured: true,
  whenReady: async () => true,
  recheck: async () => true,
  putEvidence: async (id: string, frame: number, body: Buffer) => { if (frame === bucket.failPutAt) throw new Error('put refused'); bucket.objects.set(`${id}/${frame}`, body); },
  getEvidence: async (id: string, frame: number) => { const data = bucket.objects.get(`${id}/${frame}`); if (!data) throw new Error('missing'); return data; },
  deleteEvidence: async (id: string, frame: number) => { bucket.deleted.push(`${id}/${frame}`); bucket.objects.delete(`${id}/${frame}`); },
} as unknown as EvidenceStorage;
/** As it will be once part 2c has written version 2, the policy's latest version is 2 and the text is released. */
const policy: ConsentPolicy = { ...DEFAULT_CONSENT_POLICY, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 2 } };
// OC-08d consent review: the shipped texts' own sha256 (a consent row counts only when it matches one), treated as released.
const texts: ConsentTexts = { sha256: (type, version, locale) => (version <= 2 ? legalConsentTexts.sha256(type, version, locale) : undefined), approved: () => true };

async function product(): Promise<string> {
  const id = randomUUID();
  ids.products.push(id);
  await observer.query(`INSERT INTO products(id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
    VALUES ($1, $2, $3, 'OC-10a fixture', $4, 1, 1, 1, 1, 'OBJECT', 'DRAFT', now())`, [id, ids.vendor, categoryId, `oc10a-${id}`]);
  return id;
}
async function scan(productId: string, status = 'ADMIN_REVIEW'): Promise<string> {
  const id = randomUUID();
  await observer.query(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', $3, (SELECT coalesce(max(version), 0) + 1 FROM assets_3d WHERE product_id = $2), now())`, [id, productId, status]);
  return id;
}
const create = (service: ProductPhotoSetService, productId: string, over: { userId?: string; replace?: boolean; from?: number } = {}) =>
  service.create({ vendorId: ids.vendor, productId, userId: over.userId ?? ids.user, photos: photos.slice(over.from ?? 0, (over.from ?? 0) + 3), slots: 'FRONT,DIAGONAL_RIGHT,SIDE', replace: over.replace ?? false });
const append = (service: ProductPhotoSetService, productId: string, index: number, slot = 'CLOSEUP') =>
  service.append({ vendorId: ids.vendor, productId, userId: ids.user, photos: [photos[index]!], slots: slot });
const row = async (id: string) => (await observer.query(
  `SELECT *, expires_at <= now() AS expired, expires_at = created_at + interval '30 days' AS full_term FROM capture_evidence WHERE id = $1`, [id])).rows[0];
/** A raw insert of a product set, for the constraint cases. */
const insertSet = (productId: string, over: Record<string, unknown> = {}) => {
  const v = { asset: null as string | null, slots: '["FRONT","SIDE"]', frames: 2, consent: 2, purpose: 'PRODUCT_PHOTOS', ...over };
  return observer.query(`INSERT INTO capture_evidence(id, vendor_id, product_id, asset_id, uploaded_by_id, purpose, frame_count, slots, consent_version, created_at, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6::"CaptureEvidencePurpose", $7, $8::jsonb, $9, date_trunc('milliseconds', LOCALTIMESTAMP), date_trunc('milliseconds', LOCALTIMESTAMP) + interval '30 days')`,
  [randomUUID(), ids.vendor, productId, v.asset, ids.user, v.purpose, v.frames, v.slots, v.consent]);
};

beforeAll(async () => {
  const name = process.env.CAPTURE_EVIDENCE_DB_CHECK_DATABASE ?? '';
  const url = new URL(process.env.DATABASE_URL ?? 'invalid:');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('STOP: a local PostgreSQL is required');
  if (!name || url.pathname !== `/${name}` || SHARED.includes(name) || !/^[a-z0-9_]+$/.test(name)) throw new Error('STOP: DATABASE_URL must name the disposable database given in CAPTURE_EVIDENCE_DB_CHECK_DATABASE');
  Object.assign(process.env, { PGAPPNAME: application, PGOPTIONS: '-c lock_timeout=5000' });
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  await observer.connect();
  expect((await observer.query('SELECT current_database() AS db')).rows[0].db).toBe(name);
  expect((await observer.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'capture_evidence' AND column_name IN ('purpose', 'slots')`)).rows[0].n).toBe(2);

  categoryId = (await observer.query(`SELECT c.id FROM categories c WHERE NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)
    AND EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = c.id) ORDER BY c.slug LIMIT 1`)).rows[0].id;
  await observer.query(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'OC-10a', now()), ($3, $4, 'x', 'VENDOR_USER', 'OC-10a scanner', now()), ($5, $6, 'x', 'ADMIN', 'OC-10a admin', now())`,
    [ids.user, `oc10a-${run}@test.local`, ids.scanner, `oc10a-scanner-${run}@test.local`, ids.admin, `oc10a-admin-${run}@test.local`]);
  await observer.query(`INSERT INTO plan_definitions(id, audience, code, name) VALUES ($1, 'VENDOR', $2, 'OC-10a')`, [ids.plan, `oc10a_${run}`]);
  await observer.query(`INSERT INTO vendor_profiles(id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'OC-10a', $3, '1', $4, 'APPROVED', now())`,
    [ids.vendor, ids.user, `oc10a-${run}`, ids.plan]);
  await observer.query(`INSERT INTO vendor_members(id, vendor_id, user_id, role) VALUES ($1, $2, $3, 'OWNER'), ($4, $2, $5, 'MEMBER')`, [randomUUID(), ids.vendor, ids.user, randomUUID(), ids.scanner]);
  await observer.query(`INSERT INTO user_consents(id, user_id, type, text_version, text_sha256, locale) VALUES ($1, $2, 'OBJECT_CAPTURE', 2, $5, 'tr'), ($3, $4, 'OBJECT_CAPTURE', 1, $6, 'tr')`,
    [randomUUID(), ids.user, randomUUID(), ids.scanner, objectCaptureTextSha(2, 'tr'), objectCaptureTextSha(1, 'tr')]);

  // The check's vendor is on the list (`PHOTO_MODEL_VENDOR_IDS`): the photo-set routes refuse every other vendor (part 7 review, M1).
  const config = { get: () => url.href, isProduction: true, isTest: true, photoModel: { enabled: true, allowedVendorIds: [ids.vendor] } } as unknown as AppConfigService;
  for (let i = 0; i < 3; i++) { const p = new PrismaService(config); await p.$connect(); pools.push(p); }
  evidence = new CaptureEvidenceService(pools[0]!, storage, new AuditService(pools[0]!), DEFAULT_CONSENT_POLICY, texts, config);
  sets = new ProductPhotoSetService(pools[0]!, storage, evidence, config, policy, texts, NO_PHOTO_SET_RUNS);
  const otherEvidence = new CaptureEvidenceService(pools[1]!, storage, new AuditService(pools[1]!), DEFAULT_CONSENT_POLICY, texts, config);
  otherSets = new ProductPhotoSetService(pools[1]!, storage, otherEvidence, config, policy, texts, NO_PHOTO_SET_RUNS);
  sweep = new CaptureEvidenceSweep(pools[0]!, storage, config);
  approvals = new AdminAssetsController(pools[2]!, new AuditService(pools[2]!), { presignReviewGet: async () => 'unused' } as unknown as StorageService,
    new CaptureEvidenceService(pools[2]!, storage, new AuditService(pools[2]!), DEFAULT_CONSENT_POLICY, texts, config));
  photos = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(index =>
    sharp({ create: { width: 2400 + 16 * index, height: 1600, channels: 3, background: { r: 30 * index, g: 120, b: 220 - 25 * index } } }).jpeg().toBuffer()));
});

afterAll(async () => {
  for (const p of pools) await p.$disconnect().catch(() => undefined);
  if (!observer) return;
  await observer.query('BEGIN');
  await observer.query(`SET LOCAL keyif.audit_maintenance = 'on'`);
  await observer.query('DELETE FROM admin_audit_logs WHERE actor_id = ANY($1::text[])', [[ids.admin, ids.user, ids.scanner]]);
  await observer.query('DELETE FROM capture_evidence WHERE vendor_id = $1 OR product_id = ANY($2::text[]) OR uploaded_by_id = ANY($3::text[])', [ids.vendor, ids.products, [ids.user, ids.scanner]]);
  await observer.query('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
  await observer.query('DELETE FROM vendor_profiles WHERE id = $1', [ids.vendor]);
  await observer.query('DELETE FROM plan_definitions WHERE id = $1', [ids.plan]);
  await observer.query('DELETE FROM users WHERE id = ANY($1::text[])', [[ids.user, ids.scanner, ids.admin]]);
  await observer.query('COMMIT');
  const left = (await observer.query('SELECT (SELECT count(*)::int FROM capture_evidence WHERE uploaded_by_id = ANY($1::text[])) + (SELECT count(*)::int FROM products WHERE id = ANY($2::text[])) AS n', [[ids.user, ids.scanner], ids.products])).rows[0].n;
  await observer.end();
  expect(left).toBe(0);
});

describe('OC-10a evidence purpose against PostgreSQL', () => {
  it('review B1: a product set has no asset, is live through every reader, and the sweep leaves it and its objects alone', async () => {
    const p = await product();
    const set = await create(sets, p);
    const r = await row(set.id);
    expect(r).toMatchObject({ purpose: 'PRODUCT_PHOTOS', asset_id: null, frame_count: 3, slots: ['FRONT', 'DIAGONAL_RIGHT', 'SIDE'], consent_version: 2, purge_lease_until: null, expired: false, full_term: true });
    expect(r.frames.map((frame: { width: number }) => frame.width)).toEqual([2048, 2048, 2048]);
    expect(await sets.view(p)).toMatchObject({ id: set.id, frontIndex: 0, missing: [] });
    expect(await evidence.readFrames(set.id)).toHaveLength(3);
    // Not claimed, not purged, objects still there, over two sweeps.
    expect((await sweep.claim()).map(c => c.id)).not.toContain(set.id);
    await sweep.runOnce();
    await sweep.runOnce();
    expect((await row(set.id)).purged_at).toBeNull();
    expect([0, 1, 2].every(n => bucket.objects.has(`${set.id}/${n}`))).toBe(true);
    expect(await evidence.readFrames(set.id)).toHaveLength(3);
  });

  it('review B1: a scan set that lost its asset is still due and swept, and was never readable without it', async () => {
    const p = await product();
    const a = await scan(p);
    const set = await evidence.upload({ vendorId: ids.vendor, productId: p, assetId: a, userId: ids.scanner, frames: photos.slice(0, 2) });
    expect((await row(set.id)).purpose).toBe('SCAN_FRAMES');
    // ON DELETE SET NULL: the asset CHECK must not stand in the way of deleting a scan.
    await observer.query('DELETE FROM assets_3d WHERE id = $1', [a]);
    expect(await row(set.id)).toMatchObject({ asset_id: null, purpose: 'SCAN_FRAMES', expired: false });
    await expect(evidence.readFrames(set.id)).rejects.toMatchObject({ status: 404 });
    await sweep.runOnce();
    expect((await row(set.id)).purged_at).not.toBeNull();
    expect(bucket.objects.has(`${set.id}/0`)).toBe(false);
  });

  it('a product set is swept like any other once it expires, when its product is soft-deleted, and when its vendor is gone', async () => {
    const p1 = await product();
    const withdrawn = await create(sets, p1);
    await evidence.withdrawByVendor(ids.vendor, withdrawn.id);
    expect(await sets.view(p1)).toBeNull();
    const p2 = await product();
    const soft = await create(sets, p2);
    await observer.query('UPDATE products SET deleted_at = now() WHERE id = $1', [p2]);
    await expect(evidence.readFrames(soft.id)).rejects.toMatchObject({ status: 404 });
    await sweep.runOnce();
    expect((await row(withdrawn.id)).purged_at).not.toBeNull();
    expect((await row(soft.id)).purged_at).not.toBeNull();
    // A purged product set keeps its slots (no personal data) and satisfies every CHECK.
    expect(await row(soft.id)).toMatchObject({ frames: [], slots: ['FRONT', 'DIAGONAL_RIGHT', 'SIDE'] });
  });

  it('the CHECKs: a product set never has an asset, has one slot per frame and a consent of at least 2; scan frames have no slots', async () => {
    const p = await product();
    const a = await scan(p);
    await expect(insertSet(p, { asset: a })).rejects.toMatchObject({ constraint: 'capture_evidence_product_photos_asset_check' });
    await expect(insertSet(p, { frames: 3 })).rejects.toMatchObject({ constraint: 'capture_evidence_slots_check' });
    await expect(insertSet(p, { slots: '{"0":"FRONT"}' })).rejects.toMatchObject({ constraint: 'capture_evidence_slots_check' });
    await expect(insertSet(p, { consent: 1 })).rejects.toMatchObject({ constraint: 'capture_evidence_product_photos_consent_check' });
    await expect(insertSet(p, { purpose: 'SCAN_FRAMES', asset: a, consent: 1 })).rejects.toMatchObject({ constraint: 'capture_evidence_slots_check' });
    await expect(insertSet(p, { purpose: 'SCAN_FRAMES', asset: a, consent: 1, slots: '[]' })).resolves.toBeDefined();
    await expect(insertSet(p)).resolves.toBeDefined();
  });

  it('the unique index: a second product set at full term on one product is refused; an ended one does not count', async () => {
    const p = await product();
    await insertSet(p);
    await expect(insertSet(p)).rejects.toMatchObject({ constraint: 'capture_evidence_product_photos_key' });
    await observer.query(`UPDATE capture_evidence SET expires_at = LEAST(expires_at, now()) WHERE product_id = $1`, [p]);
    await expect(insertSet(p)).resolves.toBeDefined();
    // Scan sets are not in the index: a product may hold many.
    const a = await scan(p);
    await insertSet(p, { purpose: 'SCAN_FRAMES', asset: a, consent: 1, slots: '[]' });
    await insertSet(p, { purpose: 'SCAN_FRAMES', asset: a, consent: 1, slots: '[]' });
  });

  it('one live set per product: a second create is 409 without replace; with it the earlier set ends and exactly one is live', async () => {
    const p = await product();
    const first = await create(sets, p);
    await expect(create(sets, p, { from: 3 })).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_SET_EXISTS' } });
    const second = await create(sets, p, { from: 3, replace: true });
    expect(await row(first.id)).toMatchObject({ expired: true, full_term: false });
    expect(await row(second.id)).toMatchObject({ expired: false, full_term: true });
    expect((await sets.view(p))!.id).toBe(second.id);
    expect((await observer.query(`SELECT count(*)::int AS n FROM capture_evidence WHERE product_id = $1 AND purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL AND expires_at > now()`, [p])).rows[0].n).toBe(1);
  });

  it('review M1: a replacement whose photos cannot be stored leaves the old set live and readable; only the new row ends, and it never held the index', async () => {
    const p = await product();
    const first = await create(sets, p);
    bucket.failPutAt = 2;
    try {
      await expect(create(sets, p, { from: 3, replace: true })).rejects.toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    } finally {
      bucket.failPutAt = -1;
    }
    expect(await row(first.id)).toMatchObject({ expired: false, full_term: true, frame_count: 3 });
    expect((await sets.view(p))!.id).toBe(first.id);
    expect(await evidence.readFrames(first.id)).toHaveLength(3);
    const failed = (await observer.query(`SELECT id, expires_at <= now() AS expired, expires_at = created_at + interval '30 days' AS full_term, frames, purge_lease_until
      FROM capture_evidence WHERE product_id = $1 AND id <> $2`, [p, first.id])).rows;
    expect(failed).toEqual([expect.objectContaining({ expired: true, full_term: false, frames: [], purge_lease_until: null })]);
    // The sweep takes the failed row and what it had written, not the old set.
    await sweep.runOnce();
    expect((await row(failed[0].id)).purged_at).not.toBeNull();
    expect((await row(first.id)).purged_at).toBeNull();
    // Repeated with storage back, the replacement goes through and the old set ends with it.
    const second = await create(sets, p, { from: 3, replace: true });
    expect(await row(first.id)).toMatchObject({ expired: true, full_term: false });
    expect(await row(second.id)).toMatchObject({ expired: false, full_term: true });
    expect((await sets.view(p))!.id).toBe(second.id);
  });

  it('a new set is short of its full term while its photos are written, so it never collides with the present set in the unique index', async () => {
    const p = await product();
    const first = await create(sets, p);
    let pending: { expired: boolean; full_term: boolean; short: boolean } | undefined;
    const put = (storage as unknown as { putEvidence: (id: string, frame: number, body: Buffer) => Promise<void> }).putEvidence;
    (storage as unknown as { putEvidence: typeof put }).putEvidence = async (id, frame, body) => {
      if (frame === 0 && id !== first.id) {
        pending = (await observer.query(`SELECT expires_at <= now() AS expired, expires_at = created_at + interval '30 days' AS full_term,
          expires_at = created_at + interval '30 days' - interval '1 millisecond' AS short FROM capture_evidence WHERE id = $1`, [id])).rows[0];
        // The old set is still the live one at this moment.
        expect((await otherSets.view(p))!.id).toBe(first.id);
      }
      return put(id, frame, body);
    };
    try {
      await create(sets, p, { from: 3, replace: true });
    } finally {
      (storage as unknown as { putEvidence: typeof put }).putEvidence = put;
    }
    expect(pending).toEqual({ expired: false, full_term: false, short: true });
  });

  it('OC-10a: the scan sets\' limit of 20 does not count the product\'s photo set', async () => {
    const p = await product();
    await create(sets, p);
    for (let i = 0; i < 20; i++) await evidence.upload({ vendorId: ids.vendor, productId: p, assetId: await scan(p), userId: ids.scanner, frames: [photos[0]!] });
    await expect(evidence.upload({ vendorId: ids.vendor, productId: p, assetId: await scan(p), userId: ids.scanner, frames: [photos[0]!] }))
      .rejects.toMatchObject({ status: 409, response: { code: 'EVIDENCE_LIMIT' } });
    expect(await sets.view(p)).not.toBeNull();
  });

  it('a set whose 30 days lapsed and which is not purged yet does not block the next create', async () => {
    const p = await product();
    const old = await create(sets, p);
    await observer.query(`UPDATE capture_evidence SET created_at = created_at - interval '31 days', expires_at = expires_at - interval '31 days' WHERE id = $1`, [old.id]);
    expect(await row(old.id)).toMatchObject({ expired: true, full_term: true, purged_at: null });
    const fresh = await create(sets, p, { from: 3 });
    expect(await row(old.id)).toMatchObject({ full_term: false });
    expect((await sets.view(p))!.id).toBe(fresh.id);
  });

  it('two creates at once on one product end with one live set', async () => {
    const p = await product();
    const results = await Promise.allSettled([create(sets, p, { replace: true }), create(otherSets, p, { from: 3, replace: true })]);
    // Each either stored its set or learnt that it was replaced while its objects were written.
    for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ response: { code: 'EVIDENCE_EXPIRED' } });
    expect((await observer.query(`SELECT count(*)::int AS n FROM capture_evidence e LEFT JOIN products p ON p.id = e.product_id
      WHERE e.product_id = $1 AND e.purpose = 'PRODUCT_PHOTOS' AND e.purged_at IS NULL AND e.expires_at > now()`, [p])).rows[0].n).toBe(1);
    expect(await sets.view(p)).not.toBeNull();
  });

  it('review M7: appending only adds behind the last frame; the hashes a version was built from stay a prefix; the 30 days do not move', async () => {
    const p = await product();
    const set = await create(sets, p);
    const before = await row(set.id);
    const builtFrom = (await sets.liveSetOfProduct(p))!.frameShas;
    const view = await append(sets, p, 3);
    await append(otherSets, p, 4, 'BACK');
    const after = await row(set.id);
    expect(after.frame_count).toBe(5);
    expect(after.frames.slice(0, 3)).toEqual(before.frames);
    expect(after.slots).toEqual(['FRONT', 'DIAGONAL_RIGHT', 'SIDE', 'CLOSEUP', 'BACK']);
    expect(after.purge_lease_until).toBeNull();
    expect((await observer.query('SELECT expires_at = $2::timestamp AS same FROM capture_evidence WHERE id = $1', [set.id, before.expires_at])).rows[0].same).toBe(true);
    expect(view.photos.map(photo => photo.index)).toEqual([0, 1, 2, 3]);
    const current = (await sets.liveSetOfProduct(p))!.frameShas;
    expect(startsWithFrames(current, builtFrom)).toBe(true);
    expect(await evidence.readFrames(set.id)).toHaveLength(5);
    // The same photo again is refused; so is the thirteenth.
    await expect(append(sets, p, 3)).rejects.toMatchObject({ status: 409, response: { code: 'PHOTO_DUPLICATE' } });
    await expect(sets.append({ vendorId: ids.vendor, productId: p, userId: ids.user, photos: photos.slice(0, 8).reverse(), slots: Array.from({ length: 8 }, () => 'CLOSEUP').join(',') }))
      .rejects.toMatchObject({ status: 409 });

    // A replaced set no longer starts with what the version was built from: the build is refused.
    await create(sets, p, { from: 5, replace: true });
    expect(startsWithFrames((await sets.liveSetOfProduct(p))!.frameShas, builtFrom)).toBe(false);
  });

  it('two appends at once: one writes, the other is told the set is busy or waits its turn; no frame number is written twice', async () => {
    const p = await product();
    const set = await create(sets, p);
    const results = await Promise.allSettled([append(sets, p, 3), append(otherSets, p, 4)]);
    const stored = await row(set.id);
    const done = results.filter(result => result.status === 'fulfilled').length;
    expect(done).toBeGreaterThanOrEqual(1);
    for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ response: { code: 'PHOTO_SET_BUSY' } });
    expect(stored.frame_count).toBe(3 + done);
    expect(stored.frames).toHaveLength(3 + done);
    expect(new Set(stored.frames.map((frame: { sha256: string }) => frame.sha256)).size).toBe(3 + done);
    expect(await evidence.readFrames(set.id)).toHaveLength(3 + done);
  });

  it('review B2: a grant of version 1 is refused for product photos and still good for scan frames; nothing is stored', async () => {
    const p = await product();
    await expect(create(sets, p, { userId: ids.scanner })).rejects.toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', details: { requiredVersion: 2 } } });
    expect((await observer.query('SELECT count(*)::int AS n FROM capture_evidence WHERE product_id = $1', [p])).rows[0].n).toBe(0);
    const a = await scan(p);
    await expect(evidence.upload({ vendorId: ids.vendor, productId: p, assetId: a, userId: ids.scanner, frames: [photos[0]!] })).resolves.toMatchObject({ frames: 1 });
    // Nor may that member add to the set of someone who holds version 2: the consent is checked first, for the caller.
    const set = await create(sets, p);
    await expect(sets.append({ vendorId: ids.vendor, productId: p, userId: ids.scanner, photos: [photos[5]!], slots: 'CLOSEUP' }))
      .rejects.toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED' } });
    // With version 2 of their own they are still not the set's uploader.
    await observer.query(`INSERT INTO user_consents(id, user_id, type, text_version, text_sha256, locale) VALUES ($1, $2, 'OBJECT_CAPTURE', 2, $3, 'tr')`, [randomUUID(), ids.scanner, objectCaptureTextSha(2, 'tr')]);
    await expect(sets.append({ vendorId: ids.vendor, productId: p, userId: ids.scanner, photos: [photos[5]!], slots: 'CLOSEUP' }))
      .rejects.toMatchObject({ status: 403, response: { code: 'PHOTO_SET_NOT_UPLOADER' } });
    expect((await row(set.id)).frame_count).toBe(3);
    await observer.query(`DELETE FROM user_consents WHERE user_id = $1 AND text_version = 2`, [ids.scanner]);
  });

  it('review B1: approving a photo-model asset expires the product\'s photo set in that transaction; approving a scan does not', async () => {
    const p = await product();
    const set = await create(sets, p);
    // A scan of the same product is approved through the real handler: the product set stays.
    const a = await scan(p);
    await approvals.approve(a, { id: ids.admin } as AuthUser);
    expect((await row(set.id)).expired).toBe(false);
    expect((await sets.view(p))!.id).toBe(set.id);
    // Review of part 10 (M1 b): a photo model's approval without the set it was built from expires NO product set (the live one
    // may be a newer run's); the approve handler refuses such an asset before it gets here.
    await pools[2]!.$transaction(async (tx) => {
      expect(await evidence.expireForApprovedAsset(tx, { id: randomUUID(), repairSourceAssetId: null, productId: p, tier: PHOTO_MODEL_ASSET_TIER })).toBe(0);
    });
    expect((await row(set.id)).expired).toBe(false);
    // A set id that is not this product's expires nothing either.
    const elsewhere = await product();
    const foreign = await create(sets, elsewhere);
    await pools[2]!.$transaction(async (tx) => {
      expect(await evidence.expireForApprovedAsset(tx, { id: randomUUID(), repairSourceAssetId: null, productId: p, tier: PHOTO_MODEL_ASSET_TIER }, foreign.id)).toBe(0);
    });
    expect((await row(foreign.id)).expired).toBe(false);
    // As the approve handler calls it (part 10): with the set the model was built from (the run's evidence id), that set expires.
    await pools[2]!.$transaction(async (tx) => {
      expect(await evidence.expireForApprovedAsset(tx, { id: randomUUID(), repairSourceAssetId: null, productId: p, tier: PHOTO_MODEL_ASSET_TIER }, set.id)).toBe(1);
    });
    expect((await row(set.id)).expired).toBe(true);
    expect(await sets.view(p)).toBeNull();
    await expect(evidence.readFrames(set.id)).rejects.toMatchObject({ status: 404 });
    // A rolled-back approval expires nothing.
    const p2 = await product();
    const kept = await create(sets, p2);
    await pools[2]!.$transaction(async (tx) => {
      await evidence.expireForApprovedAsset(tx, { id: randomUUID(), repairSourceAssetId: null, productId: p2, tier: PHOTO_MODEL_ASSET_TIER }, kept.id);
      throw new Error('rollback');
    }).catch(() => undefined);
    expect((await row(kept.id)).expired).toBe(false);
    await sweep.runOnce();
    expect((await row(set.id)).purged_at).not.toBeNull();
  });

  it('withdrawing the consent expires the person\'s product sets as it does their scan sets', async () => {
    const p = await product();
    const set = await create(sets, p);
    await pools[0]!.$transaction(async (tx) => { expect(await evidence.expireLiveSetsOfUser(tx, ids.user)).toBeGreaterThanOrEqual(1); });
    expect((await row(set.id)).expired).toBe(true);
    expect(await sets.view(p)).toBeNull();
  });
});
