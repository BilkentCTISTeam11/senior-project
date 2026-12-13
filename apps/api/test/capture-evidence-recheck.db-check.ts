/**
 * Review of the size re-check (2026-11-16, M1 and M3) against a real PostgreSQL: the move of a scan's photos to the version a
 * re-check makes, an upload addressed to the old version afterwards, two re-checks after a refused enqueue, the approval of
 * the re-checked version, and a size-check mark left RUNNING. Real SQL and real services (`VendorAssetsController.sizeRecheck`,
 * `CaptureEvidenceService.upload`, `AdminAssetsController.approve`); the raw-file storage, the queue and the evidence bucket are
 * in-memory stand-ins (no storage, network, Redis or AppModule).
 *
 * Runs only against a disposable local database named in CAPTURE_EVIDENCE_DB_CHECK_DATABASE (and equal to DATABASE_URL's),
 * migrated to head (20261213110600_asset_capture_facts), never one of the shared development databases:
 *   CAPTURE_EVIDENCE_DB_CHECK_DATABASE=oc_recheck_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc_recheck_tmp_xxxx \
 *     pnpm --filter @keyif/api test:capture-evidence-db:reviewed
 * (the script runs this file with the other capture-evidence db checks). It creates its own users, plan, vendor and products
 * and deletes them afterwards.
 */
import { randomUUID } from 'node:crypto';
import type { AssetJob } from '@keyif/jobs';
import type { Queue } from 'bullmq';
import type { Request } from 'express';
import pg from 'pg';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminAssetsController } from '../src/admin/admin-assets.controller';
import { VendorAssetsController } from '../src/assets/vendor-assets.controller';
import { AuditService } from '../src/audit/audit.service';
import type { AuthUser } from '../src/auth/auth.types';
import { CaptureEvidenceService } from '../src/capture-evidence/capture-evidence.service';
import type { AppConfigService } from '../src/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';
import type { EvidenceStorage } from '../src/storage/evidence-storage.service';
import type { StorageService } from '../src/storage/storage.service';
import type { TenantService } from '../src/tenancy/tenant.service';
import { type ConsentTexts, DEFAULT_CONSENT_POLICY, legalConsentTexts } from '../src/users/consent';
import { objectCaptureTextSha } from './helpers/object-capture-texts';

const SHARED = ['keyif', 'keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif_catalog_e2e', 'postgres', 'oc_test_1115'];
const run = randomUUID().slice(0, 8);
const application = `oc-recheck-db-check-${run}`;
let observer: pg.Client;
const pools: PrismaService[] = [];
let evidence: CaptureEvidenceService;
let vendorAssets: VendorAssetsController;
let approvals: AdminAssetsController;
const ids = { user: randomUUID(), admin: randomUUID(), plan: randomUUID(), vendor: randomUUID(), products: [] as string[] };
let categoryId: string;
let photos: Buffer[];

const bucket = new Map<string, Buffer>();
const evidenceStorage = {
  enabled: true, configured: true, whenReady: async () => true, recheck: async () => true,
  putEvidence: async (id: string, frame: number, body: Buffer) => { bucket.set(`${id}/${frame}`, body); },
  getEvidence: async (id: string, frame: number) => { const data = bucket.get(`${id}/${frame}`); if (!data) throw new Error('missing'); return data; },
  deleteEvidence: async (id: string, frame: number) => { bucket.delete(`${id}/${frame}`); },
} as unknown as EvidenceStorage;
const texts: ConsentTexts = { sha256: (type, version, locale) => (version <= 2 ? legalConsentTexts.sha256(type, version, locale) : undefined), approved: () => true };
/** The queue the re-check's job goes to; `refuse` makes it refuse (Redis down). */
const queue = { refuse: false, jobs: [] as string[], add: async (_name: string, job: AssetJob) => { if (queue.refuse) throw new Error('redis down'); queue.jobs.push(job.assetId); } };

const RAW = (productId: string) => `products/${productId}/raw/m0abc-${run}.usdz`;
const SIZE_ONLY = JSON.stringify({ issues: [{ code: 'SCALE_MISMATCH', params: { model: '0.50 × 0.50 × 0.90', listing: '1.00 × 1.00 × 1.80', units: 0 } }], text: 'x' });
const user = () => ({ id: ids.user, role: 'VENDOR_USER' }) as AuthUser;
const req = { method: 'POST', originalUrl: '/', res: { status: () => undefined } } as unknown as Request;

/** A product listed 1 × 1 × 1 m, and its scan v1, turned down by the worker against 1.00 × 1.00 × 1.80 (a size since corrected). */
async function scannedProduct(repairMetadata: unknown = { sizeCheck: 'NO_REPAIR' }): Promise<{ productId: string; v1: string }> {
  const productId = randomUUID();
  ids.products.push(productId);
  await observer.query(`INSERT INTO products(id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
    VALUES ($1, $2, $3, 'Re-check fixture', $4, 1, 1, 1, 1, 'OBJECT', 'DRAFT', now())`, [productId, ids.vendor, categoryId, `oc-recheck-${productId}`]);
  const v1 = randomUUID();
  await observer.query(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, raw_object_key, rejection_reason, repair_metadata, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'USDZ', 'REJECTED', 1, $3, $4, $5::jsonb, now())`, [v1, productId, RAW(productId), SIZE_ONLY, JSON.stringify(repairMetadata)]);
  return { productId, v1 };
}
const upload = (productId: string, assetId: string, frames = photos.slice(0, 2)) =>
  evidence.upload({ vendorId: ids.vendor, productId, assetId, userId: ids.user, frames });
const recheck = (productId: string, assetId: string) => vendorAssets.sizeRecheck(ids.vendor, productId, assetId, user(), req);
const setRow = async (id: string) => (await observer.query(`SELECT asset_id, expires_at > now() AS live FROM capture_evidence WHERE id = $1`, [id])).rows[0] as { asset_id: string; live: boolean };

beforeAll(async () => {
  const name = process.env.CAPTURE_EVIDENCE_DB_CHECK_DATABASE ?? '';
  const url = new URL(process.env.DATABASE_URL ?? 'invalid:');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('STOP: a local PostgreSQL is required');
  if (!name || url.pathname !== `/${name}` || SHARED.includes(name) || !/^[a-z0-9_]+$/.test(name)) throw new Error('STOP: DATABASE_URL must name the disposable database given in CAPTURE_EVIDENCE_DB_CHECK_DATABASE');
  Object.assign(process.env, { PGAPPNAME: application, PGOPTIONS: '-c lock_timeout=5000' });
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  await observer.connect();
  expect((await observer.query('SELECT current_database() AS db')).rows[0].db).toBe(name);
  expect((await observer.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'assets_3d' AND column_name = 'capture_facts'`)).rows[0].n).toBe(1);

  categoryId = (await observer.query(`SELECT c.id FROM categories c WHERE NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)
    AND EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = c.id) ORDER BY c.slug LIMIT 1`)).rows[0].id;
  await observer.query(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'Re-check', now()), ($3, $4, 'x', 'ADMIN', 'Re-check admin', now())`,
    [ids.user, `oc-recheck-${run}@test.local`, ids.admin, `oc-recheck-admin-${run}@test.local`]);
  await observer.query(`INSERT INTO plan_definitions(id, audience, code, name) VALUES ($1, 'VENDOR', $2, 'Re-check')`, [ids.plan, `oc_recheck_${run}`]);
  await observer.query(`INSERT INTO vendor_profiles(id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'Re-check', $3, '1', $4, 'APPROVED', now())`,
    [ids.vendor, ids.user, `oc-recheck-${run}`, ids.plan]);
  await observer.query(`INSERT INTO vendor_members(id, vendor_id, user_id, role) VALUES ($1, $2, $3, 'OWNER')`, [randomUUID(), ids.vendor, ids.user]);
  await observer.query(`INSERT INTO user_consents(id, user_id, type, text_version, text_sha256, locale) VALUES ($1, $2, 'OBJECT_CAPTURE', 2, $3, 'tr')`,
    [randomUUID(), ids.user, objectCaptureTextSha(2, 'tr')]);

  const config = { get: () => url.href, isProduction: true, isTest: true, assetBudget: {} } as unknown as AppConfigService;
  for (let i = 0; i < 3; i++) { const p = new PrismaService(config); await p.$connect(); pools.push(p); }
  evidence = new CaptureEvidenceService(pools[0]!, evidenceStorage, new AuditService(pools[0]!), DEFAULT_CONSENT_POLICY, texts, config);
  const rawStorage = { exists: async () => true, presignReviewGet: async () => 'unused' } as unknown as StorageService;
  // The guard's ownership check is the route's; here the product row is the caller's own.
  const tenant = { assertOwned: async (row: unknown) => row } as unknown as TenantService;
  vendorAssets = new VendorAssetsController(pools[1]!, tenant, rawStorage, config, queue as unknown as Queue<AssetJob>, new AuditService(pools[1]!));
  approvals = new AdminAssetsController(pools[2]!, new AuditService(pools[2]!), rawStorage,
    new CaptureEvidenceService(pools[2]!, evidenceStorage, new AuditService(pools[2]!), DEFAULT_CONSENT_POLICY, texts, config));
  photos = await Promise.all([0, 1, 2].map((index) =>
    sharp({ create: { width: 1600 + 16 * index, height: 1200, channels: 3, background: { r: 40 * index, g: 120, b: 200 } } }).jpeg().toBuffer()));
});

afterAll(async () => {
  for (const p of pools) await p.$disconnect().catch(() => undefined);
  if (!observer) return;
  await observer.query('BEGIN');
  await observer.query(`SET LOCAL keyif.audit_maintenance = 'on'`);
  await observer.query('DELETE FROM admin_audit_logs WHERE actor_id = ANY($1::text[])', [[ids.admin, ids.user]]);
  await observer.query('DELETE FROM capture_evidence WHERE vendor_id = $1 OR product_id = ANY($2::text[]) OR uploaded_by_id = $3', [ids.vendor, ids.products, ids.user]);
  // The versions go with their products (assets_3d.product_id ON DELETE CASCADE).
  await observer.query('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
  await observer.query('DELETE FROM vendor_profiles WHERE id = $1', [ids.vendor]);
  await observer.query('DELETE FROM plan_definitions WHERE id = $1', [ids.plan]);
  await observer.query('DELETE FROM users WHERE id = ANY($1::text[])', [[ids.user, ids.admin]]);
  await observer.query('COMMIT');
  const left = (await observer.query('SELECT (SELECT count(*)::int FROM capture_evidence WHERE uploaded_by_id = $1) + (SELECT count(*)::int FROM products WHERE id = ANY($2::text[])) AS n', [ids.user, ids.products])).rows[0].n;
  await observer.end();
  expect(left).toBe(0);
});

describe('the move: a re-check takes the scan\'s live set to the new version', () => {
  it('a live set moves; an expired set of the scan stays; another product\'s set is untouched', async () => {
    const scan = await scannedProduct();
    const other = await scannedProduct();
    const expiredSet = await upload(scan.productId, scan.v1, photos.slice(0, 1));
    await observer.query(`UPDATE capture_evidence SET expires_at = now() - interval '1 second' WHERE id = $1`, [expiredSet.id]);
    const liveSet = await upload(scan.productId, scan.v1);
    const otherSet = await upload(other.productId, other.v1);
    const made = await recheck(scan.productId, scan.v1);
    expect(made).toMatchObject({ created: true, version: 2, status: 'PENDING' });
    expect(await setRow(liveSet.id)).toEqual({ asset_id: made.id, live: true });
    expect(await setRow(expiredSet.id)).toEqual({ asset_id: scan.v1, live: false });
    expect(await setRow(otherSet.id)).toEqual({ asset_id: other.v1, live: true });
    const [audit] = (await observer.query(`SELECT metadata FROM admin_audit_logs WHERE action = 'asset.size_recheck' AND target_id = $1`, [made.id])).rows;
    expect(audit.metadata).toMatchObject({ fromAssetId: scan.v1, evidenceSetsMoved: 1, evidenceSetsExpired: 0 });
  });
});

describe('an upload addressed to the old version after the re-check (the phone\'s late outbox)', () => {
  it('is stored beside the re-checked version, which the answer names; the earlier set of the scan expires', async () => {
    const scan = await scannedProduct();
    const first = await upload(scan.productId, scan.v1);
    const made = await recheck(scan.productId, scan.v1);
    const late = await upload(scan.productId, scan.v1, photos.slice(0, 3));
    expect(late.assetId).toBe(made.id);
    expect(await setRow(late.id)).toEqual({ asset_id: made.id, live: true });
    expect(await setRow(first.id)).toEqual({ asset_id: made.id, live: false });
    expect(await evidence.forAsset(scan.v1)).toEqual([]);
    expect((await evidence.forScan(scan.v1)).map((set) => set.id)).toEqual([late.id]);
  });

  it('once the re-checked version is approved, the old version takes no photos (409 EVIDENCE_ASSET_APPROVED)', async () => {
    const scan = await scannedProduct();
    const made = await recheck(scan.productId, scan.v1);
    await observer.query(`UPDATE assets_3d SET status = 'VALIDATED' WHERE id = $1`, [made.id]);
    await expect(upload(scan.productId, scan.v1)).rejects.toMatchObject({ status: 409, response: { code: 'EVIDENCE_ASSET_APPROVED' } });
  });
});

describe('two re-checks after a refused enqueue', () => {
  it('leave one live set on the scan, the newest; the refusal is audited after the re-check', async () => {
    const scan = await scannedProduct();
    const first = await upload(scan.productId, scan.v1);
    queue.refuse = true;
    try {
      await expect(recheck(scan.productId, scan.v1)).rejects.toMatchObject({ status: 503, response: { code: 'QUEUE_UNAVAILABLE' } });
    } finally { queue.refuse = false; }
    const failed: string = (await observer.query(`SELECT id FROM assets_3d WHERE product_id = $1 AND version = 2`, [scan.productId])).rows[0].id;
    expect((await observer.query(`SELECT status FROM assets_3d WHERE id = $1`, [failed])).rows[0].status).toBe('FAILED');
    expect(await setRow(first.id)).toEqual({ asset_id: failed, live: true });
    expect((await observer.query(`SELECT action FROM admin_audit_logs WHERE target_id = $1 ORDER BY created_at, action`, [failed])).rows.map((row) => row.action))
      .toEqual(['asset.size_recheck', 'asset.size_recheck_failed']);
    // The phone's late frames, to v1: a FAILED version is passed over, so they land on v1, and the set on v2 goes.
    const late = await upload(scan.productId, scan.v1);
    expect(late.assetId).toBe(scan.v1);
    expect(await setRow(first.id)).toEqual({ asset_id: failed, live: false });
    // Live again (as before this fix, when the upload expired v1's sets only): the second re-check must still leave one.
    await observer.query(`UPDATE capture_evidence SET expires_at = created_at + interval '30 days' WHERE id = $1`, [first.id]);
    const made = await recheck(scan.productId, scan.v1);
    expect(made).toMatchObject({ created: true, version: 3 });
    expect(await setRow(late.id)).toEqual({ asset_id: made.id, live: true });
    expect(await setRow(first.id)).toEqual({ asset_id: made.id, live: false });
    const live = (await observer.query(`SELECT count(*)::int AS n FROM capture_evidence WHERE product_id = $1 AND expires_at > now()`, [scan.productId])).rows[0].n;
    expect(live).toBe(1);
  });
});

describe('approval of the re-checked version', () => {
  it('expires the set the re-check moved to it', async () => {
    const scan = await scannedProduct();
    const first = await upload(scan.productId, scan.v1);
    const made = await recheck(scan.productId, scan.v1);
    expect(await setRow(first.id)).toEqual({ asset_id: made.id, live: true });
    await observer.query(`UPDATE assets_3d SET status = 'ADMIN_REVIEW' WHERE id = $1`, [made.id]);
    await approvals.approve(made.id, { id: ids.admin } as AuthUser);
    expect(await setRow(first.id)).toEqual({ asset_id: made.id, live: false });
  });

  it('expires every set of the scan, on any of its versions, and none of another scan', async () => {
    const scan = await scannedProduct();
    const other = await scannedProduct();
    await upload(scan.productId, scan.v1);
    const made = await recheck(scan.productId, scan.v1);
    const late = await upload(scan.productId, scan.v1);
    // A set kept on v1 by an older build (as before this fix): the approval must reach it too.
    const stray = await upload(scan.productId, scan.v1);
    await observer.query(`UPDATE capture_evidence SET asset_id = $2 WHERE id = $1`, [stray.id, scan.v1]);
    await observer.query(`UPDATE capture_evidence SET expires_at = created_at + interval '30 days' WHERE id = $1`, [late.id]);
    const otherSet = await upload(other.productId, other.v1);
    await observer.query(`UPDATE assets_3d SET status = 'ADMIN_REVIEW' WHERE id = $1`, [made.id]);
    await approvals.approve(made.id, { id: ids.admin } as AuthUser);
    const live = (await observer.query(`SELECT count(*)::int AS n FROM capture_evidence WHERE product_id = $1 AND expires_at > now()`, [scan.productId])).rows[0].n;
    expect(live).toBe(0);
    expect(await setRow(otherSet.id)).toEqual({ asset_id: other.v1, live: true });
  });
});

describe('a size-check mark left RUNNING (review M3)', () => {
  it('blocks the re-check while its own time is ahead, and no longer once it has passed', async () => {
    const ahead = await scannedProduct({ sizeCheck: 'RUNNING', sizeCheckAt: new Date().toISOString(), sizeCheckUntil: new Date(Date.now() + 600_000).toISOString() });
    await expect(recheck(ahead.productId, ahead.v1)).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_RECHECK_NOT_ALLOWED', details: { reason: 'CHECK_RUNNING' } } });
    const one = await vendorAssets.one(ids.vendor, ahead.productId, ahead.v1, user(), { method: 'GET', originalUrl: '/' } as Request);
    expect(one).toMatchObject({ repair: 'CHECKING', sizeRecheck: false });
    const stuck = await scannedProduct({ sizeCheck: 'RUNNING', sizeCheckAt: new Date(Date.now() - 3_600_000).toISOString(), sizeCheckUntil: new Date(Date.now() - 60_000).toISOString() });
    const ended = await vendorAssets.one(ids.vendor, stuck.productId, stuck.v1, user(), { method: 'GET', originalUrl: '/' } as Request);
    expect(ended).toMatchObject({ repair: 'NONE', sizeRecheck: true });
    await expect(recheck(stuck.productId, stuck.v1)).resolves.toMatchObject({ created: true });
  });
});
