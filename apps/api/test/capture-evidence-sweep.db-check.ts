/**
 * OC-05 capture evidence against a real PostgreSQL: the sweep, expiry and the upload/approve race. Real SQL, real service, real
 * sweep and the real approve handler; the evidence bucket is an in-memory stand-in (no storage, network, Redis or AppModule).
 *
 * Runs only against a disposable local database named in CAPTURE_EVIDENCE_DB_CHECK_DATABASE (and equal to DATABASE_URL's),
 * migrated to head, never one of the shared development databases:
 *   CAPTURE_EVIDENCE_DB_CHECK_DATABASE=oc05_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc05_tmp_xxxx \
 *     pnpm --filter @keyif/api exec vitest run --config test/vitest.capture-evidence-db.config.ts
 * It creates its own user, plan, vendor and products and deletes them afterwards.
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
import type { AppConfigService } from '../src/config/app-config.service';
import { PrismaService } from '../src/prisma/prisma.service';
import type { EvidenceStorage } from '../src/storage/evidence-storage.service';
import type { StorageService } from '../src/storage/storage.service';
import { DEFAULT_CONSENT_POLICY, legalConsentTexts } from '../src/users/consent';
import { objectCaptureTextSha } from './helpers/object-capture-texts';

const SHARED = ['keyif', 'keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif_catalog_e2e', 'postgres'];
const run = randomUUID().slice(0, 8);
const application = `oc05-db-check-${run}`;
let observer: pg.Client;
let gate: pg.Client;
const pools: PrismaService[] = [];
let service: CaptureEvidenceService;
let otherService: CaptureEvidenceService;
let sweep: CaptureEvidenceSweep;
let otherSweep: CaptureEvidenceSweep;
let approvals: AdminAssetsController;
const ids = { user: randomUUID(), admin: randomUUID(), plan: randomUUID(), vendor: randomUUID(), products: [] as string[] };
let categoryId: string;
let jpeg: Buffer;

/** The private bucket, in memory, with failure injection and a record of who deleted what. */
const bucket = {
  objects: new Map<string, Buffer>(),
  deletes: [] as { by: string; id: string; frame: number; purgedAtDelete: boolean }[],
  failDeleteFor: new Set<string>(),
};
function fakeStorage(name: string) {
  return {
    enabled: true,
    configured: true,
    whenReady: async () => true,
    recheck: async () => true,
    putEvidence: async (id: string, frame: number, body: Buffer) => { bucket.objects.set(`${id}/${frame}`, body); },
    getEvidence: async (id: string, frame: number) => { const data = bucket.objects.get(`${id}/${frame}`); if (!data) throw new Error('missing'); return data; },
    deleteEvidence: async (id: string, frame: number) => {
      if (bucket.failDeleteFor.has(id)) throw new Error('delete refused');
      const row = await observer.query('SELECT purged_at FROM capture_evidence WHERE id = $1', [id]);
      bucket.deletes.push({ by: name, id, frame, purgedAtDelete: row.rows[0]?.purged_at !== null });
      bucket.objects.delete(`${id}/${frame}`);
    },
  } as unknown as EvidenceStorage;
}

async function product(): Promise<string> {
  const id = randomUUID();
  ids.products.push(id);
  await observer.query(`INSERT INTO products(id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
    VALUES ($1, $2, $3, 'OC-05 fixture', $4, 1, 1, 1, 1, 'OBJECT', 'DRAFT', now())`, [id, ids.vendor, categoryId, `oc05-${id}`]);
  return id;
}
async function scan(productId: string, status = 'ADMIN_REVIEW', repairSource: string | null = null): Promise<string> {
  const id = randomUUID();
  await observer.query(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, repair_source_asset_id, repair_input_hash, repair_algorithm_version, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', $3, (SELECT coalesce(max(version), 0) + 1 FROM assets_3d WHERE product_id = $2), $4, $5, $6, now())`,
  [id, productId, status, repairSource, repairSource ? 'a'.repeat(64) : null, repairSource ? 'v1' : null]);
  return id;
}
const upload = (s: CaptureEvidenceService, productId: string, assetId: string, frames = 2) =>
  s.upload({ vendorId: ids.vendor, productId, assetId, userId: ids.user, frames: Array.from({ length: frames }, () => jpeg) });
const row = async (id: string) => (await observer.query('SELECT *, expires_at <= now() AS expired FROM capture_evidence WHERE id = $1', [id])).rows[0];
const liveOn = async (assetId: string) => (await observer.query('SELECT count(*)::int AS n FROM capture_evidence WHERE asset_id = $1 AND purged_at IS NULL AND expires_at > now()', [assetId])).rows[0].n as number;

beforeAll(async () => {
  const name = process.env.CAPTURE_EVIDENCE_DB_CHECK_DATABASE ?? '';
  const url = new URL(process.env.DATABASE_URL ?? 'invalid:');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('STOP: a local PostgreSQL is required');
  if (!name || url.pathname !== `/${name}` || SHARED.includes(name) || !/^[a-z0-9_]+$/.test(name)) throw new Error('STOP: DATABASE_URL must name the disposable database given in CAPTURE_EVIDENCE_DB_CHECK_DATABASE');
  Object.assign(process.env, { PGAPPNAME: application, PGOPTIONS: '-c lock_timeout=5000' });
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  await observer.connect();
  expect((await observer.query('SELECT current_database() AS db')).rows[0].db).toBe(name);
  expect((await observer.query(`SELECT to_regclass('public.capture_evidence') IS NOT NULL AS ok`)).rows[0].ok).toBe(true);
  gate = new pg.Client({ connectionString: url.href, application_name: `${application}-gate` });
  await gate.connect();

  categoryId = (await observer.query(`SELECT c.id FROM categories c WHERE NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)
    AND EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = c.id) ORDER BY c.slug LIMIT 1`)).rows[0].id;
  await observer.query(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'OC-05', now()), ($3, $4, 'x', 'ADMIN', 'OC-05 admin', now())`,
    [ids.user, `oc05-${run}@test.local`, ids.admin, `oc05-admin-${run}@test.local`]);
  await observer.query(`INSERT INTO plan_definitions(id, audience, code, name) VALUES ($1, 'VENDOR', $2, 'OC-05')`, [ids.plan, `oc05_${run}`]);
  await observer.query(`INSERT INTO vendor_profiles(id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'OC-05', $3, '1', $4, 'APPROVED', now())`,
    [ids.vendor, ids.user, `oc05-${run}`, ids.plan]);
  await observer.query(`INSERT INTO vendor_members(id, vendor_id, user_id, role) VALUES ($1, $2, $3, 'OWNER')`, [randomUUID(), ids.vendor, ids.user]);
  // OC-08 part 4: the upload needs the uploader's current OBJECT_CAPTURE grant (written by the consent route, not by the upload).
  // With the text's hash, as the grant writes it: a row without one predates 08a and does not count. OC-08d consent review: the
  // hash of the shipped text of that version and locale, since only a row matching a grantable text counts.
  await observer.query(`INSERT INTO user_consents(id, user_id, type, text_version, text_sha256, locale) VALUES ($1, $2, 'OBJECT_CAPTURE', 1, $3, 'tr')`, [randomUUID(), ids.user, objectCaptureTextSha(1, 'tr')]);

  const config = { get: () => url.href, isProduction: false, isTest: true } as unknown as AppConfigService;
  for (let i = 0; i < 3; i++) { const p = new PrismaService(config); await p.$connect(); pools.push(p); }
  service = new CaptureEvidenceService(pools[0]!, fakeStorage('a'), new AuditService(pools[0]!), DEFAULT_CONSENT_POLICY, legalConsentTexts, config);
  otherService = new CaptureEvidenceService(pools[1]!, fakeStorage('b'), new AuditService(pools[1]!), DEFAULT_CONSENT_POLICY, legalConsentTexts, config);
  sweep = new CaptureEvidenceSweep(pools[0]!, fakeStorage('sweep-a'), config);
  otherSweep = new CaptureEvidenceSweep(pools[1]!, fakeStorage('sweep-b'), config);
  approvals = new AdminAssetsController(pools[2]!, new AuditService(pools[2]!), { presignReviewGet: async () => 'unused' } as unknown as StorageService,
    new CaptureEvidenceService(pools[2]!, fakeStorage('c'), new AuditService(pools[2]!), DEFAULT_CONSENT_POLICY, legalConsentTexts, config));
  jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#998877' } }).jpeg().toBuffer();
});

afterAll(async () => {
  for (const p of pools) await p.$disconnect().catch(() => undefined);
  await gate?.query('ROLLBACK').catch(() => undefined);
  await gate?.end().catch(() => undefined);
  if (!observer) return;
  await observer.query('BEGIN');
  await observer.query(`SET LOCAL keyif.audit_maintenance = 'on'`);
  await observer.query('DELETE FROM admin_audit_logs WHERE actor_id = ANY($1::text[])', [[ids.admin, ids.user]]);
  await observer.query('DELETE FROM capture_evidence WHERE vendor_id = $1 OR product_id = ANY($2::text[]) OR uploaded_by_id = $3', [ids.vendor, ids.products, ids.user]);
  await observer.query('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
  await observer.query('DELETE FROM vendor_profiles WHERE id = $1', [ids.vendor]);
  await observer.query('DELETE FROM plan_definitions WHERE id = $1', [ids.plan]);
  await observer.query('DELETE FROM users WHERE id = ANY($1::text[])', [[ids.user, ids.admin]]);
  await observer.query('COMMIT');
  const left = (await observer.query('SELECT (SELECT count(*)::int FROM capture_evidence WHERE uploaded_by_id = $1) + (SELECT count(*)::int FROM products WHERE id = ANY($2::text[])) AS n', [ids.user, ids.products])).rows[0].n;
  await observer.end();
  expect(left).toBe(0);
});

describe('OC-05 against PostgreSQL', () => {
  it('the row is written with the database clock, 30 days, frames filled after the objects, lease released', async () => {
    const p = await product();
    const a = await scan(p);
    const result = await upload(service, p, a, 3);
    const r = await row(result.id);
    expect(r.frame_count).toBe(3);
    expect(r.frames).toHaveLength(3);
    expect(r.purge_lease_until).toBeNull();
    expect(r.expires_at.getTime() - r.created_at.getTime()).toBe(30 * 86_400_000);
    expect([0, 1, 2].every(f => bucket.objects.has(`${result.id}/${f}`))).toBe(true);
    // The set records the grant's version; the upload wrote no consent row (still exactly the one granted in beforeAll).
    expect(r.consent_version).toBe(1);
    expect((await observer.query(`SELECT text_version, withdrawn_at FROM user_consents WHERE user_id = $1 AND type = 'OBJECT_CAPTURE'`, [ids.user])).rows).toEqual([{ text_version: 1, withdrawn_at: null }]);
  });

  it('the sweep deletes the objects first, then marks the row purged with frames emptied', async () => {
    const p = await product();
    const a = await scan(p);
    const set = await upload(service, p, a);
    await service.withdrawByVendor(ids.vendor, set.id);
    const before = bucket.deletes.length;
    const result = await sweep.runOnce();
    expect(result.purged).toBeGreaterThanOrEqual(1);
    const mine = bucket.deletes.slice(before).filter(d => d.id === set.id);
    expect(mine.map(d => d.frame)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(mine.every(d => !d.purgedAtDelete)).toBe(true);
    const r = await row(set.id);
    expect(r.purged_at).not.toBeNull();
    expect(r.frames).toEqual([]);
    expect(r.purge_lease_until).toBeNull();
    expect(bucket.objects.has(`${set.id}/0`)).toBe(false);
  });

  it('a failing delete leaves its row (leased, attempt recorded) and does not block the others', async () => {
    const p = await product();
    const [a1, a2] = [await scan(p), await scan(p)];
    const failing = await upload(service, p, a1);
    const fine = await upload(service, p, a2);
    await service.withdrawByVendor(ids.vendor, failing.id);
    await service.withdrawByVendor(ids.vendor, fine.id);
    bucket.failDeleteFor.add(failing.id);
    const result = await sweep.runOnce();
    expect(result.failed).toBe(1);
    expect((await row(fine.id)).purged_at).not.toBeNull();
    const stuck = await row(failing.id);
    expect(stuck.purged_at).toBeNull();
    expect(stuck.purge_attempt_at).not.toBeNull();
    // Compared in SQL: the raw pg client reads TIMESTAMP (without zone) in the host's zone.
    expect((await observer.query('SELECT purge_lease_until > now() AS leased FROM capture_evidence WHERE id = $1', [failing.id])).rows[0].leased).toBe(true);
    // Leased: the next run does not spin on it.
    expect(await sweep.runOnce()).toMatchObject({ failed: 0 });
    // After the lease, with storage back, it goes.
    bucket.failDeleteFor.delete(failing.id);
    await observer.query(`UPDATE capture_evidence SET purge_lease_until = now() - interval '1 second' WHERE id = $1`, [failing.id]);
    await sweep.runOnce();
    expect((await row(failing.id)).purged_at).not.toBeNull();
  });

  it('two sweeps at once never take the same row', async () => {
    const p = await product();
    const sets: string[] = [];
    for (let i = 0; i < 15; i++) {
      const a = await scan(p);
      sets.push((await upload(service, p, a, 1)).id);
    }
    // Plus rows inserted directly (only the claim is under test here), to exceed one batch of 50.
    for (let i = 0; i < 60; i++) {
      const id = randomUUID();
      sets.push(id);
      await observer.query(`INSERT INTO capture_evidence(id, vendor_id, product_id, asset_id, uploaded_by_id, frame_count, consent_version, created_at, expires_at)
        VALUES ($1, $2, $3, NULL, $4, 1, 1, now(), now())`, [id, ids.vendor, p, ids.user]);
    }
    await observer.query('UPDATE capture_evidence SET expires_at = LEAST(expires_at, now()) WHERE id = ANY($1::text[])', [sets]);
    const before = bucket.deletes.length;
    const [x, y] = await Promise.all([sweep.runOnce(), otherSweep.runOnce()]);
    const deletes = bucket.deletes.slice(before).filter(d => sets.includes(d.id));
    const owners = new Map<string, Set<string>>();
    for (const d of deletes) owners.set(d.id, (owners.get(d.id) ?? new Set()).add(d.by));
    expect([...owners.values()].every(o => o.size === 1)).toBe(true);
    expect(owners.size).toBe(sets.length);
    expect(deletes).toHaveLength(sets.length * 12);
    expect(x.purged + y.purged).toBeGreaterThanOrEqual(sets.length);
    expect((await observer.query('SELECT count(*)::int AS n FROM capture_evidence WHERE id = ANY($1::text[]) AND purged_at IS NULL', [sets])).rows[0].n).toBe(0);
  });

  it('takes a row whose product was soft-deleted or deleted, before its 30 days', async () => {
    const p1 = await product();
    const soft = await upload(service, p1, await scan(p1));
    const p2 = await product();
    const hard = await upload(service, p2, await scan(p2));
    await observer.query('UPDATE products SET deleted_at = now() WHERE id = $1', [p1]);
    await observer.query('DELETE FROM products WHERE id = $1', [p2]);
    expect(await row(hard.id)).toMatchObject({ product_id: null, asset_id: null, expired: false });
    await sweep.runOnce();
    expect((await row(soft.id)).purged_at).not.toBeNull();
    expect((await row(hard.id)).purged_at).not.toBeNull();
  });

  it('an expired but unpurged set is unreadable through every reader', async () => {
    const p = await product();
    const a = await scan(p);
    const set = await upload(service, p, a);
    expect(await service.readFrames(set.id)).toHaveLength(2);
    expect((await service.forAsset(a)).map(s => s.id)).toEqual([set.id]);
    // One millisecond back: expires_at is TIMESTAMP(3), so a stored now() can round up past the reader's clock.
    await observer.query(`UPDATE capture_evidence SET expires_at = now() - interval '1 millisecond' WHERE id = $1`, [set.id]);
    expect((await row(set.id)).purged_at).toBeNull();
    expect(await service.forAsset(a)).toEqual([]);
    await expect(service.readFrames(set.id)).rejects.toMatchObject({ status: 404 });
    expect(bucket.objects.has(`${set.id}/0`)).toBe(true); // still there until the sweep
  });

  it('approve of a root expires its set; approve of a repair child expires the root\'s; reject expires nothing', async () => {
    const p = await product();
    const root = await scan(p, 'REJECTED');
    const set = await upload(service, p, root);
    const child = await scan(p, 'ADMIN_REVIEW', root);
    const other = await scan(p, 'ADMIN_REVIEW');
    const otherSet = await upload(service, p, other);
    await approvals.reject(other, { reason: 'Ölçek yanlış' }, { id: ids.admin } as AuthUser);
    expect((await row(otherSet.id)).expired).toBe(false);
    await approvals.approve(child, { id: ids.admin } as AuthUser);
    expect((await row(set.id)).expired).toBe(true);
    expect(await liveOn(root)).toBe(0);
    // And a new upload to that root is refused: its repair child is approved.
    await expect(upload(service, p, root)).rejects.toMatchObject({ status: 409, response: { code: 'EVIDENCE_ASSET_APPROVED' } });
  });

  async function waitersOn(count: number) {
    const started = Date.now();
    for (;;) {
      const n = (await observer.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'`, [application])).rows[0].n;
      if (n >= count) return;
      if (Date.now() - started > 4000) throw new Error(`only ${n} of ${count} waiters on the product lock`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }

  it.each(['upload first', 'approve first'])('an upload racing an approval ends with no live set on the approved asset (%s)', async (order) => {
    const p = await product();
    const a = await scan(p, 'ADMIN_REVIEW');
    await gate.query('BEGIN');
    await gate.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [p]);
    const outcomes: Promise<unknown>[] = [];
    const settle = (promise: Promise<unknown>) => promise.then(value => ({ ok: true, value }), error => ({ ok: false, error }));
    try {
      if (order === 'upload first') {
        outcomes.push(settle(upload(otherService, p, a)));
        await waitersOn(1);
        outcomes.push(settle(approvals.approve(a, { id: ids.admin } as AuthUser)));
        await waitersOn(2);
      } else {
        outcomes.push(settle(approvals.approve(a, { id: ids.admin } as AuthUser)));
        await waitersOn(1);
        outcomes.push(settle(upload(otherService, p, a)));
        await waitersOn(2);
      }
    } finally {
      await gate.query('ROLLBACK');
    }
    const [first, second] = (await Promise.all(outcomes)) as { ok: boolean; error?: { response?: { code?: string } } }[];
    expect((await observer.query('SELECT status FROM assets_3d WHERE id = $1', [a])).rows[0].status).toBe('VALIDATED');
    // Upload first: its row commits, then the approval expires it, before or while the objects are written (then 409 EVIDENCE_EXPIRED).
    if (order === 'upload first') {
      expect(second!.ok).toBe(true);
      expect(first!.ok || (first as { error?: { response?: { code?: string } } }).error?.response?.code === 'EVIDENCE_EXPIRED').toBe(true);
    }
    else { expect(first!.ok).toBe(true); expect(second).toMatchObject({ ok: false, error: { response: { code: 'EVIDENCE_ASSET_APPROVED' } } }); }
    expect(await liveOn(a)).toBe(0);
    expect(await otherService.forAsset(a)).toEqual([]);
  });

  it('two uploads on one asset at once end with one live set', async () => {
    const p = await product();
    const a = await scan(p);
    const results = await Promise.allSettled([upload(service, p, a), upload(otherService, p, a)]);
    expect(results.every(r => r.status === 'fulfilled')).toBe(true);
    expect(await liveOn(a)).toBe(1);
    expect(await service.forAsset(a)).toHaveLength(1);
  });

  it('the 20-set product limit holds under concurrency', async () => {
    const p = await product();
    for (let i = 0; i < 18; i++) await upload(service, p, await scan(p), 1);
    const assets = [await scan(p), await scan(p), await scan(p), await scan(p)];
    const results = await Promise.allSettled(assets.map((a, i) => upload(i % 2 ? service : otherService, p, a, 1)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter(r => r.status === 'rejected').map(r => (r as PromiseRejectedResult).reason.response?.code)).toEqual(['EVIDENCE_LIMIT', 'EVIDENCE_LIMIT']);
    expect((await observer.query('SELECT count(*)::int AS n FROM capture_evidence WHERE product_id = $1 AND purged_at IS NULL AND expires_at > now()', [p])).rows[0].n).toBe(20);
  });

  it('readers return nothing after the product is soft-deleted, before any sweep', async () => {
    const p = await product();
    const a = await scan(p);
    const set = await upload(service, p, a);
    await observer.query('UPDATE products SET deleted_at = now() WHERE id = $1', [p]);
    expect((await row(set.id)).purged_at).toBeNull();
    expect(await service.forAsset(a)).toEqual([]);
    await expect(service.readFrames(set.id)).rejects.toMatchObject({ status: 404 });
  });

  it('a killed upload (frames incomplete) is taken by the sweep once its upload lease lapses, not before', async () => {
    const p = await product();
    const a = await scan(p);
    const id = randomUUID();
    await observer.query(`INSERT INTO capture_evidence(id, vendor_id, product_id, asset_id, uploaded_by_id, frame_count, consent_version, created_at, expires_at, purge_lease_until)
      VALUES ($1, $2, $3, $4, $5, 3, 1, now(), now() + interval '30 days', now() + interval '600 seconds')`, [id, ids.vendor, p, a, ids.user]);
    bucket.objects.set(`${id}/0`, Buffer.from('partial'));
    await sweep.runOnce();
    expect((await row(id)).purged_at).toBeNull(); // the upload might still be writing
    await observer.query(`UPDATE capture_evidence SET purge_lease_until = now() - interval '1 second' WHERE id = $1`, [id]);
    await sweep.runOnce();
    expect((await row(id)).purged_at).not.toBeNull();
    expect(bucket.objects.has(`${id}/0`)).toBe(false);
  });

  it('a vendor suspended since the guard ran is refused inside the transaction', async () => {
    const p = await product();
    const a = await scan(p);
    await observer.query(`UPDATE vendor_profiles SET status = 'SUSPENDED' WHERE id = $1`, [ids.vendor]);
    try {
      await expect(upload(service, p, a)).rejects.toMatchObject({ status: 403, response: { code: 'VENDOR_NOT_APPROVED' } });
      expect(await liveOn(a)).toBe(0);
    } finally {
      await observer.query(`UPDATE vendor_profiles SET status = 'APPROVED' WHERE id = $1`, [ids.vendor]);
    }
  });

  it('the database refuses a 13th frame, an expiry beyond 30 days and frames on a purged row', async () => {
    const p = await product();
    const insert = (frames: number, expiry: string) => observer.query(`INSERT INTO capture_evidence(id, vendor_id, product_id, frame_count, consent_version, created_at, expires_at)
      VALUES ($1, $2, $3, $4, 1, now(), ${expiry})`, [randomUUID(), ids.vendor, p, frames]);
    await expect(insert(13, 'now()')).rejects.toThrow(/capture_evidence_frame_count_check/);
    await expect(insert(0, 'now()')).rejects.toThrow(/capture_evidence_frame_count_check/);
    await expect(insert(1, `now() + interval '31 days'`)).rejects.toThrow(/capture_evidence_expiry_check/);
    const id = randomUUID();
    await observer.query(`INSERT INTO capture_evidence(id, vendor_id, product_id, frame_count, consent_version, created_at, expires_at, frames) VALUES ($1, $2, $3, 1, 1, now(), now(), '[{"width":1}]')`, [id, ids.vendor, p]);
    await expect(observer.query('UPDATE capture_evidence SET purged_at = now() WHERE id = $1', [id])).rejects.toThrow(/capture_evidence_purged_frames_check/);
  });
});
